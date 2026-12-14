// figma-mcp: Linker-Edit's Figma tools as an MCP server of their own, for Claude Code, Codex, T3 Code or any agent.
// The agent works in the Figma file the user ran figma-mcp's plugin in last. The plugin is written to
// ~/.figma-mcp/plugin for the user to import once, and connects to this server on 127.0.0.1. Renders and exports go
// to one folder, the one named after it or else the one it starts in.
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { serveMcp } from "@linker-edit/gimp-mcp/mcp.ts";
import { createFigmaBridge } from "./bridge.ts";
import { writeFigmaPlugin, type FigmaPluginName } from "./plugin.ts";
import { FIGMA_TOOLS, runFigmaTool } from "./tools.ts";

const PLUGIN: FigmaPluginName = { name: "figma-mcp", id: "figma-mcp" };
// One folder up from src/ and dist/ alike. A release writes its version there, outside the bundle.
const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
const dir = path.resolve(process.argv[2] ?? ".");
const port = Number(process.env.FIGMA_MCP_PORT) || 4321;
const manifest = path.join(os.homedir(), ".figma-mcp", "plugin", "manifest.json");

const bridge = createFigmaBridge({ token: writeFigmaPlugin(path.dirname(manifest), { port, version, plugin: PLUGIN }), name: PLUGIN.name });

// The plugin's window opens it with no web page's origin. Its token proves the rest.
const server = http.createServer((_req, res) => res.writeHead(404).end());
server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  if ((req.url ?? "/").split("?")[0] !== "/figma" || (origin !== undefined && origin !== "null")) socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  else bridge.upgrade(req, socket, head);
});

// One figma-mcp has the port at a time, and another takes it once it's free: each tool call tries again.
let listening: Promise<void> | null = null;
function listen(): Promise<void> {
  listening ??= new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  }).catch((error: unknown) => {
    listening = null;
    throw error;
  });
  return listening;
}
listen().catch(() => {});

const INSTRUCTIONS = `These tools make and change graphics in a Figma file: thumbnails, social posts, banners. A graphic is a frame on the file's current page. They work in the file the user ran figma-mcp's plugin in last, in Figma desktop on this computer, where the user sees each change as you make it. Renders and exports go to ${dir}: renders/<graphic>.png and exports/.

1. Read a graphic's layers (graphic_layers) before you change it.
2. Render (render) and look at the result before you export. Fix what you see and render again.
3. Export (export) once the render looks right, as PNG unless the user asks for another format.
4. When a tool says no Figma file is connected, tell the user what it says, and stop.`;

async function call(name: string, input: Record<string, unknown>) {
  try {
    await listen();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { text: `figma-mcp can't take port ${port}, where its plugin connects (${why}). Another agent's figma-mcp most likely has it: close that one, or set FIGMA_MCP_PORT for this one.`, isError: true };
  }
  const file = bridge.files().at(-1);
  if (!file) {
    return {
      text: `No Figma file is connected. Ask the user to open the file in Figma desktop and run figma-mcp's plugin in it (Plugins, Development, figma-mcp). The first time, they import it: Plugins, Development, Import plugin from manifest, then ${manifest}.`,
      isError: true,
    };
  }
  return runFigmaTool(name, input, { projectDir: dir, file: file.file, bridge });
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));

await serveMcp({
  name: "figma",
  version,
  instructions: INSTRUCTIONS,
  tools: FIGMA_TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })),
  call,
});
bridge.close();
server.close();
process.exit(0);
