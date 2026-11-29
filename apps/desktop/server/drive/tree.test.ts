import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fakeGoogle } from "../../e2e/fake-google.ts";
import { createDriveClient } from "./client.ts";
import { placeOf, ROOT_FOLDER, scanDrive } from "./tree.ts";

let google: ReturnType<typeof fakeGoogle>;
afterEach(() => void google.server.close());

async function start(options: { latency?: number } = {}) {
  google = fakeGoogle(options);
  await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
  const drive = createDriveClient({ token: async () => "fake-access-test", url: `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`, sleep: async () => {} });
  const folder = (name: string, parent: string) => google.drive.add({ name, parent }).id;
  const file = (name: string, parent: string) => google.drive.add({ name, parent, content: Buffer.from("{}") }).id;
  const collection = (name: string, parent: string) => {
    const id = folder(name, parent);
    file("collection.json", id);
    file("SKILL.md", id);
    return id;
  };
  const project = (name: string, parent: string) => {
    const id = folder(name, parent);
    file("linker-edit.json", id);
    return id;
  };
  return { drive, folder, file, collection, project, root: folder(ROOT_FOLDER, "root") };
}

describe("scanDrive", () => {
  it("finds the projects in all four shapes and outside any brand, and only those", async () => {
    const { drive, folder, file, collection, project, root } = await start();
    const ferret = collection("Ferret Media", root);
    const reel = project("Reel", ferret);
    project("Episode 1", collection("Podcast", ferret));
    const shorts = collection("Shorts", ferret);
    project("Short 1", shorts);
    const weekly = collection("Weekly", shorts);
    project("Week 1", weekly);
    project("Loose", root);

    // Never into a project, never deeper than a series' projects, and only under Linker-Edit/.
    project("Old copy", folder("media", reel));
    project("Too deep", folder("Extra", weekly));
    project("Launch reel", "root");
    // A folder whose linker-edit.json went to the bin is no project; a project in the bin is none either.
    const binned = folder("Binned", ferret);
    google.drive.files.get(file("linker-edit.json", binned))!.trashed = true;
    google.drive.files.get(project("Gone", ferret))!.trashed = true;

    const tree = await scanDrive(drive);
    expect(tree.roots).toEqual([root]);
    const found = [...tree.projects.values()].map((entry) => [entry.name, placeOf(tree, entry.parent).map((place) => place.name).join("/")]);
    expect(found.sort()).toEqual([
      ["Episode 1", "Ferret Media/Podcast"],
      ["Loose", ""],
      ["Reel", "Ferret Media"],
      ["Short 1", "Ferret Media/Shorts"],
      ["Week 1", "Ferret Media/Shorts/Weekly"],
    ]);
    // Each brand's, sub-brand's and series' folder comes with its collection.json and SKILL.md.
    for (const id of [ferret, shorts, weekly]) {
      expect(tree.folders.get(id)).toMatchObject({ collection: { name: "collection.json" }, skill: { name: "SKILL.md" } });
    }
    expect(tree.folders.get(binned)).toMatchObject({ collection: null, skill: null });
  });

  it("has no roots and no projects before Linker-Edit put anything on Drive", async () => {
    const { drive } = await start();
    google.drive.files.clear();
    expect(await scanDrive(drive)).toEqual({ roots: [], folders: new Map(), projects: new Map() });
  });

  // Perf, from the plan: a tree of 1,000 folders lists in under 5 seconds. The fake Drive holds each answer back
  // 200 ms, about a real Drive round trip, so the time is round trips, which is what a real tree costs.
  it("lists a tree of over a thousand folders in a handful of round trips", async () => {
    const { drive, collection, project, root } = await start({ latency: 200 });
    let folders = 1;
    const add = (made: string) => ((folders += 1), made);
    for (let b = 0; b < 4; b += 1) {
      const brand = add(collection(`Brand ${b}`, root));
      for (let p = 0; p < 5; p += 1) add(project(`Brand ${b} project ${p}`, brand));
      for (let s = 0; s < 2; s += 1) {
        const series = add(collection(`Brand ${b} series ${s}`, brand));
        for (let p = 0; p < 18; p += 1) add(project(`Brand ${b} series ${s} project ${p}`, series));
      }
      for (let u = 0; u < 2; u += 1) {
        const sub = add(collection(`Brand ${b} sub ${u}`, brand));
        for (let p = 0; p < 10; p += 1) add(project(`Brand ${b} sub ${u} project ${p}`, sub));
        for (let s = 0; s < 5; s += 1) {
          const series = add(collection(`Brand ${b} sub ${u} series ${s}`, sub));
          for (let p = 0; p < 18; p += 1) add(project(`Brand ${b} sub ${u} series ${s} project ${p}`, series));
        }
      }
    }
    google.calls.length = 0;
    const started = performance.now();
    const tree = await scanDrive(drive);
    const ms = performance.now() - started;
    const searches = google.calls.filter((call) => call === "GET /drive/v3/files").length;
    console.log(`Listed ${folders} folders, ${tree.projects.size} of them projects, in ${Math.round(ms)} ms with ${searches} searches`);
    expect(folders).toBeGreaterThan(1000);
    expect(tree.projects.size).toBe(4 * (5 + 2 * 18 + 2 * (10 + 5 * 18)));
    // What bounds the time: the roots and every linker-edit.json at once, then one search per level.
    expect(searches).toBe(6);
    expect(ms).toBeLessThan(5000);
  });
});
