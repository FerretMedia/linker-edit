package cool.linker.edit.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Folds one server message into the client's copy of the app state, as the web UI's applyServerMessage
 * (apps/desktop/src/lib/appState.ts): a snapshot replaces it, meta replaces everything but the chat, and an item of
 * the open thread is added or replaced by id.
 */
fun applyServerMessage(state: AppState?, message: ServerMessage): AppState? = when (message) {
    is ServerMessage.Snapshot -> message.state
    is ServerMessage.Meta -> state?.copy(meta = message.meta)
    // An item of a thread the client just left can still be on its way.
    is ServerMessage.Item -> if (state == null || message.threadId != state.meta.threadId) state else {
        val index = state.items.indexOfFirst { it.id == message.item.id }
        state.copy(items = if (index < 0) state.items + message.item else state.items.toMutableList().also { it[index] = message.item })
    }
    is ServerMessage.Refused, is ServerMessage.Toast, is ServerMessage.ProjectFile, is ServerMessage.Ignored -> state
}

data class Toast(val id: Int, val text: String, val tone: Tone)

/** A message the server didn't send to the agent, to put back in the composer. */
data class Refused(val threadId: String, val text: String)

/** The host's state as this client knows it. The host owns it; this only applies what arrives, on one thread. */
class AppStore(state: AppState? = null) {
    private val _state = MutableStateFlow(state)
    val state: StateFlow<AppState?> = _state.asStateFlow()

    private val _toasts = MutableStateFlow<List<Toast>>(emptyList())
    val toasts: StateFlow<List<Toast>> = _toasts.asStateFlow()

    /** The composer takes it and sets it back to null. */
    val refused = MutableStateFlow<Refused?>(null)

    private var nextToast = 0

    fun apply(message: ServerMessage) {
        when (message) {
            is ServerMessage.Refused -> refused.value = Refused(message.threadId, message.text)
            is ServerMessage.Toast -> {
                nextToast += 1
                val toast = Toast(nextToast, message.text, message.tone)
                _toasts.update { toasts -> toasts.filter { it.text != toast.text } + toast }
            }
            else -> _state.update { applyServerMessage(it, message) }
        }
    }

    fun dismiss(toast: Toast) {
        _toasts.update { toasts -> toasts.filter { it.id != toast.id } }
    }

    /** Forgets the host's state, as when switching to another host. */
    fun reset() {
        _state.value = null
        _toasts.value = emptyList()
        refused.value = null
    }
}
