// Where skills imported from Git came from: a pasted link, and the source written into each skill's SKILL.md.

export interface GitSource {
  /** What git clones, as pasted: an https, ssh or file URL, or user@host:path. GitHub's is https://github.com/owner/repo. */
  repo: string;
  /** A branch or tag; null for the default branch. */
  ref: string | null;
  /** A folder in the repo, "/" between folders; "" for all of it. */
  path: string;
}

const GITHUB_HTTPS = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:(tree|blob)\/([^?#]+)|[^?#]*))?\/?(?:[?#].*)?$/i;
const GITHUB_SSH = /^(?:ssh:\/\/)?git@github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;
// GitLab, and hosts like it: https://gitlab.com/group/repo/-/tree/main/skills.
const DASH_TREE = /^(https?:\/\/[^?#]+?)\/-\/(tree|blob)\/([^?#]+)/i;
const URL_REPO = /^(?:https?|ssh|git|file):\/\/[^\s#]+$/i;
const SCP_REPO = /^[\w.-]+@[\w.-]+:(?!\/\/)[^\s#]+$/;

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
const parts = (path: string) => path.split("/").filter(Boolean);
const refOf = (ref: string | undefined) => (!ref || ref === "HEAD" ? null : ref);

/** A tree or blob link's "<ref>/<path>": the ref is taken to be its first part, and a blob link's file is left off. */
function treePart(rest: string, kind: string, decoded: boolean): { ref: string | null; path: string } {
  const [ref, ...folder] = parts(rest).map(decoded ? decode : (part) => part);
  if (kind.toLowerCase() === "blob") folder.pop();
  return { ref: refOf(ref), path: folder.join("/") };
}

/** The repo, branch or tag, and folder a pasted link points at; null when it isn't a link to a Git repository. */
export function parseGitLink(text: string): GitSource | null {
  const link = text.trim();
  const github = GITHUB_HTTPS.exec(link) ?? GITHUB_SSH.exec(link);
  if (github) {
    const [, owner, name, kind, rest] = github;
    const repo = link.startsWith("git@") || /^ssh:/i.test(link) ? link.replace(/\/$/, "") : `https://github.com/${owner}/${name}`;
    return { repo, ...(kind ? treePart(rest!, kind, true) : { ref: null, path: "" }) };
  }
  // A GitHub page that isn't a repo's, such as an owner's.
  if (/^(?:https?:\/\/)?(?:www\.)?github\.com(?:[/:?#]|$)/i.test(link)) return null;
  const dashed = DASH_TREE.exec(link);
  if (dashed) return { repo: dashed[1]!, ...treePart(dashed[3]!, dashed[2]!, true) };
  // The form sourceUrl writes for other hosts: <repo>#<ref>:<path>.
  const hash = link.indexOf("#");
  const repo = (hash < 0 ? link : link.slice(0, hash)).replace(/\/+$/, "");
  if (!URL_REPO.test(repo) && !SCP_REPO.test(repo)) return null;
  const at = hash < 0 ? "" : link.slice(hash + 1);
  const colon = at.indexOf(":");
  return { repo: repo.replace(/^(https?:\/\/[^?]+)\?.*$/i, "$1"), ref: refOf(colon < 0 ? at : at.slice(0, colon)), path: colon < 0 ? "" : parts(at.slice(colon + 1)).join("/") };
}

/** The owner and name of a repo on GitHub; null for any other host. */
export function githubRepo(source: GitSource): { owner: string; name: string } | null {
  const found = GITHUB_HTTPS.exec(source.repo) ?? GITHUB_SSH.exec(source.repo);
  return found ? { owner: found[1]!, name: found[2]! } : null;
}

/** The link that leads back to a source: a tree link on GitHub, <repo>#<ref>:<path> elsewhere. parseGitLink reads it back. */
export function sourceUrl(source: GitSource): string {
  const github = githubRepo(source);
  if (github) {
    const base = `https://github.com/${github.owner}/${github.name}`;
    if (!source.ref && !source.path) return base;
    // A branch such as feat/x reads back as branch feat in folder x; fetching tries each split.
    return `${base}/tree/${[...(source.ref ?? "HEAD").split("/"), ...parts(source.path)].map(encodeURIComponent).join("/")}`;
  }
  if (!source.ref && !source.path) return source.repo;
  return `${source.repo}#${source.ref ?? ""}${source.path ? `:${source.path}` : ""}`;
}

/** "owner/repo", as the app names a source. */
export function repoLabel(source: GitSource): string {
  const github = githubRepo(source);
  if (github) return `${github.owner}/${github.name}`;
  return parts(source.repo.replace(/^[\w.-]+@[\w.-]+:/, "/").replace(/^\w+:\/\/[^/]*/, "").replace(/\.git$/i, ""))
    .slice(-2)
    .join("/");
}

/** A page in a browser for the source; null when it has none, as for an ssh or file URL. */
export function webUrl(source: GitSource): string | null {
  if (githubRepo(source)) return sourceUrl(source);
  return /^https?:\/\//i.test(source.repo) ? source.repo.replace(/\.git$/i, "") : null;
}
