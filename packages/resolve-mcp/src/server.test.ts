// resolve-mcp as an agent starts it, over stdio, against the stand-in Resolve.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { afterAll, describe, expect, it } from "vitest";
import { hasPython } from "./testing.ts";
import { RESOLVE_TOOLS } from "./tools.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

type Answer = { id: number; result?: Record<string, unknown> };
type Reply = { content: { type: string; text: string }[]; isError: boolean };

function client(input: NodeJS.WritableStream, output: NodeJS.ReadableStream) {
  const answers = new Map<number, (answer: Answer) => void>();
  createInterface({ input: output }).on("line", (line) => {
    const answer = JSON.parse(line) as Answer;
    answers.get(answer.id)?.(answer);
  });
  let id = 0;
  return (method: string, params: object = {}) =>
    new Promise<Answer>((resolve) => {
      const n = ++id;
      answers.set(n, resolve);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
    });
}

const PROJECT = {
  project: { name: "Promo", id: "p1", current: "Edit", timelines: [{ id: "t1", name: "Edit", video: [[]], audio: [] }] },
  media: { name: "Master", clips: [], folders: [] },
};

describe.skipIf(!hasPython)("resolve-mcp", () => {
  it("offers the Resolve tools that aren't Linker-Edit's own, works in the folder it's given, and backs the project up before the first change", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "resolve-mcp-"));
    dirs.push(root);
    const dir = path.join(root, "work");
    const state = path.join(root, "state.json");
    fs.writeFileSync(state, JSON.stringify({ ...PROJECT, export_fails: true }));
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "server.ts"), dir], {
      cwd: root,
      env: { ...process.env, LINKER_EDIT_FAKE_RESOLVE: state },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const request = client(child.stdin, child.stdout);
    const call = async (name: string, args: object = {}) => (await request("tools/call", { name, arguments: args })).result as Reply;
    const changes = () => (fs.existsSync(`${state}.log`) ? fs.readFileSync(`${state}.log`, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as string[])[0]) : []);
    const backups = () => fs.readdirSync(path.join(dir, "backups")).filter((file) => file.endsWith(".drp"));

    expect((await request("initialize", { protocolVersion: "2025-06-18" })).result!.instructions).toContain(`They work in ${dir}:`);
    const { tools } = (await request("tools/list")).result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    const own = ["start_resolve", "list_projects", "visit_project", "end_visit", "study_timeline", "restore_timeline", "add_captions"];
    expect(tools.map((tool) => tool.name)).toEqual(RESOLVE_TOOLS.map((tool) => tool.name).filter((name) => !own.includes(name)));
    const readOnly = (name: string) => tools.find((tool) => tool.name === name)!.annotations.readOnlyHint;
    expect([readOnly("list_timelines"), readOnly("set_current_timeline"), readOnly("add_markers")]).toEqual([true, false, false]);
    // Resolve's own MCP tools never reach the agent.
    expect(await call("run_script", { script: "result = 1" })).toEqual({ content: [{ type: "text", text: "Unknown tool run_script." }], isError: true });

    const listed = await call("list_timelines");
    expect(listed.isError).toBe(false);
    expect(JSON.parse(listed.content[0]!.text)).toMatchObject([{ id: "t1", name: "Edit", current: true }]);
    expect(changes()).toEqual([]);

    // Without a backup, nothing changes.
    const refused = await call("add_markers", { markers: [{ frame: 10 }] });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("couldn't, so nothing changed: Resolve couldn't export \"Promo\"");
    expect(changes()).toEqual(["SaveProject", "ExportProject"]);

    fs.writeFileSync(state, JSON.stringify(PROJECT));
    const marked = await call("add_markers", { markers: [{ frame: 10 }] });
    expect(marked.isError).toBe(false);
    expect(backups()).toEqual([expect.stringMatching(/^Promo \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.drp$/)]);
    expect(marked.content[0]!.text).toBe(`{"timeline":"Edit","added":1}\n\nBacked up the Resolve project to ${path.join(dir, "backups", backups()[0]!)} before this change.`);
    // The next change goes ahead on that backup.
    expect((await call("add_markers", { markers: [{ frame: 20 }] })).content[0]!.text).toBe('{"timeline":"Edit","added":1}');
    expect(backups()).toHaveLength(1);
    expect(changes()).toEqual(["SaveProject", "ExportProject", "SaveProject", "ExportProject", "AddMarker", "AddMarker"]);

    child.stdin.end();
    expect(await exited).toBe(0);
  }, 60_000);
});
