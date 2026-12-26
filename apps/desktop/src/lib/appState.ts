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

/** Folds one server message into the client's copy of the app state, in place where it can. */
export function applyServerMessage(state: AppState | null, message: ServerMessage): AppState | null {
  if (message.type === "snapshot") return { ...message.state, projects: withKinds(message.state.projects) };
  if (!state) return state;
  if (message.type === "meta" || message.type === "meta_patch") {
    Object.assign(state, message.meta, message.meta.projects ? { projects: withKinds(message.meta.projects) } : {});
    if (message.type === "meta_patch" && message.projects) state.projects = withKinds(patchProjects(state.projects, message.projects));
    return state;
  }
  // An item of a thread the client just left can still be on its way.
  if (message.type !== "item" || message.threadId !== state.threadId) return state;
  const index = state.items.findIndex((item) => item.id === message.item.id);
  if (index === -1) state.items.push(message.item);
  else state.items[index] = message.item;
  return state;
}
