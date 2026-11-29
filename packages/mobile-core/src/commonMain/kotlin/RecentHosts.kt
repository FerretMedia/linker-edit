package cool.linker.edit.core

import kotlin.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/** A host this device connected to, for the connect screen. */
@Serializable
data class RecentHost(
    val endpoint: HostEndpoint,
    /** The computer's name, once known. */
    val name: String?,
    val via: Via,
    val lastUsed: Instant,
) {
    val id: String get() = endpoint.origin

    enum class Via {
        /** Typed in: Tailscale, or the same network. */
        Direct,

        /** Through Linker Connect, with a session from signing in with Linker. */
        Linker,
    }
}

/** The hosts this device connected to, newest first. */
class RecentHosts(private val store: KeyValueStore, private val key: String = "recentHosts") {
    val all: List<RecentHost>
        get() = store.read(key)?.let { text ->
            try {
                Json.decodeFromString(list, text)
            } catch (_: IllegalArgumentException) {
                null
            }
        } ?: emptyList()

    /** Puts the host first; a name it had stays when none is given. */
    fun remember(host: RecentHost) {
        val hosts = all
        val entry = if (host.name == null) host.copy(name = hosts.firstOrNull { it.id == host.id }?.name) else host
        save(listOf(entry) + hosts.filter { it.id != host.id })
    }

    fun forget(host: RecentHost) {
        save(all.filter { it.id != host.id })
    }

    private fun save(hosts: List<RecentHost>) {
        store.write(key, Json.encodeToString(list, hosts.take(LIMIT)))
    }

    companion object {
        const val LIMIT = 8
        private val list = ListSerializer(RecentHost.serializer())
    }
}
