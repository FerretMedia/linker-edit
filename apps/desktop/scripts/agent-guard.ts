// Refuses the shell commands in AGENTS.md's "five ways to hurt yourself", and searches of the whole disk. Claude Code
// (.claude/settings.json) and Codex (.codex/hooks.json) run it before each shell command with the call as JSON on
// stdin; exit code 2 refuses the command and shows the agent the reason.
import { execFileSync } from "node:child_process";
import * as path from "node:path";

export interface Repo {
  /** The branch checked out in dir, or null outside a repository. */
  branch(dir: string): string | null;
  /** The states (OPEN, MERGED, CLOSED) of the pull requests from branch, newest first; empty when gh can't say. */
  pullRequests(dir: string, branch: string): string[];
}

const SHIPPING = "Releases ship only from .github/workflows/release.yml, which the developer runs by hand (RELEASING.md).";
const RESOLVE = "It works in the developer's real DaVinci Resolve. The developer runs it; say it's needed.";
const KILLING = "The developer's dev server (5317 and 4317) and desktop app run on this machine. Stop only what you started, by PID.";
const OWN_CONFIG =
  "A server started without LINKER_EDIT_CONFIG uses the developer's ~/LinkerEdit and their open Resolve project. " +
  "Give it a config of its own, as the test-linker-edit-app skill shows.";
const DISK =
  "Searching from / or a home folder walks every worktree and mounted network drive, and takes minutes. " +
  "Name the folder to search, or search / with -xdev, which stays out of other disks.";
// The top of the disk, or of someone's home folder, as a whole argument.
const ROOT = String.raw`["']?/["']?`;
const HOME = String.raw`["']?(~|\$HOME|\$\{HOME\}|/(home|Users)(/[^/\s"']+)?)/?["']?`;
const FIND = String.raw`^(timeout +\S+ +)?find +(-[HLP] +)*`;

// Each rule looks at one command of a chain. `unless` also sees the variables set in front of it or exported before.
const RULES: { refuses: RegExp; unless?: RegExp; reason: string }[] = [
  { refuses: /^(npm|pnpm|yarn|bun) +publish\b/, reason: SHIPPING },
  { refuses: /^gh +(workflow +run +\S*release|release +(create|upload|edit|delete)\b)/i, reason: SHIPPING },
  { refuses: /^git +push\b.*( --tags| --follow-tags| \S*refs\/tags\/| v\d)/, reason: `Never push tags. ${SHIPPING}` },
  { refuses: /^npm +(run +)?test:(live|resolve)\b|scripts[\\/](live-check|resolve-test)\.ts/, reason: RESOLVE },
  { refuses: /^npm +run +dev(:desktop)?\b/, reason: `npm run dev has fixed ports, the developer's. ${OWN_CONFIG}` },
  {
    refuses: /^(node( +--watch)?|electron) +\S*(server[\\/](index|cli)\.ts|dist[\\/](linker-edit|desktop)\.js)\b|^npm +(run +)?start\b|^npx +linker-edit\b/,
    unless: /\bLINKER_EDIT_CONFIG=\S| --(version|help)\b/,
    reason: OWN_CONFIG,
  },
  { refuses: /^(sudo +)?(pkill|killall)\b.*\b(node|electron|vite|npm)\b/i, reason: KILLING },
  { refuses: /^taskkill\b.*\/IM +"?(node|electron)/i, reason: KILLING },
  { refuses: /^Stop-Process\b.*-Name +"?(node|electron)/i, reason: KILLING },
  { refuses: new RegExp(`${FIND}${ROOT}(?= |$)`), unless: / -(xdev|mount|maxdepth +[12])\b/, reason: DISK },
  { refuses: new RegExp(`${FIND}${HOME}(?= |$)`), unless: / -maxdepth +[12]\b/, reason: DISK },
  { refuses: new RegExp(String.raw`^(timeout +\S+ +)?grep\b.* (-\w*[rR]\w*|--recursive)\b.* (${ROOT}|${HOME}) *(\d?>.*)?$`), reason: DISK },
];

// A command of the chain that kills, on a line that names a dev server's port: `fuser -k 5317/tcp`, `lsof -ti:4317 | xargs kill`.
const KILLS = /^(sudo +)?(xargs +)?(kill|fuser|npx +kill-port|kill-port|taskkill|Stop-Process)\b/i;
const DEV_PORT = /\b(5317|4317)\b/;
const PROTECTED = new Set(["main", "master"]);

/** The shell line without heredoc bodies, and without separators inside quotes: text, not commands. */
function code(line: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i] ?? "";
    if (quote) {
      if (char === quote) quote = "";
      out += /[;&|\n]/.test(char) ? " " : char;
      continue;
    }
    const heredoc = line.slice(i).match(/^<<-?\s*(["']?)(\w+)\1[^\n]*\n/);
    if (heredoc?.[2]) {
      const body = i + heredoc[0].length;
      const close = line.slice(body).match(new RegExp(`^\\s*${heredoc[2]}\\s*$`, "m"));
      out += heredoc[0].replace(/\n$/, "");
      i = close?.index === undefined ? line.length : body + close.index + close[0].length - 1;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    out += char;
  }
  return out;
}

/** Splits a shell line into its commands, each with the variables assigned in front of it. */
function commands(line: string): { vars: string; command: string }[] {
  return code(line)
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const vars = part.match(/^(\w+=("[^"]*"|'[^']*'|\S*) +)*/)?.[0] ?? "";
      return { vars, command: part.slice(vars.length).replace(/^(env|exec) +/, "") };
    });
}

/** Why the developer's rules refuse `line`, run in `cwd`, or null when they allow it. */
export function refusal(line: string, cwd: string, env: Record<string, string | undefined>, repo: Repo): string | null {
  if (DEV_PORT.test(line) && commands(line).some(({ command }) => KILLS.test(command))) return KILLING;
  let dir = cwd;
  let exported = env.LINKER_EDIT_CONFIG ? `LINKER_EDIT_CONFIG=${env.LINKER_EDIT_CONFIG}` : "";
  for (const { vars, command } of commands(line)) {
    const cd = command.match(/^cd +("[^"]+"|'[^']+'|\S+)$/);
    if (cd?.[1]) dir = path.resolve(dir, cd[1].replace(/^["']|["']$/g, ""));
    if (command.startsWith("export ")) exported += ` ${command}`;
    for (const rule of RULES) {
      if (!rule.refuses.test(command)) continue;
      if (rule.unless?.test(`${exported} ${vars} ${command}`)) continue;
      return rule.reason;
    }
    const git = command.match(/^git +(-C +("[^"]+"|\S+) +)?(commit|push)\b(.*)$/);
    if (git) {
      const at = git[2] ? path.resolve(dir, git[2].replace(/"/g, "")) : dir;
      const reason = gitRefusal(git[3] as "commit" | "push", git[4] ?? "", at, repo);
      if (reason) return reason;
    }
  }
  return null;
}

function gitRefusal(verb: "commit" | "push", rest: string, dir: string, repo: Repo): string | null {
  const current = repo.branch(dir);
  if (verb === "commit") {
    return current && PROTECTED.has(current) ? `Don't commit on ${current}: work on a branch in a worktree, and open a pull request.` : null;
  }
  // `git push [options] [remote] [refspec]`: the branch pushed to is the refspec's destination, or the one checked out.
  const words = rest.trim().split(/ +/).filter((word) => word && !word.startsWith("-"));
  const refspec = words[1];
  const named = refspec ? (refspec.split(":").pop() ?? refspec).replace(/^\+|^refs\/heads\//g, "") : current;
  const target = named === "HEAD" ? current : named;
  if (!target) return null;
  if (PROTECTED.has(target)) return `Don't push to ${target}: open a pull request to it.`;
  const states = repo.pullRequests(dir, target);
  if (states.length && !states.includes("OPEN")) {
    return `The pull request from ${target} is ${states[0]?.toLowerCase()}, so a commit pushed now never ships. Start a new branch from origin/main.`;
  }
  return null;
}

const run = (command: string, args: string[], cwd: string): string | null => {
  try {
    return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 }).trim();
  } catch {
    return null;
  }
};

export const gitRepo: Repo = {
  branch: (dir) => run("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir),
  pullRequests: (dir, branch) => {
    const out = run("gh", ["pr", "list", "--head", branch, "--state", "all", "--json", "state", "--jq", ".[].state"], dir);
    return out ? out.split("\n") : [];
  },
};

if (import.meta.main) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const call = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { tool_name?: string; tool_input?: { command?: unknown }; cwd?: string };
  const line = call.tool_input?.command;
  const reason = call.tool_name === "Bash" && typeof line === "string" ? refusal(line, call.cwd ?? process.cwd(), process.env, gitRepo) : null;
  if (reason) {
    process.stderr.write(`Refused by this repository's rules (apps/desktop/scripts/agent-guard.ts): ${reason}\n`);
    process.exit(2);
  }
}
