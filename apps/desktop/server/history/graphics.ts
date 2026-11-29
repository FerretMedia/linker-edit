// A graphic project's edit history: graphics/ and renders/ as they were after each turn that changed them, in the Git
// repository of the project's folder, as a video project's history keeps its timelines (history.ts).
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PROGRAM_NAME } from "../../shared/project-kind.ts";
import { PROJECT_FILE } from "../projects/store.ts";
import { commitMessage, git, gitOk, historyContext, projectRepo, readLog, subjectOf, type AgentTurn, type History, type Saved } from "./history.ts";

/** What a version holds: the GIMP files and their renders. */
const FOLDERS = ["graphics", "renders"];

/** A graphic's files: its GIMP file, its render and the render's small copy. */
const filesOf = (name: string) => [`graphics/${name}.xcf`, `renders/${name}.png`, `renders/${name}-small.png`];

const isCommit = (commit: string) => /^[0-9a-f]{4,64}$/i.test(commit);

/** GIMP files and PNGs hardly compress, and zlib took over a third of a 20 MB graphic's save. */
const UNZIPPED = ["-c", "core.looseCompression=0"];

/** The graphics whose files are among paths, by name. */
export function graphicsIn(paths: string[]): string[] {
  const names = new Set<string>();
  for (const file of paths) {
    const name = /^graphics\/([^/]+)\.xcf$/i.exec(file)?.[1] ?? /^renders\/([^/]+)\.png$/i.exec(file)?.[1];
    if (name) names.add(name);
  }
  return [...names].filter((name) => !(name.endsWith("-small") && names.has(name.slice(0, -"-small".length))));
}

type Change = "new" | "changed" | "removed";

/** Each graphic's line in a save, from its files' changes: new, changed, rendered again or removed. */
function describe(files: Map<string, Change>): string[] {
  return graphicsIn([...files.keys()]).map((name) => {
    const xcf = files.get(`graphics/${name}.xcf`);
    return `"${name}": ${xcf === undefined ? "rendered again" : xcf === "new" ? "new graphic" : xcf}`;
  });
}

/** A graphic's render as it was in a save; null when that save had none. */
export function renderAt(dir: string, commit: string, name: string): Promise<Buffer | null> {
  if (!isCommit(commit)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawn("git", ["cat-file", "blob", `${commit}:renders/${name}.png`], { cwd: dir, windowsHide: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? Buffer.concat(chunks) : null));
  });
}

export function createGraphicHistory(dir: string): History {
  const repo = projectRepo(dir);

  /** The files of graphics/ and renders/ that differ from the history: changed and removed ones, and with others, new ones. */
  async function changedFiles(others: boolean): Promise<Map<string, Change>> {
    const args = ["ls-files", "-z", "-t", "--modified", "--deleted", ...(others ? ["--others", "--exclude-standard"] : []), "--", ...FOLDERS];
    const files = new Map<string, Change>();
    // "C <path>" changed, "R <path>" removed (listed as changed too), "? <path>" new.
    for (const line of (await gitOk(dir, ["-c", "core.quotePath=false", ...args])).split("\0").filter(Boolean)) {
      const file = line.slice(2);
      if (files.get(file) !== "removed") files.set(file, line[0] === "?" ? "new" : line[0] === "R" ? "removed" : "changed");
    }
    return files;
  }

  /**
   * A turn saves every change to the graphics. Without one the changes are the user's, saved in GIMP: those to graphics
   * already in the history, so a graphic Linker-Edit just made waits for the turn that works on it.
   */
  async function save(turn?: AgentTurn): Promise<Saved | null> {
    await repo.prepare();
    const files = await changedFiles(!!turn);
    if (files.size === 0) return null;
    // The commit reads the changed files itself, which leaves only new ones to add.
    const added = [...files].flatMap(([file, change]) => (change === "new" ? [file] : []));
    if (added.length) await gitOk(dir, [...UNZIPPED, "--literal-pathspecs", "add", "--", ...added]);
    const changes = describe(files);
    return { commit: await repo.commit([...files.keys()], commitMessage(changes, turn, PROGRAM_NAME.gimp), turn?.provider, UNZIPPED), changes };
  }

  async function restore(commit: string): Promise<{ commit: string; graphics: string[] } | null> {
    await repo.prepare();
    const version = isCommit(commit)
      ? await git(dir, ["-c", "core.quotePath=false", "show", "--no-renames", "--name-only", "--format=%x1f%s%x1f", commit, "--", ...FOLDERS])
      : null;
    if (!version || version.code !== 0) throw new Error(`The edit history has no version ${commit}.`);
    const [, subject = "", touched = ""] = version.stdout.split("\x1f");
    const graphics = graphicsIn(touched.split("\n").filter(Boolean));
    if (graphics.length === 0) throw new Error(`Version ${commit} changed no graphic.`);
    // What the user saved in GIMP since the last version becomes a version first, so restoring never loses it.
    await save();
    // The graphics' files in that version or in the history now: those the version didn't have are taken out.
    const files = (await gitOk(dir, ["-c", "core.quotePath=false", "--literal-pathspecs", "ls-files", "-z", `--with-tree=${commit}`, "--", ...graphics.flatMap(filesOf)]))
      .split("\0")
      .filter(Boolean);
    if (files.length === 0) return null;
    await gitOk(dir, ["--literal-pathspecs", "restore", `--source=${commit}`, "--staged", "--worktree", "--", ...files]);
    if ((await git(dir, ["--literal-pathspecs", "diff", "--cached", "--quiet", "--", ...files])).code === 0) return null;
    const lines = graphics.map((name) => `- "${name}": restored from ${commit}`).join("\n");
    return { commit: await repo.commit(files, `${subjectOf(`Restored ${commit}: ${subject}`)}\n\nChanges:\n${lines}\n`), graphics };
  }

  async function log(limit = 50) {
    await repo.prepare();
    return (await readLog(dir, FOLDERS, limit)).map(({ paths, entry }) => ({ ...entry, graphics: graphicsIn(paths) }));
  }

  return {
    record: (turn) => repo.serial(() => save(turn)),
    restore: (commit) => repo.serial(() => restore(commit)),
    // Writes objects only, never the index, so it needn't wait for the saves.
    async hashAhead(graphic) {
      const files = filesOf(graphic).filter((file) => fs.existsSync(path.join(dir, file)));
      if (files.length === 0) return;
      await repo.prepare();
      await gitOk(dir, [...UNZIPPED, "hash-object", "-w", "--", ...files]);
    },
    recentContext: () => repo.serial(async () => historyContext(await log(5))),
    log: (limit) => repo.serial(() => log(limit)),
    commitProjectFile: (message) => repo.serial(() => repo.commitFile(PROJECT_FILE, message)),
    // Graphics have no timelines or media pool.
    timeline: async () => null,
    mediaFile: () => null,
  };
}
