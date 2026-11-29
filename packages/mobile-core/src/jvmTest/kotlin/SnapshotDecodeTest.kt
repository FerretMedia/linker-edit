package cool.linker.edit.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.measureTime
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

class SnapshotDecodeTest {
    @Test
    fun decodesAThousandItemSnapshotInUnder50Milliseconds() {
        // The last recorded snapshot, with 1,000 items made from the recorded ones.
        val recorded = fixtures("server").map { Json.parseToJsonElement(it.readText()).jsonObject }
        val items = recorded.filter { it["type"] == JsonPrimitive("item") }.map { it.getValue("item").jsonObject }
        val snapshot = recorded.last { it["type"] == JsonPrimitive("snapshot") }
        val thousand = List(1000) { index -> JsonObject(items[index % items.size] + ("id" to JsonPrimitive("item-$index"))) }
        val state = JsonObject(snapshot.getValue("state").jsonObject + ("items" to JsonArray(thousand)))
        val text = JsonObject(snapshot + ("state" to state)).toString()

        var decoded = 0
        fun decode() {
            decoded += (ServerMessage.decode(text) as ServerMessage.Snapshot).state.items.size
        }
        val first = measureTime { decode() }
        repeat(50) { decode() }
        val runs = List(21) { measureTime { decode() } }.sorted()
        println("1,000-item snapshot, ${text.length} characters: first ${first}, then median ${runs[10]} of 21 (${runs.first()} to ${runs.last()})")

        assertEquals(1000 * 72, decoded)
        assertTrue(runs[10] < 50.milliseconds, "median ${runs[10]}")
    }
}
