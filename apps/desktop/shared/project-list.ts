import type { ProjectSummary, ThreadSummary } from "./protocol.ts";

/** What changed in a list: the ids that left it, and what's new, changed or moved, each with its place in the new list, in order. */
interface ListPatch<T> {
  gone: string[];
  put: [at: number, item: T][];
}

type ProjectPatch = Omit<ProjectSummary, "threads"> & { threads: ListPatch<ThreadSummary> };
export type ProjectsPatch = ListPatch<ProjectPatch>;

function diffList<T extends { id: string }, P>(last: readonly T[], next: readonly T[], same: (was: T, is: T) => boolean, patch: (was: T | undefined, is: T) => P): ListPatch<P> {
  const before = new Map(last.map((item) => [item.id, item]));
  const stays = new Set<string>();
  for (const item of next) {
    const was = before.get(item.id);
    if (was && same(was, item)) stays.add(item.id);
  }
  // What stays has to be in the order it was. That's always so today; if it ever isn't, everything is put.
  const order = [...stays];
  let i = 0;
  if (last.some(({ id }) => stays.has(id) && id !== order[i++])) stays.clear();
  const put = [...next.entries()].filter(([, { id }]) => !stays.has(id)).map(([at, item]): [number, P] => [at, patch(before.get(item.id), item)]);
  for (const { id } of next) before.delete(id);
  return { gone: [...before.keys()], put };
}

const isEmpty = (patch: ListPatch<unknown>) => patch.gone.length === 0 && patch.put.length === 0;

/** No JSON here: this runs for every thread there is, on every change. A summary's fields are plain values, and none is optional. */
function sameThread(was: ThreadSummary, is: ThreadSummary): boolean {
  for (const key in is) if (was[key as keyof ThreadSummary] !== is[key as keyof ThreadSummary]) return false;
  return true;
}

const diffThreads = (was: ProjectSummary | undefined, is: ProjectSummary) => diffList(was?.threads ?? [], is.threads, sameThread, (_, thread) => thread);

const withoutThreads = (project: ProjectSummary) => JSON.stringify({ ...project, threads: null });

/** What turns one project list into the next; null when they're the same. */
export function diffProjects(last: readonly ProjectSummary[], next: readonly ProjectSummary[]): ProjectsPatch | null {
  const patch = diffList(
    last,
    next,
    (was, is) => withoutThreads(was) === withoutThreads(is) && isEmpty(diffThreads(was, is)),
    (was, is): ProjectPatch => ({ ...is, threads: diffThreads(was, is) }),
  );
  return isEmpty(patch) ? null : patch;
}

function patchList<T extends { id: string }, P extends { id: string }>(list: readonly T[], { gone, put }: ListPatch<P>, make: (item: P) => T): T[] {
  const out = new Set([...gone, ...put.map(([, { id }]) => id)]);
  const next = list.filter(({ id }) => !out.has(id));
  for (const [at, item] of put) next.splice(at, 0, make(item));
  return next;
}

/** The next list, from the last one and diffProjects' patch. Projects it doesn't name stay the same objects. */
export function patchProjects(last: readonly ProjectSummary[], patch: ProjectsPatch): ProjectSummary[] {
  const threads = new Map(last.map((project) => [project.id, project.threads]));
  return patchList(last, patch, (project) => ({ ...project, threads: patchList(threads.get(project.id) ?? [], project.threads, (thread) => thread) }));
}
