package cool.linker.edit.core

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.time.Instant
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest

class ConnectionTest {
    @Test
    fun readsTypedHosts() {
        val tailscale = assertNotNull(HostEndpoint.parse(" studio.tail1234.ts.net:8443/some/path "))
        assertEquals("https://studio.tail1234.ts.net:8443", tailscale.origin)
        assertEquals("wss://studio.tail1234.ts.net:8443/ws", tailscale.webSocketUrl)
        assertEquals("studio.tail1234.ts.net:8443", tailscale.displayName)
        assertEquals("https://studio.tail1234.ts.net:8443/preview/preview-1.mp4", tailscale.url("/preview/preview-1.mp4"))

        val local = assertNotNull(HostEndpoint.parse("http://127.0.0.1:4317/"))
        assertEquals("http://127.0.0.1:4317", local.origin)
        assertEquals("ws://127.0.0.1:4317/ws", local.webSocketUrl)

        // Browsers leave the scheme's own port out of an origin, and the host compares origins as text.
        assertEquals("https://edit-0123456789abcdef.linker.cool", HostEndpoint.parse("https://Edit-0123456789ABCDEF.linker.cool:443")?.origin)

        assertNull(HostEndpoint.parse(""))
        assertNull(HostEndpoint.parse("my studio"))
        assertNull(HostEndpoint.parse("ftp://studio"))
        assertNull(HostEndpoint.parse("https://"))
    }

    @Test
    fun theUpgradeCarriesTheOriginAndTheSession() = runTest {
        val host = assertNotNull(HostEndpoint.parse("https://edit-0123456789abcdef.linker.cool"))
        val seen = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { request -> seen += request; respond("", HttpStatusCode.Unauthorized) }) { install(WebSockets) }

        // A refusal is final: one event, and no more tries.
        assertEquals(listOf<ConnectionEvent>(ConnectionEvent.Refused(401)), HostConnection(host, HostAuth.None, client).events().toList())
        assertEquals(listOf<ConnectionEvent>(ConnectionEvent.Refused(401)), HostConnection(host, HostAuth.Bearer("s3cret"), client).events().toList())

        val (tailscale, linker) = seen
        assertEquals("wss://edit-0123456789abcdef.linker.cool/ws", tailscale.url.toString())
        assertEquals("https://edit-0123456789abcdef.linker.cool", tailscale.headers["Origin"])
        assertNull(tailscale.headers["Authorization"])
        assertEquals("Bearer s3cret", linker.headers["Authorization"])
        // A Linker Connect session needs no Origin.
        assertNull(linker.headers["Origin"])
        assertEquals(mapOf("Authorization" to "Bearer s3cret"), HostAuth.Bearer("s3cret").headers)
    }

    @Test
    fun remembersRecentHostsNewestFirst() {
        val recent = RecentHosts(MemorySecretStore())
        val studio = assertNotNull(HostEndpoint.parse("studio.tail1234.ts.net:8443"))
        val laptop = assertNotNull(HostEndpoint.parse("laptop.tail1234.ts.net:8443"))
        recent.remember(RecentHost(studio, "Studio", RecentHost.Via.Direct, Instant.fromEpochSeconds(1)))
        recent.remember(RecentHost(laptop, null, RecentHost.Via.Direct, Instant.fromEpochSeconds(2)))
        recent.remember(RecentHost(studio, null, RecentHost.Via.Linker, Instant.fromEpochSeconds(3)))
        assertEquals(listOf(studio, laptop), recent.all.map { it.endpoint })
        assertEquals("Studio", recent.all.first().name)
        assertEquals(RecentHost.Via.Linker, recent.all.first().via)
        for (index in 0 until 10) {
            recent.remember(RecentHost(assertNotNull(HostEndpoint.parse("pc$index.example")), null, RecentHost.Via.Direct, Instant.fromEpochSeconds(4)))
        }
        assertEquals(RecentHosts.LIMIT, recent.all.size)
        recent.forget(recent.all[0])
        assertEquals(RecentHosts.LIMIT - 1, recent.all.size)
    }
}
