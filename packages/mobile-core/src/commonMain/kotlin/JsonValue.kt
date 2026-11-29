package cool.linker.edit.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// CONTROL EXPERIMENT, not for merging: prints JSON as the Swift kit's JSONEncoder did (sorted keys, " : ", empty
// containers on three lines), to show the screenshots differ from main only by how tool inputs are printed.

fun formatJson(value: JsonElement): String =
    (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: swiftJson(value, pretty = true, indent = "")

internal fun swiftJson(value: JsonElement, pretty: Boolean, indent: String): String {
    val inner = "$indent  "
    val (open, close, parts) = when (value) {
        is JsonObject -> Triple("{", "}", value.entries.sortedBy { it.key }.map { (key, item) ->
            JsonPrimitive(key).toString() + (if (pretty) " : " else ":") + swiftJson(item, pretty, inner)
        })
        is JsonArray -> Triple("[", "]", value.map { swiftJson(it, pretty, inner) })
        else -> return value.toString()
    }
    if (!pretty) return open + parts.joinToString(",") + close
    if (parts.isEmpty()) return "$open\n\n$indent$close"
    return open + "\n" + parts.joinToString(",\n") { inner + it } + "\n" + indent + close
}
