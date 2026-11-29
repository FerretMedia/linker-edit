package cool.linker.edit.core

import platform.Foundation.NSUserDefaults

/** Strings in UserDefaults, such as the recent hosts. */
class UserDefaultsStore(private val defaults: NSUserDefaults = NSUserDefaults.standardUserDefaults) : KeyValueStore {
    override fun read(key: String): String? = defaults.stringForKey(key)

    override fun write(key: String, value: String) = defaults.setObject(value, forKey = key)

    override fun delete(key: String) = defaults.removeObjectForKey(key)
}
