package cool.linker.edit.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

// The parts of the protocol typed `unknown` on the server, such as a tool's input, are kotlinx's JsonElement. Its
// objects keep the server's key order, so these print what the web UI prints.

@OptIn(ExperimentalSerializationApi::class)
private val indented = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

/** As the web UI's formatJson: a string as it is, anything else as JSON indented by two spaces. */
val JsonElement.formatted: String
    get() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content ?: indented.encodeToString(JsonElement.serializer(), this)

/** One line of JSON. */
val JsonElement.compact: String
    get() = toString()
