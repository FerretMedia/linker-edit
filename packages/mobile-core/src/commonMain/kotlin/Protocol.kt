package cool.linker.edit.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

// What the apps read and send over /ws: the part of apps/desktop/shared/protocol.ts they use. Field names are the
// server's. Tests decode the messages recorded from the real server (commonTest/resources/fixtures).

@Serializable(with = ProviderSerializer::class)
data class Provider(val rawValue: String) {
    val label: String
        get() = when (rawValue) {
            "claude" -> "Claude"
            "codex" -> "Codex"
            else -> rawValue.split(' ').joinToString(" ") { word -> word.lowercase().replaceFirstChar { it.uppercase() } }
        }

    companion object {
        val claude = Provider("claude")
        val codex = Provider("codex")
    }
}

/** "auto" is full access (the default), "ask" is supervised. */
@Serializable(with = ApprovalModeSerializer::class)
data class ApprovalMode(val rawValue: String) {
    companion object {
        val auto = ApprovalMode("auto")
        val ask = ApprovalMode("ask")
    }
}

data class ToolStatus(val rawValue: String) {
    companion object {
        val running = ToolStatus("running")
        val done = ToolStatus("done")
        val error = ToolStatus("error")
    }
}

data class Tone(val rawValue: String) {
    companion object {
        val info = Tone("info")
        val error = Tone("error")
    }
}

/** These types keep a value the server added after this build as it is, so each is one string on the wire. */
private class RawValueSerializer<T>(name: String, private val wrap: (String) -> T, private val raw: (T) -> String) : KSerializer<T> {
    override val descriptor = PrimitiveSerialDescriptor("cool.linker.edit.core.$name", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: T) = encoder.encodeString(raw(value))

    override fun deserialize(decoder: Decoder): T = wrap(decoder.decodeString())
}

internal object ProviderSerializer : KSerializer<Provider> by RawValueSerializer("Provider", ::Provider, Provider::rawValue)

internal object ApprovalModeSerializer : KSerializer<ApprovalMode> by RawValueSerializer("ApprovalMode", ::ApprovalMode, ApprovalMode::rawValue)

data class ToolCall(val id: String, val name: String, val input: JsonElement, val status: ToolStatus, val output: String? = null)

sealed interface ChatItem {
    val id: String

    data class User(override val id: String, val text: String) : ChatItem

    data class Assistant(override val id: String, val text: String) : ChatItem

    data class Tool(val call: ToolCall) : ChatItem {
        override val id: String get() = call.id
    }

    data class Notice(override val id: String, val text: String, val tone: Tone) : ChatItem

    /** A kind this app doesn't know yet; shown as nothing. */
    data class Unknown(override val id: String, val kind: String) : ChatItem
}

private fun chatItem(o: JsonObject): ChatItem {
    val id = o.required("id")
    return when (val kind = o.string("kind") ?: "") {
        "user" -> ChatItem.User(id, o.string("text") ?: "")
        "assistant" -> ChatItem.Assistant(id, o.string("text") ?: "")
        "tool" -> ChatItem.Tool(
            ToolCall(
                id = id,
                name = o.string("name") ?: "",
                input = o["input"] ?: JsonNull,
                status = ToolStatus(o.string("status") ?: "running"),
                output = o.string("output"),
            ),
        )
        "notice" -> ChatItem.Notice(id, o.string("text") ?: "", Tone(o.string("tone") ?: "info"))
        else -> ChatItem.Unknown(id, kind)
    }
}

data class ResolveDatabase(val type: String, val name: String) {
    internal constructor(o: JsonObject) : this(type = o.string("type") ?: "", name = o.string("name") ?: "")
}

sealed interface ResolveStatus {
    data object Checking : ResolveStatus

    data class Connected(
        val product: String,
        val version: String,
        val project: String?,
        val timeline: String?,
        val database: ResolveDatabase?,
    ) : ResolveStatus

    data object NotRunning : ResolveStatus

    data class Unreachable(val hint: String) : ResolveStatus

    data class Blocked(val hint: String) : ResolveStatus

    data class SetupNeeded(val hint: String) : ResolveStatus

    data class Unknown(val state: String) : ResolveStatus
}

private fun resolveStatus(o: JsonObject): ResolveStatus = when (val state = o.string("state") ?: "") {
    "checking" -> ResolveStatus.Checking
    "connected" -> ResolveStatus.Connected(
        product = o.string("product") ?: "DaVinci Resolve",
        version = o.string("version") ?: "",
        project = o.string("project"),
        timeline = o.string("timeline"),
        database = o.optional("database", ::ResolveDatabase),
    )
    "not_running" -> ResolveStatus.NotRunning
    "unreachable" -> ResolveStatus.Unreachable(o.string("hint") ?: "")
    "blocked" -> ResolveStatus.Blocked(o.string("hint") ?: "")
    "setup_needed" -> ResolveStatus.SetupNeeded(o.string("hint") ?: "")
    else -> ResolveStatus.Unknown(state)
}

/** Which Resolve project a Linker-Edit project belongs to. */
data class ResolveLink(
    /** "local", "network" or "cloud". */
    val kind: String,
    val name: String,
) {
    internal constructor(o: JsonObject) : this(kind = o.string("kind") ?: "", name = o.string("name") ?: "")
}

data class ThreadSummary(
    val id: String,
    val title: String,
    val updatedAt: String,
    val archived: Boolean,
    val busy: Boolean,
    /** An approval is waiting for the user. */
    val waiting: Boolean,
    val pinnedAt: String?,
    val settledAt: String?,
    val lastReadAt: String?,
    val turnEndedAt: String?,
) {
    internal constructor(o: JsonObject) : this(
        id = o.required("id"),
        title = o.string("title") ?: "New thread",
        updatedAt = o.string("updatedAt") ?: "",
        archived = o.bool("archived") ?: false,
        busy = o.bool("busy") ?: false,
        waiting = o.bool("waiting") ?: false,
        pinnedAt = o.string("pinnedAt"),
        settledAt = o.string("settledAt"),
        lastReadAt = o.string("lastReadAt"),
        turnEndedAt = o.string("turnEndedAt"),
    )

    /** Its last turn ended after anyone last looked at it. */
    val unread: Boolean
        get() {
            val ended = turnEndedAt ?: return false
            val read = lastReadAt ?: return true
            return ended > read
        }
}

data class ProjectSummary(
    val id: String,
    val name: String,
    val dir: String,
    val link: ResolveLink?,
    /** Its Resolve project is the one open in Resolve now. */
    val open: Boolean,
    val pinned: Boolean,
    val archived: Boolean,
    /** Newest first, archived ones included. */
    val threads: List<ThreadSummary>,
) {
    internal constructor(o: JsonObject) : this(
        id = o.required("id"),
        name = o.string("name") ?: "",
        dir = o.string("dir") ?: "",
        link = o.optional("link", ::ResolveLink),
        open = o.bool("open") ?: false,
        pinned = o.bool("pinned") ?: false,
        archived = o.bool("archived") ?: false,
        threads = o.list("threads", ::ThreadSummary),
    )
}

data class ApprovalRequest(val id: String, val tool: String, val input: JsonElement) {
    internal constructor(o: JsonObject) : this(id = o.required("id"), tool = o.string("tool") ?: "", input = o["input"] ?: JsonNull)
}

data class PreviewTimeline(val id: String, val name: String) {
    internal constructor(o: JsonObject) : this(id = o.string("id") ?: "", name = o.string("name") ?: "")
}

/** A small render of one timeline, made by Resolve; url is a path on the host, such as /preview/preview-1.mp4. */
sealed interface PreviewState {
    data object Idle : PreviewState

    data class Rendering(val timeline: PreviewTimeline?, val percent: Double) : PreviewState

    data class Ready(val timeline: PreviewTimeline?, val url: String, val renderedAt: String, val outdated: Boolean) : PreviewState

    data class Error(val message: String) : PreviewState

    data class Unknown(val state: String) : PreviewState
}

private fun previewState(o: JsonObject): PreviewState = when (val state = o.string("state") ?: "") {
    "idle" -> PreviewState.Idle
    "rendering" -> PreviewState.Rendering(o.optional("timeline", ::PreviewTimeline), o.double("percent") ?: 0.0)
    "ready" -> PreviewState.Ready(
        timeline = o.optional("timeline", ::PreviewTimeline),
        url = o.string("url") ?: "",
        renderedAt = o.string("renderedAt") ?: "",
        outdated = o.bool("outdated") ?: false,
    )
    "error" -> PreviewState.Error(o.string("message") ?: "The preview failed.")
    else -> PreviewState.Unknown(state)
}

/** How full the agent's context was after its latest request. Claude only. */
data class ContextUsage(val usedTokens: Int, val maxTokens: Int?) {
    internal constructor(o: JsonObject) : this(usedTokens = o.int("usedTokens") ?: 0, maxTokens = o.int("maxTokens"))
}

/** Why a message in this thread can't go to the agent right now. */
data class Blocked(val message: String, val canOpen: Boolean) {
    internal constructor(o: JsonObject) : this(message = o.string("message") ?: "", canOpen = o.bool("canOpen") ?: false)
}

/** Everything in AppState but the chat: what a "meta" message replaces. */
data class AppMeta(
    val projects: List<ProjectSummary>,
    /** The thread this client is looking at; null when there are no projects. */
    val threadId: String?,
    val projectId: String?,
    val provider: Provider,
    val defaultProvider: Provider,
    val approvalMode: ApprovalMode,
    /** This thread's turn is running. */
    val busy: Boolean,
    val approvals: List<ApprovalRequest>,
    val resolve: ResolveStatus,
    val resolveHere: Boolean,
    val version: String,
    val workspaceDir: String?,
    val preview: PreviewState,
    val context: ContextUsage?,
    val blocked: Blocked?,
    /** Linker-Edit is opening this project in Resolve. */
    val opening: String?,
    /** The name of the computer the host runs on. */
    val computer: String,
) {
    internal constructor(o: JsonObject) : this(
        projects = o.list("projects", ::ProjectSummary),
        threadId = o.string("threadId"),
        projectId = o.string("projectId"),
        provider = Provider(o.string("provider") ?: "claude"),
        defaultProvider = Provider(o.string("defaultProvider") ?: "claude"),
        approvalMode = ApprovalMode(o.string("approvalMode") ?: "auto"),
        busy = o.bool("busy") ?: false,
        approvals = o.list("approvals", ::ApprovalRequest),
        resolve = o.optional("resolve", ::resolveStatus) ?: ResolveStatus.Checking,
        resolveHere = o.bool("resolveHere") ?: true,
        version = o.string("version") ?: "",
        workspaceDir = o.string("workspaceDir"),
        preview = o.optional("preview", ::previewState) ?: PreviewState.Idle,
        context = o.optional("context", ::ContextUsage),
        blocked = o.optional("blocked", ::Blocked),
        opening = o.string("opening"),
        computer = o.string("computer") ?: "",
    )

    /** The thread this client is looking at. */
    val thread: ThreadSummary?
        get() = threadId?.let { id -> projects.firstNotNullOfOrNull { project -> project.threads.firstOrNull { it.id == id } } }

    val project: ProjectSummary?
        get() = projects.firstOrNull { it.id == projectId }
}

/** What a snapshot carries: the meta and the open thread's chat. */
data class AppState(val meta: AppMeta, val items: List<ChatItem>) {
    internal constructor(o: JsonObject) : this(meta = AppMeta(o), items = o.list("items", ::chatItem))
}

sealed interface ServerMessage {
    data class Snapshot(val state: AppState) : ServerMessage

    data class Meta(val meta: AppMeta) : ServerMessage

    data class Item(val threadId: String, val item: ChatItem) : ServerMessage

    /** The message wasn't sent; it goes back in the composer. */
    data class Refused(val threadId: String, val text: String) : ServerMessage

    data class Toast(val text: String, val tone: Tone) : ServerMessage

    /** A project's PROJECT.md, sent when a project opens. Read but not shown in the apps yet. */
    data class ProjectFile(val projectId: String, val file: String, val text: String) : ServerMessage

    /** A message only the web UI uses (history, library, folders…), or one this app doesn't know. */
    data class Ignored(val type: String) : ServerMessage

    companion object {
        /** Throws only when the text isn't a JSON object with a type, or lacks what its type can't be without. */
        @Throws(SerializationException::class)
        fun decode(text: String): ServerMessage {
            val o = Json.parseToJsonElement(text) as? JsonObject ?: throw SerializationException("Not a JSON object")
            return when (val type = o.required("type")) {
                "snapshot" -> Snapshot(AppState(o.requiredObject("state")))
                "meta" -> Meta(AppMeta(o.requiredObject("meta")))
                "item" -> Item(o.required("threadId"), chatItem(o.requiredObject("item")))
                "refused" -> Refused(o.string("threadId") ?: "", o.string("text") ?: "")
                "toast" -> Toast(o.string("text") ?: "", Tone(o.string("tone") ?: "info"))
                "project_file" -> ProjectFile(o.string("projectId") ?: "", o.string("file") ?: "", o.string("text") ?: "")
                else -> Ignored(type)
            }
        }
    }
}

/** What the apps send. The same JSON as the web UI's; commonTest/resources/fixtures/client holds the server's own. */
@Serializable
sealed interface ClientMessage {
    @Serializable
    @SerialName("send")
    data class Send(val text: String) : ClientMessage

    @Serializable
    @SerialName("stop")
    data object Stop : ClientMessage

    @Serializable
    @SerialName("approve")
    data class Approve(val id: String, val allow: Boolean) : ClientMessage

    @Serializable
    @SerialName("select_thread")
    data class SelectThread(val threadId: String) : ClientMessage

    @Serializable
    @SerialName("new_thread")
    data class NewThread(val projectId: String) : ClientMessage

    @Serializable
    @SerialName("set_approval_mode")
    data class SetApprovalMode(val mode: ApprovalMode) : ClientMessage

    @Serializable
    @SerialName("set_provider")
    data class SetProvider(val provider: Provider) : ClientMessage

    @Serializable
    @SerialName("refresh_resolve")
    data object RefreshResolve : ClientMessage

    /** Without a timeline id, renders Resolve's current timeline. */
    @Serializable
    @SerialName("render_preview")
    data class RenderPreview(val timelineId: String? = null) : ClientMessage

    @Serializable
    @SerialName("stop_preview")
    data object StopPreview : ClientMessage

    @Serializable
    @SerialName("mark_read")
    data class MarkRead(val threadId: String, val read: Boolean) : ClientMessage

    /** The text sent over /ws. */
    fun json(): String = Json.encodeToString(ClientMessage.serializer(), this)
}
