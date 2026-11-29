package cool.linker.edit.core

import io.ktor.http.URLBuilder
import io.ktor.http.takeFrom
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * A Linker-Edit host: the edit computer's address, such as https://studio.tail1234.ts.net:8443 over Tailscale or
 * https://edit-….linker.cool through Linker Connect.
 */
@Serializable(with = HostEndpointSerializer::class)
class HostEndpoint private constructor(
    /**
     * The origin browsers would send from the host's own page: scheme://host[:port], with no path. The host only lets
     * in WebSockets that come with it (server/http.ts), so the app sends it too.
     */
    val origin: String,
    /** How the host is shown: its name without the scheme. */
    val displayName: String,
    private val secure: Boolean,
) {
    val webSocketUrl: String
        get() = "${if (secure) "wss" else "ws"}://$displayName/ws"

    /** A path on the host, such as the /preview/preview-1.mp4 the preview state names. */
    fun url(path: String): String = URLBuilder(origin).takeFrom(path).buildString()

    override fun equals(other: Any?) = other is HostEndpoint && other.origin == origin

    override fun hashCode() = origin.hashCode()

    override fun toString() = origin

    companion object {
        /** Reads what someone typed: "studio.tail1234.ts.net:8443" gets https://, a path is dropped. */
        fun parse(string: String): HostEndpoint? {
            val text = string.trim()
            val match = address.matchEntire(if ("://" in text) text else "https://$text") ?: return null
            val (typedScheme, typedHost, digits) = match.destructured
            val scheme = typedScheme.lowercase()
            val port = digits.toIntOrNull()
            if (port != null && port !in 1..65535) return null
            // As browsers write an origin: without the scheme's own port.
            val name = if (port == null || port == if (scheme == "https") 443 else 80) typedHost.lowercase() else "${typedHost.lowercase()}:$port"
            return HostEndpoint("$scheme://$name", name, secure = scheme == "https")
        }

        /** http(s)://host[:port], then a path, query or fragment that's dropped. No host has spaces. */
        private val address = Regex("""(https?)://([^\s/?#:@\[\]]+|\[[0-9A-Fa-f:.]+])(?::(\d+))?(?:[/?#]\S*)?""", RegexOption.IGNORE_CASE)
    }
}

internal object HostEndpointSerializer : KSerializer<HostEndpoint> {
    override val descriptor = PrimitiveSerialDescriptor("cool.linker.edit.core.HostEndpoint", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: HostEndpoint) = encoder.encodeString(value.origin)

    override fun deserialize(decoder: Decoder): HostEndpoint {
        val text = decoder.decodeString()
        return HostEndpoint.parse(text) ?: throw SerializationException("Not a host: $text")
    }
}

/** How requests to a host prove who they're from. */
sealed interface HostAuth {
    /** Over Tailscale Serve the host knows the device's owner; on 127.0.0.1 it's the same computer. */
    data object None : HostAuth

    /** A Linker Connect session, from POST /api/connect/native. */
    data class Bearer(val session: String) : HostAuth

    /** The headers every request to the host carries, also given to the video player. */
    val headers: Map<String, String>
        get() = when (this) {
            None -> emptyMap()
            is Bearer -> mapOf("Authorization" to "Bearer $session")
        }
}
