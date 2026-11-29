package cool.linker.edit.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** How tool calls are named in the chat, as the web UI's labels.ts. */
object ToolLabels {
    private const val RESOLVE_PREFIX = "mcp__resolve__"
    private const val LINKER_PREFIX = "mcp__linker__"

    /** Resolve's own MCP server, and Linker-Edit's, whose tools other than transcribe all work in Resolve. */
    fun isResolveTool(name: String): Boolean =
        name.startsWith(RESOLVE_PREFIX) || (name.startsWith(LINKER_PREFIX) && name != "${LINKER_PREFIX}transcribe")

    /** "mcp__linker__create_timeline" → "create_timeline"; other tools keep their name. */
    fun label(name: String): String = when {
        !isResolveTool(name) -> name
        name.startsWith(RESOLVE_PREFIX) -> name.removePrefix(RESOLVE_PREFIX)
        else -> name.removePrefix(LINKER_PREFIX)
    }

    private fun script(name: String, input: JsonElement): String? =
        if (name == "${RESOLVE_PREFIX}run_script") (input as? JsonObject)?.string("script") else null

    /** The one-line detail shown after a tool's label. */
    fun summary(name: String, input: JsonElement): String {
        val record = input as? JsonObject ?: return ""
        script(name, input)?.let { source ->
            return source.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") } ?: ""
        }
        if (isResolveTool(name)) return if (record.isEmpty()) "" else swiftJson(input, pretty = false, indent = "")
        return listOf("command", "file_path", "path", "pattern", "query", "url", "description").firstNotNullOfOrNull { record.string(it) } ?: ""
    }

    /** What an approval shows: a script as code, anything else as JSON. */
    fun approvalDetail(name: String, input: JsonElement): String = script(name, input) ?: formatJson(input)
}
