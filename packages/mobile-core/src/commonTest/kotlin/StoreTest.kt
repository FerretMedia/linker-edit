package cool.linker.edit.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

class StoreTest {
    private fun decode(json: String) = ServerMessage.decode(json)

    private val snapshot = """
        {"type":"snapshot","state":{"projects":[],"threadId":"t1","projectId":null,"provider":"claude","busy":false,
         "approvals":[],"resolve":{"state":"not_running"},"preview":{"state":"idle"},"items":[]}}
    """

    @Test
    fun appliesItemsOfTheOpenThreadOnly() {
        var state = applyServerMessage(null, decode(snapshot))
        state = applyServerMessage(state, decode("""{"type":"item","threadId":"t1","item":{"id":"a","kind":"assistant","text":"Hi"}}"""))
        state = applyServerMessage(state, decode("""{"type":"item","threadId":"t1","item":{"id":"a","kind":"assistant","text":"Hi there"}}"""))
        state = applyServerMessage(state, decode("""{"type":"item","threadId":"other","item":{"id":"b","kind":"user","text":"Elsewhere"}}"""))
        assertEquals(listOf<ChatItem>(ChatItem.Assistant("a", "Hi there")), state?.items)
    }

    @Test
    fun ignoresMetaAndItemsBeforeTheSnapshot() {
        assertNull(applyServerMessage(null, decode("""{"type":"item","threadId":"t1","item":{"id":"a","kind":"user","text":"x"}}""")))
        assertNull(applyServerMessage(null, decode("""{"type":"meta","meta":{"threadId":"t1"}}""")))
    }

    @Test
    fun metaReplacesEverythingButTheChat() {
        var state = applyServerMessage(null, decode(snapshot))
        state = applyServerMessage(state, decode("""{"type":"item","threadId":"t1","item":{"id":"a","kind":"user","text":"x"}}"""))
        state = applyServerMessage(
            state,
            decode("""{"type":"meta","meta":{"threadId":"t1","busy":true,"approvalMode":"ask","resolve":{"state":"checking"}}}"""),
        )
        assertEquals(true, state?.meta?.busy)
        assertEquals(ApprovalMode.ask, state?.meta?.approvalMode)
        assertEquals(1, state?.items?.size)
    }

    @Test
    fun unknownMessagesKindsAndFieldsDontBreakDecoding() {
        assertEquals(ServerMessage.Ignored("history"), decode("""{"type":"history","projectId":"p","entries":[]}"""))
        assertEquals(ServerMessage.Ignored("something_new"), decode("""{"type":"something_new","whatever":[1,2]}"""))

        val item = decode("""{"type":"item","threadId":"t1","item":{"id":"x","kind":"image","url":"/a.png","extra":{"deep":true}}}""")
        assertEquals(ChatItem.Unknown(id = "x", kind = "image"), assertIs<ServerMessage.Item>(item).item)

        val meta = decode(
            """
            {"type":"meta","meta":{"threadId":"t1","provider":"gemini","approvalMode":"later","newField":{"a":1},
             "resolve":{"state":"sleeping"},"preview":{"state":"uploading"},"busy":"yes",
             "projects":[{"id":"p1","name":"Ok","threads":[{"id":"t1","title":"Fine"},{"title":"no id"}]},{"name":"no id"}],
             "approvals":[{"id":"r1","tool":"Write","input":{"n":[1,null,"x",{"y":false}]}},{"tool":"no id"}]}}
            """,
        )
        val decoded = assertIs<ServerMessage.Meta>(meta).meta
        assertEquals("gemini", decoded.provider.rawValue)
        assertEquals("later", decoded.approvalMode.rawValue)
        assertEquals(ResolveStatus.Unknown(state = "sleeping"), decoded.resolve)
        assertEquals(PreviewState.Unknown(state = "uploading"), decoded.preview)
        assertFalse(decoded.busy)
        assertEquals(listOf("p1"), decoded.projects.map { it.id })
        assertEquals(listOf("t1"), decoded.projects.first().threads.map { it.id })
        assertEquals(listOf("r1"), decoded.approvals.map { it.id })
        assertEquals(Json.parseToJsonElement("""[1,null,"x",{"y":false}]"""), decoded.approvals.first().input.jsonObject["n"])
    }

    @Test
    fun aMessageWithoutItsPayloadFailsAlone() {
        assertFailsWith<SerializationException> { decode("""{"type":"snapshot"}""") }
        assertFailsWith<SerializationException> { decode("""{"type":"item","threadId":"t1"}""") }
        assertFailsWith<SerializationException> { decode("""{"no":"type"}""") }
    }

    @Test
    fun storeKeepsToastsAndRefusedMessagesApart() {
        val store = AppStore()
        store.apply(decode(snapshot))
        store.apply(decode("""{"type":"toast","text":"Busy","tone":"error"}"""))
        store.apply(decode("""{"type":"toast","text":"Busy","tone":"error"}"""))
        store.apply(decode("""{"type":"refused","threadId":"t1","text":"Cut it"}"""))
        assertEquals(listOf("Busy"), store.toasts.value.map { it.text })
        assertEquals(Refused(threadId = "t1", text = "Cut it"), store.refused.value)
        assertEquals("t1", store.state.value?.meta?.threadId)
        store.reset()
        assertNull(store.state.value)
    }

    @Test
    fun unreadThreads() {
        fun thread(json: String) = ThreadSummary(Json.parseToJsonElement(json).jsonObject)
        val read = thread("""{"id":"t","turnEndedAt":"2026-11-17T09:00:00.000Z","lastReadAt":"2026-11-17T10:00:00.000Z"}""")
        val unread = thread("""{"id":"t","turnEndedAt":"2026-11-17T11:00:00.000Z","lastReadAt":"2026-11-17T10:00:00.000Z"}""")
        assertFalse(read.unread)
        assertTrue(unread.unread)
    }

    @Test
    fun toolLabelsMatchTheWebUI() {
        assertEquals("create_timeline", ToolLabels.label("mcp__linker__create_timeline"))
        assertEquals("run_script", ToolLabels.label("mcp__resolve__run_script"))
        assertEquals("mcp__linker__transcribe", ToolLabels.label("mcp__linker__transcribe"))
        assertEquals("Bash", ToolLabels.label("Bash"))
        assertEquals("ls -la", ToolLabels.summary("Bash", JsonObject(mapOf("command" to JsonPrimitive("ls -la")))))
        assertEquals("""{"name":"AI - Cut"}""", ToolLabels.summary("mcp__linker__create_timeline", JsonObject(mapOf("name" to JsonPrimitive("AI - Cut")))))
        assertEquals("", ToolLabels.summary("mcp__linker__list_timelines", JsonObject(emptyMap())))
        val script = JsonObject(mapOf("script" to JsonPrimitive("# comment\n\nproject = resolve.GetProject()\nmore()")))
        assertEquals("project = resolve.GetProject()", ToolLabels.summary("mcp__resolve__run_script", script))
        assertEquals("# comment\n\nproject = resolve.GetProject()\nmore()", ToolLabels.approvalDetail("mcp__resolve__run_script", script))
        assertEquals("plain", ToolLabels.approvalDetail("Write", JsonPrimitive("plain")))
    }
}
