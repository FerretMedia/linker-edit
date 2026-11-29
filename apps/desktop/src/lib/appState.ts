import { parseProjectKind } from "#shared/project-kind.ts";
import type { AppState, ProjectSummary, ServerMessage } from "#shared/protocol.ts";

/** A server of another version may send no kind, or one this page doesn't know; see parseProjectKind. */
const withKinds = (projects: ProjectSummary[]) => projects.map((project) => ({ ...project, kind: parseProjectKind(project) }));

/** Folds one server message into the client's copy of the app state, in place where it can. */
export function applyServerMessage(state: AppState | null, message: ServerMessage): AppState | null {
  if (message.type === "snapshot") return { ...message.state, projects: withKinds(message.state.projects) };
  if (!state) return state;
  if (message.type === "meta" || message.type === "meta_patch") {
    Object.assign(state, message.meta, message.meta.projects ? { projects: withKinds(message.meta.projects) } : {});
    return state;
  }
  // An item of a thread the client just left can still be on its way.
  if (message.type !== "item" || message.threadId !== state.threadId) return state;
  const index = state.items.findIndex((item) => item.id === message.item.id);
  if (index === -1) state.items.push(message.item);
  else state.items[index] = message.item;
  return state;
}
