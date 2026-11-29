package cool.linker.edit.core

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.headersOf
import io.ktor.http.parseQueryString
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.hours
import kotlin.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Stands in for the browser sheet: "signs in" by answering the callback the test wants. */
private class FakeAuthenticator(private val answer: (String) -> String?) : WebAuthenticator {
    var opened: String? = null

    override suspend fun authenticate(url: String, callbackScheme: String): String? {
        assertEquals("linkeredit", callbackScheme)
        opened = url
        return answer(url)
    }
}

class LinkerConnectTest {
    private class Seen(val method: String, val url: Url, val headers: Map<String, String>, val body: String)

    /** Answers requests from a table instead of the network, and keeps what was asked. */
    private val routes = mutableMapOf(
        "GET https://clerk.linker.test/.well-known/oauth-authorization-server" to (
            200 to """
            {"issuer":"https://clerk.linker.test","authorization_endpoint":"https://clerk.linker.test/oauth/authorize",
             "token_endpoint":"https://clerk.linker.test/oauth/token"}
            """
        ),
        "POST https://clerk.linker.test/oauth/token" to (200 to """{"access_token":"linker-1","refresh_token":"refresh-1","expires_in":3600}"""),
        "GET https://app.linker.cool/api/edit/computers" to (
            200 to """{"limit":3,"computers":[{"id":"c1","name":"Studio","url":"https://edit-0123456789abcdef.linker.cool"}]}"""
        ),
    )
    private val seen = mutableListOf<Seen>()
    private val http = HttpClient(
        MockEngine { request ->
            val headers = request.headers.entries().associate { it.key to it.value.first() } +
                listOfNotNull(request.body.contentType?.let { HttpHeaders.ContentType to it.toString() })
            seen += Seen(request.method.value, request.url, headers, request.body.toByteArray().decodeToString())
            val key = "${request.method.value} ${request.url.toString().substringBefore('?')}"
            val (status, body) = routes[key] ?: (404 to """{"error":"No route for $key"}""")
            respond(body, HttpStatusCode.fromValue(status), headersOf(HttpHeaders.ContentType, "application/json"))
        },
    )
    private val host = assertNotNull(HostEndpoint.parse("https://edit-0123456789abcdef.linker.cool"))
    private val store = MemorySecretStore()
    private var clock = Instant.fromEpochSeconds(1_800_000_000)

    private fun client(clientId: String = "ipad-client", deviceName: String = "Jane's iPad", authenticator: FakeAuthenticator? = null) =
        LinkerConnectClient(
            config = LinkerOAuthConfig(clientId = clientId, issuer = if (clientId.isEmpty()) null else "https://clerk.linker.test"),
            deviceName = deviceName,
            store = store,
            authenticator = authenticator ?: signedInAuthenticator(),
            http = http,
            now = { clock },
        )

    /** Comes back with the state it was sent, as Linker does. */
    private fun signedInAuthenticator(code: String = "auth-code") = FakeAuthenticator { url ->
        "linkeredit://oauth/callback?code=$code&state=${Url(url).parameters["state"]}&iss=https%3A%2F%2Fclerk.linker.test"
    }

    private fun form(body: String) = parseQueryString(body)

    private fun json(body: String) = Json.parseToJsonElement(body)

    @Test
    fun pkceMatchesRfc7636() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", PKCE("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").challenge)
        assertEquals(43, PKCE().verifier.length)
    }

    @Test
    fun readsItsConfigAndIsOffWithoutIt() = runTest {
        assertFalse(LinkerOAuthConfig(clientId = "", issuer = null).isConfigured)
        val linker = client(clientId = "")
        assertFalse(linker.isConfigured)
        assertFailsWith<ConnectError.NotConfigured> { linker.signIn() }
    }

    @Test
    fun signsInWithPkceAndKeepsTheTokens() = runTest {
        val authenticator = signedInAuthenticator()
        val linker = client(authenticator = authenticator)
        assertFalse(linker.isSignedIn)
        linker.signIn()
        assertTrue(linker.isSignedIn)

        val opened = Url(assertNotNull(authenticator.opened))
        assertEquals("clerk.linker.test", opened.host)
        assertEquals("/oauth/authorize", opened.encodedPath)
        val query = opened.parameters
        assertEquals("code", query["response_type"])
        assertEquals("ipad-client", query["client_id"])
        assertEquals("linkeredit://oauth/callback", query["redirect_uri"])
        assertEquals("openid profile email offline_access", query["scope"])
        assertEquals("S256", query["code_challenge_method"])

        val exchange = seen.last { it.url.encodedPath == "/oauth/token" }
        val fields = form(exchange.body)
        assertEquals("authorization_code", fields["grant_type"])
        assertEquals("auth-code", fields["code"])
        assertEquals("linkeredit://oauth/callback", fields["redirect_uri"])
        assertEquals("ipad-client", fields["client_id"])
        assertEquals(query["code_challenge"], PKCE(assertNotNull(fields["code_verifier"])).challenge)
        assertEquals(listOf(LinkerConnectClient.TOKENS_KEY), store.keys)
    }

    @Test
    fun refusesACallbackForAnotherSignIn() = runTest {
        val linker = client(authenticator = FakeAuthenticator { "linkeredit://oauth/callback?code=x&state=forged" })
        assertFailsWith<ConnectError.BadResponse> { linker.signIn() }
        assertFalse(linker.isSignedIn)
        val cancelled = client(authenticator = FakeAuthenticator { "linkeredit://oauth/callback?error=access_denied" })
        assertFailsWith<ConnectError.Cancelled> { cancelled.signIn() }
        // The person closed the sheet.
        assertFailsWith<ConnectError.Cancelled> { client(authenticator = FakeAuthenticator { null }).signIn() }
    }

    @Test
    fun listsTheLinkedComputers() = runTest {
        routes["GET https://app.linker.cool/api/edit/computers"] = 200 to """
            {"limit":3,"computers":[
              {"id":"0b4e7a52-0000-4000-8000-000000000001","name":"Studio","url":"https://edit-0123456789abcdef.linker.cool","online":true,
               "linkedAt":"2026-11-14T10:00:00.000Z","lastSeenAt":null,"later":"field"},
              {"id":"0b4e7a52-0000-4000-8000-000000000002","name":"Laptop","url":"https://edit-fedcba9876543210.linker.cool","online":null,
               "linkedAt":"2026-11-15T10:00:00.000Z","lastSeenAt":"2026-11-16T10:00:00.000Z"},
              {"id":"0b4e7a52-0000-4000-8000-000000000003","name":"Elsewhere","url":"https://edit-0123456789abcdef.linker.cool.evil.example"},
              {"id":"0b4e7a52-0000-4000-8000-000000000004","name":"Den","url":null,"tailnetUrl":"https://den.tail1234.ts.net:8443"},
              {"name":"broken"}]}
        """
        val linker = client()
        linker.signIn()
        val computers = linker.computers()
        assertEquals(listOf("Studio", "Laptop"), computers.map { it.name })
        assertEquals(listOf(true, null), computers.map { it.online })
        assertEquals(host, computers.first().endpoint)
        assertEquals("Bearer linker-1", seen.last().headers[HttpHeaders.Authorization])
    }

    @Test
    fun signsOutWhenLinkerRefusesTheToken() = runTest {
        routes["GET https://app.linker.cool/api/edit/computers"] = 401 to """{"error":"unauthorized"}"""
        val linker = client()
        linker.signIn()
        assertFailsWith<ConnectError.SignInRequired> { linker.computers() }
        assertFalse(linker.isSignedIn)
    }

    @Test
    fun getsASessionFromTheHostAndKeepsIt() = runTest {
        routes["POST https://edit-0123456789abcdef.linker.cool/api/connect/session"] = 200 to """{"code":"one-time"}"""
        routes["POST https://edit-0123456789abcdef.linker.cool/api/connect/native"] = 200 to """{"session":"opaque-session","expiresAt":"2027-01-15T10:00:00.000Z"}"""
        val linker = client()
        linker.signIn()
        val session = linker.session(host)
        assertEquals("opaque-session", session.session)
        assertEquals(Instant.parse("2027-01-15T10:00:00Z"), session.expiresAt)

        val ask = seen.first { it.url.encodedPath == "/api/connect/session" }
        assertEquals("POST", ask.method)
        assertEquals("Bearer linker-1", ask.headers[HttpHeaders.Authorization])
        assertEquals(buildJsonObject { put("name", "Jane's iPad") }, json(ask.body))
        val swap = seen.first { it.url.encodedPath == "/api/connect/native" }
        assertEquals("application/json", swap.headers[HttpHeaders.ContentType])
        assertNull(swap.headers[HttpHeaders.Authorization])
        assertEquals(buildJsonObject { put("code", "one-time") }, json(swap.body))

        // Kept per host: the next connection needs no requests.
        val requests = seen.size
        assertEquals(session, linker.session(host))
        assertEquals(requests, seen.size)
        assertNotNull(store.read(LinkerConnectClient.sessionKey(host)))

        // A 401 from the host drops it.
        linker.dropSession(host)
        assertNull(store.read(LinkerConnectClient.sessionKey(host)))
    }

    @Test
    fun sendsTheLinkerSignInOnlyToLinkedComputers() = runTest {
        val linker = client()
        linker.signIn()
        val others = listOf(
            "https://studio.tail1234.ts.net:8443",
            "http://edit-0123456789abcdef.linker.cool",
            "https://edit-0123456789abcdef.linker.cool.evil.example",
            // The right shape, but not one of this account's computers.
            "https://edit-1111111111111111.linker.cool",
        )
        for (address in others) {
            val other = assertNotNull(HostEndpoint.parse(address))
            val refused = assertFailsWith<ConnectError.NotLinked>(address) { linker.session(other) }
            assertEquals(other.displayName, refused.host)
        }
        assertFalse(seen.any { it.url.encodedPath.startsWith("/api/connect") })
        assertTrue(LinkerConnectClient.isLinkerComputer(host))
    }

    @Test
    fun sendsTheDeviceNameUpTo64Characters() = runTest {
        routes["POST https://edit-0123456789abcdef.linker.cool/api/connect/session"] = 200 to """{"code":"one-time"}"""
        routes["POST https://edit-0123456789abcdef.linker.cool/api/connect/native"] = 200 to """{"session":"s","expiresAt":"2027-01-15T10:00:00Z"}"""
        val linker = client(deviceName = "i".repeat(70))
        linker.signIn()
        linker.session(host)
        val ask = seen.first { it.url.encodedPath == "/api/connect/session" }
        assertEquals(buildJsonObject { put("name", "i".repeat(64)) }, json(ask.body))
    }

    @Test
    fun passesOnTheHostsRefusal() = runTest {
        routes["POST https://edit-0123456789abcdef.linker.cool/api/connect/session"] = 403 to """{"error":"Studio belongs to another Linker account."}"""
        val linker = client()
        linker.signIn()
        val refused = assertFailsWith<ConnectError.Refused> { linker.session(host) }
        assertEquals(403, refused.status)
        assertEquals("Studio belongs to another Linker account.", refused.message)
        assertTrue(linker.isSignedIn)
    }

    @Test
    fun refreshesAnExpiredToken() = runTest {
        routes["GET https://app.linker.cool/api/edit/computers"] = 200 to """{"limit":3,"computers":[]}"""
        client().signIn()
        clock += 1.hours
        routes["POST https://clerk.linker.test/oauth/token"] = 200 to """{"access_token":"linker-2","expires_in":3600}"""
        client().computers()
        val refresh = form(seen.last { it.url.encodedPath == "/oauth/token" }.body)
        assertEquals("refresh_token", refresh["grant_type"])
        assertEquals("refresh-1", refresh["refresh_token"])
        assertEquals("Bearer linker-2", seen.last().headers[HttpHeaders.Authorization])

        // Linker no longer takes the refresh token: signed out.
        clock += 1.hours
        routes["POST https://clerk.linker.test/oauth/token"] = 400 to """{"error":"invalid_grant"}"""
        assertFailsWith<ConnectError.SignInRequired> { client().computers() }
        assertFalse(client().isSignedIn)
    }
}
