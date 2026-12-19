import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { isBriefTool } from "../collections/tools.ts";
import { FIGMA_TOOLS } from "@linker-edit/figma-mcp/tools.ts";
import { GRAPHIC_TOOLS } from "@linker-edit/gimp-mcp/tools.ts";
import { findResolveTool, RESOLVE_TOOLS } from "@linker-edit/resolve-mcp/tools.ts";

const SERVER = path.join(import.meta.dirname, "linkerMcp.ts");
const README = path.join(import.meta.dirname, "..", "..", "..", "..", "README.md");

/** The "linker" MCP server in front of a stand-in Linker-Edit server that answers every call with reply. */
async function linker(reply: (route: string, body: { tool?: string; input?: unknown }) => object, env: Record<string, string> = {}) {
  const seen: { route: string; auth: string | undefined; body: { tool?: string; input?: unknown; thread?: string } }[] = [];
  const api = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const body = JSON.parse(text) as { tool?: string; input?: unknown };
      seen.push({ route: req.url ?? "", auth: req.headers.authorization, body });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply(req.url ?? "", body)));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const port = (api.address() as AddressInfo).port;
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, LINKER_EDIT_API: `http://127.0.0.1:${port}`, LINKER_EDIT_TOKEN: "t0ken", ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const answers = new Map<number, (message: { result: Record<string, unknown> }) => void>();
  createInterface({ input: child.stdout! }).on("line", (line) => {
    const message = JSON.parse(line) as { id: number; result: Record<string, unknown> };
    answers.get(message.id)?.(message);
  });
  let id = 0;
  const request = (method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const n = ++id;
      answers.set(n, (message) => resolve(message.result));
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
    });
  const close = () => {
    child.kill();
    api.close();
  };
  return { request, seen, close };
}

describe("linker MCP server", () => {
  it("lists every Resolve tool with its read-only hint, transcribe and the library's tools", async () => {
    const { request, close } = await linker(() => ({}));
    try {
      const { tools } = (await request("tools/list")) as { tools: { name: string; annotations: { readOnlyHint: boolean }; _meta?: Record<string, unknown> }[] };
      expect(tools.map((tool) => tool.name)).toEqual([...RESOLVE_TOOLS.map((tool) => tool.name), "transcribe", "library_search", "library_import", "study_media", "compare_cut", "find_retakes", "save_brief", "add_lesson", "save_example", "read_skill"]);
      expect(tools.find((tool) => tool.name === "library_search")!.annotations.readOnlyHint).toBe(true);
      expect(tools.find((tool) => tool.name === "library_import")!.annotations.readOnlyHint).toBe(false);
      expect(tools.find((tool) => tool.name === "view_frames")!.annotations.readOnlyHint).toBe(true);
      expect(tools.find((tool) => tool.name === "render_timeline")!.annotations.readOnlyHint).toBe(false);
      // Rarely used tools wait behind Claude's tool search.
      const deferred = (tools as { name: string; _meta?: Record<string, unknown> }[]).filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === false);
      expect(deferred.map((tool) => tool.name)).toContain("set_color");
      expect(deferred.map((tool) => tool.name)).not.toContain("add_clips");
    } finally {
      close();
    }
  });

  it("names each tool in the README's How approvals work, in the bullet for how the server approves it", async () => {
    const { request, close } = await linker(() => ({}));
    try {
      const { tools } = (await request("tools/list")) as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
      // The server asks before a Resolve tool of kind write, before the brief's tools its own way, and before the others that aren't read-only.
      const bullet = ({ name, annotations }: (typeof tools)[number]) =>
        isBriefTool(name) ? "Changes to a brief always ask" : (findResolveTool(name)?.kind ?? (annotations.readOnlyHint ? "read" : "write")) === "write" ? "Changes" : "Reads";
      const section = fs.readFileSync(README, "utf8").split(/^## How approvals work$/m)[1]!.split(/^## /m)[0]!;
      const named: Record<string, string[]> = {};
      for (const [, title, text] of section.matchAll(/^- \*\*([^*]+)\*\*(.*(?:\r?\n[ \t]+.*)*)/gm)) {
        if (!["Reads", "Changes", "Changes to a brief always ask"].includes(title!)) continue;
        for (const tool of new Set([...text!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!))) (named[tool] ??= []).push(title!);
      }
      expect(named).toEqual(Object.fromEntries(tools.map((tool) => [tool.name, [bullet(tool)]])));
    } finally {
      close();
    }
  });

  it("lists a graphic project's GIMP tools, a design project's Figma tools, a video project's Resolve tools, and a chat's tools that need no program, each with skills", async () => {
    const names = async (kind: string) => {
      const { request, close } = await linker(() => ({}), { LINKER_EDIT_PROJECT_KIND: kind });
      try {
        return ((await request("tools/list")) as { tools: { name: string }[] }).tools.map((tool) => tool.name);
      } finally {
        close();
      }
    };
    const gimpTools = GRAPHIC_TOOLS.map((tool) => tool.name);
    const resolveTools = [...RESOLVE_TOOLS.map((tool) => tool.name), "transcribe", "library_import"];
    const graphic = await names("graphic");
    const design = await names("design");
    const video = await names("video");
    const chat = await names("chat");
    expect(graphic).toEqual([...gimpTools, "read_skill"]);
    expect(chat).toEqual(["transcribe", "library_search", "study_media", "compare_cut", "find_retakes", "read_skill"]);
    expect(design).toEqual([...FIGMA_TOOLS.map((tool) => tool.name), "read_skill"]);
    for (const other of [graphic, design]) expect(resolveTools.filter((name) => other.includes(name))).toEqual([]);
    expect([graphic.includes("figma_run"), design.includes("list_templates")]).toEqual([false, false]);
    expect(video).toEqual(expect.arrayContaining(resolveTools));
    expect([...gimpTools, "figma_run"].filter((name) => video.includes(name))).toEqual([]);
  });

  it("sends a graphic project's calls with its thread, and refuses a Resolve tool there without asking the server", async () => {
    const { request, seen, close } = await linker(() => ({ text: '{"file":"renders/thumb.png"}', isError: false }), {
      LINKER_EDIT_PROJECT_KIND: "graphic",
      LINKER_EDIT_THREAD: "thread-7",
    });
    try {
      expect(await request("tools/call", { name: "render", arguments: { name: "thumb" } })).toEqual({
        content: [{ type: "text", text: '{"file":"renders/thumb.png"}' }],
        isError: false,
      });
      expect(await request("tools/call", { name: "add_clips", arguments: {} })).toEqual({ content: [{ type: "text", text: "Unknown tool add_clips." }], isError: true });
      await request("tools/call", { name: "read_skill", arguments: { name: "thumbnails" } });
      expect(seen).toEqual([
        { route: "/api/graphic-tool", auth: "Bearer t0ken", body: { tool: "render", input: { name: "thumb" }, thread: "thread-7" } },
        { route: "/api/skill-tool", auth: "Bearer t0ken", body: { tool: "read_skill", input: { name: "thumbnails" }, thread: "thread-7" } },
      ]);
    } finally {
      close();
    }
    // A design project's figma_run, which GIMP has no tool by, goes the same way.
    const design = await linker(() => ({ text: "3", isError: false }), { LINKER_EDIT_PROJECT_KIND: "design", LINKER_EDIT_THREAD: "thread-8" });
    try {
      await design.request("tools/call", { name: "figma_run", arguments: { code: "return 3" } });
      expect(design.seen).toEqual([{ route: "/api/graphic-tool", auth: "Bearer t0ken", body: { tool: "figma_run", input: { code: "return 3" }, thread: "thread-8" } }]);
    } finally {
      design.close();
    }
  });

  it("passes Resolve tools to the Linker-Edit server, and sends the images it names", async () => {
    const image = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-mcp-")), "frame.jpg");
    fs.writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const { request, seen, close } = await linker((_route, body) =>
      body.tool === "view_frames" ? { text: '{"frames":1}', isError: false, images: [image, `${image}.gone`] } : { text: "No.", isError: true },
    );
    try {
      const frames = await request("tools/call", { name: "view_frames", arguments: { frames: [1] } });
      expect(frames).toEqual({
        content: [
          { type: "text", text: '{"frames":1}' },
          { type: "image", data: "/9j/2Q==", mimeType: "image/jpeg" },
        ],
        isError: false,
      });
      expect(await request("tools/call", { name: "create_timeline", arguments: { name: "Cut" } })).toEqual({ content: [{ type: "text", text: "No." }], isError: true });
      await request("tools/call", { name: "library_search", arguments: { kind: "music", query: "upbeat" } });
      expect(seen).toEqual([
        { route: "/api/resolve-tool", auth: "Bearer t0ken", body: { tool: "view_frames", input: { frames: [1] } } },
        { route: "/api/resolve-tool", auth: "Bearer t0ken", body: { tool: "create_timeline", input: { name: "Cut" } } },
        { route: "/api/library-tool", auth: "Bearer t0ken", body: { tool: "library_search", input: { kind: "music", query: "upbeat" } } },
      ]);
    } finally {
      close();
    }
  });
});
