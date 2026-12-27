import { parseProjectKind } from "#shared/project-kind.ts";
import { patchProjects } from "#shared/project-list.ts";
import type { AppState, ProjectSummary, ServerMessage } from "#shared/protocol.ts";

/** A server of another version may send no kind, or one this page doesn't know; see parseProjectKind. */
const withKinds = (projects: ProjectSummary[]) =>
  projects.map((project) => {
    const kind = parseProjectKind(project);
    return kind === project.kind ? project : { ...project, kind };
  });

/**
 * A server from v2026.12.04 or before, which sends no followUp: it drops a message sent while its agent works, and has
 * no threads without a project.
 */
export const olderServer = (app: Pick<AppState, "followUp">) => app.followUp === undefined;

/** Whether a message sent now reaches the agent, queued or steered while it works. */
export const takesMessageNow = (app: Pick<AppState, "busy" | "followUp">) => !app.busy || !olderServer(app);

/**
 * A snapshot of the thread already open, as after a reconnect, brings only the end of its chat: the items this page
 * had before it stay when they still hold. A turn that was running can have changed its own since, from its message on
 * (one sent during it has a steer), so those don't stay; then, or with a gap, Show earlier loads them again.
 */
function withLoaded(state: AppState | null, next: AppState): AppState {
  if (!state || state.threadId !== next.threadId || !next.earlier) return next;
  const from = state.earlier ?? 0;
  const final = state.busy ? state.items.findLastIndex((item) => item.kind === "user" && !item.steer) : state.items.length;
  if (from >= next.earlier || from + final < next.earlier) return next;
  return { ...next, earlier: from, items: [...state.items.slice(0, next.earlier - from), ...next.items] };
}

/** Folds one server message into the client's copy of the app state, in place where it can. */
export function applyServerMessage(state: AppState | null, message: ServerMessage): AppState | null {
  if (message.type === "snapshot") return withLoaded(state, { ...message.state, projects: withKinds(message.state.projects) });
  if (!state) return state;
  if (message.type === "meta" || message.type === "meta_patch") {
    Object.assign(state, message.meta, message.meta.projects ? { projects: withKinds(message.meta.projects) } : {});
    if (message.type === "meta_patch" && message.projects) state.projects = withKinds(patchProjects(state.projects, message.projects));
    return state;
  }
  if (message.type === "earlier") {
    // Asked for twice, or before a reconnect: only the items right before the first one here fit.
    if (message.threadId === state.threadId && message.earlier + message.items.length === state.earlier) {
      state.items = [...message.items, ...state.items];
      state.earlier = message.earlier;
    }
    return state;
  }
  // An item of a thread the client just left can still be on its way.
  if (message.type !== "item" || message.threadId !== state.threadId) return state;
  // Before the part of the chat this page has: Show earlier brings it as it is then.
  if (message.index !== undefined && message.index < (state.earlier ?? 0)) return state;
  const index = state.items.findIndex((item) => item.id === message.item.id);
  if (index === -1) state.items.push(message.item);
  else state.items[index] = message.item;
  return state;
}
