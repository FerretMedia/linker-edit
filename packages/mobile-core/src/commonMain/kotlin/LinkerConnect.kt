package cool.linker.edit.core

import io.ktor.client.HttpClient
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.accept
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.URLBuilder
import io.ktor.http.Url
import io.ktor.http.content.TextContent
import io.ktor.http.encodeURLParameter
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Linker Connect from a phone or tablet: reaching an edit computer without Tailscale, signed in with Linker.
//
// 1. Sign in with Linker: Clerk OAuth with PKCE in the app's browser sheet, back to linkeredit://oauth/callback.
// 2. GET https://app.linker.cool/api/edit/computers with the Linker access token: your linked computers. The Linker
//    token only ever goes to one of them, at https://edit-<16 hex>.linker.cool.
// 3. POST https://<host>/api/connect/session with the Linker access token answers { code }; then
//    POST https://<host>/api/connect/native with { code } answers { session, expiresAt }.
// 4. Every request to the host, /ws included, sends Authorization: Bearer <session>. A 401 drops the session.
//
// Tokens and sessions are kept in the SecretStore; sessions per host.

/** Linker's sign-in for this build, from the app's own settings. Empty until Linker registers the app at Clerk. */
data class LinkerOAuthConfig(
    val clientId: String,
    /** Clerk's Frontend API, such as https://clerk.linker.cool. */
    val issuer: String?,
    val callbackScheme: String = "linkeredit",
    val redirectUri: String = "linkeredit://oauth/callback",
    val scopes: String = "openid profile email offline_access",
    /** Where /api/edit/computers is. */
    val apiBase: String = "https://app.linker.cool",
) {
    val isConfigured: Boolean get() = clientId.isNotBlank() && !issuer.isNullOrBlank()
}

/** One of the edit computers linked to the Linker account, as Linker's /api/edit/computers lists it. */
data class LinkedComputer(
    val id: String,
    val name: String,
    /** https://edit-….linker.cool; null for a computer linked for Tailscale only, which the apps leave out. */
    val url: String?,
    /** Whether its tunnel is connected now; null when Linker couldn't tell. */
    val online: Boolean?,
    val linkedAt: String?,
    val lastSeenAt: String?,
) {
    internal constructor(o: JsonObject) : this(
        id = o.required("id"),
        name = o.string("name") ?: "Edit computer",
        url = o.string("url"),
        online = o.bool("online"),
        linkedAt = o.string("linkedAt"),
        lastSeenAt = o.string("lastSeenAt"),
    )

    val endpoint: HostEndpoint? get() = url?.let(HostEndpoint::parse)
}

/** A Linker Connect session on one host. */
@Serializable
data class HostSession(val session: String, val expiresAt: Instant)

sealed class ConnectError(message: String) : Exception(message) {
    /** The build has no Linker client id or issuer yet. */
    class NotConfigured : ConnectError("Signing in with Linker isn't set up in this build yet.")

    /** Sign in with Linker (again). */
    class SignInRequired : ConnectError("Sign in with Linker again.")

    class Cancelled : ConnectError("Signing in was cancelled.")

    /** The host or Linker said no, in its own words. */
    class Refused(val status: Int, message: String) : ConnectError(message)

    class BadResponse(message: String) : ConnectError(message)

    /** Not one of the computers linked to the Linker account: the Linker sign-in isn't sent there. */
    class NotLinked(val host: String) : ConnectError("$host isn't one of the computers linked to your Linker account.")
}

/** Opens the sign-in page and answers the address it came back to: ASWebAuthenticationSession on iOS. */
interface WebAuthenticator {
    /** Null when the person closed the page. */
    @Throws(Exception::class)
    suspend fun authenticate(url: String, callbackScheme: String): String?
}

@Serializable
internal data class LinkerTokens(val accessToken: String, val refreshToken: String?, val expiresAt: Instant)

class LinkerConnectClient(
    val config: LinkerOAuthConfig,
    private val deviceName: String,
    private val store: SecretStore,
    private val authenticator: WebAuthenticator,
    private val http: HttpClient = sharedHttpClient,
    private val now: () -> Instant = { Clock.System.now() },
) {
    /** The origins of the linked computers Linker listed last: the only places the Linker token goes. */
    @Volatile
    private var linked: Set<String> = emptySet()

    val isConfigured: Boolean get() = config.isConfigured
    val isSignedIn: Boolean get() = tokens != null

    private var tokens: LinkerTokens?
        get() = store.read(TOKENS_KEY)?.let { decodeOrNull(LinkerTokens.serializer(), it) }
        set(value) {
            if (value == null) store.delete(TOKENS_KEY) else store.write(TOKENS_KEY, json.encodeToString(LinkerTokens.serializer(), value))
        }

    // Signing in with Linker

    @Serializable
    private data class ServerMetadata(
        val issuer: String? = null,
        @SerialName("authorization_endpoint") val authorizationEndpoint: String,
        @SerialName("token_endpoint") val tokenEndpoint: String,
    )

    private suspend fun metadata(): ServerMetadata {
        val issuer = config.issuer
        if (!config.isConfigured || issuer == null) throw ConnectError.NotConfigured()
        val response = http.get(issuer.trimEnd('/') + "/.well-known/oauth-authorization-server") { accept(ContentType.Application.Json) }
        val status = response.status.value
        return response.decodeOrNull(ServerMetadata.serializer())?.takeIf { status == 200 }
            ?: throw ConnectError.BadResponse("Couldn't reach Linker's sign-in ($status).")
    }

    @Throws(Exception::class)
    suspend fun signIn() {
        val meta = metadata()
        val pkce = PKCE()
        val state = PKCE.randomString(16)
        val page = URLBuilder(meta.authorizationEndpoint).apply {
            parameters.append("response_type", "code")
            parameters.append("client_id", config.clientId)
            parameters.append("redirect_uri", config.redirectUri)
            parameters.append("scope", config.scopes)
            parameters.append("state", state)
            parameters.append("code_challenge", pkce.challenge)
            parameters.append("code_challenge_method", "S256")
        }.buildString()
        val callback = authenticator.authenticate(page, config.callbackScheme) ?: throw ConnectError.Cancelled()
        val query = Url(callback).parameters
        query["error"]?.let { error ->
            if (error == "access_denied") throw ConnectError.Cancelled()
            throw ConnectError.Refused(400, query["error_description"] ?: error)
        }
        if (query["state"] != state) throw ConnectError.BadResponse("This sign-in isn't the one Linker-Edit started. Try again.")
        val iss = query["iss"]
        if (iss != null && meta.issuer != null && iss != meta.issuer) {
            throw ConnectError.BadResponse("The sign-in came back from somewhere other than Linker.")
        }
        val code = query["code"] ?: throw ConnectError.BadResponse("Linker sent no sign-in code.")
        tokens = tokenRequest(
            meta,
            mapOf(
                "grant_type" to "authorization_code",
                "code" to code,
                "redirect_uri" to config.redirectUri,
                "code_verifier" to pkce.verifier,
                "client_id" to config.clientId,
            ),
            refreshToken = null,
        )
    }

    fun signOut() {
        tokens = null
    }

    @Serializable
    private data class TokenResponse(
        @SerialName("access_token") val accessToken: String? = null,
        @SerialName("refresh_token") val refreshToken: String? = null,
        @SerialName("expires_in") val expiresIn: Double? = null,
        val error: String? = null,
        @SerialName("error_description") val errorDescription: String? = null,
    )

    private suspend fun tokenRequest(meta: ServerMetadata, fields: Map<String, String>, refreshToken: String?): LinkerTokens {
        val response = http.post(meta.tokenEndpoint) {
            accept(ContentType.Application.Json)
            setBody(TextContent(formEncoded(fields), ContentType.Application.FormUrlEncoded))
        }
        val status = response.status.value
        val body = response.decodeOrNull(TokenResponse.serializer())
        val access = body?.accessToken
        if (status != 200 || access == null) {
            if (body?.error == "invalid_grant") {
                tokens = null
                throw ConnectError.SignInRequired()
            }
            throw ConnectError.Refused(status, body?.errorDescription ?: "Linker answered $status.")
        }
        return LinkerTokens(access, body.refreshToken ?: refreshToken, now() + (body.expiresIn ?: 3600.0).seconds)
    }

    /** A Linker access token that works for a while yet, refreshed when needed. */
    private suspend fun accessToken(): String {
        val current = tokens ?: throw ConnectError.SignInRequired()
        if (current.expiresAt - now() > MARGIN) return current.accessToken
        val refresh = current.refreshToken
        if (refresh == null) {
            tokens = null
            throw ConnectError.SignInRequired()
        }
        val fresh = tokenRequest(
            metadata(),
            mapOf("grant_type" to "refresh_token", "refresh_token" to refresh, "client_id" to config.clientId),
            refreshToken = refresh,
        )
        tokens = fresh
        return fresh.accessToken
    }

    // Computers and sessions

    /** Your edit computers linked to Linker. */
    @Throws(Exception::class)
    suspend fun computers(): List<LinkedComputer> {
        val token = accessToken()
        val response = http.get(config.apiBase.trimEnd('/') + "/api/edit/computers") {
            accept(ContentType.Application.Json)
            bearerAuth(token)
        }
        val status = response.status.value
        if (status == 401) {
            tokens = null
            throw ConnectError.SignInRequired()
        }
        val text = response.bodyAsText()
        val body = parseOrNull(text)
        if (status != 200 || body?.get("computers") !is JsonArray) {
            throw ConnectError.Refused(status, errorMessage(text) ?: "Linker answered $status.")
        }
        val computers = body.list("computers", ::LinkedComputer).filter { computer -> computer.endpoint?.let(::isLinkerComputer) ?: false }
        linked = computers.mapNotNull { it.endpoint?.origin }.toSet()
        return computers
    }

    @Serializable
    private data class CodeResponse(val code: String)

    @Serializable
    private data class NativeSessionResponse(val session: String, val expiresAt: String)

    /** A session on the host: the kept one while it lasts, else a new one. */
    @Throws(Exception::class)
    suspend fun session(host: HostEndpoint): HostSession {
        if (!isLinkerComputer(host)) throw ConnectError.NotLinked(host.displayName)
        store.read(sessionKey(host))?.let { decodeOrNull(HostSession.serializer(), it) }
            ?.takeIf { it.expiresAt - now() > MARGIN }
            ?.let { return it }
        if (host.origin !in linked) computers()
        if (host.origin !in linked) throw ConnectError.NotLinked(host.displayName)
        val token = accessToken()

        val ask = http.post(host.url("/api/connect/session")) {
            bearerAuth(token)
            jsonBody(buildJsonObject { put("name", deviceName.take(64)) })
        }
        val askStatus = ask.status.value
        if (askStatus == 401) {
            // The host asked Linker, and Linker didn't take this sign-in.
            tokens = null
            throw ConnectError.SignInRequired()
        }
        val code = ask.decodeOrNull(CodeResponse.serializer())?.takeIf { askStatus == 200 }
            ?: throw ConnectError.Refused(askStatus, errorMessage(ask.bodyAsText()) ?: "${host.displayName} answered $askStatus.")

        val swap = http.post(host.url("/api/connect/native")) { jsonBody(buildJsonObject { put("code", code.code) }) }
        val swapStatus = swap.status.value
        val body = swap.decodeOrNull(NativeSessionResponse.serializer())?.takeIf { swapStatus == 200 }
        val expiresAt = body?.let { date(it.expiresAt) }
        if (body == null || expiresAt == null) {
            throw ConnectError.Refused(swapStatus, errorMessage(swap.bodyAsText()) ?: "${host.displayName} answered $swapStatus.")
        }
        val session = HostSession(body.session, expiresAt)
        store.write(sessionKey(host), json.encodeToString(HostSession.serializer(), session))
        return session
    }

    /** Forgets the host's session, as after a 401. */
    fun dropSession(host: HostEndpoint) {
        store.delete(sessionKey(host))
    }

    companion object {
        internal const val TOKENS_KEY = "linker.tokens"

        /** Refresh this long before a token runs out. */
        private val MARGIN = 60.seconds

        private val json = Json { ignoreUnknownKeys = true }

        private val linkerComputer = Regex("""^https://edit-[0-9a-f]{16}\.linker\.cool$""")

        internal fun sessionKey(host: HostEndpoint) = "session:${host.origin}"

        /** Linker Connect addresses look like this; the Linker token goes nowhere else. */
        fun isLinkerComputer(host: HostEndpoint): Boolean = linkerComputer.matches(host.origin)

        /** ISO 8601, with or without fractions of a second. */
        internal fun date(text: String): Instant? =
            try {
                Instant.parse(text)
            } catch (_: IllegalArgumentException) {
                null
            }

        /** application/x-www-form-urlencoded, keys sorted. */
        internal fun formEncoded(fields: Map<String, String>): String =
            fields.keys.sorted().joinToString("&") { "${it.encodeURLParameter()}=${fields.getValue(it).encodeURLParameter()}" }

        /** The { error } or { error, message } Linker-Edit and Linker answer with. */
        private fun errorMessage(text: String): String? = parseOrNull(text)?.let { it.string("message") ?: it.string("error") }

        private fun parseOrNull(text: String): JsonObject? =
            try {
                json.parseToJsonElement(text) as? JsonObject
            } catch (_: IllegalArgumentException) {
                null
            }

        private fun <T> decodeOrNull(strategy: DeserializationStrategy<T>, text: String): T? =
            try {
                json.decodeFromString(strategy, text)
            } catch (_: IllegalArgumentException) {
                null
            }

        private suspend fun <T> HttpResponse.decodeOrNull(strategy: DeserializationStrategy<T>): T? = decodeOrNull(strategy, bodyAsText())

        private fun HttpRequestBuilder.jsonBody(body: JsonObject) {
            accept(ContentType.Application.Json)
            setBody(TextContent(body.toString(), ContentType.Application.Json))
        }
    }
}
