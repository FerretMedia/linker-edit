import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { refusal, type Repo } from "./agent-guard.ts";

// A checkout on feat/x, with a merged pull request from feat/old and an open one from feat/x.
const repo: Repo = {
  branch: (dir) => (dir.endsWith("main-checkout") ? "main" : "feat/x"),
  pullRequests: (_, branch) => ({ "feat/x": ["OPEN"], "feat/old": ["MERGED"], "feat/reused": ["OPEN", "MERGED"] })[branch] ?? [],
};
const check = (line: string, env: Record<string, string> = {}) => refusal(line, "/work/linker-edit", env, repo);

describe("agent guard", () => {
  it.each([
    "npm publish",
    "cd apps/desktop && npm publish --dry-run",
    "gh workflow run release.yml",
    "gh release create v1",
    "git push --tags",
    "git push origin v2026.1108.1430",
    "git push origin refs/tags/nightly",
    "npm run test:live -- --project Scratch",
    "npm run test:resolve",
    "node scripts/live-check.ts",
    "npm run dev",
    "npm run dev:desktop",
    "node server/index.ts",
    "cd apps/desktop && node --watch server/index.ts",
    "node apps\\desktop\\server\\index.ts",
    "npm start",
    "npx linker-edit --browser",
    "pkill node",
    "pkill -f 'node server/index.ts'",
    "sudo killall electron",
    "taskkill /F /IM node.exe",
    'Stop-Process -Name "node"',
    "fuser -k 5317/tcp",
    "lsof -ti:4317 | xargs kill",
    "npx kill-port 5317",
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin feat/old",
    "git -C ../main-checkout commit -am fix",
    "cd ../main-checkout && git commit -m fix",
    "cat > notes.txt <<EOF\nhello\nEOF\nnpm publish",
    'ls /opt; find / -name "*.setting" 2>/dev/null | head',
    "find ~ -maxdepth 4 -type d -iname t3code",
    'find "$HOME" -name x',
    "find /home/jane/ -xdev -name x",
    'timeout 60 grep -rl --include=*.js "Follow-up" / 2>/dev/null',
  ])("refuses %s", (line) => {
    expect(check(line)).toBeTruthy();
  });

  it.each([
    "npm test -- scripts/agent-guard.test.ts",
    "npm run check",
    "npm run test:e2e",
    "npm run build",
    "LINKER_EDIT_CONFIG=/tmp/le/config.json node server/index.ts",
    "export LINKER_EDIT_CONFIG=/tmp/le/config.json && LINKER_EDIT_REPLAY=x node server/index.ts",
    "npx linker-edit --version",
    "kill 48211",
    "git commit -m 'fix: npm publish no longer runs twice'",
    'echo "pkill node"',
    "grep -rn 5317 vite.config.ts",
    "python3 - <<'EOF'\ns = 'Never kill ports 5317 or 4317, `pkill node` or `taskkill /IM node.exe`'\nEOF",
    "git commit -F - <<'EOF'\nfeat: refuse\n\nnpm run dev and npm publish; pkill node\nEOF\ngit log -1",
    'git commit -m "docs: say why\n\nnpm publish; never"',
    "git push",
    "git push -u origin feat/x",
    "git push origin HEAD",
    "git push origin feat/reused",
    "git push origin feat/new-branch",
    'find / -xdev -name "*.setting"',
    "find ~ -maxdepth 2 -name x",
    "find ~/coding-projects -name x",
    "find /home/jane/work -name x",
    "find . -name x",
    'grep -rn "a / b" src',
    "grep -n x ~/.bashrc",
  ])("allows %s", (line) => {
    expect(check(line)).toBeNull();
  });

  it("goes by the folder and environment the hook is given", () => {
    expect(refusal("git commit -m wip", "/work/main-checkout", {}, repo)).toBeTruthy();
    expect(check("node server/index.ts", { LINKER_EDIT_CONFIG: "/tmp/le/config.json" })).toBeNull();
  });

  it("refuses with exit code 2 and the reason on stderr, as Claude Code and Codex read a hook", () => {
    const run = (call: object) => spawnSync(process.execPath, [path.join(import.meta.dirname, "agent-guard.ts")], { input: JSON.stringify(call), encoding: "utf8" });
    const refused = run({ tool_name: "Bash", tool_input: { command: "npm publish" }, cwd: import.meta.dirname });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("release.yml");
    expect(run({ tool_name: "Bash", tool_input: { command: "npm test" }, cwd: import.meta.dirname }).status).toBe(0);
    expect(run({ tool_name: "apply_patch", tool_input: { command: "npm publish" } }).status).toBe(0);
  });
});
