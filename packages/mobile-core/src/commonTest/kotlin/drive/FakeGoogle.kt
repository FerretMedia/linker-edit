package cool.linker.edit.core.drive

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.encodeURLParameter
import io.ktor.http.headersOf
import io.ktor.http.parseQueryString
import kotlin.time.Duration
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

const val FAKE_GOOGLE = "https://google.fake"
val FAKE_CLIENT = GoogleClient("fake-google-client.apps.googleusercontent.com")
const val FAKE_REDIRECT = "com.googleusercontent.apps.fake-google-client:/oauth2redirect"
const val FAKE_PERMISSION_ID = "07362580457318461234"
const val FAKE_EMAIL = "jane@drive.example"

/**
 * A stand-in for Google on Ktor's MockEngine, with the cases of the desktop's apps/desktop/e2e/fake-google.ts. Its
 * consent screen sends the browser straight back with a code, its token endpoint checks the PKCE verifier, and Drive's
 * about.get says who signed in. Its Drive keeps files in memory: folders, searches in pages, small reads and
 * resumable uploads. latency holds each answer back, as a real Drive's round trip does.
 */
class FakeGoogle(private val latency: Duration = Duration.ZERO) {
    class File(val id: String, var name: String, val mimeType: String, val parents: List<String>, var content: ByteArray?, var trashed: Boolean = false)

    private class Session(val size: Long, val target: UploadTarget, val have: MutableList<ByteArray> = mutableListOf(), var received: Long = 0)

    val files = linkedMapOf<String, File>()

    /** Every request, as "METHOD /path". */
    val calls = mutableListOf<String>()

    /** Content-Range of every request to an upload session. */
    val uploadRanges = mutableListOf<String>()

    /** Answers given instead of Drive's, one per request to Drive: a status and the error's reason. */
    val outages = ArrayDeque<Pair<Int, String?>>()

    /** Drops the connection once, when an upload chunk gets this far into the file. */
    var dropUploadAt: Long? = null

    private val codes = mutableMapOf<String, Pair<String, String>>()
    private val refreshTokens = mutableSetOf<String>()
    private val sessions = mutableMapOf<String, Session>()
    private val lock = Mutex()
    private var issued = 0
    private var ids = 0

    val http = HttpClient(MockEngine { request ->
        delay(latency)
        lock.withLock { handle(request) }
    })

    fun add(name: String, parent: String, content: ByteArray? = null, id: String? = null, mimeType: String? = null): String {
        val made = id ?: "file-${(++ids).toString().padStart(5, '0')}"
        files[made] = File(made, name, mimeType ?: if (content == null) FOLDER_TYPE else "application/octet-stream", listOf(parent), content)
        return made
    }

    /** Stands in for Drive's md5 of the bytes: what the client is given, not what it works out. */
    fun checksum(bytes: ByteArray) = bytes.contentHashCode().toUInt().toString(16)

    /** What the browser does on Google's consent screen: the address Google sends it back to. */
    fun consent(signInUrl: String): String {
        val query = Url(signInUrl).parameters
        check(query["client_id"] == FAKE_CLIENT.id && query["code_challenge_method"] == "S256")
        val code = "code-${++issued}"
        codes[code] = query["code_challenge"]!! to query["redirect_uri"]!!
        return "${query["redirect_uri"]}?code=$code&state=${query["state"]!!.encodeURLParameter()}&scope=${query["scope"]!!.encodeURLParameter()}"
    }

    /** The person takes Linker-Edit's access back in their Google account. */
    fun revokeAll() = refreshTokens.clear()

    /** A signed-in GoogleAuth, the way the app gets one. */
    suspend fun signIn(now: () -> Long = { 0 }): GoogleAuth {
        val auth = GoogleAuth(FAKE_CLIENT, null, http, FAKE_GOOGLE, now)
        auth.finishSignIn(consent(auth.signInUrl(FAKE_REDIRECT)))
        return auth
    }

    /** Drive as the signed-in person; delays gets each backoff. */
    fun drive(auth: GoogleAuth, delays: MutableList<Duration> = mutableListOf()) =
        DriveClient(http, auth::token, FAKE_GOOGLE, sleep = { delays += it }, random = { 0.0 })

    private fun resource(file: File) = buildJsonObject {
        put("id", file.id)
        put("name", file.name)
        put("mimeType", file.mimeType)
        putJsonArray("parents") { file.parents.forEach { add(it) } }
        put("modifiedTime", "2026-11-29T10:00:00.000Z")
        put("trashed", file.trashed)
        file.content?.let {
            put("md5Checksum", checksum(it))
            put("size", it.size.toString())
        }
    }

    /** q split on a word ("and", "or") outside quotes and brackets. */
    private fun split(q: String, word: String): List<String> {
        val parts = mutableListOf<String>()
        var depth = 0
        var quoted = false
        var start = 0
        var at = 0
        while (at < q.length) {
            when {
                q[at] == '\\' -> at += 1
                q[at] == '\'' -> quoted = !quoted
                !quoted && q[at] == '(' -> depth += 1
                !quoted && q[at] == ')' -> depth -= 1
                !quoted && depth == 0 && q.startsWith(" $word ", at) -> {
                    parts += q.substring(start, at)
                    start = at + word.length + 2
                }
            }
            at += 1
        }
        return parts + q.substring(start)
    }

    /**
     * The parts of Drive's search syntax Linker-Edit uses: "'id' in parents", "trashed = false", "name = '…'",
     * "mimeType = '…'", joined with "and", and "or" inside brackets.
     */
    private fun matches(file: File, q: String): Boolean = split(q, "and").all { clause ->
        Regex("""^\((.*)\)$""").find(clause)?.let { group -> return@all split(group.groupValues[1], "or").any { matches(file, it) } }
        Regex("""^'(.+)' in parents$""").find(clause)?.let { return@all it.groupValues[1] in file.parents }
        if (clause == "trashed = false") return@all !file.trashed
        val field = Regex("""^(name|mimeType) = '(.*)'$""").find(clause) ?: error("The fake Drive can't search for $clause")
        val value = field.groupValues[2].replace(Regex("""\\(.)"""), "$1")
        (if (field.groupValues[1] == "name") file.name else file.mimeType) == value
    }

    private fun MockRequestHandleScope.json(status: Int, body: JsonObject, extra: Map<String, String> = emptyMap()): HttpResponseData =
        respond(body.toString(), HttpStatusCode.fromValue(status), headersOf(*(extra + (HttpHeaders.ContentType to "application/json")).map { (key, value) -> key to listOf(value) }.toTypedArray()))

    private fun MockRequestHandleScope.error(status: Int, message: String, reason: String? = null) = json(
        status,
        buildJsonObject {
            putJsonObject("error") {
                put("code", status)
                put("message", message)
                putJsonArray("errors") { reason?.let { add(buildJsonObject { put("reason", it) }) } }
            }
        },
    )

    private fun tokens(refreshToken: String? = null) = buildJsonObject {
        put("access_token", "fake-access-${++issued}")
        put("expires_in", 3600)
        put("scope", DRIVE_SCOPE)
        put("token_type", "Bearer")
        refreshToken?.let { put("refresh_token", it) }
    }

    private suspend fun MockRequestHandleScope.handle(request: HttpRequestData): HttpResponseData {
        val url = request.url
        val path = url.encodedPath
        calls += "${request.method.value} $path"
        val body = request.body.toByteArray()
        val form by lazy { parseQueryString(body.decodeToString()) }
        when ("${request.method.value} $path") {
            "POST /token" -> {
                if (form["client_id"] != FAKE_CLIENT.id || form["client_secret"] != FAKE_CLIENT.secret) return json(401, buildJsonObject { put("error", "invalid_client") })
                if (form["grant_type"] == "refresh_token") {
                    return if (form["refresh_token"] in refreshTokens) json(200, tokens()) else json(400, buildJsonObject { put("error", "invalid_grant") })
                }
                val asked = codes.remove(form["code"])
                if (asked == null || asked.second != form["redirect_uri"] || base64url(sha256(form["code_verifier"].orEmpty().encodeToByteArray())) != asked.first) {
                    return json(400, buildJsonObject { put("error", "invalid_grant") })
                }
                val refreshToken = "fake-refresh-${++issued}"
                refreshTokens += refreshToken
                return json(200, tokens(refreshToken))
            }
            "POST /revoke" -> {
                refreshTokens -= form["token"].orEmpty()
                return json(200, buildJsonObject {})
            }
        }

        val sessionKey = Regex("""^/upload/session/(\w+)$""").find(path)?.groupValues?.get(1)
        if (sessionKey != null) return upload(sessionKey, request.headers[HttpHeaders.ContentRange].orEmpty(), body)

        outages.removeFirstOrNull()?.let { (status, reason) -> return error(status, "No", reason) }
        if (request.headers[HttpHeaders.Authorization]?.startsWith("Bearer fake-access-") != true) return error(401, "Invalid Credentials")
        val id = path.substringAfterLast('/')
        val file = files[id]
        val route = "${request.method.value} ${path.replace(Regex("/files/[^/]+$"), "/files/:id")}"
        return when (route) {
            "GET /drive/v3/about" -> json(
                200,
                buildJsonObject {
                    putJsonObject("user") {
                        put("permissionId", FAKE_PERMISSION_ID)
                        put("emailAddress", FAKE_EMAIL)
                        put("displayName", "Jane Doe")
                    }
                },
            )
            "GET /drive/v3/files" -> {
                // In pages, as Drive answers: the page token is where the next page starts.
                val found = files.values.filter { matches(it, url.parameters["q"].orEmpty()) }
                val from = url.parameters["pageToken"]?.toInt() ?: 0
                val to = from + (url.parameters["pageSize"]?.toInt() ?: 100)
                json(
                    200,
                    buildJsonObject {
                        putJsonArray("files") { found.drop(from).take(to - from).forEach { add(resource(it)) } }
                        if (to < found.size) put("nextPageToken", to.toString())
                    },
                )
            }
            "GET /drive/v3/files/:id" -> when {
                file == null -> error(404, "File not found", "notFound")
                url.parameters["alt"] == "media" -> respond(file.content!!, HttpStatusCode.OK)
                else -> json(200, resource(file))
            }
            "POST /upload/drive/v3/files", "PATCH /upload/drive/v3/files/:id" -> {
                if (request.method.value == "PATCH" && file == null) return error(404, "File not found", "notFound")
                val fields = Json.parseToJsonElement(body.decodeToString()) as JsonObject
                val target = file?.let { UploadTarget.Contents(it.id) }
                    ?: UploadTarget.NewFile(fields["name"]!!.jsonPrimitive.content, fields["parents"]!!.jsonArray.first().jsonPrimitive.content)
                val key = "s${++issued}"
                sessions[key] = Session(request.headers["X-Upload-Content-Length"]!!.toLong(), target)
                respond("", HttpStatusCode.OK, headersOf(HttpHeaders.Location, "$FAKE_GOOGLE/upload/session/$key"))
            }
            else -> error(404, "No route for $route")
        }
    }

    private fun MockRequestHandleScope.upload(key: String, range: String, body: ByteArray): HttpResponseData {
        uploadRanges += range
        val session = sessions[key] ?: return error(404, "Upload session not found", "notFound")
        val chunk = Regex("""^bytes (\d+)-(\d+)/(\d+)$""").find(range)
        if (chunk != null) {
            val from = chunk.groupValues[1].toLong()
            // Like Drive, it takes bytes only from where it has them up to.
            if (from != session.received) return error(400, "Wrong offset")
            val drop = dropUploadAt
            if (drop != null && from < drop && from + body.size > drop) {
                dropUploadAt = null
                session.have += body.copyOf((drop - from).toInt())
                session.received = drop
                throw IOException("The connection dropped")
            }
            session.have += body
            session.received += body.size
        }
        if (session.received == session.size) {
            sessions.remove(key)
            val content = session.have.fold(ByteArray(0)) { all, part -> all + part }
            val done = when (val target = session.target) {
                is UploadTarget.Contents -> files.getValue(target.fileId).also { it.content = content }
                is UploadTarget.NewFile -> files.getValue(add(target.name, target.parent, content))
            }
            return json(200, resource(done))
        }
        val headers = if (session.received > 0) headersOf(HttpHeaders.Range, "bytes=0-${session.received - 1}") else headersOf()
        return respond("", HttpStatusCode.fromValue(308), headers)
    }
}
