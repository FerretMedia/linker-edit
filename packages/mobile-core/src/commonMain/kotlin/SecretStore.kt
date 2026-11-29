package cool.linker.edit.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/** Text kept on this device under a key: UserDefaultsStore on iOS. */
interface KeyValueStore {
    fun read(key: String): String?

    fun write(key: String, value: String)

    fun delete(key: String)
}

/** Where sign-ins and sessions are kept: KeychainStore on iOS, memory in tests. */
interface SecretStore : KeyValueStore

class MemorySecretStore : SecretStore {
    private val values = MutableStateFlow<Map<String, String>>(emptyMap())

    val keys: List<String>
        get() = values.value.keys.toList()

    override fun read(key: String): String? = values.value[key]

    override fun write(key: String, value: String) = values.update { it + (key to value) }

    override fun delete(key: String) = values.update { it - key }
}
