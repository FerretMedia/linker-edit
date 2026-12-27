import { COLLECTION_FILE, RULES_FILE } from "../collections/store.ts";
import { PROJECT_FILE } from "../projects/store.ts";
import { FOLDER_TYPE, type DriveClient, type DriveFile } from "./client.ts";

/**
 * Brands and projects on Google Drive: Linker-Edit/<brand>/<sub-brand>/<series>/<project>, with the sub-brand and the
 * series there only when the project is in one. A brand's, sub-brand's or series' folder holds its collection.json
 * and SKILL.md; a project's folder holds its linker-edit.json. The iPad app scans the same tree, so this layout and
 * the scan below are a contract.
 */

/** The folder at the top of My Drive that holds everything Linker-Edit keeps there. */
export const ROOT_FOLDER = "Linker-Edit";
/** Brand, sub-brand, series, project: the deepest a project can be below Linker-Edit/. */
const MAX_DEPTH = 4;
/** Folders asked about per search: Drive's search has a length limit. */
const BATCH = 40;
/** Searches at once. */
const PARALLEL = 6;

/** A brand's, sub-brand's or series' folder, or one on its way to being one. */
export interface TreeFolder {
  id: string;
  name: string;
  /** For a brand's folder, a Linker-Edit/ folder. */
  parent: string;
  collection: DriveFile | null;
  skill: DriveFile | null;
}

interface TreeProject {
  id: string;
  name: string;
  parent: string;
  /** Its linker-edit.json. */
  file: DriveFile;
}

export interface DriveTree {
  /** Linker-Edit/ folders at the top of My Drive, lowest id first: one, unless two computers made one at once. */
  roots: string[];
  folders: Map<string, TreeFolder>;
  projects: Map<string, TreeProject>;
}

/** Up to limit of the calls at a time, answers in order. */
export async function inParallel<T>(calls: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const answers: T[] = new Array(calls.length);
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < calls.length; at = next++) answers[at] = await calls[at]!();
  };
  await Promise.all(Array.from({ length: Math.min(limit, calls.length) }, worker));
  return answers;
}

/** What's in the folders, many folders to a search. and narrows it, in Drive's search syntax. */
export async function listFolders(drive: DriveClient, folders: string[], and = ""): Promise<DriveFile[]> {
  const batches = Array.from({ length: Math.ceil(folders.length / BATCH) }, (_, at) => folders.slice(at * BATCH, (at + 1) * BATCH));
  const search = (parents: string[]) => () => drive.list(`(${parents.map((id) => `'${id}' in parents`).join(" or ")}) and trashed = false${and}`);
  return (await inParallel(batches.map(search), PARALLEL)).flat();
}

/**
 * The tree as Drive has it now. A project is a folder holding linker-edit.json, looked for as T3 Code looks for
 * repositories: a child, or a grandchild under a child that isn't one, from Linker-Edit/ and from each brand and
 * sub-brand. That reaches four levels down, and never goes into a project. Drive is asked one level at a time, for
 * many folders at once, so a tree of a thousand folders takes a handful of round trips.
 */
export async function scanDrive(drive: DriveClient): Promise<DriveTree> {
  const [roots, marks] = await Promise.all([
    drive.list(`name = '${ROOT_FOLDER}' and 'root' in parents and mimeType = '${FOLDER_TYPE}' and trashed = false`),
    drive.list(`name = '${PROJECT_FILE}' and trashed = false`),
  ]);
  const projectFile = new Map(marks.flatMap((file) => (file.parents[0] ? [[file.parents[0], file] as const] : [])));
  const tree: DriveTree = { roots: roots.map((root) => root.id).sort(), folders: new Map(), projects: new Map() };
  let frontier = tree.roots;
  for (let depth = 1; frontier.length > 0; depth += 1) {
    const children = await listFolders(drive, frontier, ` and (mimeType = '${FOLDER_TYPE}' or name = '${COLLECTION_FILE}' or name = '${RULES_FILE}')`);
    const next: string[] = [];
    for (const child of children) {
      const parent = child.parents[0]!;
      if (child.mimeType !== FOLDER_TYPE) {
        const folder = tree.folders.get(parent);
        if (folder && child.name === COLLECTION_FILE) folder.collection = child;
        if (folder && child.name === RULES_FILE) folder.skill = child;
        continue;
      }
      const file = projectFile.get(child.id);
      if (file) tree.projects.set(child.id, { id: child.id, name: child.name, parent, file });
      else if (depth < MAX_DEPTH) {
        tree.folders.set(child.id, { id: child.id, name: child.name, parent, collection: null, skill: null });
        next.push(child.id);
      }
    }
    frontier = next;
  }
  return tree;
}

/** The folders a project or folder is in, Linker-Edit/'s child first. */
export function placeOf(tree: DriveTree, parent: string): TreeFolder[] {
  const place: TreeFolder[] = [];
  for (let at = tree.folders.get(parent); at && place.length < MAX_DEPTH; at = tree.folders.get(at.parent)) place.unshift(at);
  return place;
}
