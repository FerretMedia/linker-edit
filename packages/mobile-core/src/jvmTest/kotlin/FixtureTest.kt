package cool.linker.edit.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/** commonTest/resources/fixtures, sorted by name: what the Node server sent and what the apps send. */
internal fun fixtures(folder: String): List<File> =
    File(assertNotNull(FixtureTest::class.java.getResource("/fixtures/$folder")).toURI())
        .listFiles { file -> file.extension == "json" }!!
        .sortedBy { it.name }

/**
 * The messages in the fixtures were recorded from the real Node server (apps/desktop/scripts/ipad-fixtures.test.ts).
 * A protocol change that breaks the apps fails here once they are recorded again.
 */
class FixtureTest {
    @Test
    fun decodesEveryServerMessage() {
        val files = fixtures("server")
        assertTrue(files.size > 10)
        for (file in files) {
            val message = ServerMessage.decode(file.readText())
            if (message is ServerMessage.Ignored) fail("${file.name}: ${message.type} is a message the apps should read")
        }
    }

    @Test
    fun replaysTheRecordedSession() {
        var state: AppState? = null
        val states = mutableListOf<AppState>()
        val refused = mutableListOf<String>()
        val toasts = mutableListOf<String>()
        for (file in fixtures("server")) {
            val message = ServerMessage.decode(file.readText())
            if (message is ServerMessage.Refused) refused += message.text
            if (message is ServerMessage.Toast) toasts += message.text
            state = applyServerMessage(state, message)
            state?.let { states += it }
        }

        val first = states.first()
        assertEquals(listOf("Interview", "Promo"), first.meta.projects.map { it.name })
        assertEquals(listOf("Silences"), first.meta.projects.first().threads.map { it.title })
        assertEquals("thread-1", first.meta.threadId)
        assertEquals(ResolveStatus.Checking, first.meta.resolve)
        assertEquals("edit-pc", first.meta.computer)

        assertTrue(
            states.any { s ->
                val resolve = s.meta.resolve
                resolve is ResolveStatus.Connected && resolve.version == "21.1.2" && resolve.project == "Interview" &&
                    resolve.timeline == "Cut" && resolve.database?.name == "Local Database"
            },
        )

        // The approval the turn waited for.
        val asking = states.first { it.meta.approvals.isNotEmpty() }
        assertEquals(ApprovalMode.ask, asking.meta.approvalMode)
        assertTrue(asking.meta.busy)
        assertEquals("mcp__linker__create_timeline", asking.meta.approvals.first().tool)
        assertEquals(JsonPrimitive("AI - Cut"), asking.meta.approvals.first().input.jsonObject["name"])

        // Streaming: the assistant's text grows in place, and the tool goes from running to done.
        val done = states.last { it.meta.threadId == "thread-1" }
        assertFalse(done.meta.busy)
        assertEquals(listOf("a1", "t1", "t2", "a2"), done.items.map { it.id }.filter { !it.startsWith("00000000") })
        assertEquals("Looking at the timeline first.", assertIs<ChatItem.Assistant>(done.items.first { it.id == "a1" }).text)
        val call = assertIs<ChatItem.Tool>(done.items.first { it.id == "t1" }).call
        assertEquals(ToolStatus.done, call.status)
        assertEquals("[\"Cut\"]", call.output)
        assertTrue(done.items.any { it is ChatItem.Notice && it.tone == Tone.info })
        assertEquals("Cut the silences", assertIs<ChatItem.User>(done.items.first()).text)

        assertTrue(
            states.any { s ->
                val preview = s.meta.preview
                preview is PreviewState.Rendering && preview.timeline?.name == "AI - Cut" && preview.percent == 40.0
            },
        )
        val ready = assertIs<PreviewState.Ready>(done.meta.preview)
        assertEquals("/preview/preview-1.mp4", ready.url)
        assertFalse(ready.outdated)

        // Switching threads: a new snapshot with the other thread's (empty) chat, and the refused message.
        val last = assertNotNull(state)
        assertEquals("thread-2", last.meta.threadId)
        assertEquals("Promo", last.meta.project?.name)
        assertTrue(last.items.isEmpty())
        assertNotNull(last.meta.blocked)
        assertEquals(listOf("Add titles"), refused)
        assertEquals(1, toasts.size)
    }

    /** What the apps send is what the server's own types say (fixtures/client, typed against ClientMessage). */
    @Test
    fun encodesClientMessagesAsTheServerExpects() {
        val messages = mapOf(
            "send" to ClientMessage.Send("Cut the silences"),
            "stop" to ClientMessage.Stop,
            "approve" to ClientMessage.Approve(id = "request-1", allow = true),
            "deny" to ClientMessage.Approve(id = "request-1", allow = false),
            "select_thread" to ClientMessage.SelectThread("thread-1"),
            "new_thread" to ClientMessage.NewThread("project-1"),
            "set_approval_mode" to ClientMessage.SetApprovalMode(ApprovalMode.ask),
            "set_provider" to ClientMessage.SetProvider(Provider.codex),
            "refresh_resolve" to ClientMessage.RefreshResolve,
            "render_preview" to ClientMessage.RenderPreview(),
            "render_preview_timeline" to ClientMessage.RenderPreview(timelineId = "timeline-1"),
            "stop_preview" to ClientMessage.StopPreview,
            "mark_read" to ClientMessage.MarkRead(threadId = "thread-1", read = true),
        )
        val files = fixtures("client")
        assertEquals(messages.keys, files.map { it.nameWithoutExtension }.toSet())
        for (file in files) {
            // Byte for byte what goes over /ws: the recorded JSON without its indentation, keys in the server's order.
            assertEquals(Json.parseToJsonElement(file.readText()).toString(), messages.getValue(file.nameWithoutExtension).json(), file.name)
        }
    }
}
