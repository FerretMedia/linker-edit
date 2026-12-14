import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { afterAll, describe, expect, it } from "vitest";
import { connectFakePlugin } from "./fakePlugin.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "figma-mcp-"));
  dirs.push(dir);
  return dir;
}

async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

type Content = { type: string; text?: string; mimeType?: string }[];

describe("figma-mcp", () => {
  it("writes its own plugin, works in the file it ran in last, and stops when the agent does", async () => {
    const [home, dir, port] = [tempDir(), tempDir(), await freePort()];
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "server.ts"), dir], {
      env: { ...process.env, HOME: home, USERPROFILE: home, FIGMA_MCP_PORT: String(port) },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const answers = new Map<number, (result: Record<string, unknown>) => void>();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, result } = JSON.parse(line) as { id: number; result: Record<string, unknown> };
      answers.get(id)?.(result);
    });
    let id = 0;
    const request = (method: string, params: object = {}) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const n = ++id;
        answers.set(n, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
      });
    const call = async (name: string, args: object) => (await request("tools/call", { name, arguments: args })) as { content: Content; isError: boolean };

    await request("initialize", { protocolVersion: "2025-06-18" });

    const pluginDir = path.join(home, ".figma-mcp", "plugin");
    expect(JSON.parse(fs.readFileSync(path.join(pluginDir, "manifest.json"), "utf8"))).toMatchObject({
      name: "figma-mcp",
      id: "figma-mcp",
      networkAccess: { allowedDomains: [`ws://localhost:${port}`] },
    });
    const unconnected = await call("graphic_layers", { name: "Thumbnail" });
    expect(unconnected.isError).toBe(true);
    expect(unconnected.content[0]!.text).toContain(path.join(pluginDir, "manifest.json"));

    const token = fs.readFileSync(path.join(pluginDir, "token"), "utf8").trim();
    const thumbs = await connectFakePlugin({ port, token, file: "thumbs", name: "Thumbnails" });
    const posters = await connectFakePlugin({ port, token, file: "posters", name: "Posters" });
    let made = await call("graphic_new", { name: "Thumbnail", preset: "youtube_thumbnail" });
    // The second hello can still be on its way.
    for (let tries = 0; made.isError && tries < 20; tries++) made = await call("graphic_new", { name: "Thumbnail", preset: "youtube_thumbnail" });
    expect(made.isError, made.content[0]!.text).toBe(false);
    expect(posters.requests.map((sent) => sent.op)).toContain("graphic_new");
    expect(thumbs.requests).toEqual([]);

    const rendered = await call("render", { name: "Thumbnail" });
    expect(rendered.content.map((part) => part.mimeType ?? part.type)).toEqual(["text", "image/png"]);
    expect(fs.existsSync(path.join(dir, "renders", "Thumbnail.png"))).toBe(true);

    child.stdin.end();
    expect(await exited).toBe(0);
    await Promise.all([thumbs.close(), posters.close()]);
  }, 30_000);
});
