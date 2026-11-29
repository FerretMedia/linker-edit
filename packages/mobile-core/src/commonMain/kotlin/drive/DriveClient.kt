package cool.linker.edit.core.drive

import io.ktor.client.HttpClient
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.put
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import io.ktor.http.isSuccess
import io.ktor.http.withCharset
import io.ktor.utils.io.charsets.Charsets
import kotlin.math.pow
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.io.IOException
import kotlinx.io.Source
import kotlinx.io.buffered
import kotlinx.io.files.FileNotFoundException
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * A thin client for Google Drive's REST API (v3), the same as the desktop's apps/desktop/server/drive/client.ts: what
 * Drive projects on a phone or tablet need and no more.
 *
 * Calls carry the Google sign-in's access token. A 401 asks for a newer token once and tries again. Drive's rate
 * limits (429, or 403 with a rate-limit reason), its 5xx errors and dropped connections back off exponentially with
 * jitter, capped, then give up.
 */

const val GOOGLE_API = "https://www.googleapis.com"
const val FOLDER_TYPE = "application/vnd.google-apps.folder"

/** Drive wants every chunk but the last in multiples of 256 KiB. */
const val CHUNK_SIZE = 8 * 1024 * 1024
private const val FILE_FIELDS = "id,name,mimeType,parents,md5Checksum,size,modifiedTime,trashed"
private const val MAX_RETRIES = 7
private val FIRST_DELAY = 1.seconds
private val MAX_DELAY = 32.seconds
private val RATE_LIMITS = setOf("rateLimitExceeded", "userRateLimitExceeded")

internal val json = Json { ignoreUnknownKeys = true }

data class DriveFile(
    val id: String,
    val name: String,
    val mimeType: String,
    val parents: List<String>,
    /** Null for folders and Google's own documents, which have no bytes of their own. */
    val md5: String?,
    val size: Long?,
    val modifiedTime: String,
    val trashed: Boolean,
)

data class DriveUser(
    /** Stable for the account, unlike the email. */
    val permissionId: String,
    val email: String,
    val name: String?,
)

/** A new file in a folder, or new contents for a file Drive has. */
sealed interface UploadTarget {
    data class NewFile(val name: String, val parent: String) : UploadTarget

    data class Contents(val fileId: String) : UploadTarget
}

/** Drive said no. Callers branch on status: 404 is a file that's gone, or an upload session that ran out. */
class DriveException(val status: Int, val reason: String?, message: String) : Exception(message)

@Serializable
private class RawFile(
    val id: String,
    val name: String,
    val mimeType: String,
    val parents: List<String> = emptyList(),
    val md5Checksum: String? = null,
    val size: String? = null,
    val modifiedTime: String,
    val trashed: Boolean = false,
) {
    fun parse() = DriveFile(id, name, mimeType, parents, md5Checksum, size?.toLong(), modifiedTime, trashed)
}

@Serializable
private class FilePage(val files: List<RawFile>, val nextPageToken: String? = null)

@Serializable
private class About(val user: User) {
    @Serializable
    class User(val permissionId: String, val emailAddress: String, val displayName: String? = null)
}

@Serializable
private class NewFileBody(val name: String, val parents: List<String>)

@Serializable
private class ErrorBody(val error: Error) {
    @Serializable
    class Error(val message: String? = null, val errors: List<Reason> = emptyList())

    @Serializable
    class Reason(val reason: String? = null)
}

/** How far a resumable upload got: the bytes Drive has, or the file once it has them all. */
private sealed interface UploadState {
    class At(val bytes: Long) : UploadState

    class Done(val file: DriveFile) : UploadState
}

class DriveClient internal constructor(
    private val http: HttpClient,
    /** A token for Drive; given the one Drive just turned away, a newer one. Throws when signed out. */
    private val token: suspend (rejected: String?) -> String,
    private val api: String = GOOGLE_API,
    private val sleep: suspend (Duration) -> Unit = { delay(it) },
    private val random: () -> Double = { Random.nextDouble() },
) {
    /** Drive as the person signed in to auth sees it. */
    constructor(auth: GoogleAuth) : this(auth.http, auth::token, auth.api)

    private suspend fun backoff(failures: Int) = sleep(minOf(MAX_DELAY, FIRST_DELAY * 2.0.pow(failures) + FIRST_DELAY * random()))

    private suspend fun driveError(res: HttpResponse): DriveException {
        val error = try {
            json.decodeFromString<ErrorBody>(res.bodyAsText()).error
        } catch (_: IllegalArgumentException) {
            null
        }
        val status = res.status.value
        return DriveException(status, error?.errors?.firstOrNull()?.reason, error?.message ?: "Google Drive answered $status.")
    }

    private suspend fun retryable(res: HttpResponse): Boolean {
        val status = res.status.value
        if (status == 429 || status >= 500) return true
        return status == 403 && driveError(res).reason in RATE_LIMITS
    }

    /** One call, retried as the top of this file says. Answers whatever Drive finally said, error or not. */
    private suspend fun send(auth: Boolean = true, prepare: HttpRequestBuilder.() -> Unit): HttpResponse {
        var bearer = if (auth) token(null) else null
        var refreshed = false
        var failures = 0
        while (true) {
            val res = try {
                http.request {
                    prepare()
                    bearer?.let { bearerAuth(it) }
                }
            } catch (error: IOException) {
                if (failures == MAX_RETRIES) throw error
                backoff(failures++)
                continue
            }
            if (res.status == HttpStatusCode.Unauthorized && bearer != null && !refreshed) {
                refreshed = true
                bearer = token(bearer)
                continue
            }
            if (failures < MAX_RETRIES && retryable(res)) {
                backoff(failures++)
                continue
            }
            return res
        }
    }

    private suspend inline fun <reified T> call(path: String, vararg params: Pair<String, String?>): T {
        val res = send {
            url("$api$path")
            for ((key, value) in params) parameter(key, value)
        }
        if (!res.status.isSuccess()) throw driveError(res)
        return json.decodeFromString(res.bodyAsText())
    }

    private suspend fun parseFile(res: HttpResponse) = json.decodeFromString<RawFile>(res.bodyAsText()).parse()

    /** Every file matching q, Drive's search query, through every page. */
    @Throws(Exception::class)
    suspend fun list(q: String): List<DriveFile> {
        val files = mutableListOf<DriveFile>()
        var pageToken: String? = null
        do {
            val page = call<FilePage>(
                "/drive/v3/files",
                "q" to q,
                "pageSize" to "1000",
                "fields" to "nextPageToken,files($FILE_FIELDS)",
                "pageToken" to pageToken,
            )
            files += page.files.map { it.parse() }
            pageToken = page.nextPageToken
        } while (pageToken != null)
        return files
    }

    @Throws(Exception::class)
    suspend fun get(fileId: String): DriveFile = call<RawFile>("/drive/v3/files/${fileId.encodeURLPathPart()}", "fields" to FILE_FIELDS).parse()

    /**
     * Where a file's bytes are. A download sends the header "Authorization: Bearer <token>", and "Range" to carry on
     * from a byte. The app downloads big files itself, so they go on while it is closed.
     */
    fun mediaUrl(fileId: String): String = "$api/drive/v3/files/${fileId.encodeURLPathPart()}?alt=media"

    /** A small file's bytes, such as a linker-edit.json. */
    @Throws(Exception::class)
    suspend fun read(fileId: String): ByteArray {
        val res = send { url(mediaUrl(fileId)) }
        if (!res.status.isSuccess()) throw driveError(res)
        return res.readRawBytes()
    }

    /** The person signed in. */
    @Throws(Exception::class)
    suspend fun about(): DriveUser {
        val user = call<About>("/drive/v3/about", "fields" to "user(permissionId,emailAddress,displayName)").user
        return DriveUser(user.permissionId, user.emailAddress, user.displayName?.ifEmpty { null })
    }

    /** Starts a resumable upload of size bytes. Keep the session address it answers to resume after a restart. */
    @Throws(Exception::class)
    suspend fun startUpload(target: UploadTarget, size: Long): String {
        val res = send {
            when (target) {
                is UploadTarget.NewFile -> {
                    method = HttpMethod.Post
                    url("$api/upload/drive/v3/files")
                }
                is UploadTarget.Contents -> {
                    method = HttpMethod.Patch
                    url("$api/upload/drive/v3/files/${target.fileId.encodeURLPathPart()}")
                }
            }
            parameter("uploadType", "resumable")
            parameter("fields", FILE_FIELDS)
            header("X-Upload-Content-Length", size)
            contentType(ContentType.Application.Json.withCharset(Charsets.UTF_8))
            setBody(if (target is UploadTarget.NewFile) json.encodeToString(NewFileBody(target.name, listOf(target.parent))) else "{}")
        }
        val session = res.headers[HttpHeaders.Location]
        if (!res.status.isSuccess() || session == null) throw driveError(res)
        return session
    }

    /** Where Drive has a resumable upload up to, or the file when it has all of it. */
    private suspend fun uploaded(session: String, size: Long): UploadState {
        // The session address is its own credential: no token, which may run out during a long upload.
        val res = send(auth = false) {
            method = HttpMethod.Put
            url(session)
            header(HttpHeaders.ContentRange, "bytes */$size")
        }
        if (res.status.value == 308) return UploadState.At(received(res))
        if (!res.status.isSuccess()) throw driveError(res)
        return UploadState.Done(parseFile(res))
    }

    /**
     * Sends a file to a session from startUpload, in CHUNK_SIZE chunks. After a failed chunk, and first when resume is
     * set, it asks Drive how far it got and goes on from there. Answers the file as Drive has it, md5 included.
     * onProgress gets how many bytes Drive has.
     */
    @Throws(Exception::class)
    suspend fun upload(session: String, file: String, resume: Boolean = false, onProgress: ((Long) -> Unit)? = null): DriveFile {
        val path = Path(file)
        val size = SystemFileSystem.metadataOrNull(path)?.size ?: throw FileNotFoundException("$file isn't there.")
        ChunkReader(path).use { reader ->
            var state = if (resume) uploaded(session, size) else UploadState.At(0)
            var failures = 0
            while (state is UploadState.At) {
                val at = state.bytes
                val chunk = reader.read(at, minOf(CHUNK_SIZE.toLong(), size - at).toInt())
                val range = if (size == 0L) "bytes */0" else "bytes $at-${at + chunk.size - 1}/$size"
                val res = try {
                    http.put(session) {
                        header(HttpHeaders.ContentRange, range)
                        setBody(chunk)
                    }
                } catch (error: IOException) {
                    if (failures == MAX_RETRIES) throw error
                    backoff(failures++)
                    state = uploaded(session, size)
                    continue
                }
                state = when {
                    res.status.value == 308 -> {
                        failures = 0
                        UploadState.At(received(res)).also { onProgress?.invoke(it.bytes) }
                    }
                    res.status.isSuccess() -> UploadState.Done(parseFile(res))
                    failures < MAX_RETRIES && retryable(res) -> {
                        backoff(failures++)
                        uploaded(session, size)
                    }
                    else -> throw driveError(res)
                }
            }
            return (state as UploadState.Done).file
        }
    }
}

/** How far a resumable upload got, from Drive's "Range: bytes=0-N". */
private fun received(res: HttpResponse): Long {
    val last = Regex("""^bytes=0-(\d+)$""").find(res.headers[HttpHeaders.Range] ?: "")
    return last?.groupValues?.get(1)?.toLong()?.plus(1) ?: 0
}

/** A file read chunk by chunk, in order. Going back, when Drive kept less than was sent, opens it again. */
private class ChunkReader(private val path: Path) : AutoCloseable {
    private var source: Source? = null
    private var position = 0L

    suspend fun read(at: Long, size: Int): ByteArray = withContext(Dispatchers.IO) {
        var open = source
        if (open == null || at < position) {
            open?.close()
            open = SystemFileSystem.source(path).buffered()
            source = open
            position = 0
        }
        open.skip(at - position)
        open.readByteArray(size).also { position = at + size }
    }

    override fun close() {
        source?.close()
    }
}
