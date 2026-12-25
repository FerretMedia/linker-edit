import type { ProjectStore, SavedProject, SavedThread } from "./store.ts";

/** A ProjectStore in memory, for app tests: what it saves is what the next app loads, chats only when they're read. */
export function memoryProjectStore(initial: { project: SavedProject; threads?: SavedThread[] }[] = [], root = "/projects") {
  const projects = new Map(initial.map(({ project }) => [project.id, structuredClone(project)]));
  const threads = new Map<string, Map<string, SavedThread>>(
    initial.map(({ project, threads = [] }) => [project.id, new Map(threads.map((thread) => [thread.id, structuredClone(thread)]))]),
  );
  let next = 0;
  const store: ProjectStore & { projects: Map<string, SavedProject>; threads: Map<string, Map<string, SavedThread>> } = {
    projects,
    threads,
    root,
    load: () =>
      [...projects.values()].map((project) => ({
        project: structuredClone(project),
        threads: [...(threads.get(project.id)?.values() ?? [])].map(({ items, ...thread }) => ({ ...structuredClone(thread), items: items.length ? null : [] })),
      })),
    create(fields, parent = root) {
      next += 1;
      const project: SavedProject = { icon: null, pinned: false, archived: false, ...structuredClone(fields), id: `project-${next}`, dir: `${parent}/${next}` };
      projects.set(project.id, structuredClone(project));
      threads.set(project.id, new Map());
      return project;
    },
    adopt(dir) {
      throw new Error(`${dir} has no linker-edit.json, so it isn't a Linker-Edit project folder.`);
    },
    saveProject(project) {
      projects.set(project.id, structuredClone(project));
    },
    reload: (project) => structuredClone(projects.get(project.id) ?? project),
    removeProject(id) {
      projects.delete(id);
    },
    saveThread(project, thread) {
      try {
        threads.get(project.id)?.set(thread.id, structuredClone({ ...thread, items: thread.items ?? store.readItems(project, thread.id) }));
        return true;
      } catch {
        return false;
      }
    },
    readItems(project, threadId) {
      const saved = threads.get(project.id)?.get(threadId);
      if (!saved) throw new Error(`This chat's file is gone: ${threadId}`);
      return structuredClone(saved.items);
    },
    deleteThread(project, threadId) {
      threads.get(project.id)?.delete(threadId);
    },
  };
  return store;
}

export const workspaceProject: SavedProject = {
  id: "workspace",
  dir: "/work",
  name: null,
  kind: "video",
  link: null,
  local: {},
  icon: null,
  pinned: false,
  archived: false,
};
