// The "linker" MCP server agents get: Linker-Edit's own Resolve tools, transcription and the library, in a graphic
// project its GIMP tools, in a graphic design project its Figma tools, or in a chat what needs no program; all get skills. It runs as the agent's child process and hands each call to the Linker-Edit server, which
// owns the one connection to Resolve and the one GIMP, asks the user before changes, and owns the GPU queue and the
// transcript cache.
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { parseProjectKind, PROJECT_KINDS, type WorksIn } from "../../shared/project-kind.ts";
import { BRIEF_TOOLS, isBriefTool } from "../collections/tools.ts";
import { FIGMA_TOOLS } from "@linker-edit/figma-mcp/tools.ts";
import { GRAPHIC_TOOLS, isGraphicTool } from "@linker-edit/gimp-mcp/tools.ts";
import { isLibraryTool, LIBRARY_SEARCH, LIBRARY_TOOLS } from "../library/tools.ts";
import { isStudyTool, STUDY_TOOLS } from "../study/study.ts";
import { READ_SKILL, READ_SKILL_TOOL } from "../skills/skills.ts";
import { CORE_TOOLS, RESOLVE_TOOLS } from "@linker-edit/resolve-mcp/tools.ts";
import { postApi } from "./api.ts";

const TRANSCRIBE = {
  name: "transcribe",
  description:
    "Transcribe the speech in media files on this machine, with word timings. Pass absolute file paths (a clip's file_path from list_media). Transcripts are cached, so asking again for an unchanged file returns at once. Returns each transcript with [start-end] times in seconds from the start of the file, and the path of a JSON file with per-word times.",
  inputSchema: {
    type: "object",
    properties: {
      files: { type: "array", items: { type: "string" }, description: "Absolute paths of video or audio files." },
      language: {
        type: "string",
        description: 'Spoken language as a Whisper code such as "en" or "nl". Leave out to detect it per file.',
      },
    },
    required: ["files"],
  },
  annotations: { readOnlyHint: true },
};

/** The tools an agent gets, by the program its project works in. */
const TOOLS_IN: Record<WorksIn, { name: string }[]> = {
  resolve: [
    ...RESOLVE_TOOLS.map(({ name, description, inputSchema, kind }) => ({
      name,
      description,
      inputSchema,
      annotations: { readOnlyHint: kind === "read", destructiveHint: false },
      // Claude loads this server's tools up front; these wait behind its tool search.
      ...(CORE_TOOLS.has(name) ? {} : { _meta: { "anthropic/alwaysLoad": false } }),
    })),
    TRANSCRIBE,
    ...LIBRARY_TOOLS,
    ...STUDY_TOOLS,
    ...BRIEF_TOOLS,
    READ_SKILL_TOOL,
  ],
  gimp: [...GRAPHIC_TOOLS.map(({ run, ...tool }) => tool), READ_SKILL_TOOL],
  figma: [...FIGMA_TOOLS.map(({ run, ...tool }) => tool), READ_SKILL_TOOL],
};

/** A chat's, which works in no program: what needs none. */
const NO_PROGRAM = [TRANSCRIBE, ...LIBRARY_TOOLS.filter((tool) => tool.name === LIBRARY_SEARCH), ...STUDY_TOOLS, READ_SKILL_TOOL];

const WORKS_IN = PROJECT_KINDS[parseProjectKind({ kind: process.env.LINKER_EDIT_PROJECT_KIND })].worksIn;
const TOOLS = WORKS_IN ? TOOLS_IN[WORKS_IN] : NO_PROGRAM;
/** Named in every call, so the Linker-Edit server knows whose turn it is: a graphic turn runs beside one in Resolve. */
const THREAD = process.env.LINKER_EDIT_THREAD || undefined;

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

/** An image file the Linker-Edit server made on this computer, as MCP image content for the agent to see. */
function imageContent(file: string) {
  const mimeType = MIME[path.extname(file).toLowerCase()];
  if (!mimeType || !fs.existsSync(file)) return [];
  return [{ type: "image", data: fs.readFileSync(file).toString("base64"), mimeType }];
}

type Message = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: Record<string, unknown> };

function send(message: object) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

type Reply = { text: string; isError: boolean; images?: string[] };

async function post(route: string, body: object): Promise<Reply> {
  try {
    const response = await postApi(route, THREAD ? { ...body, thread: THREAD } : body);
    const parsed = JSON.parse(response.text) as { text?: string; isError?: boolean; error?: string; images?: string[] };
    if (response.status !== 200) return { text: parsed.error ?? response.text, isError: true };
    return { text: parsed.text ?? "", isError: parsed.isError === true, ...(parsed.images ? { images: parsed.images } : {}) };
  } catch (error) {
    return { text: `Linker-Edit isn't reachable: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
}

async function callTool(name: unknown, args: Record<string, unknown>): Promise<Reply> {
  if (!TOOLS.some((tool) => tool.name === name)) return { text: `Unknown tool ${String(name)}.`, isError: true };
  // The server runs them in the program the turn's project is made in.
  if (typeof name === "string" && (isGraphicTool(name) || FIGMA_TOOLS.some((tool) => tool.name === name))) return post("/api/graphic-tool", { tool: name, input: args });
  if (name === TRANSCRIBE.name) {
    const files = Array.isArray(args.files) ? args.files.filter((file): file is string => typeof file === "string") : [];
    if (files.length === 0) return { text: "Pass at least one file path in files.", isError: true };
    return post("/api/transcribe", { files, language: typeof args.language === "string" ? args.language : undefined });
  }
  if (RESOLVE_TOOLS.some((tool) => tool.name === name)) return post("/api/resolve-tool", { tool: name, input: args });
  if (typeof name === "string" && isLibraryTool(name)) return post("/api/library-tool", { tool: name, input: args });
  if (typeof name === "string" && isStudyTool(name)) return post("/api/study-tool", { tool: name, input: args });
  if (typeof name === "string" && isBriefTool(name)) return post("/api/brief-tool", { tool: name, input: args });
  if (name === READ_SKILL) return post("/api/skill-tool", { tool: name, input: args });
  return { text: `Unknown tool ${String(name)}.`, isError: true };
}

async function handle(message: Message) {
  if (message.id === undefined) return;
  switch (message.method) {
    case "initialize":
      send({
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "linker-edit", version: process.env.LINKER_EDIT_VERSION || "0.0.0" },
        },
      });
      break;
    case "ping":
      send({ id: message.id, result: {} });
      break;
    case "tools/list":
      send({ id: message.id, result: { tools: TOOLS } });
      break;
    case "tools/call": {
      const { text, isError, images = [] } = await callTool(message.params?.name, (message.params?.arguments as Record<string, unknown>) ?? {});
      send({ id: message.id, result: { content: [{ type: "text", text }, ...images.flatMap(imageContent)], isError } });
      break;
    }
    default:
      send({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  try {
    void handle(JSON.parse(line) as Message);
  } catch {
    send({ id: null, error: { code: -32700, message: "Parse error" } });
  }
});
