import * as fs from "node:fs";
import * as path from "node:path";
import { folderName } from "../../shared/folder-name.ts";
import type { DriveProject, DriveProjects } from "../../shared/protocol.ts";
import { COLLECTION_FILE, collectionTexts, parseCollection, RULES_FILE, type SavedCollection } from "../collections/store.ts";
import { PROJECT_FILE, type DriveLink } from "../projects/store.ts";
import type { DriveClient } from "./client.ts";
import { inParallel, placeOf, ROOT_FOLDER, scanDrive, type DriveTree, type TreeFolder } from "./tree.ts";

/**
 * Brands and projects on Google Drive, in the tree tree.ts describes. Each look at Drive brings the brands, sub-brands
 * and series there together with this computer's: the newer copy wins. One deleted here goes from Drive too, unless
 * something on Drive is still in it. One gone from Drive stays here, and goes up again when a project there needs it.
 */

/** How often Drive is looked at again, for what other computers put there. */
const EVERY = 5 * 60_000;
/** After a change here, so a run of changes goes up together. */
const SOON = 3_000;

export interface DriveBrandsHost {
  /** Every brand, sub-brand and series on this computer, parents first. */
  collections(): SavedCollection[];
  /** One that is newer on Drive, or new here. */
  pulled(collection: SavedCollection): void;
}

export interface DriveBrandsOptions {
  drive: DriveClient;
  /** Drive's id for the Google account signed in here; null when signed out. */
  accountId: () => string | null;
  host: DriveBrandsHost;
  every?: number;
  log?: (line: string) => void;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const newer = (a: SavedCollection, b: SavedCollection) => (a.updatedAt ?? "") > (b.updatedAt ?? "");

export type DriveBrands = ReturnType<typeof createDriveBrands>;

export function createDriveBrands(options: DriveBrandsOptions) {
  const { drive, host } = options;
  const every = options.every ?? EVERY;
  const log = options.log ?? ((line: string) => console.log(`Google Drive: ${line}`));
  const listeners = new Set<() => void>();
  let account: string | null = null;
  let tree: DriveTree | null = null;
  let found: Omit<DriveProject, "projectId">[] = [];
  let listing = false;
  let problem: string | null = null;
  /** Brands, sub-brands and series seen on Drive by this run, by id: their folder. One gone here since was deleted here. */
  const known = new Map<string, string>();
  /** Drive's collection.json and SKILL.md as read, by both files' ids and md5s. */
  const parsed = new Map<string, SavedCollection | null>();
  // One change to Drive at a time: two at once could each make the same folder.
  let queue: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | null = null;
  let queued = false;

  function changed() {
    for (const listener of listeners) listener();
  }

  function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }

  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void refresh(), ms);
    timer.unref();
  }

  /** Looks at Drive and brings its brands, sub-brands and series together with this computer's. */
  async function look() {
    const now = options.accountId();
    if (now !== account) {
      // Another account's Drive is another tree.
      account = now;
      tree = null;
      found = [];
      known.clear();
      parsed.clear();
    }
    if (!now) return;
    listing = true;
    changed();
    try {
      const started = Date.now();
      tree = await scanDrive(drive);
      await reconcile(tree);
      found = [...tree.projects.values()].map((project) => ({
        folderId: project.id,
        name: project.name,
        place: placeOf(tree!, project.parent).map((folder) => folder.name),
      }));
      if (problem) log("reached again");
      problem = null;
      log(`${tree.projects.size} projects and ${tree.folders.size} folders in ${Date.now() - started} ms`);
    } catch (error) {
      // fetch gives up with a TypeError when Drive can't be reached.
      const message = error instanceof TypeError ? "Can't reach Google Drive. Trying again shortly." : errorText(error);
      if (message !== problem) log(errorText(error));
      problem = message;
    } finally {
      listing = false;
      changed();
    }
  }

  function refresh(): Promise<void> {
    if (queued) return queue.then(() => {});
    queued = true;
    return exclusive(async () => {
      queued = false;
      await look();
      schedule(every);
    });
  }

  /** The brands, sub-brands and series on Drive, by id; of two folders with the same one, the lower id's. */
  async function collectionsOn(at: DriveTree): Promise<Map<string, { folder: TreeFolder; collection: SavedCollection }>> {
    const folders = [...at.folders.values()].filter((folder) => folder.collection);
    const read = await inParallel(
      folders.map((folder) => async () => {
        const key = `${folder.collection!.id}:${folder.collection!.md5}:${folder.skill?.id}:${folder.skill?.md5}`;
        if (!parsed.has(key)) {
          const [json, skill] = await Promise.all([drive.read(folder.collection!.id), folder.skill ? drive.read(folder.skill.id) : Buffer.alloc(0)]);
          parsed.set(key, parseCollection(json.toString("utf8"), skill.toString("utf8")));
        }
        return parsed.get(key) ?? null;
      }),
      6,
    );
    // The scan lists a level at a time, so parents come before what is in them.
    const byId = new Map<string, { folder: TreeFolder; collection: SavedCollection }>();
    folders.forEach((folder, at) => {
      const collection = read[at];
      const had = collection && byId.get(collection.id);
      if (collection && (!had || folder.id < had.folder.id)) byId.set(collection.id, { folder, collection });
    });
    return byId;
  }

  async function reconcile(at: DriveTree) {
    const remote = await collectionsOn(at);
    const here = new Map(host.collections().map((collection) => [collection.id, collection]));
    for (const [id, { folder, collection }] of remote) {
      const mine = here.get(id);
      if (!mine && known.delete(id)) {
        // Deleted here. Something on Drive still in it, such as another computer's project, keeps it there.
        const holds = [...at.folders.values(), ...at.projects.values()].some((child) => child.parent === folder.id);
        if (!holds) await drive.trash(folder.id);
        continue;
      }
      if (!mine || newer(collection, mine)) host.pulled(collection);
      else if (newer(mine, collection)) await push(mine, folder);
      known.set(id, folder.id);
    }
    for (const id of [...known.keys()]) if (!remote.has(id)) known.delete(id);
  }

  /** The Linker-Edit/ folder new things go in: the lowest id's when two computers each made one. */
  async function root(): Promise<string> {
    if (tree?.roots[0]) return tree.roots[0];
    const made = await drive.createFolder(ROOT_FOLDER, "root");
    tree = { roots: [made.id], folders: tree?.folders ?? new Map(), projects: tree?.projects ?? new Map() };
    return made.id;
  }

  const collection = (id: string) => host.collections().find((candidate) => candidate.id === id);

  /** The folder something in this collection goes in: its own, made when Drive has none. */
  async function folderOf(of: SavedCollection | undefined): Promise<string> {
    if (!of) return root();
    const had = known.get(of.id);
    if (had) return had;
    const made = await drive.createFolder(folderName(of.name), await folderOf(of.parentId ? collection(of.parentId) : undefined));
    await writeTexts({ id: made.id, collection: null, skill: null }, of);
    known.set(of.id, made.id);
    return made.id;
  }

  async function writeTexts(folder: Pick<TreeFolder, "id" | "collection" | "skill">, of: SavedCollection) {
    const { json, skill } = collectionTexts(of);
    await drive.write(folder.collection ? { fileId: folder.collection.id } : { name: COLLECTION_FILE, parent: folder.id }, Buffer.from(json));
    await drive.write(folder.skill ? { fileId: folder.skill.id } : { name: RULES_FILE, parent: folder.id }, Buffer.from(skill));
  }

  /** This computer's copy is the newer: up it goes, and its folder follows a rename or a move. */
  async function push(mine: SavedCollection, folder: TreeFolder) {
    await writeTexts(folder, mine);
    const parent = await folderOf(mine.parentId ? collection(mine.parentId) : undefined);
    const name = folderName(mine.name);
    if (folder.parent !== parent || folder.name !== name) await drive.move(folder.id, name, folder.parent, parent);
  }

  function signedIn(): string {
    const now = options.accountId();
    if (!now) throw new Error("Sign in to Google Drive in Settings first.");
    return now;
  }

  return {
    /** The projects on Drive, without which of them this computer has; undefined while signed out. */
    status(): (Omit<DriveProjects, "projects"> & { projects: typeof found }) | undefined {
      return options.accountId() ? { listing, problem, projects: found } : undefined;
    },

    onChange(listener: () => void) {
      listeners.add(listener);
    },

    /** Looks at Drive again now. */
    refresh,

    /** A brand, sub-brand or series changed here: up it goes shortly. */
    changedHere() {
      if (options.accountId()) schedule(SOON);
    },

    /**
     * Makes a project's folder on Drive, in its brand's, sub-brand's or series' (in: null for none), and saves the link
     * in it with save, which writes its linker-edit.json. That file goes up at once, so the project shows on Drive
     * before its media has.
     */
    moveToDrive(project: { dir: string; name: string; in: string | null }, save: (link: DriveLink) => void): Promise<DriveLink> {
      return exclusive(async () => {
        const accountId = signedIn();
        await look();
        if (problem) throw new Error(problem);
        const parent = await folderOf(project.in ? collection(project.in) : undefined);
        const folder = await drive.createFolder(folderName(project.name), parent);
        const link = { folderId: folder.id, accountId };
        save(link);
        await drive.write({ name: PROJECT_FILE, parent: folder.id }, fs.readFileSync(path.join(project.dir, PROJECT_FILE)));
        return link;
      });
    },

    /** Puts a project's folder on Drive where it belongs now: in its brand's, sub-brand's or series' (in), named after it. */
    place(link: DriveLink, project: { name: string; in: string | null }): Promise<void> {
      return exclusive(async () => {
        if (signedIn() !== link.accountId) return;
        await look();
        if (problem) throw new Error(problem);
        const parent = await folderOf(project.in ? collection(project.in) : undefined);
        const now = await drive.get(link.folderId);
        const name = folderName(project.name);
        const from = now.parents[0] ?? parent;
        if (from !== parent || now.name !== name) await drive.move(link.folderId, name, from, parent);
      });
    },

    /**
     * A folder for a copy of a project on Drive, inside parent, with its linker-edit.json as Drive has it: ready to add
     * and sync. Its brand, sub-brand and series are here by then.
     */
    mirror(folderId: string, parent: string): Promise<string> {
      return exclusive(async () => {
        signedIn();
        await look();
        if (problem) throw new Error(problem);
        const project = tree?.projects.get(folderId);
        if (!project) throw new Error("That project isn't on Google Drive any more.");
        const base = path.join(parent, folderName(project.name));
        let dir = base;
        for (let n = 2; fs.existsSync(dir); n += 1) dir = `${base} ${n}`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, PROJECT_FILE), await drive.read(project.file.id));
        return dir;
      });
    },
  };
}
