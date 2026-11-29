package cool.linker.edit.core.drive

import io.ktor.client.HttpClient
import io.ktor.client.request.accept
import io.ktor.client.request.forms.submitForm
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.URLBuilder
import io.ktor.http.isSuccess
import io.ktor.http.parameters
import io.ktor.http.parseQueryString
import kotlin.time.Clock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.io.IOException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * Signing in to Google Drive, the same as the desktop's apps/desktop/server/drive/auth.ts.
 *
 * OAuth for an app on the person's own device (RFC 8252): the authorization code flow with PKCE. The app opens
 * signInUrl in the browser (ASWebAuthenticationSession on iOS, Custom Tabs on Android) and hands the address Google
 * sends it back to to finishSignIn. The one scope is drive.file, so Linker-Edit sees only the files it makes, on any
 * device: Google counts every OAuth client in one Cloud project as one app.
 */

const val DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file"

/** Refresh this long before the access token runs out. */
private const val EXPIRY_MARGIN = 60_000L
private const val RAN_OUT = "Your Google sign-in ran out or was taken back. Sign in again."

/** A Google Cloud OAuth client. An iOS or Android client has no secret; a Desktop app client's isn't confidential. */
data class GoogleClient(val id: String, val secret: String? = null)

/** A sign-in, which the app keeps in the Keychain (encode, decode) and passes to GoogleAuth when it starts. */
@Serializable
data class GoogleSession(
    /** The client it was made with: another build's client can't refresh it. */
    val clientId: String,
    val accessToken: String,
    val refreshToken: String,
    /** Milliseconds since 1970. */
    val expiresAt: Long,
    /** Drive's permissionId for the person, which stays when the email changes: a project's DriveLink.accountId. */
    val accountId: String,
    val email: String,
    val name: String?,
) {
    fun encode(): String = json.encodeToString(serializer(), this)

    companion object {
        /** A kept sign-in, or null when the text isn't one. */
        fun decode(text: String): GoogleSession? = try {
            json.decodeFromString(serializer(), text)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

/** Signing in didn't work, or the sign-in ended. code is Google's OAuth error, such as invalid_grant, when it said no. */
class GoogleAuthException(val code: String?, message: String) : Exception(message)

@Serializable
private class TokenResponse(
    @SerialName("access_token") val accessToken: String? = null,
    @SerialName("refresh_token") val refreshToken: String? = null,
    @SerialName("expires_in") val expiresIn: Long = 3600,
    val scope: String? = null,
    val error: String? = null,
    @SerialName("error_description") val errorDescription: String? = null,
)

private class Pending(val state: String, val verifier: String, val redirectUri: String)

class GoogleAuth internal constructor(
    private val client: GoogleClient,
    saved: GoogleSession?,
    internal val http: HttpClient,
    /** A stand-in for Google that serves its sign-in and Drive at their usual paths, for tests. */
    url: String?,
    private val now: () -> Long,
) {
    constructor(client: GoogleClient, saved: GoogleSession?) :
        this(client, saved, HttpClient(), null, { Clock.System.now().toEpochMilliseconds() })

    private val authorize = url?.let { "$it/o/oauth2/v2/auth" } ?: "https://accounts.google.com/o/oauth2/v2/auth"
    private val tokenEndpoint = url?.let { "$it/token" } ?: "https://oauth2.googleapis.com/token"
    private val revoke = url?.let { "$it/revoke" } ?: "https://oauth2.googleapis.com/revoke"
    internal val api = url ?: GOOGLE_API

    private val current = MutableStateFlow(saved?.takeIf { it.clientId == client.id })
    private var pending: Pending? = null
    private val refreshing = Mutex()

    /** The sign-in, or null when signed out. The app keeps every new value. */
    val session: StateFlow<GoogleSession?> = current.asStateFlow()

    private suspend fun tokenRequest(vararg fields: Pair<String, String>): TokenResponse {
        val res = http.submitForm(
            tokenEndpoint,
            parameters {
                append("client_id", client.id)
                client.secret?.let { append("client_secret", it) }
                for ((key, value) in fields) append(key, value)
            },
        ) { accept(ContentType.Application.Json) }
        val body = try {
            json.decodeFromString<TokenResponse>(res.bodyAsText())
        } catch (_: IllegalArgumentException) {
            null
        }
        if (!res.status.isSuccess() || body?.accessToken == null) {
            throw GoogleAuthException(body?.error ?: "http_${res.status.value}", body?.errorDescription ?: "Google answered ${res.status.value}.")
        }
        return body
    }

    /** Starts signing in: the browser opens this address, and Google sends it back to redirectUri. */
    fun signInUrl(redirectUri: String): String {
        val pkce = Pkce()
        val state = base64url(secureRandomBytes(16))
        pending = Pending(state, pkce.verifier, redirectUri)
        return URLBuilder(authorize).apply {
            parameters.append("client_id", client.id)
            parameters.append("redirect_uri", redirectUri)
            parameters.append("response_type", "code")
            parameters.append("scope", DRIVE_SCOPE)
            parameters.append("state", state)
            parameters.append("code_challenge", pkce.challenge)
            parameters.append("code_challenge_method", "S256")
            parameters.append("access_type", "offline")
            parameters.append("prompt", "consent")
        }.buildString()
    }

    /** Finishes signing in from the address Google sent the browser back to. */
    @Throws(Exception::class)
    suspend fun finishSignIn(callbackUrl: String): GoogleSession {
        val started = pending
        val query = parseQueryString(callbackUrl.substringAfter('?', "").substringBefore('#'))
        // Only Google's answer to this sign-in ends it.
        if (started == null || query["state"] != started.state) {
            throw GoogleAuthException(null, "This sign-in isn't the one Linker-Edit started. Start again.")
        }
        pending = null
        query["error"]?.let { throw GoogleAuthException(it, if (it == "access_denied") "Signing in was cancelled." else it) }
        val code = query["code"] ?: throw GoogleAuthException(null, "Google sent no sign-in code.")
        val tokens = tokenRequest(
            "grant_type" to "authorization_code",
            "code" to code,
            "redirect_uri" to started.redirectUri,
            "code_verifier" to started.verifier,
        )
        val accessToken = tokens.accessToken!!
        // Google's consent screen lets the person untick what an app asks for.
        if (tokens.scope != null && DRIVE_SCOPE !in tokens.scope.split(" ")) {
            throw GoogleAuthException(null, "Linker-Edit needs to see the files it makes on your Drive. Sign in again and leave that ticked.")
        }
        val refreshToken = tokens.refreshToken ?: throw GoogleAuthException(null, "Google didn't let Linker-Edit stay signed in. Sign in again.")
        val user = DriveClient(http, { accessToken }, api).about()
        val signedIn = GoogleSession(
            clientId = client.id,
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAt = now() + tokens.expiresIn * 1000,
            accountId = user.permissionId,
            email = user.email,
            name = user.name,
        )
        current.value = signedIn
        return signedIn
    }

    /**
     * An access token for Drive, refreshed when it runs out, or when Drive turned this one away (rejected). Callers at
     * once share one refresh. Throws when signed out, and signs out when Google ended the sign-in.
     */
    @Throws(Exception::class)
    suspend fun token(rejected: String? = null): String {
        fun fresh(session: GoogleSession) = if (rejected == null) session.expiresAt - EXPIRY_MARGIN > now() else session.accessToken != rejected
        val signedIn = current.value ?: throw GoogleAuthException(null, "Sign in to Google Drive in Linker-Edit.")
        if (fresh(signedIn)) return signedIn.accessToken
        return refreshing.withLock {
            // Another caller may have refreshed, or signed out, while this one waited.
            val latest = current.value ?: throw GoogleAuthException(null, RAN_OUT)
            if (fresh(latest)) latest.accessToken else refresh(latest)
        }
    }

    private suspend fun refresh(session: GoogleSession): String {
        val tokens = try {
            tokenRequest("grant_type" to "refresh_token", "refresh_token" to session.refreshToken)
        } catch (error: GoogleAuthException) {
            // Only Google saying no ends the sign-in; being offline doesn't.
            if (error.code != "invalid_grant") throw error
            current.compareAndSet(session, null)
            throw GoogleAuthException(error.code, RAN_OUT)
        }
        val refreshed = session.copy(accessToken = tokens.accessToken!!, expiresAt = now() + tokens.expiresIn * 1000)
        current.compareAndSet(session, refreshed)
        return refreshed.accessToken
    }

    /** Signs out here, and tells Google to forget the sign-in. */
    @Throws(Exception::class)
    suspend fun signOut() {
        val signedIn = current.value
        pending = null
        current.value = null
        if (signedIn == null) return
        // Best effort: the tokens are gone from this device either way.
        try {
            http.submitForm(revoke, parameters { append("token", signedIn.refreshToken) })
        } catch (_: IOException) {
        }
    }
}
