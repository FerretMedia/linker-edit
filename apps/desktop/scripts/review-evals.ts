// Checks the review agents in .claude/agents against fixed changes, the part of a review no lint can decide. Each
// case in review-evals/<agent>/ is a patch that only adds files, so it applies to any checkout: a "finding-" case adds
// one file with a problem planted in it and must get a finding that names the file, a "clear-" case must get
// "All clear". A clear case brings what its test covers, so no test the repo gains can make it a repeat. Run it after
// changing an agent's prompt. It runs Claude Code on your sign-in, so it costs a little and isn't in npm run check or CI.
//
//   npm run eval:review [-- <agent or case>]
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const REPO = path.join(import.meta.dirname, "..", "..", "..");
const CASES = path.join(import.meta.dirname, "review-evals");
// What a review needs; anything else the agent tries is refused, so it can't change the checkout it reviews.
const TOOLS = "Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(git status:*),Bash(git rev-parse:*),Read,Grep,Glob";

interface Case {
  agent: string;
  name: string;
  patch: string;
  /** The file the patch adds, which a finding must name. */
  file: string;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A clone of this checkout's HEAD with the case committed on top, and origin/main at HEAD, so the agent's diff is the case. */
function checkout({ agent, name, patch }: Case): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `review-eval-${agent}-${name}-`));
  const head = git(REPO, "rev-parse", "HEAD");
  git(REPO, "clone", "--quiet", "--shared", "--no-checkout", REPO, dir);
  git(dir, "checkout", "--quiet", "--detach", head);
  git(dir, "update-ref", "refs/remotes/origin/main", head);
  git(dir, "apply", patch);
  git(dir, "add", "--all");
  git(dir, "-c", "user.name=eval", "-c", "user.email=eval@localhost", "commit", "--quiet", "--no-verify", "--message", name);
  // The agents as they are in this checkout, edits not yet committed included; uncommitted, they aren't in the diff.
  fs.cpSync(path.join(REPO, ".claude", "agents"), path.join(dir, ".claude", "agents"), { recursive: true });
  return dir;
}

function review(dir: string, agent: string): Promise<string> {
  const args = ["-p", "Review this branch.", "--agent", agent, "--allowedTools", TOOLS];
  args.push("--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence");
  // Windows runs claude.cmd only through a shell, which needs the arguments with spaces or brackets quoted.
  const windows = process.platform === "win32";
  return new Promise((resolve, reject) => {
    const child = spawn("claude", windows ? args.map((arg) => (/[\s(),*]/.test(arg) ? `"${arg}"` : arg)) : args, {
      cwd: dir,
      shell: windows,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5 * 60_000,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`claude exited with ${code}: ${err.trim()}`))));
  });
}

/** Why the answer is wrong for the case, or null when it's right. Grades the verdict, not the wording around it. */
function wrong({ name, file }: Case, answer: string): string | null {
  const clear = /^\W*All clear\W*$/im.test(answer);
  if (name.startsWith("clear-")) return clear ? null : "expected All clear";
  if (clear) return "expected a finding";
  return answer.includes(path.basename(file)) ? null : `expected a finding naming ${path.basename(file)}`;
}

const only = process.argv[2];
const cases: Case[] = fs
  .readdirSync(CASES)
  .flatMap((agent) =>
    fs
      .readdirSync(path.join(CASES, agent))
      .filter((file) => file.endsWith(".patch"))
      .map((file) => {
        const patch = path.join(CASES, agent, file);
        const added = /^\+\+\+ b\/(.+)$/m.exec(fs.readFileSync(patch, "utf8"))?.[1];
        if (!added) throw new Error(`${patch} adds no file.`);
        return { agent, name: file.replace(/\.patch$/, ""), patch, file: added };
      }),
  )
  .filter((test) => !only || test.agent === only || test.name === only);
if (!cases.length) throw new Error(`No case is called ${only}.`);

const results = await Promise.all(
  cases.map(async (test) => {
    const dir = checkout(test);
    try {
      const answer = await review(dir, test.agent);
      return { test, answer, problem: wrong(test, answer) };
    } catch (error) {
      return { test, answer: "", problem: (error as Error).message };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }),
);

for (const { test, answer, problem } of results) {
  console.log(`${problem ? "✗" : "✓"} ${test.agent}/${test.name}${problem ? `: ${problem}` : ""}`);
  if (problem && answer) console.log(answer.replace(/^/gm, "    "));
}
const failed = results.filter((result) => result.problem).length;
console.log(`\n${results.length - failed} of ${results.length} right.`);
process.exitCode = failed ? 1 : 0;
