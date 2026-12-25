import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { folderName } from "../../shared/folder-name.ts";
import { parseProjectIcon } from "../../shared/project-icon.ts";
import { parseProjectKind } from "../../shared/project-kind.ts";
import type { ChatItem, ContextUsage, FigmaLink, LocalLink, ModelChoice, ProjectIcon, ProjectKind, Provider, QueuedMessage, ResolveLink, ThreadSidebarState } from "../../shared/protocol.ts";

/** A thread as kept on disk, so a restart continues it. The sidebar fields are null in files from before them. */
export interface SavedThread extends Omit<ThreadSidebarState, "createdAt">, ModelChoice {
  id: string;
  title: string;
  provider: Provider;
  /** The provider's conversation id; null before the first turn. */
  resumeId: string | null;
  items: ChatItem[];
  context: ContextUsage | null;
  /** Missing in threads saved before there was one. */
  queue?: QueuedMessage[];
  /** ISO 8601. */
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** A thread as the store finds it: items is null while its chat is only in its file. */
export interface StoredThread extends Omit<SavedThread, "items"> {
  items: ChatItem[] | null;
}

export interface SavedProject {
  /** This machine's id for the project; it isn't in the project's own files. */
  id: string;
  dir: string;
  /** Null shows the linked Resolve project's name. */
  name: string | null;
  kind: ProjectKind;
  link: ResolveLink | null;
  local: LocalLink;
  /** In linker-edit.json, so a teammate sees the same icon. */
  icon: ProjectIcon | null;
  /** This machine's own sidebar choices, in projects.json. */
  pinned: boolean;
  archived: boolean;
  /** The workspace or series it is in. Missing in files from before workspaces. */
  collection?: ProjectCollection | null;
  /** Whether its agent makes the first cut without asking; missing follows its series or workspace. */
  autonomous?: boolean;
  /** Its folder on Google Drive; missing for a project that isn't on Drive. */
  drive?: DriveLink;
  /** This computer keeps a copy of the project on Drive and syncs it both ways. */
  mirrored?: boolean;
  /** A graphic project that changes a template in the library, the template's file: its one graphic. */
  template?: string;
  /** A graphic design project's Figma file; missing until it has one. */
  figma?: FigmaLink;
}

/** In linker-edit.json, so every computer syncs the same Drive folder. */
export interface DriveLink {
  folderId: string;
  /** Drive's id for the Google account, so a computer signed in to another account leaves it alone. */
  accountId: string;
}

/** The sidebar fields of a thread that has none yet. */
export const NEW_THREAD_SIDEBAR: Omit<ThreadSidebarState, "createdAt"> = {
  pinnedAt: null,
  settledAt: null,
  unsettledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastReadAt: null,
  lastSentAt: null,
  turnEndedAt: null,
};

/** A saved thread with every sidebar field set, whatever version of Linker-Edit wrote it. */
function withSidebarFields(thread: StoredThread): StoredThread {
  const loaded = { ...thread };
  for (const key of Object.keys(NEW_THREAD_SIDEBAR) as (keyof typeof NEW_THREAD_SIDEBAR)[]) {
    const value = loaded[key];
    loaded[key] = typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
  }
  // Missing is the agent's default, as in threads saved before they had a model.
  for (const key of ["model", "effort"] as const) if (typeof loaded[key] !== "string" || !loaded[key].trim()) delete loaded[key];
  return loaded;
}

/** In linker-edit.json, so a teammate who gets the project sees which workspace or series it belongs to. */
export interface ProjectCollection {
  id: string;
  /** As it was when the project was put in it, for computers that don't have it. */
  name: string;
}

export interface ProjectStore {
  /** This computer's projects folder, where new projects go unless they're given another. */
  root: string;
  /** Every project with its threads, in the order they were added. */
  load(): { project: SavedProject; threads: StoredThread[] }[];
  /** A new folder for a new project, in parent, or else in the store's root. */
  create(project: Omit<SavedProject, "id" | "dir" | "icon" | "pinned" | "archived"> & Partial<Pick<SavedProject, "icon">>, parent?: string): SavedProject;
  /**
   * Registers a folder that already has a linker-edit.json, with the threads it has. mirrored says this computer keeps
   * it in sync with its folder on Google Drive; linker-edit.json stays as it is.
   */
  adopt(dir: string, options?: { mirrored?: boolean }): { project: SavedProject; threads: StoredThread[] };
  saveProject(project: SavedProject): void;
  /** The project as its files say now, after another computer's linker-edit.json came down from Drive. */
  reload(project: SavedProject): SavedProject;
  /** Only forgets the project; its folder stays. */
  removeProject(id: string): void;
  /** Null items keep the chat its file has. False when it couldn't be saved. */
  saveThread(project: SavedProject, thread: StoredThread): boolean;
  /** A thread's chat, from its file. Throws when that can't be read. */
  readItems(project: SavedProject, threadId: string): ChatItem[];
  deleteThread(project: SavedProject, threadId: string): void;
}

/** The committed file that says which Resolve project a folder belongs to. */
export const PROJECT_FILE = "linker-edit.json";

/** The kind of project a folder holds, by its linker-edit.json, before it's adopted; a video when that can't be read. */
export function projectKindIn(dir: string): ProjectKind {
  try {
    return parseProjectKind(readJson<{ kind?: unknown; setup?: unknown }>(path.join(dir, PROJECT_FILE)) ?? {});
  } catch {
    return "video";
  }
}

export const STATE_DIR = ".linker-edit";

// Bump when a file changes shape; a file with another version is ignored rather than misread.
const VERSION = 1;

/**
 * linker-edit.json's version per kind. A graphic project's is 2, which a Linker-Edit from before graphics ignores, so it
 * never takes the folder for a Resolve project's.
 */
const PROJECT_FILE_VERSION: Record<ProjectKind, number> = { video: VERSION, setup: VERSION, graphic: 2, design: 2, chat: 2 };

interface ProjectFile {
  version: number;
  name: string | null;
  /** Missing in files from before project kinds, which have only setup. */
  kind?: ProjectKind;
  resolve: ResolveLink | null;
  /** Missing in files from before project icons. */
  icon?: ProjectIcon | null;
  collection?: ProjectCollection;
  /** Written beside kind "setup" too, for an older Linker-Edit that reads only this. */
  setup?: boolean;
  autonomous?: boolean;
  drive?: DriveLink;
  /** A graphic project that changes a template in place. */
  template?: string;
  /** In linker-edit.json, so a teammate's copy works on the same Figma file. */
  figma?: FigmaLink;
}

/**
 * This computer's side of a project: its link's local half, and the plan's Mirror for a project on Drive. Resolve
 * gives each computer's copy of a project on Drive its own id, so that id is kept here, not in linker-edit.json.
 */
type LocalJson = LocalLink & { mirror?: { state: "mirrored" }; projectId?: string };

interface RegistryEntry {
  id: string;
  dir: string;
  /** Missing in files from before the T3 Code sidebar. */
  pinned?: boolean;
  archived?: boolean;
}

interface Registry {
  version: number;
  projects: RegistryEntry[];
}

/** The one chat Linker-Edit kept before it had threads, in <workspace>/.linker-edit/chat.json. */
interface LegacyChat {
  provider: Provider;
  resumeId: string | null;
  items: ChatItem[];
  context: ContextUsage | null;
}

export function threadTitle(items: ChatItem[]): string {
  const first = items.find((item) => item.kind === "user");
  const line = first?.text.trim().split("\n")[0]?.trim() ?? "";
  return line ? (line.length > 80 ? `${line.slice(0, 79)}…` : line) : "New thread";
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

interface ThreadFile {
  version?: unknown;
  thread?: StoredThread;
}

const ENDS_BYTES = 4096;
const CHAT_START = '\n    "items": ';
const CHAT_END = "\n    ]";

/**
 * A thread file without its chat (null items), from the file's first and last few KB. writeJson puts each of a thread's
 * fields on a line indented by four, a string can't hold a line break, and every version writes context right after the
 * chat, so these marks are the chat's own ends. Null for a file laid out in any other way, or with an empty chat.
 */
function readThreadEnds(file: string): ThreadFile | null {
  const fd = fs.openSync(file, "r");
  try {
    const { size } = fs.fstatSync(fd);
    const read = (from: number) => {
      const buffer = Buffer.alloc(Math.min(ENDS_BYTES, size));
      return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, from));
    };
    const tailAt = Math.max(0, size - ENDS_BYTES);
    const head = read(0);
    const tail = read(tailAt);
    const start = head.indexOf(`${CHAT_START}[\n`);
    const end = tail.lastIndexOf(`${CHAT_END},\n    "context": `);
    if (start === -1 || end === -1 || tailAt + end <= start) return null;
    return JSON.parse(`${head.toString("utf8", 0, start)}${CHAT_START}null${tail.toString("utf8", end + CHAT_END.length)}`) as ThreadFile;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

// Written whole and renamed, so a crash mid-write can't leave half a file.
function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
}

/**
 * Projects registered in <root>/projects.json, each in its own folder. On the first run the old
 * single workspace becomes the first project, in place, and its chat its first thread.
 */
export function fileProjectStore(options: { root: string; legacyDir: string; onError?: (error: unknown) => void }): ProjectStore {
  const { root } = options;
  const onError = options.onError ?? console.error;
  const registryFile = path.join(root, "projects.json");
  const stateDir = (dir: string) => path.join(dir, STATE_DIR);
  const threadsDir = (dir: string) => path.join(stateDir(dir), "threads");
  const threadFile = (dir: string, id: string) => path.join(threadsDir(dir), `${id}.json`);

  let registry: Registry = readRegistry();

  function readRegistry(): Registry {
    let problem: string | null = null;
    try {
      const saved = readJson<Registry>(registryFile);
      if (saved?.version === VERSION && Array.isArray(saved.projects)) return saved;
      if (saved) problem = "is from another Linker-Edit version";
    } catch (error) {
      problem = `can't be read (${error instanceof Error ? error.message : String(error)})`;
    }
    if (problem) {
      // Kept, not overwritten: the list is rebuilt from the project folders, and the old file stays to look at.
      const kept = `${registryFile}.bad-${Date.now()}`;
      try {
        fs.renameSync(registryFile, kept);
      } catch (error) {
        onError(error);
      }
      onError(new Error(`${registryFile} ${problem}. It was kept as ${kept}, and the project list was rebuilt from the folders in ${root}.`));
    }
    // A new install starts with no projects: each one gets a folder of its own when it's added.
    const legacy = fs.existsSync(options.legacyDir) ? [options.legacyDir] : [];
    const rebuilt: Registry = {
      version: VERSION,
      projects: [...legacy, ...(problem ? projectFolders() : [])]
        .filter((dir, index, dirs) => dirs.findIndex((other) => path.resolve(other) === path.resolve(dir)) === index)
        .map((dir) => ({ id: randomUUID(), dir })),
    };
    writeJson(registryFile, rebuilt);
    return rebuilt;
  }

  /** The project folders under the root, found by their linker-edit.json. */
  function projectFolders(): string[] {
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, PROJECT_FILE)))
        .map((entry) => path.join(root, entry.name));
    } catch {
      return [];
    }
  }

  function saveRegistry() {
    try {
      writeJson(registryFile, registry);
    } catch (error) {
      onError(error);
    }
  }

  function prepare(dir: string) {
    fs.mkdirSync(stateDir(dir), { recursive: true });
    fs.writeFileSync(path.join(stateDir(dir), ".gitignore"), "*\n");
  }

  function readProject({ id, dir, pinned, archived }: RegistryEntry): SavedProject {
    let file: ProjectFile | null = null;
    let saved: LocalJson = {};
    try {
      file = readJson<ProjectFile>(path.join(dir, PROJECT_FILE));
      if (file && file.version !== PROJECT_FILE_VERSION[parseProjectKind(file)]) file = null;
      saved = readJson<LocalJson>(path.join(stateDir(dir), "local.json")) ?? {};
    } catch (error) {
      onError(error);
    }
    const { mirror, projectId, ...local } = saved;
    // Files from before workspaces have none.
    const collection = file?.collection;
    const drive = file?.drive;
    const onDrive = typeof drive?.folderId === "string" && typeof drive.accountId === "string";
    const link = file?.resolve ?? null;
    return {
      id,
      dir,
      name: file?.name ?? null,
      kind: parseProjectKind(file ?? {}),
      link: link && onDrive ? { ...link, projectId: typeof projectId === "string" ? projectId : null } : link,
      local,
      icon: parseProjectIcon(file?.icon),
      pinned: pinned === true,
      archived: archived === true,
      ...(collection && typeof collection.id === "string" ? { collection: { id: collection.id, name: String(collection.name ?? "") } } : {}),
      ...(typeof file?.autonomous === "boolean" ? { autonomous: file.autonomous } : {}),
      ...(onDrive ? { drive: { folderId: drive.folderId, accountId: drive.accountId } } : {}),
      ...(mirror?.state === "mirrored" ? { mirrored: true } : {}),
      ...(typeof file?.template === "string" ? { template: file.template } : {}),
      ...(typeof file?.figma?.file === "string" ? { figma: { file: file.figma.file, name: String(file.figma.name ?? ""), key: typeof file.figma.key === "string" ? file.figma.key : null } } : {}),
    };
  }

  function migrateLegacyChat(dir: string): SavedThread | null {
    const file = path.join(stateDir(dir), "chat.json");
    try {
      const saved = readJson<{ version?: unknown; chat?: LegacyChat }>(file);
      if (!saved) return null;
      if (saved.version !== 1 || !saved.chat || saved.chat.items.length === 0) {
        fs.rmSync(file);
        return null;
      }
      const now = new Date().toISOString();
      const thread: SavedThread = {
        ...NEW_THREAD_SIDEBAR,
        ...saved.chat,
        id: randomUUID(),
        title: threadTitle(saved.chat.items),
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      writeJson(threadFile(dir, thread.id), { version: VERSION, thread });
      fs.rmSync(file);
      return thread;
    } catch (error) {
      onError(error);
      return null;
    }
  }

  /** The threads without their chats, which stay in their files until they're opened. */
  function readThreads(dir: string): StoredThread[] {
    const threads: StoredThread[] = [];
    const legacy = migrateLegacyChat(dir);
    let names: string[] = [];
    try {
      names = fs.readdirSync(threadsDir(dir)).filter((name) => name.endsWith(".json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") onError(error);
    }
    for (const name of names) {
      try {
        const file = path.join(threadsDir(dir), name);
        const inPlace = (saved: ThreadFile | null) => name === `${saved?.thread?.id}.json`;
        const ends = readThreadEnds(file);
        const saved = inPlace(ends) ? ends : readJson<ThreadFile>(file);
        if (saved?.version !== VERSION || !saved.thread) continue;
        const { items } = saved.thread;
        // A copy under another name keeps its chat in memory: readItems would find the original's.
        threads.push(withSidebarFields({ ...saved.thread, items: Array.isArray(items) && (!inPlace(saved) || !items.length) ? items : null }));
      } catch (error) {
        onError(error);
      }
    }
    if (legacy && !threads.some((thread) => thread.id === legacy.id)) threads.push(legacy);
    return threads;
  }

  function readItems(project: SavedProject, threadId: string): ChatItem[] {
    const file = threadFile(project.dir, threadId);
    let saved: ThreadFile | null;
    try {
      saved = readJson<ThreadFile>(file);
    } catch (error) {
      throw new Error(`This chat can't be read from ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (!saved) throw new Error(`This chat's file is gone: ${file}`);
    if (saved.version !== VERSION || !Array.isArray(saved.thread?.items)) throw new Error(`This chat's file is damaged or from another Linker-Edit version: ${file}`);
    return saved.thread.items;
  }

  function saveProject(project: SavedProject) {
    try {
      prepare(project.dir);
      const file: ProjectFile = {
        version: PROJECT_FILE_VERSION[project.kind],
        name: project.name,
        kind: project.kind,
        resolve: project.drive && project.link ? { ...project.link, projectId: null } : project.link,
        ...(project.icon ? { icon: project.icon } : {}),
        ...(project.collection ? { collection: { id: project.collection.id, name: project.collection.name } } : {}),
        ...(project.kind === "setup" ? { setup: true } : {}),
        ...(project.autonomous === undefined ? {} : { autonomous: project.autonomous }),
        ...(project.drive ? { drive: project.drive } : {}),
        ...(project.template ? { template: project.template } : {}),
        ...(project.figma ? { figma: project.figma } : {}),
      };
      writeJson(path.join(project.dir, PROJECT_FILE), file);
      const local: LocalJson = {
        ...project.local,
        ...(project.drive && project.link?.projectId ? { projectId: project.link.projectId } : {}),
        ...(project.mirrored ? { mirror: { state: "mirrored" } } : {}),
      };
      writeJson(path.join(stateDir(project.dir), "local.json"), local);
      const entry = registry.projects.find((candidate) => candidate.id === project.id);
      if (entry && (entry.pinned === true) !== project.pinned) entry.pinned = project.pinned;
      if (entry && (entry.archived === true) !== project.archived) entry.archived = project.archived;
      saveRegistry();
    } catch (error) {
      onError(error);
    }
  }

  function uniqueDir(name: string, parent: string): string {
    const base = folderName(name);
    const taken = (dir: string) => fs.existsSync(dir) || registry.projects.some((entry) => path.resolve(entry.dir) === path.resolve(dir));
    let dir = path.join(parent, base);
    for (let n = 2; taken(dir); n += 1) dir = path.join(parent, `${base} ${n}`);
    return dir;
  }

  return {
    load() {
      return registry.projects.map((entry) => {
        try {
          prepare(entry.dir);
        } catch (error) {
          onError(error);
        }
        return { project: readProject(entry), threads: readThreads(entry.dir) };
      });
    },
    root,
    create(fields, parent = root) {
      const project: SavedProject = { icon: null, pinned: false, archived: false, ...fields, id: randomUUID(), dir: uniqueDir(fields.name ?? fields.link?.name ?? "Project", parent) };
      registry = { ...registry, projects: [...registry.projects, { id: project.id, dir: project.dir }] };
      saveProject(project);
      return project;
    },
    adopt(dir, { mirrored = false } = {}) {
      const resolved = path.resolve(dir);
      if (!fs.existsSync(path.join(resolved, PROJECT_FILE))) {
        throw new Error(`${resolved} has no ${PROJECT_FILE}, so it isn't a Linker-Edit project folder.`);
      }
      if (registry.projects.some((entry) => path.resolve(entry.dir) === resolved)) {
        throw new Error(`${resolved} is already a project in Linker-Edit.`);
      }
      const id = randomUUID();
      prepare(resolved);
      const local = path.join(stateDir(resolved), "local.json");
      if (mirrored) writeJson(local, { ...readJson<LocalJson>(local), mirror: { state: "mirrored" } } satisfies LocalJson);
      registry = { ...registry, projects: [...registry.projects, { id, dir: resolved }] };
      saveRegistry();
      return { project: readProject({ id, dir: resolved }), threads: readThreads(resolved) };
    },
    saveProject,
    reload: ({ id, dir, pinned, archived }) => readProject({ id, dir, pinned, archived }),
    removeProject(id) {
      registry = { ...registry, projects: registry.projects.filter((entry) => entry.id !== id) };
      saveRegistry();
    },
    saveThread(project, thread) {
      try {
        prepare(project.dir);
        // The chat stays between the fields before it and context: see readThreadEnds.
        writeJson(threadFile(project.dir, thread.id), { version: VERSION, thread: { ...thread, items: thread.items ?? readItems(project, thread.id) } });
        return true;
      } catch (error) {
        onError(error);
        return false;
      }
    },
    readItems,
    deleteThread(project, threadId) {
      try {
        fs.rmSync(threadFile(project.dir, threadId), { force: true });
      } catch (error) {
        onError(error);
      }
    },
  };
}
