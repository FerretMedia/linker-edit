// Skills from a Git repo: fetched on this computer, so it works for a viewer on another one too. GitHub's public repos
// come as a zip of the commit, without Git; anything else, a private repo included, through the user's own git.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SkippedFile } from "../../shared/protocol.ts";
import { githubRepo, parseGitLink, repoLabel, sourceUrl, type GitSource } from "../../shared/gitSource.ts";
import { SKILL_IMPORT_LIMITS as LIMITS } from "../../shared/skillImport.ts";
import { parseSkillImport, type DroppedFile, type ImportedSkill } from "./import.ts";
import { savedSkills, SKILL_FILE, skillOrigin, withOrigin } from "./skills.ts";
import { unzip, zipPaths } from "./zip.ts";

export interface GitOptions {
  /** GitHub's API and archive hosts; tests point them at a fake. */
  github?: { api: string; codeload: string };
  /** The git command; tests name one that isn't installed. */
  git?: string;
}

/** What went wrong, in words for the user. */
export class GitError extends Error {}

const GITHUB = { api: "https://api.github.com", codeload: "https://codeload.github.com" };
const TIMEOUT_MS = 120_000;
// A repo's zip holds all of it, docs and images too; anthropics/skills is 4 MB.
const MAX_DOWNLOAD = 64 * 1024 * 1024;

/** A source with its branch or tag and folder worked out, and the commit they are at. */
interface Resolved {
  source: GitSource;
  commit: string;
  /** github: the zip from codeload; git: a clone. */
  via: "github" | "git";
}

function host(source: GitSource): string {
  if (/^file:/i.test(source.repo)) return "a folder";
  return /^\w+:\/\/(?:[^@/]*@)?([^/:]+)/.exec(source.repo)?.[1] ?? /@([^:]+):/.exec(source.repo)?.[1] ?? source.repo;
}

/** Each way to split a tree link's "<ref>/<path>", as a branch such as feat/x has a "/" in it too. */
function splits(source: GitSource): { ref: string | null; path: string }[] {
  if (!source.ref) return [{ ref: null, path: source.path }];
  const parts = [...source.ref.split("/"), ...source.path.split("/").filter(Boolean)];
  return parts.map((_, at) => ({ ref: parts.slice(0, at + 1).join("/"), path: parts.slice(at + 1).join("/") }));
}

const noRef = (source: GitSource) => new GitError(`There's no branch or tag ${source.ref} in ${repoLabel(source)}.`);

/** Runs git without ever asking for anything: a sign-in it has no saved answer for fails instead. */
function run(git: string, source: GitSource, args: string[], options: { cwd?: string; input?: string } = {}): Promise<string> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
    LC_ALL: "C",
  };
  return new Promise((resolve, reject) => {
    const child = spawn(git, args, { cwd: options.cwd, env, windowsHide: true, timeout: TIMEOUT_MS });
    const out: Buffer[] = [];
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "ENOENT" ? new GitError(`Install Git to import from ${host(source)}, or download the repo as a zip and drop it here.`) : error),
    );
    child.on("close", (code, signal) => {
      if (code === 0) return resolve(Buffer.concat(out).toString("utf8"));
      const label = repoLabel(source);
      if (signal) return reject(new GitError(`Getting ${label} took over ${TIMEOUT_MS / 60_000} minutes.`));
      if (/terminal prompts disabled|authentication failed|could not read (username|password)|permission denied|repository not found|not found|does not appear to be a git repository|does not exist/i.test(errors)) {
        return reject(new GitError(`Couldn't get ${label}: it's private or isn't there. Check the link, or sign in to ${host(source)} with Git on this computer.`));
      }
      const last = errors.trim().split(/\r?\n/).at(-1)?.replace(/^(fatal|error): /, "") ?? `git ${args[0]} failed.`;
      reject(new GitError(`Git couldn't get ${label}: ${last}`));
    });
    // A git that never started can't take its input.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
}

/**
 * Works out sources' branches and commits. One per import or update, so asking for the same repo twice asks GitHub
 * or the remote once.
 */
export function resolver(options: GitOptions = {}) {
  const github = options.github ?? GITHUB;
  const git = options.git ?? "git";
  // "owner/name@ref" → its commit; null: no such branch or tag; "git": GitHub won't say, so ask git.
  const shas = new Map<string, Promise<string | null | "git">>();
  const remotes = new Map<string, Promise<Map<string, string>>>();

  const githubSha = (owner: string, name: string, ref: string | null) => {
    const key = `${owner}/${name}@${ref ?? "HEAD"}`;
    if (!shas.has(key)) {
      shas.set(
        key,
        (async () => {
          let response: Response;
          try {
            response = await fetch(`${github.api}/repos/${owner}/${name}/commits/${encodeURIComponent(ref ?? "HEAD")}`, {
              headers: { accept: "application/vnd.github.sha", "user-agent": "linker-edit" },
              signal: AbortSignal.timeout(TIMEOUT_MS),
            });
          } catch (error) {
            throw new GitError(`Couldn't reach GitHub: ${error instanceof Error ? error.message : String(error)}`);
          }
          const text = (await response.text()).trim();
          if (response.ok && /^[0-9a-f]{40}$/.test(text)) return text;
          // 422 is a ref it doesn't have; 404 a private repo or none, 403 and 429 its limit for asking without a sign-in.
          return response.status === 422 ? null : "git";
        })(),
      );
    }
    return shas.get(key)!;
  };

  const refs = (source: GitSource) => {
    if (!remotes.has(source.repo)) {
      remotes.set(
        source.repo,
        run(git, source, ["ls-remote", "--", source.repo]).then((out) => new Map(out.split("\n").flatMap((line) => (line.includes("\t") ? [line.split("\t").reverse() as [string, string]] : [])))),
      );
    }
    return remotes.get(source.repo)!;
  };

  return async (source: GitSource): Promise<Resolved> => {
    const repo = githubRepo(source);
    if (repo) {
      let viaGit = false;
      for (const split of splits(source)) {
        const sha = await githubSha(repo.owner, repo.name, split.ref);
        if (sha === "git") {
          viaGit = true;
          break;
        }
        if (sha) return { source: { ...source, ...split }, commit: sha, via: "github" };
      }
      if (!viaGit) throw noRef(source);
    }
    const found = await refs(source);
    for (const split of splits(source)) {
      // An annotated tag's own commit is on its ^{} line.
      const names = split.ref ? [`refs/heads/${split.ref}`, `refs/tags/${split.ref}^{}`, `refs/tags/${split.ref}`] : ["HEAD"];
      const commit = names.map((name) => found.get(name)).find(Boolean);
      if (commit) return { source: { ...source, ...split }, commit, via: "git" };
    }
    throw source.ref ? noRef(source) : new GitError(`${repoLabel(source)} is empty.`);
  };
}

const under = (folders: string[]) => (file: string) => folders.some((folder) => folder === "" || file.startsWith(`${folder}/`));

/** A repo's files in these folders, by their path in it. */
async function download(resolved: Resolved, choose: (paths: string[]) => string[], options: GitOptions): Promise<{ commit: string; files: DroppedFile[] }> {
  const { source, commit } = resolved;
  const repo = githubRepo(source);
  if (resolved.via === "github" && repo) {
    const zip = await fetchCapped(`${(options.github ?? GITHUB).codeload}/${repo.owner}/${repo.name}/zip/${commit}`, source);
    const paths = unzipping(source, () => zipPaths(zip));
    // Every path starts with the zip's own folder, such as skills-<commit>/.
    const top = paths[0]?.slice(0, paths[0].indexOf("/") + 1) ?? "";
    const wanted = under(choose(paths.filter((file) => file.startsWith(top)).map((file) => file.slice(top.length))));
    const { files } = unzipping(source, () =>
      unzip(zip, { entries: LIMITS.zipEntries, bytes: LIMITS.unpackedBytes }, (file) => file.startsWith(top) && wanted(file.slice(top.length))),
    );
    return { commit, files: files.map((file) => ({ path: file.path.slice(top.length), bytes: file.bytes })) };
  }

  const git = options.git ?? "git";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-git-"));
  try {
    // Only the newest commit, and of its files only the top folder's until the skills' folders are known.
    await run(git, source, ["clone", "--depth", "1", "--filter=blob:none", "--sparse", "--no-tags", ...(source.ref ? ["--branch", source.ref] : []), "--", source.repo, dir]);
    const cloned = (await run(git, source, ["rev-parse", "HEAD"], { cwd: dir })).trim();
    const folders = choose((await run(git, source, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], { cwd: dir })).split("\0").filter(Boolean));
    if (folders.includes("")) await run(git, source, ["sparse-checkout", "disable"], { cwd: dir });
    else if (folders.length) await run(git, source, ["sparse-checkout", "set", "--stdin"], { cwd: dir, input: `${folders.join("\n")}\n` });
    return { commit: cloned, files: readFolders(dir, folders) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function unzipping<T>(source: GitSource, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof GitError) throw error;
    throw new GitError(`GitHub's zip of ${repoLabel(source)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function fetchCapped(url: string, source: GitSource): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { "user-agent": "linker-edit" }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: unknown) => {
    throw new GitError(`Couldn't reach GitHub: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!response.ok || !response.body) throw new GitError(`GitHub didn't give a zip of ${repoLabel(source)} (${response.status}).`);
  const tooBig = new GitError(`${repoLabel(source)} is over ${MAX_DOWNLOAD / 1024 / 1024} MB as a zip. Paste a link to the folder with its skills, or clone it and drop that folder here.`);
  if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD) throw tooBig;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_DOWNLOAD) throw tooBig;
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The files in a clone's folders, never through a link out of it. */
function readFolders(dir: string, folders: string[]): DroppedFile[] {
  const files: DroppedFile[] = [];
  let bytes = 0;
  for (const folder of folders) {
    const root = path.join(dir, ...folder.split("/").filter(Boolean));
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      const relative = path.relative(dir, full).split(path.sep).join("/");
      if (relative.startsWith(".git/")) continue;
      const size = fs.statSync(full).size;
      if (files.length >= LIMITS.zipEntries) throw new GitError(`Its skills hold more than ${LIMITS.zipEntries.toLocaleString("en-US")} files.`);
      // Too big for a skill either way: read only enough for the import to say so.
      const read = size > LIMITS.fileBytes ? new Uint8Array(LIMITS.fileBytes + 1) : fs.readFileSync(full);
      bytes += read.byteLength;
      if (bytes > LIMITS.unpackedBytes) throw new GitError(`Its skills are over ${LIMITS.unpackedBytes / 1024 / 1024} MB.`);
      files.push({ path: relative, bytes: read });
    }
  }
  return files;
}

/** The folders, in a repo's paths, that hold a SKILL.md, in `inside` and not hidden below it. */
function skillFolders(paths: string[], inside: string): string[] {
  return paths.flatMap((file) => {
    const slash = file.lastIndexOf("/");
    if (file.slice(slash + 1).toLowerCase() !== SKILL_FILE.toLowerCase()) return [];
    const folder = slash < 0 ? "" : file.slice(0, slash);
    if (inside && folder !== inside && !folder.startsWith(`${inside}/`)) return [];
    const below = folder.slice(inside.length).split("/");
    return below.some((part) => part.startsWith(".")) ? [] : [folder];
  });
}

const join = (...parts: string[]) => parts.filter(Boolean).join("/");

/**
 * Skills read from files of a repo under `inside`, with their origin written in. They are read as if in a folder named
 * `base`, the name a skill at the top gets when its front matter gives none; what is skipped keeps its path in the repo.
 */
function parseFromRepo(files: DroppedFile[], inside: string, base: string, resolved: Resolved, commit: string, above: ReadonlySet<string>) {
  const moved = files.flatMap((file) => (under([inside])(file.path) ? [{ path: join(base, file.path.slice(inside ? inside.length + 1 : 0)), bytes: file.bytes }] : []));
  const inRepo = (file: string) => join(inside, file.slice(base.length + 1)) || base;
  const { skills, skipped } = parseSkillImport(moved, { above, repo: true });
  for (const skill of skills) {
    skill.files.set(SKILL_FILE, withOrigin(skill.files.get(SKILL_FILE)!, { source: sourceUrl({ ...resolved.source, path: join(inside, skill.folder.slice(base.length + 1)) }), commit }));
  }
  return { skills, skipped: skipped.map((entry) => ({ ...entry, path: inRepo(entry.path) })) };
}

/** The skills in a repo, or in its folder the link points at. Throws a GitError when it can't get them. */
export async function skillsFromGit(source: GitSource, above: ReadonlySet<string>, options: GitOptions = {}): Promise<{ skills: ImportedSkill[]; skipped: SkippedFile[]; from: string }> {
  const resolved = await resolver(options)(source);
  const inside = resolved.source.path;
  const where = inside ? `${repoLabel(source)}/${inside}` : repoLabel(source);
  const { commit, files } = await download(
    resolved,
    (paths) => {
      const folders = skillFolders(paths, inside);
      if (!folders.length) throw new GitError(`There are no skills in ${where}: no folder in it has a ${SKILL_FILE}.`);
      return folders;
    },
    options,
  );
  const base = inside.slice(inside.lastIndexOf("/") + 1) || (githubRepo(source)?.name ?? repoLabel(source).split("/").at(-1)!.replace(/\.git$/, ""));
  return { ...parseFromRepo(files, inside, base, resolved, commit, above), from: repoLabel(source) };
}

/** A skill's files on disk, by their path in its folder. */
function filesOn(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files.set(path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"), fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
  }
  return files;
}

const sameFiles = (a: Map<string, string>, b: Map<string, string>) => a.size === b.size && [...a].every(([file, text]) => b.get(file) === text);

/**
 * The skills in dir imported from Git that changed there since, to write again; the rest are current, or skipped
 * with the reason, such as being gone from the repo. Each repo and branch is asked once.
 */
export async function updatesFromGit(
  dir: string,
  above: ReadonlySet<string>,
  options: GitOptions = {},
): Promise<{ skills: ImportedSkill[]; current: string[]; skipped: SkippedFile[]; from: string[] }> {
  const resolve = resolver(options);
  const result = { skills: [] as ImportedSkill[], current: [] as string[], skipped: [] as SkippedFile[], from: [] as string[] };
  const groups = new Map<string, { resolved: Resolved; skills: { name: string; folder: string; commit: string }[] }>();
  for (const saved of savedSkills(dir)) {
    const origin = skillOrigin(fs.readFileSync(saved.file, "utf8"));
    const source = origin && parseGitLink(origin.source);
    if (!origin || !source) continue;
    if (!result.from.includes(repoLabel(source))) result.from.push(repoLabel(source));
    let resolved: Resolved;
    try {
      resolved = await resolve(source);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      result.skipped.push({ path: saved.name, reason: error.message });
      continue;
    }
    const key = `${resolved.source.repo}\0${resolved.source.ref ?? ""}`;
    const group = groups.get(key) ?? { resolved, skills: [] };
    group.skills.push({ name: saved.name, folder: resolved.source.path, commit: origin.commit });
    groups.set(key, group);
  }

  for (const { resolved, skills } of groups.values()) {
    const label = repoLabel(resolved.source);
    const behind = skills.filter((skill) => skill.commit !== resolved.commit);
    result.current.push(...skills.filter((skill) => !behind.includes(skill)).map((skill) => skill.name));
    if (!behind.length) continue;
    let fetched: { commit: string; files: DroppedFile[] };
    let gone = new Set<string>();
    try {
      fetched = await download(
        resolved,
        (paths) => {
          const skillFiles = new Set(paths.map((file) => file.toLowerCase()));
          gone = new Set(behind.filter((skill) => !skillFiles.has(join(skill.folder, SKILL_FILE).toLowerCase())).map((skill) => skill.name));
          return behind.filter((skill) => !gone.has(skill.name)).map((skill) => skill.folder);
        },
        options,
      );
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      result.skipped.push(...behind.map((skill) => ({ path: skill.name, reason: error.message })));
      continue;
    }
    for (const skill of behind) {
      if (gone.has(skill.name)) {
        result.skipped.push({ path: skill.name, reason: `It's no longer in ${label}. It stays here until you remove it.` });
        continue;
      }
      const { skills: found, skipped } = parseFromRepo(fetched.files, skill.folder, skill.name, { ...resolved, source: { ...resolved.source, path: "" } }, fetched.commit, above);
      const updated = found.find((candidate) => candidate.folder === skill.name);
      if (!updated) {
        result.skipped.push(...skipped);
        continue;
      }
      if (updated.name !== skill.name) {
        result.skipped.push({ path: skill.name, reason: `It's called ${updated.name} in ${label} now. Import it from Git again to get it under that name.` });
        continue;
      }
      // The same files but for the commit: a change elsewhere in the repo, so the skill stays as it is.
      const before = filesOn(path.join(dir, skill.name));
      before.set(SKILL_FILE, withOrigin(before.get(SKILL_FILE) ?? "", skillOrigin(updated.files.get(SKILL_FILE)!)!));
      if (sameFiles(updated.files, before)) result.current.push(skill.name);
      else {
        result.skills.push(updated);
        result.skipped.push(...skipped);
      }
    }
  }
  return result;
}
