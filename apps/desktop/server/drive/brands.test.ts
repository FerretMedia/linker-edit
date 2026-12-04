import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeGoogle } from "../../e2e/fake-google.ts";
import type { ClientMessage, LinkerOrg } from "../../shared/protocol.ts";
import { createCollections } from "../collections/collections.ts";
import { fileCollectionStore, type CollectionStore } from "../collections/store.ts";
import { memoryCollectionStore } from "../collections/testing.ts";
import { fileProjectStore, type DriveLink, type SavedProject } from "../projects/store.ts";
import { createDriveBrands } from "./brands.ts";
import { createDriveClient, type DriveClient } from "./client.ts";
import { placeOf, scanDrive } from "./tree.ts";

const ORGS: LinkerOrg[] = [
  { id: "org_ferret", name: "Ferret Media", imageUrl: null },
  { id: "org_north", name: "Studio North", imageUrl: null },
];

let google: ReturnType<typeof fakeGoogle>;
let drive: DriveClient;

beforeEach(async () => {
  google = fakeGoogle();
  await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
  drive = createDriveClient({ token: async () => "fake-access-test", url: `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`, sleep: async () => {} });
});
afterEach(() => void google.server.close());

const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `linker-edit-drive-${name}-`));

/** A computer signed in to the same Linker orgs and Google account, with its own brands and none of its projects. */
function computer(store: CollectionStore = memoryCollectionStore()) {
  const projects = new Map<string, SavedProject>();
  const collections = createCollections({
    store,
    projectsDir: "/projects",
    skills: [],
    projects: () => [...projects.values()],
    orgs: () => ORGS,
    setCollection: (id, collection) => void projects.set(id, { ...projects.get(id)!, collection }),
    removeProject: (id) => void projects.delete(id),
    changed: () => {},
  });
  collections.syncBrands();
  const brands = createDriveBrands({
    drive,
    accountId: () => "account-1",
    host: { collections: () => collections.all(), pulled: (collection) => collections.fromDrive(collection) },
    every: 1e9,
    log: () => {},
  });
  const send = (message: ClientMessage) => expect(collections.handle(message)).toBeNull();
  const idOf = (name: string) => collections.all().find((collection) => collection.name === name)!.id;
  const rulesOf = (name: string) => collections.get(idOf(name))!.rules;
  const locationOf = (name: string) => collections.summaries().find((collection) => collection.name === name)!.location;
  return { collections, brands, send, idOf, rulesOf, locationOf };
}

/** Where the project folders on Drive are, by name: "Ferret Media/Shorts/Weekly". */
async function placesOnDrive(): Promise<Record<string, string>> {
  const tree = await scanDrive(drive);
  return Object.fromEntries([...tree.projects.values()].map((project) => [project.name, placeOf(tree, project.parent).map((folder) => folder.name).join("/")]));
}

/** A project folder on the first computer, in a series of Shorts with rules on every level, moved to Drive. */
async function weekOnDrive() {
  const one = computer();
  one.send({ type: "update_collection", id: "org_ferret", rules: "Cut tight.\n" });
  one.send({ type: "create_collection", kind: "subbrand", name: "Shorts", parentId: "org_ferret" });
  one.send({ type: "create_collection", kind: "series", name: "Weekly", parentId: one.idOf("Shorts") });
  one.send({ type: "update_collection", id: one.idOf("Weekly"), rules: "Hook in the first 2 seconds.\n" });
  const dir = temp("one");
  const weekly = { id: one.idOf("Weekly"), name: "Weekly" };
  const link = await one.brands.moveToDrive({ dir, name: "Week 1", in: weekly.id }, (saved) =>
    fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Week 1", resolve: null, collection: weekly, drive: saved })),
  );
  return { one, dir, link, weekly };
}

describe("brands and projects on Google Drive", () => {
  it("puts a project in its brand's, sub-brand's and series' folders, each with its rules, and its linker-edit.json at once", async () => {
    const { one, dir, link, weekly } = await weekOnDrive();
    expect(link.accountId).toBe("account-1");
    expect(await placesOnDrive()).toEqual({ "Week 1": "Ferret Media/Shorts/Weekly" });

    const tree = await scanDrive(drive);
    const series = tree.folders.get(tree.projects.get(link.folderId)!.parent)!;
    expect(JSON.parse((await drive.read(series.collection!.id)).toString())).toMatchObject({ id: weekly.id, kind: "series", name: "Weekly" });
    expect((await drive.read(series.skill!.id)).toString()).toMatch(/Hook in the first 2 seconds\./);
    expect(await drive.read(tree.projects.get(link.folderId)!.file.id)).toEqual(fs.readFileSync(path.join(dir, "linker-edit.json")));

    await one.brands.refresh();
    expect(one.brands.status()).toEqual({ listing: false, problem: null, projects: [{ folderId: link.folderId, name: "Week 1", place: ["Ferret Media", "Shorts", "Weekly"] }] });
  });

  it("moves a project's folder on Drive when it moves to another brand, or is renamed", async () => {
    const { one, link } = await weekOnDrive();
    await one.brands.place(link, { name: "Week one", in: "org_north" });
    expect(await placesOnDrive()).toEqual({ "Week one": "Studio North" });
    // The same folder, so other computers' copies keep syncing with it.
    expect((await scanDrive(drive)).projects.has(link.folderId)).toBe(true);

    await one.brands.place(link, { name: "Week one", in: null });
    expect(await placesOnDrive()).toEqual({ "Week one": "" });
  });

  it("mirrors a project on another computer into the same brand, sub-brand and series, with their rules", async () => {
    const { link, weekly } = await weekOnDrive();
    const two = computer();
    const parent = temp("two");
    const dir = await two.brands.mirror(link.folderId, parent);
    expect(dir).toBe(path.join(parent, "Week 1"));

    const store = fileProjectStore({ root: temp("two-projects"), legacyDir: temp("two-legacy") });
    const { project } = store.adopt(dir, { mirrored: true });
    expect(project).toMatchObject({ collection: weekly, drive: link as DriveLink, mirrored: true });
    expect(two.collections.chain(project).map((collection) => collection.name)).toEqual(["Ferret Media", "Shorts", "Weekly"]);
    const rules = two.collections.rulesFor(project);
    expect(rules).toContain("Cut tight.");
    expect(rules).toContain("Hook in the first 2 seconds.");
  });

  it("takes the newer copy of a brand's rules on every computer, keeping the folder each picked for it, and deletes one deleted here from Drive", async () => {
    const { one, link } = await weekOnDrive();
    const two = computer(fileCollectionStore({ root: temp("two-collections") }));
    await two.brands.refresh();
    const picked = temp("two-weekly");
    two.send({ type: "set_collection_location", id: two.idOf("Weekly"), dir: picked });
    two.send({ type: "update_collection", id: two.idOf("Weekly"), rules: "Hook in the first second.\n" });
    await two.brands.refresh();
    await one.brands.refresh();
    expect(one.rulesOf("Weekly")).toBe("Hook in the first second.\n");
    expect(two.rulesOf("Weekly")).toBe("Hook in the first second.\n");
    // A folder is one computer's: Drive never has it, and a newer copy from there keeps it.
    expect(one.locationOf("Weekly")).toEqual({ dir: path.join("/projects", "Ferret Media", "Shorts", "Weekly"), picked: false });
    one.send({ type: "update_collection", id: one.idOf("Weekly"), rules: "Hook at once.\n" });
    await one.brands.refresh();
    await two.brands.refresh();
    expect(two.rulesOf("Weekly")).toBe("Hook at once.\n");
    expect(two.locationOf("Weekly")).toEqual({ dir: picked, picked: true });

    // A series that only ever held a project on Drive, empty now.
    one.send({ type: "create_collection", kind: "series", name: "Old", parentId: "org_ferret" });
    await one.brands.place(link, { name: "Week 1", in: one.idOf("Old") });
    await one.brands.place(link, { name: "Week 1", in: one.idOf("Weekly") });
    await two.brands.refresh();
    expect(two.idOf("Old")).toBe(one.idOf("Old"));

    one.send({ type: "delete_collection", id: one.idOf("Old") });
    await one.brands.refresh();
    expect([...(await scanDrive(drive)).folders.values()].map((folder) => folder.name)).not.toContain("Old");
    // Gone from Drive, it stays on the other computer: a delete there never takes rules from here.
    await two.brands.refresh();
    expect(two.collections.get(two.idOf("Old"))).toBeDefined();
  });
});
