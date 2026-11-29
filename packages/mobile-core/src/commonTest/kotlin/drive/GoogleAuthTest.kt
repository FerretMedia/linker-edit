package cool.linker.edit.core.drive

import io.ktor.http.URLBuilder
import io.ktor.http.Url
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest

class GoogleAuthTest {
    private val google = FakeGoogle()
    private var clock = 1_764_115_200_000L

    private fun auth(saved: GoogleSession? = null, client: GoogleClient = FAKE_CLIENT) = GoogleAuth(client, saved, google.http, FAKE_GOOGLE) { clock }

    @Test
    fun pkceMatchesTheRfc() {
        // RFC 7636, appendix B.
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Pkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").challenge)
    }

    @Test
    fun signsInThroughTheBrowserWithPkceAndARestartStaysSignedIn() = runTest {
        val auth = auth()
        val address = auth.signInUrl(FAKE_REDIRECT)
        val ask = Url(address).parameters
        assertEquals(DRIVE_SCOPE, ask["scope"])
        assertEquals("offline", ask["access_type"])
        assertEquals("consent", ask["prompt"])
        assertEquals("S256", ask["code_challenge_method"])
        assertEquals(FAKE_REDIRECT, ask["redirect_uri"])

        // An answer without this sign-in's state changes nothing.
        assertFailsWith<GoogleAuthException> { auth.finishSignIn("$FAKE_REDIRECT?code=stolen&state=guess") }
        assertNull(auth.session.value)

        val session = auth.finishSignIn(google.consent(address))
        assertEquals(FAKE_EMAIL, session.email)
        assertEquals(FAKE_PERMISSION_ID, session.accountId)
        assertEquals(session, auth.session.value)

        val restarted = auth(GoogleSession.decode(session.encode()))
        assertEquals(session, restarted.session.value)
        assertTrue(restarted.token().startsWith("fake-access-"))
        // Another build's client can't refresh it.
        assertNull(auth(session, GoogleClient("another-client")).session.value)
    }

    @Test
    fun doesNotExchangeACodeAskedForWithAnotherChallenge() = runTest {
        val auth = auth()
        val address = URLBuilder(auth.signInUrl(FAKE_REDIRECT)).apply { parameters["code_challenge"] = "someone-elses-challenge" }.buildString()
        assertEquals("invalid_grant", assertFailsWith<GoogleAuthException> { auth.finishSignIn(google.consent(address)) }.code)
        assertNull(auth.session.value)
    }

    @Test
    fun saysASignInCancelledAtGoogleWasCancelled() = runTest {
        val auth = auth()
        val state = Url(auth.signInUrl(FAKE_REDIRECT)).parameters["state"]
        val error = assertFailsWith<GoogleAuthException> { auth.finishSignIn("$FAKE_REDIRECT?error=access_denied&state=$state") }
        assertEquals("access_denied", error.code)
        assertNull(auth.session.value)
    }

    @Test
    fun refreshesATokenThatRanOutOrThatDriveTurnedAwayOnceForEveryCaller() = runTest {
        val auth = google.signIn { clock }
        val first = auth.token()
        val a = async { auth.token(first) }
        val b = async { auth.token(first) }
        assertEquals(a.await(), b.await())
        assertNotEquals(first, a.await())
        assertEquals(2, google.calls.count { it == "POST /token" })

        clock += 2 * 3_600_000
        val later = auth.token()
        assertNotEquals(a.await(), later)
        assertEquals(clock + 3_600_000, auth.session.value?.expiresAt)

        // The person took Linker-Edit's access back in their Google account.
        google.revokeAll()
        assertEquals("invalid_grant", assertFailsWith<GoogleAuthException> { auth.token(later) }.code)
        assertNull(auth.session.value)
    }

    @Test
    fun signsOutHereAndTellsGoogleToForgetTheSignIn() = runTest {
        val auth = google.signIn()
        auth.signOut()
        assertNull(auth.session.value)
        assertTrue("POST /revoke" in google.calls)
        assertFailsWith<GoogleAuthException> { auth.token() }
    }
}
