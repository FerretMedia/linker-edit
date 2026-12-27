import { expect, it } from "vitest";
import { diffProjects, patchProjects } from "./project-list.ts";
import type { ProjectSummary, ThreadSummary } from "./protocol.ts";

/** Repeatable: a failure names its seed. */
function dice(seed: number) {
  let state = seed;
  return (sides: number) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5;
    return ((state ^ (state >>> 13)) >>> 0) % sides;
  };
}

it("adds up to the whole list, whatever changed since the last one", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const roll = dice(seed);
    let made = 0;
    const thread = () => ({ id: `t${made++}`, title: "Cut", updatedAt: "1", pinnedAt: null, busy: false }) as ThreadSummary;
    const project = () => ({ id: `p${made++}`, name: "Promo", open: false, link: null, threads: Array.from({ length: roll(4) }, thread) }) as unknown as ProjectSummary;
    /** Adds, removes, changes or moves one of a list's items. */
    const change = <T>(list: T[], make: () => T, edit: (item: T) => T): T[] => {
      const next = [...list];
      const at = roll(next.length + 1);
      const what = roll(6);
      if (what === 0 || !next[at]) next.splice(at, 0, make());
      else if (what === 1) next.splice(at, 1);
      else if (what === 2) next.splice(roll(next.length), 0, ...next.splice(at, 1));
      else next[at] = edit(next[at]);
      return next;
    };
    const editThread = (item: ThreadSummary) => ({ ...item, title: `Cut ${made++}`, busy: !item.busy });
    const editProject = (item: ProjectSummary): ProjectSummary => {
      const what = roll(5);
      if (what === 0) return { ...item, name: `Promo ${made++}`, link: { kind: "local", name: "Promo", projectId: null } };
      if (what === 1) return { ...item, sync: { state: "syncing", done: made++, total: 100 } };
      if (what === 2) return { ...item, sync: undefined };
      return { ...item, threads: change(item.threads, thread, editThread) };
    };

    let server = Array.from({ length: roll(4) }, project);
    let page: ProjectSummary[] = JSON.parse(JSON.stringify(server));
    for (let step = 0; step < 20; step += 1) {
      const last = server;
      // More than one change can go out together.
      for (let changes = roll(4); changes >= 0; changes -= 1) server = change(server, project, editProject);
      const patch = diffProjects(last, server);
      if (patch) page = patchProjects(page, JSON.parse(JSON.stringify(patch)));
      expect(page, `seed ${seed}, step ${step}`).toEqual(JSON.parse(JSON.stringify(server)));
      expect(diffProjects(server, structuredClone(server))).toBeNull();
    }
  }
});
