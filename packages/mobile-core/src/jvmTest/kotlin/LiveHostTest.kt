package cool.linker.edit.core

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.request.header
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assume.assumeTrue

/**
 * Against a real Linker-Edit host, when one runs (LINKER_EDIT_URL), such as one started with the e2e config:
 * "resolveMcp": "", resolveHere false, and LINKER_EDIT_REPLAY so a turn costs nothing.
 */
class LiveHostTest {
    private val host = System.getenv("LINKER_EDIT_URL")?.let(HostEndpoint::parse)

    @BeforeTest
    fun needsAHost() = assumeTrue("Set LINKER_EDIT_URL to a running Linker-Edit host.", host != null)

    @Test
    fun sendsAMessageAndGetsTheReply() = runBlocking {
        val connection = HostConnection(host!!, HostAuth.None)
        val store = AppStore()
        var connected = false
        var sent = false
        // The thread may hold earlier turns: only what comes after the message counts.
        var before = 0
        val approved = mutableSetOf<String>()
        withTimeout(60.seconds) {
            connection.events().first { event ->
                when (event) {
                    ConnectionEvent.Connected -> connected = true
                    is ConnectionEvent.Message -> store.apply(event.message)
                    is ConnectionEvent.Disconnected -> fail("Disconnected: ${event.reason}")
                    is ConnectionEvent.Refused -> fail("Refused: ${event.status}")
                }
                val state = store.state.value ?: return@first false
                if (!sent) {
                    assertTrue(connected)
                    assertTrue(state.meta.version.isNotEmpty())
                    before = state.items.size
                    connection.send(ClientMessage.Send("Check whether Resolve is reachable"))
                    sent = true
                }
                // Supervised hosts ask first; allow whatever the turn asks for.
                state.meta.approvals.filter { approved.add(it.id) }.forEach { connection.send(ClientMessage.Approve(it.id, allow = true)) }
                val turn = state.items.drop(before)
                !state.meta.busy && turn.any { it is ChatItem.User } && turn.any { it is ChatItem.Assistant }
            }
        }
        val turn = store.state.value!!.items.drop(before)
        println("Reply items: ${turn.map { it::class.simpleName }}")
        assertEquals("Check whether Resolve is reachable", (turn.first() as ChatItem.User).text)
    }

    @Test
    fun refusesAWrongSessionFromAfar() = runBlocking {
        // On 127.0.0.1 the host takes anyone. Through a proxy, as over Tailscale Serve or Linker's tunnel, it wants a
        // way in it knows, and turns a made-up session away.
        val fromAfar = HttpClient(OkHttp) {
            install(WebSockets)
            defaultRequest { header("X-Forwarded-For", "203.0.113.7") }
        }
        val events = withTimeout(30.seconds) { HostConnection(host!!, HostAuth.Bearer("not-a-session"), fromAfar).events().toList() }
        assertEquals(listOf<ConnectionEvent>(ConnectionEvent.Refused(401)), events)
    }
}
