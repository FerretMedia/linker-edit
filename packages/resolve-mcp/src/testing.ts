import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { BootOptions } from "./boot.ts";
import { parseScriptResult, scriptSource, type ResolveConnection } from "./connection.ts";

export const PYTHON = process.platform === "win32" ? "python" : "python3";
export const hasPython = spawnSync(PYTHON, ["--version"]).status === 0;

/** The stand-in DaVinciResolveScript module: a project in the JSON file FAKE_RESOLVE names, and a log of its calls. */
export const FAKE_RESOLVE_MODULE = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "DaVinciResolveScript.py"), "utf8");

// Plays the part of Resolve's run_script: sets `resolve` and `project` from a stand-in scripting module,
// runs the script and prints {"result": …} or {"error": traceback}, as Resolve's MCP server answers.
export const SCRIPT_RUNNER = String.raw`
import json, sys, traceback
import DaVinciResolveScript as d
resolve = d.scriptapp("Resolve")
scope = {"resolve": resolve, "project": resolve.GetProjectManager().GetCurrentProject()}
try:
    exec(sys.stdin.read(), scope)
    print(json.dumps({"result": scope.get("result")}))
except Exception:
    print(json.dumps({"error": traceback.format_exc()}))
`;

/**
 * A connection that runs Linker-Edit's real scripts in this computer's Python against `module`, a stand-in
 * DaVinciResolveScript module. env reaches the module, for state files.
 */
export function pythonConnection(module: string, env: Record<string, string> = {}): ResolveConnection {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-fake-resolve-"));
  fs.writeFileSync(path.join(dir, "DaVinciResolveScript.py"), module);
  return {
    command: PYTHON,
    callTool: async () => {
      throw new Error("pythonConnection only runs scripts.");
    },
    runScript: async <T>(name: string, args?: unknown) => {
      const run = spawnSync(PYTHON, ["-c", SCRIPT_RUNNER], {
        input: scriptSource(name, args),
        encoding: "utf8",
        env: { ...process.env, PYTHONPATH: dir, PYTHONIOENCODING: "utf-8", ...env },
      });
      return parseScriptResult(run.stdout.trim().split("\n").pop() ?? run.stderr) as T;
    },
    close: () => {},
  };
}

export const RESOLVE_IS_UP: BootOptions = { processes: async () => ({ resolve: 900, scriptServer: true }) };

export interface FakeResolve {
  /** A ResolveMCP tool other than run_script; returns its text. */
  tool?: (name: string, args: Record<string, unknown>) => string | Promise<string>;
  /** A Linker-Edit script by name; returns its result or throws a ResolveError. */
  script?: (name: string, args: unknown) => unknown;
}

/** A stand-in for the connection to Resolve's MCP server that records the scripts it was asked to run. */
export function fakeConnection(fake: FakeResolve = {}, command: string | null = "ResolveMCP.exe") {
  const scripts: { name: string; args: unknown; timeout?: number }[] = [];
  const connection: ResolveConnection = {
    command,
    callTool: async (name, args = {}) => {
      if (!fake.tool) throw new Error(`No fake for ${name}.`);
      return fake.tool(name, args);
    },
    runScript: async <T>(name: string, args?: unknown, timeout?: number) => {
      scripts.push({ name, args, timeout });
      if (!fake.script) throw new Error(`No fake for ${name}.`);
      return (await fake.script(name, args)) as T;
    },
    close: () => {},
  };
  return { connection, scripts };
}

export const hasLuajit = spawnSync("luajit", ["-v"]).status === 0;

// Reads a .setting file the way Fusion does, as a Lua table, and prints it as JSON: each table keeps its keys, and a
// table made by a call such as TextPlus { … } or Fuse.Name { … } gets the call's name as __kind. The file sees nothing
// else, so Lua that got into it fails instead of running.
const READ_SETTING = String.raw`
local function kind(name)
  return setmetatable({}, {
    __call = function(_, t) if type(t) == "table" then t.__kind = name end; return t end,
    __index = function(_, part) return kind(name .. "." .. part) end,
  })
end
local env = setmetatable({ ordered = function() return function(t) return t end end }, { __index = function(_, name) return kind(name) end })
local function str(s) return '"' .. (s:gsub('[%c"\\]', function(c) return string.format("\\u%04x", c:byte()) end)) .. '"' end
local function enc(v)
  if type(v) == "table" then
    local parts = {}
    for k, x in pairs(v) do parts[#parts + 1] = str(tostring(k)) .. ":" .. enc(x) end
    return "{" .. table.concat(parts, ",") .. "}"
  elseif type(v) == "string" then return str(v)
  elseif type(v) == "boolean" then return tostring(v)
  else return string.format("%.10g", v) end
end
local chunk = assert(loadstring("return " .. io.read("*a")))
print(enc(setfenv(chunk, env)()))
`;

type SettingInput = { Value?: unknown; SourceOp?: string; Source?: string; Expression?: string };
type Handle = { 1: number; 2: number };
interface SettingTool {
  __kind: string;
  Inputs?: Record<string, SettingInput>;
  KeyFrames?: Record<string, { 1: number; LH?: Handle; RH?: Handle }>;
}

/** The macro in a .setting file: its tools, published inputs and output. */
export function readMacro(setting: string) {
  const run = spawnSync("luajit", ["-e", READ_SETTING], { input: setting, encoding: "utf8" });
  if (run.stderr) throw new Error(run.stderr);
  const file = JSON.parse(run.stdout) as { ActiveTool: string; Tools: Record<string, SettingTool & { Tools: Record<string, SettingTool>; Inputs: Record<string, SettingInput>; Outputs: Record<string, SettingInput> }> };
  const group = file.Tools[file.ActiveTool]!;
  const tools = group.Tools;
  /** An input's value, or its spline's keyframes as [frame, value]. */
  const input = (tool: string, name: string): unknown => {
    const found = tools[tool]?.Inputs?.[name];
    if (found?.SourceOp && tools[found.SourceOp]?.__kind === "BezierSpline") return keys(found.SourceOp);
    return found?.Value;
  };
  const keys = (spline: string) =>
    Object.entries(tools[spline]!.KeyFrames!)
      .map(([frame, key]) => [Number(frame), key[1]] as [number, number])
      .sort((a, b) => a[0] - b[0]);
  /** The spline that animates an input. */
  const spline = (tool: string, name: string) => tools[tools[tool]!.Inputs![name]!.SourceOp!]!;
  return { active: file.ActiveTool, group, tools, input, keys, spline };
}

/** What a macro's connections, published inputs and output read that isn't one of its tools: nothing when it's wired whole. */
export function unwired({ tools, group }: ReturnType<typeof readMacro>): string[] {
  const reads = [
    ...Object.entries(tools).flatMap(([name, tool]) => Object.entries(tool.Inputs ?? {}).flatMap(([input, value]) => (value.SourceOp ? [[`${name}.${input}`, value.SourceOp]] : []))),
    ...Object.entries(group.Inputs).map(([name, published]) => [`published ${name}`, published.SourceOp]),
    ["the output", group.Outputs.MainOutput1?.SourceOp],
  ];
  return reads.filter(([, tool]) => !tool || !tools[tool]).map(([where, tool]) => `${where} reads ${tool}`);
}
