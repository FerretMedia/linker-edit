package cool.linker.edit.core

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

// The server adds fields and message types over time, and an app can lag a release behind. So decoding here never
// fails on what it doesn't know: unknown fields are ignored, unknown values kept as strings, missing or mistyped
// fields fall back to a default, and one broken element doesn't sink its list. Only a missing required field throws.

/** The string, or null when it's missing, null or of another type. */
internal fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.bool(key: String): Boolean? = number(key)?.booleanOrNull

internal fun JsonObject.double(key: String): Double? = number(key)?.doubleOrNull

internal fun JsonObject.int(key: String): Int? = number(key)?.intOrNull

/** A JSON number, true or false; a string never counts, whatever it holds. */
private fun JsonObject.number(key: String): JsonPrimitive? = (this[key] as? JsonPrimitive)?.takeUnless { it.isString }

/** The object read with [read], or null when it's missing, not an object, or can't be read. */
internal fun <T> JsonObject.optional(key: String, read: (JsonObject) -> T): T? = (this[key] as? JsonObject)?.let { lossy(it, read) }

/** The elements that can be read; the others are left out. */
internal fun <T> JsonObject.list(key: String, read: (JsonObject) -> T): List<T> =
    (this[key] as? JsonArray).orEmpty().mapNotNull { element -> (element as? JsonObject)?.let { lossy(it, read) } }

/** A field the value can't be without: throws when it's missing. */
internal fun JsonObject.required(key: String): String = string(key) ?: throw SerializationException("No \"$key\" string")

internal fun JsonObject.requiredObject(key: String): JsonObject = this[key] as? JsonObject ?: throw SerializationException("No \"$key\" object")

private inline fun <T> lossy(value: JsonObject, read: (JsonObject) -> T): T? =
    try {
        read(value)
    } catch (_: SerializationException) {
        null
    }
