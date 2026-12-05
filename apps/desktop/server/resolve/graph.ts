// A FusionGraph: Fusion tools as JSON, the one way Linker-Edit puts anything into Fusion. The agent writes one with
// add_fusion or save_design, and fusion.ts compiles text designs into one. build() makes it the steps place_fusion.py
// builds it with in a comp, tool by tool. serialize() makes it a macro for Resolve's Effects library, the .setting format
// Blackmagic's own templates use: a GroupOperator holding the tools, with the published controls in the Inspector.
// Every value is written by us, so no text in a graph becomes Lua.
//
// A tool's type is Fusion's RegID and its inputs are Fusion's input ids, unchecked here: no list of every Fusion tool
// exists offline, and Reactor's are as good. place_fusion.py says which ones Fusion didn't take.

/** The pace of a keyframe's way to the next one. */
export type Ease = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "overshoot";
const EASES = ["linear", "ease_in", "ease_out", "ease_in_out", "overshoot"] as const satisfies readonly Ease[];

/** A position as Fusion has it: shares of the width and the height, from the bottom left. */
export type Point = [number, number];
type Key<V> = [frame: number, value: V] | [frame: number, value: V, ease: Ease];
type Rgba = [number, number, number, number];

export type Value =
  | number
  | string
  | Point
  /** Another tool's output; MediaIn1 is the clip's own picture. */
  | { from: string; output?: string }
  /** One of a list of choices, such as a Merge's ApplyMode. */
  | { fuid: string }
  /** Keyframes, frames counted from the clip's first; serialize() makes the BezierSpline, or an XYPath for points. */
  | { keys: Key<number>[] | Key<Point>[]; ease?: Ease }
  | { expression: string; value?: number | Point }
  /** A Background's or FastNoise's gradient: colors at positions from 0 to 1. */
  | { gradient: [number, Rgba][] }
  /** A PolylineMask's shape: points around its Center. */
  | { polyline: Point[]; closed?: boolean };

export interface GraphTool {
  type: string;
  inputs: Record<string, Value>;
}

/** An input, or a row of them such as a color's four, in the Inspector under a name. */
export interface Control {
  tool: string;
  input: string | string[];
  name: string;
}

export interface FusionGraph {
  tools: Record<string, GraphTool>;
  /** The tool whose output is the macro's. */
  output: string;
  controls: Control[];
}

/** The clip's picture, for a graph that is a clip's effect: its comp's MediaIn1. */
export const PICTURE = "MediaIn1";
// Names the comps a graph goes into have already: a Text+ title's Template, and MediaIn1 and MediaOut1.
const TAKEN = new Set([PICTURE, "MediaOut1", "Template"]);
// The PipeRouter inside the macro that hands the picture to every tool that reads it.
const ROUTER = "ClipIn";

// What is known of tools by their RegID, from Blackmagic's own .setting files: the output other tools read when it
// isn't Output, and which tools are modifiers, which feed an input rather than show in the node view.
const OUTPUTS: Record<string, string> = {
  ...Object.fromEntries(["RectangleMask", "EllipseMask", "PolylineMask", "TriangleMask", "BitmapMask", "MultiPoly"].map((type) => [type, "Mask"])),
  ...Object.fromEntries(
    ["BezierSpline", "XYPath", "PublishText", "PublishNumber", "PublishPoint", "PublishFuID", "PerturbNumber", "PerturbPoint", "PerturbPolyLine", "LUTBezier", "LUTLookup"].map(
      (type) => [type, "Value"],
    ),
  ),
  ...Object.fromEntries(
    ["MtlBlinn", "MtlPhong", "MtlWard", "MtlReflect", "MtlCookTorrance", "MtlChanBool", "MtlMerge3D", "BumpMap", "SphereMap", "Texture2DOperator", "TextureTransformOperator", "FalloffOperator"].map(
      (type) => [type, "MaterialOutput"],
    ),
  ),
  StyledTextFollower: "StyledText",
  TextScramble: "ScrambledText",
  KeyStretcher: "Result",
  KeyStretcherMod: "Result",
  Calculation: "Result",
  PolyPath: "Position",
  Vector: "Position",
  // Also X and Y, for a number.
  Shake: "Position",
  Duplicate3D: "Data3D",
  Replicate3D: "Data3D",
};
const MODIFIERS = new Set([...Object.keys(OUTPUTS).filter((type) => OUTPUTS[type] === "Value"), "StyledTextFollower", "TextScramble", "KeyStretcherMod", "Calculation", "PolyPath", "Vector", "Shake"]);
// Generators render at the timeline's size, for up to this many frames, unless the graph says otherwise.
const GENERATORS = new Set(["Background", "TextPlus", "FastNoise", "Plasma", "DaySky", "sRender", "pRender", "Renderer3D"]);
const GENERATOR_DEFAULTS = { UseFrameFormatSettings: 1, GlobalOut: 20000 };
// Inputs whose text Fusion keeps as StyledText { Value = … }.
const STYLED_TEXT: Record<string, string> = { StyledTextFollower: "Text" };

const outputOf = (type: string) => OUTPUTS[type] ?? "Output";

// The graph, parsed: what the agent passed, checked before anything is written or placed.

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// A RegID is Fusion's own (TextPlus), a Fuse's (Fuse.Name) or an OpenFX plugin's (ofx.com.vendor.Name). It is written
// as Lua code, so it can't be a Lua global that does something when called.
const REGID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
const LUA_KEYWORDS = new Set("and break do else elseif end false for function if in local nil not or repeat return then true until while".split(" "));
const LUA_GLOBALS = new Set(
  "assert collectgarbage coroutine debug dofile error gcinfo getfenv getmetatable io ipairs jit load loadfile loadstring math module newproxy next os package pairs pcall print rawequal rawget rawset require select setfenv setmetatable string table tonumber tostring type unpack xpcall bit ffi bmd fu fusion app comp composition self eyeon".split(
    " ",
  ),
);
const isRegId = (type: unknown): type is string =>
  typeof type === "string" && REGID.test(type) && !LUA_GLOBALS.has(type.split(".")[0]!) && !type.split(".").some((part) => LUA_KEYWORDS.has(part));
const INPUT_ID = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const MAX_TOOLS = 200;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isPoint = (value: unknown): value is Point => Array.isArray(value) && value.length === 2 && value.every(isNumber);
const isEase = (value: unknown): value is Ease => EASES.includes(value as Ease);

// Fusion expressions are Lua. One may read inputs, time and the comp's frames, and call Fusion's own functions, but
// never call anything else: no method calls (a:b()), no calls on a member (comp.Execute()), no indexing or tables.
const CALLABLE = new Set(
  "Point Text iif abs acos asin atan atan2 ceil cos deg exp floor fmod frexp ldexp log log10 max min mod modf pow rad random sin sqrt tan".split(" "),
);

/** Why an expression can't be one, or null when it can. */
function expressionProblem(expression: string): string | null {
  if (!expression.trim() || expression.length > 2000) return "is an expression up to 2000 characters";
  const tokens = expression.match(/"[^"\\\n]*"|'[^'\\\n]*'|[A-Za-z_][A-Za-z0-9_]*|\d+(\.\d*)?([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?|\.\.|[=~<>]=|\s+|./g) ?? [];
  const words = tokens.filter((token) => !/^\s+$/.test(token));
  for (const [i, token] of words.entries()) {
    const before = words[i - 1];
    const word = (text?: string) => !!text && /^[A-Za-z_]/.test(text);
    if (/^[[\]{}:;#\\`$@]$/.test(token) || token === "=") return `can't use ${token}: an expression reads inputs and calls Fusion's math functions`;
    if (token === "function" || token === "end") return "can't define a function";
    if (token === "(" && word(before) && (!CALLABLE.has(before!) || words[i - 2] === ".")) {
      return `can't call ${before}: only ${[...CALLABLE].join(", ")}`;
    }
    if (token === "(" && before === ")") return "can't call what a call returns";
    if (token === '"' || token === "'") return "has a string that isn't closed, or has a backslash in it";
    if (/^["']/.test(token) && (word(before) || before === ")")) return "can't call anything with a string";
  }
  return null;
}

class Problems {
  readonly list: string[] = [];
  /** Notes a problem; undefined, for the value that isn't one. */
  add(path: string, problem: string): undefined {
    this.list.push(`${path} ${problem}`);
    return undefined;
  }
}

function parseKeys(raw: Record<string, unknown>, path: string, problems: Problems): Value | undefined {
  const { keys, ease, ...rest } = raw;
  if (Object.keys(rest).length) return problems.add(path, `has keys and ${Object.keys(rest).join(", ")}: keyframes are {"keys": [[frame, value], …], "ease": …}`);
  if (ease !== undefined && !isEase(ease)) return problems.add(`${path}.ease`, `is one of ${EASES.join(", ")}`);
  if (!Array.isArray(keys) || keys.length === 0) return problems.add(`${path}.keys`, "is a list of [frame, value] or [frame, value, ease]");
  const points = isPoint((keys[0] as unknown[] | undefined)?.[1]);
  let last = -1;
  for (const [i, key] of keys.entries()) {
    const ok =
      Array.isArray(key) &&
      (key.length === 2 || (key.length === 3 && isEase(key[2]))) &&
      Number.isInteger(key[0]) &&
      key[0] > last &&
      (points ? isPoint(key[1]) : isNumber(key[1]));
    if (!ok) {
      return problems.add(
        `${path}.keys[${i}]`,
        `is [frame, ${points ? "[x, y]" : "number"}] or [frame, value, ease]: whole frames from 0, each after the one before, every value ${points ? "a point" : "a number"}`,
      );
    }
    last = key[0] as number;
  }
  return { keys: keys as Key<number>[] | Key<Point>[], ...(ease ? { ease } : {}) };
}

function parseValue(raw: unknown, path: string, tools: Record<string, unknown>, problems: Problems): Value | undefined {
  if (isNumber(raw)) return raw;
  if (typeof raw === "string") return raw.length <= 10_000 ? raw : problems.add(path, "is text up to 10000 characters");
  if (isPoint(raw)) return [raw[0], raw[1]];
  if (!isObject(raw)) return problems.add(path, "is a number, text, a point [x, y], or an object: from, fuid, keys, expression, gradient or polyline");
  const kinds = ["from", "fuid", "keys", "expression", "gradient", "polyline"].filter((key) => key in raw);
  if (kinds.length !== 1) return problems.add(path, `has one of from, fuid, keys, expression, gradient or polyline${kinds.length ? `, not ${kinds.join(" and ")}` : ""}`);
  const extra = (allowed: string[]) => Object.keys(raw).filter((key) => !allowed.includes(key));
  switch (kinds[0]) {
    case "from": {
      const { from, output } = raw;
      if (extra(["from", "output"]).length) return problems.add(path, `has from and ${extra(["from", "output"]).join(", ")}`);
      if (typeof from !== "string" || !(Object.hasOwn(tools, from) || from === PICTURE)) {
        return problems.add(`${path}.from`, `is a tool in this graph, or ${PICTURE} for the clip's picture; there is no tool "${String(from)}"`);
      }
      if (output !== undefined && !(typeof output === "string" && INPUT_ID.test(output))) return problems.add(`${path}.output`, "is an output id such as Output, Mask or Value");
      return { from, ...(output !== undefined ? { output } : {}) };
    }
    case "fuid":
      return typeof raw.fuid === "string" && raw.fuid.trim() && raw.fuid.length <= 200 && extra(["fuid"]).length === 0
        ? { fuid: raw.fuid }
        : problems.add(path, 'is {"fuid": "Screen"}: one of the choices the input has');
    case "keys":
      return parseKeys(raw, path, problems);
    case "expression": {
      const { expression, value } = raw;
      if (extra(["expression", "value"]).length) return problems.add(path, `has expression and ${extra(["expression", "value"]).join(", ")}`);
      const problem = typeof expression === "string" ? expressionProblem(expression) : "is text";
      if (problem) return problems.add(`${path}.expression`, problem);
      if (value !== undefined && !isNumber(value) && !isPoint(value)) return problems.add(`${path}.value`, "is a number or a point: what it starts as");
      return { expression: expression as string, ...(value !== undefined ? { value: value as number | Point } : {}) };
    }
    case "gradient": {
      const stops = raw.gradient;
      const ok =
        extra(["gradient"]).length === 0 &&
        Array.isArray(stops) &&
        stops.length >= 2 &&
        stops.every((stop) => Array.isArray(stop) && stop.length === 2 && isNumber(stop[0]) && stop[0] >= 0 && stop[0] <= 1 && Array.isArray(stop[1]) && stop[1].length === 4 && stop[1].every(isNumber));
      return ok ? { gradient: stops as [number, Rgba][] } : problems.add(path, "is {\"gradient\": [[position 0 to 1, [red, green, blue, alpha]], …]} with two stops or more");
    }
    default: {
      const { polyline, closed } = raw;
      const ok = extra(["polyline", "closed"]).length === 0 && Array.isArray(polyline) && polyline.length >= 2 && polyline.every(isPoint) && (closed === undefined || typeof closed === "boolean");
      return ok ? { polyline: polyline as Point[], ...(closed !== undefined ? { closed } : {}) } : problems.add(path, 'is {"polyline": [[x, y], …], "closed": true} with two points or more');
    }
  }
}

const sources = (tool: GraphTool) => Object.values(tool.inputs).flatMap((value) => (isObject(value) && "from" in value ? [value.from as string] : []));

/** The graph an agent passed, checked: names, types, values, references that resolve, no cycles. Throws every problem at once. */
export function parseGraph(raw: unknown): FusionGraph {
  const problems = new Problems();
  if (!isObject(raw)) throw new Error('graph is an object: {"tools": {"Name": {"type": "Background", "inputs": {…}}}, "output": "Name"}.');
  const { tools: rawTools, output, controls: rawControls, ...rest } = raw;
  if (Object.keys(rest).length) problems.add("graph", `has tools, output and controls, not ${Object.keys(rest).join(", ")}`);
  const toolsIn = isObject(rawTools) ? rawTools : {};
  const names = Object.keys(toolsIn);
  if (!isObject(rawTools) || names.length === 0 || names.length > MAX_TOOLS) problems.add("tools", `is an object of 1 to ${MAX_TOOLS} tools by name`);

  const tools: Record<string, GraphTool> = {};
  for (const name of names) {
    const path = `tools.${name}`;
    if (!NAME.test(name) || LUA_KEYWORDS.has(name)) problems.add(path, "isn't a name: a letter, then letters, digits or _, up to 64");
    else if (TAKEN.has(name) || name === ROUTER) problems.add(path, `has a name the comp uses; ${[...TAKEN, ROUTER].join(", ")} are taken`);
    const tool = toolsIn[name];
    if (!isObject(tool)) {
      problems.add(path, 'is {"type": RegID, "inputs": {…}}');
      continue;
    }
    const { type, inputs = {}, ...extra } = tool;
    if (Object.keys(extra).length) problems.add(path, `has type and inputs, not ${Object.keys(extra).join(", ")}`);
    if (!isRegId(type)) {
      problems.add(`${path}.type`, "is a Fusion RegID such as TextPlus, Background, Merge or Fuse.Name");
      continue;
    }
    if (!isObject(inputs)) {
      problems.add(`${path}.inputs`, "is an object of input ids and values");
      continue;
    }
    const parsed: Record<string, Value> = {};
    for (const [id, value] of Object.entries(inputs)) {
      if (!INPUT_ID.test(id)) problems.add(`${path}.inputs.${id}`, "isn't an input id such as Center, TopLeftRed or Transform3DOp.Translate.X");
      const got = parseValue(value, `${path}.inputs.${id}`, toolsIn, problems);
      if (got !== undefined) parsed[id] = got;
    }
    tools[name] = { type, inputs: parsed };
  }

  if (typeof output !== "string" || !Object.hasOwn(tools, output)) problems.add("output", "is the name of the tool whose output is the graph's");

  const controls: Control[] = [];
  if (rawControls !== undefined && !Array.isArray(rawControls)) problems.add("controls", 'is a list of {"tool", "input", "name"}');
  for (const [i, control] of (Array.isArray(rawControls) ? rawControls : []).entries()) {
    const path = `controls[${i}]`;
    const { tool, input, name, ...extra } = isObject(control) ? control : ({} as Record<string, unknown>);
    const inputs = Array.isArray(input) ? input : [input];
    const ok =
      isObject(control) &&
      Object.keys(extra).length === 0 &&
      typeof tool === "string" &&
      Object.hasOwn(tools, tool) &&
      inputs.length > 0 &&
      inputs.every((id) => typeof id === "string" && INPUT_ID.test(id)) &&
      typeof name === "string" &&
      name.trim().length > 0 &&
      name.length <= 60;
    if (!ok) problems.add(path, 'is {"tool": a tool in the graph, "input": an input id or a list of them (a color\'s four), "name": what the Inspector calls it}');
    else if (controls.some((other) => other.name.toLowerCase() === name.trim().toLowerCase())) problems.add(path, `has the name "${name}" twice`);
    else controls.push({ tool, input: Array.isArray(input) ? (input as string[]) : (input as string), name: name.trim() });
  }

  if (!problems.list.length) {
    const cycle = findCycle(tools);
    if (cycle) problems.add("tools", `loop: ${cycle.join(" → ")}. A tool can't read its own output, even through others`);
  }
  if (problems.list.length) throw new Error(`The graph isn't one: ${problems.list.join(". ")}.`);
  return { tools, output: output as string, controls };
}

function findCycle(tools: Record<string, GraphTool>): string[] | null {
  const state = new Map<string, "open" | "done">();
  const visit = (name: string, path: string[]): string[] | null => {
    if (state.get(name) === "done" || !Object.hasOwn(tools, name)) return null;
    if (state.get(name) === "open") return [...path.slice(path.indexOf(name)), name];
    state.set(name, "open");
    for (const source of sources(tools[name]!)) {
      const found = visit(source, [...path, name]);
      if (found) return found;
    }
    state.set(name, "done");
    return null;
  };
  for (const name of Object.keys(tools)) {
    const found = visit(name, []);
    if (found) return found;
  }
  return null;
}

/** The graph reads the clip's picture, so it is a clip's effect. */
export const readsPicture = (graph: FusionGraph) => Object.values(graph.tools).some((tool) => sources(tool).includes(PICTURE));

const keysOf = (value: Value): Key<number | Point>[] | null => (isObject(value) && "keys" in value ? (value.keys as Key<number | Point>[]) : null);

/** The frames the graph has keyframes at, from its first. */
export const keyFrames = (graph: FusionGraph) =>
  [...new Set(Object.values(graph.tools).flatMap((tool) => Object.values(tool.inputs).flatMap((value) => (keysOf(value) ?? []).map((key) => key[0]))))].sort((a, b) => a - b);

/** Throws when a keyframe is past the clip's last frame. */
export function checkKeys(graph: FusionGraph, frames: number) {
  const late = Object.entries(graph.tools).flatMap(([name, tool]) =>
    Object.entries(tool.inputs).flatMap(([id, value]) => (keysOf(value) ?? []).filter((key) => key[0] > frames).map((key) => `${name}.${id} at ${key[0]}`)),
  );
  if (late.length) throw new Error(`Keyframes past the clip's end, frame ${frames}: ${late.join(", ")}. Frames count from the clip's first, 0.`);
}

/** The graph with its published controls set to these values, by the controls' names; a row of inputs takes a list. */
export function withValues(graph: FusionGraph, values: unknown): FusionGraph {
  if (values === undefined) return graph;
  const names = graph.controls.map((control) => control.name).join(", ") || "none";
  if (!isObject(values)) throw new Error(`values is an object of control names and values. Its controls: ${names}.`);
  const problems = new Problems();
  const tools = structuredClone(graph.tools);
  for (const [name, raw] of Object.entries(values)) {
    const control = graph.controls.find((each) => each.name.toLowerCase() === name.toLowerCase());
    if (!control) {
      problems.add(`values.${name}`, `isn't a control; they are ${names}`);
      continue;
    }
    const inputs = Array.isArray(control.input) ? control.input : [control.input];
    const given = inputs.length === 1 ? [raw] : raw;
    if (!Array.isArray(given) || given.length !== inputs.length) {
      problems.add(`values.${name}`, `is a list of ${inputs.length} values, for ${inputs.join(", ")}`);
      continue;
    }
    inputs.forEach((id, i) => {
      const value = parseValue(given[i], `values.${name}`, tools, problems);
      if (value !== undefined) tools[control.tool]!.inputs[id] = value;
    });
  }
  const cycle = findCycle(tools);
  if (cycle) problems.add("values", `make a loop: ${cycle.join(" → ")}`);
  if (problems.list.length) throw new Error(`${problems.list.join(". ")}.`);
  return { ...graph, tools };
}

// The .setting file: Fusion's settings format, a Lua table.

/** A Lua string: Fusion reads .setting files as Lua 5.1, which has no \u escapes. */
const luaString = (text: string) =>
  `"${text.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, "\\n").replace(/[\x00-\x1f\x7f]/g, (c) => `\\${String(c.charCodeAt(0)).padStart(3, "0")}`)}"`;
const luaKey = (id: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(id) && !LUA_KEYWORDS.has(id) ? id : `[${luaString(id)}]`);
const luaPoint = ([x, y]: Point) => `{ ${x}, ${y} }`;

// Cubic Bézier handles for each pace, as shares of a move's time and distance: [x1, y1, x2, y2].
const CURVES: Record<Ease, [number, number, number, number]> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3],
  ease_in: [1 / 3, 0, 2 / 3, 1 / 3],
  ease_out: [1 / 3, 2 / 3, 2 / 3, 1],
  ease_in_out: [1 / 3, 0, 2 / 3, 1],
  overshoot: [0.34, 1.56, 0.64, 1],
};

const round = (value: number, places = 5) => Number(value.toFixed(places));

/** Each key's Bézier handles, as [frame, value]: each segment at the pace of the key it leaves. */
function handlesOf(keys: Key<number>[], ease: Ease = "linear") {
  const handles = keys.map(() => ({}) as { lh?: Point; rh?: Point });
  keys.forEach(([frame, value, pace], i) => {
    const after = keys[i + 1];
    if (!after) return;
    const [x1, y1, x2, y2] = CURVES[pace ?? ease];
    const time = after[0] - frame;
    const change = after[1] - value;
    handles[i]!.rh = [round(frame + x1 * time, 3), round(value + y1 * change)];
    handles[i + 1]!.lh = [round(frame + x2 * time, 3), round(value + y2 * change)];
  });
  return handles;
}

/** A BezierSpline through the keys, each segment at the pace of the key it leaves. */
function spline(name: string, keys: Key<number>[], ease: Ease = "linear"): string {
  const handles = handlesOf(keys, ease);
  const handle = (label: string, at?: Point) => (at ? `, ${label} = ${luaPoint(at)}` : "");
  return [
    `\t\t\t\t${name} = BezierSpline {`,
    "\t\t\t\t\tSplineColor = { Red = 240, Green = 105, Blue = 156 },",
    "\t\t\t\t\tNameSet = true,",
    "\t\t\t\t\tKeyFrames = {",
    ...keys.map(([frame, value], i) => `\t\t\t\t\t\t[${frame}] = { ${round(value)}${handle("LH", handles[i]!.lh)}${handle("RH", handles[i]!.rh)} },`),
    "\t\t\t\t\t},",
    "\t\t\t\t},",
  ].join("\n");
}

export interface Serialized {
  /** The .setting file. */
  setting: string;
  /** Its GroupOperator's name. */
  macro: string;
  /** Each tool in the macro and the input ids it sets, for place_fusion.py to check that Fusion has them. */
  expect: Record<string, string[]>;
}

/**
 * The graph as a macro named `name`: its tools in a GroupOperator, laid out left to right, keyframes as BezierSplines
 * (an XYPath for points), a ClipIn PipeRouter on MainInput1 when it reads the clip's picture, and its controls in the
 * Inspector. Throws when a name the macro needs is a tool's.
 */
export function serialize(graph: FusionGraph, name: string): Serialized {
  const written: string[] = [];
  const expect: Record<string, string[]> = {};
  const made: string[] = [name];
  const picture = readsPicture(graph);
  if (picture) made.push(ROUTER);
  const positions = layout(graph);

  const tool = (toolName: string, type: string, inputs: [string, string][], attributes: string[] = []) => {
    expect[toolName] = inputs.map(([id]) => id);
    const cell = toolName === ROUTER ? ([0, 0] as Point) : positions.get(toolName);
    const at = cell && [110 * cell[0], 50 * cell[1]];
    written.push(
      [
        `\t\t\t\t${toolName} = ${type} {`,
        ...["NameSet = true,", ...attributes].map((line) => `\t\t\t\t\t${line}`),
        "\t\t\t\t\tInputs = {",
        ...inputs.map(([id, input]) => `\t\t\t\t\t\t${luaKey(id)} = Input { ${input} },`),
        "\t\t\t\t\t},",
        ...(at ? [`\t\t\t\t\tViewInfo = OperatorInfo { Pos = { ${at[0]}, ${at[1]} } },`] : []),
        "\t\t\t\t},",
      ].join("\n"),
    );
  };
  const wire = (from: string, output: string) => `SourceOp = ${luaString(from)}, Source = ${luaString(output)},`;
  const keyed = (toolName: string, id: string, value: { keys: Key<number>[] | Key<Point>[]; ease?: Ease }) => {
    const modifier = `${toolName}${id.replace(/\W/g, "")}`;
    if (isPoint(value.keys[0]![1])) {
      const keys = value.keys as Key<Point>[];
      const axis = (i: 0 | 1) => keys.map(([frame, point, pace]) => (pace ? [frame, point[i], pace] : [frame, point[i]]) as Key<number>);
      made.push(modifier, `${modifier}X`, `${modifier}Y`);
      written.push(spline(`${modifier}X`, axis(0), value.ease), spline(`${modifier}Y`, axis(1), value.ease));
      tool(modifier, "XYPath", [["X", wire(`${modifier}X`, "Value")], ["Y", wire(`${modifier}Y`, "Value")]], PATH);
    } else {
      made.push(modifier);
      written.push(spline(modifier, value.keys as Key<number>[], value.ease));
    }
    return wire(modifier, "Value");
  };
  const input = (toolName: string, type: string, id: string, value: Value): string => {
    if (typeof value === "number") return `Value = ${value},`;
    if (typeof value === "string") return STYLED_TEXT[type] === id ? `Value = StyledText { Value = ${luaString(value)} },` : `Value = ${luaString(value)},`;
    if (isPoint(value)) return `Value = ${luaPoint(value)},`;
    if ("from" in value) return value.from === PICTURE ? wire(ROUTER, "Output") : wire(value.from, value.output ?? outputOf(graph.tools[value.from]!.type));
    if ("fuid" in value) return `Value = FuID { ${luaString(value.fuid)} },`;
    if ("keys" in value) return keyed(toolName, id, value);
    if ("expression" in value) {
      const start = value.value === undefined ? "" : `Value = ${isPoint(value.value) ? luaPoint(value.value) : value.value}, `;
      return `${start}Expression = ${luaString(value.expression)},`;
    }
    return `Value = ${shape(value)},`;
  };

  if (picture) tool(ROUTER, "PipeRouter", []);
  for (const [toolName, { type, inputs }] of Object.entries(graph.tools)) {
    const all = { ...(GENERATORS.has(type) ? GENERATOR_DEFAULTS : {}), ...inputs };
    tool(
      toolName,
      type,
      Object.entries(all).map(([id, value]) => [id, input(toolName, type, id, value)]),
      type === "XYPath" ? PATH : [],
    );
  }
  for (const control of graph.controls) {
    const inputs = Array.isArray(control.input) ? control.input : [control.input];
    expect[control.tool] = [...new Set([...expect[control.tool]!, ...inputs])];
  }
  const taken = made.filter((part, i) => Object.hasOwn(graph.tools, part) || made.indexOf(part) !== i);
  if (taken.length) throw new Error(`Rename the tools whose names make ${taken.join(", ")}: the macro names its own parts so, from a tool's name and a keyframed input's id.`);

  const published = graph.controls.flatMap((control) => {
    const inputs = Array.isArray(control.input) ? control.input : [control.input];
    return inputs.map((source, i) => ({ op: control.tool, source, name: i === 0 ? control.name : undefined, grouped: inputs.length > 1, first: i === 0 }));
  });
  let group = 0;
  const instances = published.map(({ op, source, name: label, grouped, first }, i) => {
    if (first) group = i + 1;
    return [
      `\t\t\t\tInput${i + 1} = InstanceInput {`,
      `\t\t\t\t\tSourceOp = ${luaString(op)},`,
      `\t\t\t\t\tSource = ${luaString(source)},`,
      ...(label ? [`\t\t\t\t\tName = ${luaString(label)},`] : []),
      ...(grouped ? [`\t\t\t\t\tControlGroup = ${group},`] : []),
      "\t\t\t\t},",
    ].join("\n");
  });
  if (picture) instances.push(`\t\t\t\tMainInput1 = InstanceInput { ${wire(ROUTER, "Input")} },`);
  const setting = [
    "{",
    "\tTools = ordered() {",
    `\t\t${name} = GroupOperator {`,
    "\t\t\tCtrlWZoom = false,",
    "\t\t\tInputs = ordered() {",
    ...instances,
    "\t\t\t},",
    "\t\t\tOutputs = {",
    `\t\t\t\tMainOutput1 = InstanceOutput { ${wire(graph.output, outputOf(graph.tools[graph.output]!.type))} },`,
    "\t\t\t},",
    "\t\t\tViewInfo = GroupInfo { Pos = { 0, 0 } },",
    "\t\t\tTools = ordered() {",
    ...written,
    "\t\t\t},",
    "\t\t},",
    "\t},",
    `\tActiveTool = ${luaString(name)},`,
    "}",
    "",
  ].join("\n");
  return { setting, macro: name, expect };
}

const PATH = ["ShowKeyPoints = false,", 'DrawMode = "ModifyOnly",'];

/** A gradient or polyline as the Lua that makes it: numbers only. */
function shape(value: { gradient: [number, Rgba][] } | { polyline: Point[]; closed?: boolean }) {
  if ("gradient" in value) return `Gradient { Colors = { ${value.gradient.map(([at, color]) => `[${at}] = { ${color.join(", ")} }`).join(", ")} } }`;
  const points = value.polyline.map(([x, y]) => `{ X = ${x}, Y = ${y} }`).join(", ");
  return `Polyline { ${value.closed ? "Closed = true, " : ""}Points = { ${points} } }`;
}

/** A keyframe as place_fusion.py sets it on a BezierSpline: its frame, its value, and its handles in and out. */
type BuiltKey = [frame: number, value: number, lh: Point | null, rh: Point | null];

/** What place_fusion.py does to one of a tool's inputs. */
export type Step =
  | { input: string; value: number | string | Point }
  | { input: string; from: string; output: string }
  | { input: string; expression: string; value?: number | Point }
  | { input: string; keys: BuiltKey[] }
  /** Points: an XYPath, keys of X and of Y. */
  | { input: string; path: [BuiltKey[], BuiltKey[]] }
  /** A gradient or polyline, which only Fusion's Lua can make. */
  | { input: string; lua: string };

/** A graph as place_fusion.py builds it in a comp, tool by tool. */
export interface Build {
  /**
   * By name, in the graph's order: the RegID, where the node goes (null for a modifier: the first input that reads it
   * makes it) and the steps for its inputs, in the graph's order, since one input can add others.
   */
  tools: Record<string, { type: string; at: Point | null; steps: Step[] }>;
  /** The tool, and its output, that is the graph's picture. */
  output: { tool: string; output: string };
  /** The PipeRouter that hands the clip's picture to every tool that reads it, as their steps' from; null when none does. */
  router: string | null;
  /** Each tool and the input ids it sets or that controls name, for place_fusion.py to check Fusion has them. */
  expect: Record<string, string[]>;
}

/** The graph as steps for place_fusion.py: the macro's tools, values, wires, keyframes and expressions, without the macro. */
export function build(graph: FusionGraph): Build {
  const positions = layout(graph);
  const keys = (list: Key<number>[], ease?: Ease): BuiltKey[] => {
    const handles = handlesOf(list, ease);
    return list.map(([frame, value], i) => [frame, round(value), handles[i]!.lh ?? null, handles[i]!.rh ?? null]);
  };
  const step = (id: string, value: Value): Step => {
    if (typeof value === "number" || typeof value === "string" || isPoint(value)) return { input: id, value };
    if ("from" in value) return value.from === PICTURE ? { input: id, from: ROUTER, output: "Output" } : { input: id, from: value.from, output: value.output ?? outputOf(graph.tools[value.from]!.type) };
    if ("fuid" in value) return { input: id, value: value.fuid };
    if ("keys" in value) {
      if (!isPoint(value.keys[0]![1])) return { input: id, keys: keys(value.keys as Key<number>[], value.ease) };
      const points = value.keys as Key<Point>[];
      const axis = (i: 0 | 1) => points.map(([frame, point, pace]) => (pace ? [frame, point[i], pace] : [frame, point[i]]) as Key<number>);
      return { input: id, path: [keys(axis(0), value.ease), keys(axis(1), value.ease)] };
    }
    if ("expression" in value) return { input: id, expression: value.expression, ...(value.value !== undefined ? { value: value.value } : {}) };
    return { input: id, lua: shape(value) };
  };
  const tools: Build["tools"] = {};
  const expect: Build["expect"] = {};
  for (const [name, { type, inputs }] of Object.entries(graph.tools)) {
    const all = Object.entries({ ...(GENERATORS.has(type) ? GENERATOR_DEFAULTS : {}), ...inputs });
    tools[name] = { type, at: positions.get(name) ?? null, steps: all.map(([id, value]) => step(id, value)) };
    expect[name] = all.map(([id]) => id);
  }
  for (const control of graph.controls) expect[control.tool] = [...new Set([...expect[control.tool]!, ...[control.input].flat()])];
  return { tools, output: { tool: graph.output, output: outputOf(graph.tools[graph.output]!.type) }, router: readsPicture(graph) ? ROUTER : null, expect };
}

/** Where each node goes in the Fusion page's node view, in grid cells: a column per step from the first tools, a row per tool in it. */
function layout(graph: FusionGraph): Map<string, Point> {
  const nodes = Object.keys(graph.tools).filter((name) => !MODIFIERS.has(graph.tools[name]!.type));
  const column = new Map<string, number>();
  const depth = (name: string): number => {
    if (column.has(name)) return column.get(name)!;
    const inputs = sources(graph.tools[name]!).filter((source) => nodes.includes(source));
    const value = inputs.length ? 1 + Math.max(...inputs.map(depth)) : 0;
    column.set(name, value);
    return value;
  };
  const rows = new Map<number, number>();
  const positions = new Map<string, Point>();
  for (const name of nodes) {
    const x = depth(name);
    const y = rows.get(x) ?? 0;
    rows.set(x, y + 1);
    positions.set(name, [x + 1, y]);
  }
  return positions;
}
