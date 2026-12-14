import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { serveMcp } from "./mcp.ts";
import { gimpLabel, realGimp } from "./testing.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gimp-mcp-"));
  dirs.push(dir);
  return dir;
}

type Answer = { id: number; result?: Record<string, unknown>; error?: { code: number } };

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

describe("MCP over stdio", () => {
  it("lists the tools and calls them, sending the images an answer names as images, until input ends", async () => {
    const png = path.join(tempDir(), "look.png");
    fs.writeFileSync(png, "not really a PNG");
    const [input, output] = [new PassThrough(), new PassThrough()];
    const served = serveMcp(
      {
        name: "test",
        version: "1.2.3",
        instructions: "Be nice.",
        tools: [
          { name: "look", description: "Looks.", inputSchema: { type: "object", properties: {} } },
          { name: "fail", description: "Fails.", inputSchema: { type: "object", properties: {} } },
        ],
        call: async (name, args) => {
          if (name === "fail") throw new Error("It broke.");
          return { text: JSON.stringify(args), isError: false, images: [png, path.join(path.dirname(png), "gone.png")] };
        },
      },
      input,
      output,
    );
    const request = client(input, output);

    expect((await request("initialize", { protocolVersion: "2025-03-26" })).result).toEqual({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "test", version: "1.2.3" },
      instructions: "Be nice.",
    });
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    expect(((await request("tools/list")).result!.tools as { name: string }[]).map((tool) => tool.name)).toEqual(["look", "fail"]);
    expect((await request("tools/call", { name: "look", arguments: { at: 1 } })).result).toEqual({
      content: [
        { type: "text", text: '{"at":1}' },
        { type: "image", data: Buffer.from("not really a PNG").toString("base64"), mimeType: "image/png" },
      ],
      isError: false,
    });
    expect((await request("tools/call", { name: "fail" })).result).toEqual({ content: [{ type: "text", text: "It broke." }], isError: true });
    expect((await request("tools/call", { name: "rm" })).result).toMatchObject({ isError: true });
    expect((await request("resources/list")).error?.code).toBe(-32601);

    input.end();
    await served;
  });
});

describe.skipIf(!realGimp)(`gimp-mcp in ${gimpLabel}`, () => {
  it("works in the folder it's given, starts GIMP for the first tool that needs it, and stops when the agent does", async () => {
    const dir = tempDir();
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "server.ts"), dir], { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "inherit"] });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const request = client(child.stdin, child.stdout);
    const call = async (name: string, args: object = {}) => {
      const { content, isError } = (await request("tools/call", { name, arguments: args })).result as { content: { type: string; text?: string; mimeType?: string }[]; isError: boolean };
      expect(isError, content[0]!.text).toBe(false);
      return content;
    };

    expect((await request("initialize", { protocolVersion: "2025-06-18" })).result!.serverInfo).toMatchObject({ name: "gimp" });
    const [listed] = await call("list_templates");
    expect(JSON.parse(listed!.text!)).toMatchObject({ templates: [] });
    await call("graphic_new", { name: "post", preset: "square" });
    expect(fs.existsSync(path.join(dir, "graphics", "post.xcf"))).toBe(true);
    const looked = await call("render", { name: "post" });
    expect(looked.map((part) => part.mimeType ?? part.type)).toEqual(["text", "image/png"]);

    child.stdin.end();
    expect(await exited).toBe(0);
  }, 120_000);
});
