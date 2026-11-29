package cool.linker.edit.core

import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.request.header
import io.ktor.client.request.prepareGet
import io.ktor.http.HttpStatusCode
import io.ktor.websocket.Frame
import io.ktor.websocket.WebSocketSession
import io.ktor.websocket.close
import io.ktor.websocket.readBytes
import io.ktor.websocket.readText
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.serialization.SerializationException

sealed interface ConnectionEvent {
    /** The first message arrived: the host let this client in. */
    data object Connected : ConnectionEvent

    data class Message(val message: ServerMessage) : ConnectionEvent

    /** The connection dropped or couldn't be made; another try follows. reason is set when it never opened. */
    data class Disconnected(val reason: String?) : ConnectionEvent

    /**
     * The host turned the connection away (401/403). No more tries: with a session it ran out or was signed out;
     * without one, this device isn't let in.
     */
    data class Refused(val status: Int) : ConnectionEvent
}

/**
 * For every host, as URLSession.shared was: OkHttp on the JVM, Darwin on iOS, picked by the dependencies. The
 * WebSockets plugin's default frame limit, 2 GiB, also lifts URLSession's own 1 MB, which a long chat's snapshot
 * passes. OkHttp refuses any other limit.
 */
internal val sharedHttpClient by lazy { HttpClient { install(WebSockets) } }

/** One WebSocket to a host's /ws, reconnecting like the web UI, with every message decoded. */
class HostConnection(
    val endpoint: HostEndpoint,
    val auth: HostAuth,
    private val client: HttpClient = sharedHttpClient,
    private val retry: RetryPolicy = RetryPolicy(),
) {
    @Volatile
    private var socket: WebSocketSession? = null

    /** Connects, and keeps reconnecting until the collector stops or the host refuses. */
    fun events(): Flow<ConnectionEvent> = channelFlow {
        var attempt = 0
        while (true) {
            var opened = false
            val reason = try {
                val status = client.prepareGet(endpoint.webSocketUrl) {
                    upgradeHeaders(endpoint, auth).forEach { (name, value) -> header(name, value) }
                }.execute { response ->
                    // Both engines hand back a 401 as a response; the WebSockets plugin throws only on reading it.
                    if (response.status != HttpStatusCode.SwitchingProtocols) return@execute response.status.value
                    val session = response.body<DefaultClientWebSocketSession>()
                    socket = session
                    try {
                        for (frame in session.incoming) {
                            if (!opened) {
                                opened = true
                                attempt = 0
                                send(ConnectionEvent.Connected)
                            }
                            val text = when (frame) {
                                is Frame.Text -> frame.readText()
                                is Frame.Binary -> frame.readBytes().decodeToString()
                                else -> continue
                            }
                            // A message this app can't read is skipped, not fatal.
                            val message = try {
                                ServerMessage.decode(text)
                            } catch (_: SerializationException) {
                                continue
                            }
                            send(ConnectionEvent.Message(message))
                        }
                    } finally {
                        socket = null
                        session.close()
                    }
                    null
                }
                if (status == 401 || status == 403) {
                    send(ConnectionEvent.Refused(status))
                    return@channelFlow
                }
                status?.let { "The host answered $it." }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                error.message ?: error.toString()
            }
            send(ConnectionEvent.Disconnected(if (opened) null else reason ?: "The connection closed."))
            attempt += 1
            delay(retry.delay(attempt))
        }
    }

    @Throws(Exception::class)
    suspend fun send(message: ClientMessage) {
        val socket = socket ?: throw IllegalStateException("Not connected to ${endpoint.displayName}.")
        socket.send(Frame.Text(message.json()))
    }

    companion object {
        /**
         * The upgrade request's headers. Without a session the host lets in only WebSockets from its own origin
         * (over Tailscale or on 127.0.0.1), so the app sends it; with a Linker Connect session it needs none.
         */
        fun upgradeHeaders(endpoint: HostEndpoint, auth: HostAuth): Map<String, String> =
            if (auth == HostAuth.None) mapOf("Origin" to endpoint.origin) else auth.headers
    }
}
