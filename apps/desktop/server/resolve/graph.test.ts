import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { build, checkKeys, parseGraph, serialize, withValues, type FusionGraph } from "./graph.ts";
import { hasLuajit, readMacro } from "./testing.ts";

/** A shape on a background that slides in and pulses, its color in the Inspector. */
const CARD = {
  tools: {
    Card: { type: "sRectangle", inputs: { Width: 0.4, Height: 0.2, CornerRadius: 0.05, Red: 1, Green: 0.8, Blue: 0 } },
    Shape: { type: "sRender", inputs: { Input: { from: "Card" } } },
    Place: {
      type: "Transform",
      inputs: {
        Input: { from: "Shape" },
        Center: { keys: [[0, [0.5, -0.2]], [12, [0.5, 0.5], "ease_out"], [60, [0.5, 0.5]]], ease: "overshoot" },
        Size: { expression: "1 + 0.05*sin(time/4)", value: 1 },
      },
    },
    Glow: { type: "SoftGlow", inputs: { Input: { from: "Place" }, Gain: { keys: [[0, 0], [30, 2]] } } },
  },
  output: "Glow",
  controls: [
    { tool: "Card", input: ["Red", "Green", "Blue"], name: "Card Color" },
    { tool: "Glow", input: "Gain", name: "Glow" },
  ],
};

const parsed = (raw: unknown) => parseGraph(raw);
const problem = (raw: unknown) => {
  try {
    parseGraph(raw);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};
const graph = (tools: Record<string, unknown>, output = Object.keys(tools).at(-1)!, controls?: unknown) => ({ tools, output, ...(controls ? { controls } : {}) });

/** Every connection and published input of a macro has its tool, and its output is a tool's. */
function expectWhole(setting: string) {
  const macro = readMacro(setting);
  for (const [name, tool] of Object.entries(macro.tools)) {
    for (const [input, value] of Object.entries(tool.Inputs ?? {})) {
      if (value.SourceOp) expect(macro.tools[value.SourceOp], `${name}.${input} reads ${value.SourceOp}`).toBeDefined();
    }
  }
  for (const published of Object.values(macro.group.Inputs)) expect(macro.tools[published.SourceOp!], published.SourceOp).toBeDefined();
  expect(macro.tools[macro.group.Outputs.MainOutput1!.SourceOp!]).toBeDefined();
  return macro;
}

describe("a graph the agent passes", () => {
  it("takes any tool type and input id, Reactor's and OpenFX's too, and every kind of value", () => {
    const got = parsed(
      graph({
        Fx: { type: "Fuse.MyGlitch", inputs: { Strength: 0.4, ["Shape.OffsetX.Min"]: -0.1 } },
        Blur: { type: "ofx.com.blackmagicdesign.resolvefx.ZoomBlur", inputs: { Source: { from: "Fx", output: "Output" } } },
        Sky: { type: "Background", inputs: { Type: { fuid: "Gradient" }, Gradient: { gradient: [[0, [0, 0, 0, 1]], [1, [0.1, 0.2, 0.6, 1]]] } } },
        Shape: { type: "PolylineMask", inputs: { Polyline: { polyline: [[0, 0], [0.1, 0.2], [-0.1, 0.2]], closed: true } } },
      }),
    );
    expect(got.tools.Fx).toEqual({ type: "Fuse.MyGlitch", inputs: { Strength: 0.4, "Shape.OffsetX.Min": -0.1 } });
    expect(got.controls).toEqual([]);
  });

  it("says every problem at once, each where it is", () => {
    const message = problem(
      graph(
        {
          "1st": { type: "Background" },
          end: { type: "Background" },
          MediaOut1: { type: "Background" },
          Bad: { type: "Text Plus", inputs: { "Top Left": 1 } },
          Run: { type: "os.execute" },
          Print: { type: "print" },
          Merge: { type: "Merge", inputs: { Background: { from: "Nowhere" }, Blend: { keys: [[10, 1], [5, 0]] }, Size: { keys: [[0, 1], [5, [0, 1]]] }, Mix: { lua: "x" }, Gain: true } },
        },
        "Missing",
        [{ tool: "Ghost", input: "Size", name: "Size" }],
      ),
    );
    for (const part of [
      "tools.1st isn't a name",
      "tools.end isn't a name",
      "tools.MediaOut1 has a name the comp uses",
      "tools.Bad.type is a Fusion RegID",
      "tools.Run.type is a Fusion RegID",
      "tools.Print.type is a Fusion RegID",
      'tools.Merge.inputs.Background.from is a tool in this graph, or MediaIn1 for the clip\'s picture; there is no tool "Nowhere"',
      "tools.Merge.inputs.Blend.keys[1] is [frame, number]",
      "tools.Merge.inputs.Size.keys[1] is [frame, number]",
      "tools.Merge.inputs.Mix has one of from, fuid, keys, expression, gradient or polyline",
      "tools.Merge.inputs.Gain is a number, text, a point",
      "output is the name of the tool",
      "controls[0] is {",
    ]) {
      expect(message).toContain(part);
    }
    expect(problem(graph({ Ok: { type: "Background", inputs: { "Top Left": 1 } } }))).toContain("tools.Ok.inputs.Top Left isn't an input id");
  });

  it("refuses a tool that reads its own output, even through others", () => {
    expect(problem(graph({ A: { type: "Blur", inputs: { Input: { from: "C" } } }, B: { type: "Blur", inputs: { Input: { from: "A" } } }, C: { type: "Blur", inputs: { Input: { from: "B" } } } }))).toMatch(
      /loop: (A → C → B → A|B → A → C → B|C → B → A → C)/,
    );
  });

  it("takes expressions that read inputs, time and Fusion's functions, and refuses ones that call anything else", () => {
    for (const expression of ["Transform1.Center.X + 0.1*sin(time/10)", "Point(0.5, 0.5 + 0.05*cos(time))", "iif(time > comp.RenderStart + 10, 1, 0)", 'Text("Day " .. floor(time))', "XSize"]) {
      expect(problem(graph({ A: { type: "Transform", inputs: { Size: { expression } } } })), expression).toBeNull();
    }
    for (const expression of [
      'comp:Execute("os.exit()")',
      'comp.Execute(comp, "os.exit()")',
      'os.execute("rm -rf ~")',
      'loadstring"os.exit()"',
      'pcall(comp.Execute, comp, "x")',
      '_G["os"]',
      "(function() return 1 end)()",
      "x = 1",
      "math.sin(1)",
      "(sin)(1)(2)",
      '"unclosed',
      'Text("a\\"b")',
    ]) {
      expect(problem(graph({ A: { type: "Transform", inputs: { Size: { expression } } } })), expression).toMatch(/tools\.A\.inputs\.Size\.expression /);
    }
  });

  it("sets published controls by name, a row of inputs from a list, and refuses ones it doesn't have", () => {
    const card = parsed(CARD);
    const changed = withValues(card, { "card color": [0, 0.5, 1], Glow: { keys: [[0, 1], [10, 3]] } });
    expect(changed.tools.Card!.inputs).toMatchObject({ Red: 0, Green: 0.5, Blue: 1 });
    expect(changed.tools.Glow!.inputs.Gain).toEqual({ keys: [[0, 1], [10, 3]] });
    expect(card.tools.Card!.inputs.Red).toBe(1);
    expect(() => withValues(card, { Size: 2 })).toThrow("values.Size isn't a control; they are Card Color, Glow.");
    expect(() => withValues(card, { "Card Color": 1 })).toThrow("values.Card Color is a list of 3 values, for Red, Green, Blue.");
    expect(() => withValues(card, { Glow: { from: "Glow" } })).toThrow("values make a loop: Glow → Glow");
  });

  it("says which keyframes are past the clip's end", () => {
    const card = parsed(CARD);
    expect(() => checkKeys(card, 60)).not.toThrow();
    expect(() => checkKeys(card, 40)).toThrow("Keyframes past the clip's end, frame 40: Place.Center at 60. Frames count from the clip's first, 0.");
  });
});

describe("a graph as the steps that build it in a comp", () => {
  it("makes each tool where its node goes, then sets its inputs in order: values, wires, keyframes with their pace, paths and expressions", () => {
    const built = build(parsed(CARD));
    expect(built.output).toEqual({ tool: "Glow", output: "Output" });
    expect(built.router).toBeNull();
    expect(built.tools.Card).toEqual({
      type: "sRectangle",
      at: [1, 0],
      steps: [
        { input: "Width", value: 0.4 },
        { input: "Height", value: 0.2 },
        { input: "CornerRadius", value: 0.05 },
        { input: "Red", value: 1 },
        { input: "Green", value: 0.8 },
        { input: "Blue", value: 0 },
      ],
    });
    // A generator renders at the timeline's size, as long as the clip.
    expect(built.tools.Shape!.steps).toEqual([
      { input: "UseFrameFormatSettings", value: 1 },
      { input: "GlobalOut", value: 20000 },
      { input: "Input", from: "Card", output: "Output" },
    ]);
    const [center, size] = built.tools.Place!.steps.slice(1);
    // Points move along a path whose X and Y have the keys: overshoot leaves the first key past its end, ease_out the second.
    const [x, y] = (center as { path: [unknown[], [number, number, number[] | null, number[] | null][]] }).path;
    expect(x.map((key) => (key as number[])[0])).toEqual([0, 12, 60]);
    expect(y[0]![3]![1]).toBeCloseTo(-0.2 + 1.56 * 0.7, 4);
    expect(y[1]).toEqual([12, 0.5, [7.68, 0.5], [28, 0.5]]);
    expect(size).toEqual({ input: "Size", expression: "1 + 0.05*sin(time/4)", value: 1 });
    expect(built.tools.Glow!.steps[1]).toEqual({ input: "Gain", keys: [[0, 0, null, [10, 0.66667]], [30, 2, [20, 1.33333], null]] });
    // Each tool's inputs, and the inputs controls name, for the comp to have.
    expect(built.expect.Card).toEqual(["Width", "Height", "CornerRadius", "Red", "Green", "Blue"]);
    expect(built.expect.Glow).toEqual(["Input", "Gain"]);
  });

  it("hands the clip's picture through its router, makes modifiers from the inputs that read them, and gradients and polylines in Fusion's Lua", () => {
    const built = build(
      parsed(
        graph({
          Sky: { type: "Background", inputs: { Type: { fuid: "Gradient" }, Gradient: { gradient: [[0, [0, 0, 0, 1]], [1, [0.1, 0.2, 0.6, 1]]] } } },
          Shape: { type: "PolylineMask", inputs: { Polyline: { polyline: [[0, 0], [0.1, 0.2]], closed: true } } },
          Jitter: { type: "Shake", inputs: { Smoothness: 2 } },
          Zoom: { type: "Transform", inputs: { Input: { from: "MediaIn1" }, Center: { from: "Jitter" }, EffectMask: { from: "Shape" } } },
        }),
      ),
    );
    expect(built.router).toBe("ClipIn");
    expect(built.tools.Zoom!.steps).toEqual([
      { input: "Input", from: "ClipIn", output: "Output" },
      { input: "Center", from: "Jitter", output: "Position" },
      { input: "EffectMask", from: "Shape", output: "Mask" },
    ]);
    // A modifier has no node: the first input that reads it makes it.
    expect(built.tools.Jitter).toEqual({ type: "Shake", at: null, steps: [{ input: "Smoothness", value: 2 }] });
    expect(built.tools.Sky!.steps.slice(2)).toEqual([
      { input: "Type", value: "Gradient" },
      { input: "Gradient", lua: "Gradient { Colors = { [0] = { 0, 0, 0, 1 }, [1] = { 0.1, 0.2, 0.6, 1 } } }" },
    ]);
    expect(built.tools.Shape!.steps).toEqual([{ input: "Polyline", lua: "Polyline { Closed = true, Points = { { X = 0, Y = 0 }, { X = 0.1, Y = 0.2 } } }" }]);
  });
});

describe.skipIf(!hasLuajit)("a graph as a macro", () => {
  it("reads as a Fusion macro: every tool, keyframes as splines and a path, the controls in the Inspector", () => {
    const { setting, macro, expect: inputs } = serialize(parsed(CARD), "LinkerFusion");
    const read = expectWhole(setting);
    expect(macro).toBe("LinkerFusion");
    expect(read.active).toBe("LinkerFusion");
    expect(read.group.__kind).toBe("GroupOperator");
    expect(read.group.Outputs.MainOutput1).toMatchObject({ SourceOp: "Glow", Source: "Output" });
    expect(read.tools.Card).toMatchObject({ __kind: "sRectangle", Inputs: { Width: { Value: 0.4 }, Red: { Value: 1 } } });
    expect(read.tools.Shape!.Inputs!.Input).toMatchObject({ SourceOp: "Card", Source: "Output" });
    // Points move along an XYPath whose X and Y have the keys, each segment at its own pace.
    expect(read.tools.Place!.Inputs!.Center).toMatchObject({ Source: "Value" });
    const path = read.tools[read.tools.Place!.Inputs!.Center!.SourceOp!]!;
    expect(path.__kind).toBe("XYPath");
    expect(read.input(read.tools.Place!.Inputs!.Center!.SourceOp!, "Y")).toEqual([[0, -0.2], [12, 0.5], [60, 0.5]]);
    expect(read.input(read.tools.Place!.Inputs!.Center!.SourceOp!, "X")).toEqual([[0, 0.5], [12, 0.5], [60, 0.5]]);
    // overshoot leaves the first key past its end; ease_out the second, which overrides the graph's ease.
    const y = read.tools[path.Inputs!.Y!.SourceOp!]!.KeyFrames!;
    expect(y[0]!.RH![2]).toBeCloseTo(-0.2 + 1.56 * 0.7, 4);
    expect(y[12]!.RH).toEqual({ 1: 28, 2: 0.5 });
    expect(read.input("Glow", "Gain")).toEqual([[0, 0], [30, 2]]);
    expect(read.tools.Place!.Inputs!.Size).toMatchObject({ Value: 1, Expression: "1 + 0.05*sin(time/4)" });
    // A generator renders at the timeline's size, as long as the clip.
    expect(read.tools.Shape!.Inputs).toMatchObject({ UseFrameFormatSettings: { Value: 1 }, GlobalOut: { Value: 20000 } });
    expect(Object.values(read.group.Inputs)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ SourceOp: "Card", Source: "Red", Name: "Card Color", ControlGroup: 1 }),
        expect.objectContaining({ SourceOp: "Card", Source: "Blue", ControlGroup: 1 }),
        expect.objectContaining({ SourceOp: "Glow", Source: "Gain", Name: "Glow" }),
      ]),
    );
    expect(inputs.Card).toEqual(["Width", "Height", "CornerRadius", "Red", "Green", "Blue"]);
    expect(inputs.Shape).toEqual(["UseFrameFormatSettings", "GlobalOut", "Input"]);
  });

  it("reads masks, modifiers and the clip's picture from the outputs they have", () => {
    const { setting } = serialize(
      parsed(
        graph({
          Zoom: { type: "Transform", inputs: { Input: { from: "MediaIn1" }, Size: { keys: [[0, 1], [50, 1.2]] }, Center: { from: "Jitter" }, Angle: { from: "Jitter", output: "X" } } },
          Jitter: { type: "Shake", inputs: { Smoothness: 2 } },
          Soft: { type: "Blur", inputs: { Input: { from: "MediaIn1" }, XBlurSize: 8, EffectMask: { from: "Ring" } } },
          Ring: { type: "EllipseMask", inputs: { Width: 0.6, Height: 0.6 } },
          Words: { type: "StyledTextFollower", inputs: { Text: 'He said "hi"', Delay: 2 } },
          Title: { type: "TextPlus", inputs: { StyledText: { from: "Words" } } },
          Mix: { type: "Merge", inputs: { Background: { from: "Soft" }, Foreground: { from: "Zoom" } } },
          Out: { type: "Merge", inputs: { Background: { from: "Mix" }, Foreground: { from: "Title" } } },
        }),
      ),
      "LinkerFusion",
    );
    const read = expectWhole(setting);
    // The picture comes in through one PipeRouter on the macro's MainInput1, for every tool that reads it.
    expect(read.group.Inputs.MainInput1).toMatchObject({ SourceOp: "ClipIn", Source: "Input" });
    expect(read.tools.ClipIn!.__kind).toBe("PipeRouter");
    expect(read.tools.Zoom!.Inputs!.Input).toMatchObject({ SourceOp: "ClipIn", Source: "Output" });
    expect(read.tools.Soft!.Inputs!.Input).toMatchObject({ SourceOp: "ClipIn", Source: "Output" });
    expect(read.tools.Soft!.Inputs!.EffectMask).toMatchObject({ SourceOp: "Ring", Source: "Mask" });
    expect(read.tools.Zoom!.Inputs!.Center).toMatchObject({ SourceOp: "Jitter", Source: "Position" });
    expect(read.tools.Zoom!.Inputs!.Angle).toMatchObject({ SourceOp: "Jitter", Source: "X" });
    expect(read.tools.Title!.Inputs!.StyledText).toMatchObject({ SourceOp: "Words", Source: "StyledText" });
    expect(read.tools.Words!.Inputs!.Text!.Value).toMatchObject({ __kind: "StyledText", Value: 'He said "hi"' });
    expect(read.group.Outputs.MainOutput1).toMatchObject({ SourceOp: "Out", Source: "Output" });
  });

  it("keeps text as typed, whatever is in it, and names that aren't Lua as strings", () => {
    const nasty = ['"]]', "]==]", '\\"); os.exit(1) --', "line\nbreak\ttab\u0007bell", "Zoë 🎬", "[[long]]", "\\\\"];
    for (const text of nasty) {
      const got = parsed(
        graph(
          {
            Words: { type: "TextPlus", inputs: { StyledText: text, Font: { fuid: text }, ["Gamut.SLogVersion"]: text, end: 1, Size: { expression: "0.1" } } },
            Shift: { type: "Fuse.Shift", inputs: { Input: { from: "Words" } } },
          },
          "Shift",
          [{ tool: "Words", input: "StyledText", name: text.replace(/\n/g, " ").slice(0, 60) || "x" }],
        ),
      );
      const read = expectWhole(serialize(got, "LinkerFusion").setting);
      expect(read.input("Words", "StyledText")).toBe(text);
      expect(read.input("Words", "Font")).toMatchObject({ __kind: "FuID", 1: text });
      expect(read.input("Words", "Gamut.SLogVersion")).toBe(text);
      expect(read.input("Words", "end")).toBe(1);
      expect(read.tools.Shift!.__kind).toBe("Fuse.Shift");
      expect(Object.values(read.group.Inputs)[0]!).toMatchObject({ Name: text.replace(/\n/g, " ").slice(0, 60) });
    }
  });

  it("says which tools to rename when the macro needs their names", () => {
    const clash: FusionGraph = parsed(graph({ Glow: { type: "SoftGlow", inputs: { Gain: { keys: [[0, 0], [9, 1]] } } }, GlowGain: { type: "Blur" } }, "Glow"));
    expect(() => serialize(clash, "LinkerFusion")).toThrow("Rename the tools whose names make GlowGain");
    expect(() => serialize(parsed(graph({ LinkerFusion: { type: "Blur" } })), "LinkerFusion")).toThrow("make LinkerFusion");
  });
});

describe.skipIf(!hasLuajit)("the fusion-animation skill's graphs", () => {
  const skill = path.join(import.meta.dirname, "..", "..", "skills", "fusion-animation");
  const cheatSheet = fs.readFileSync(path.join(skill, "tools.md"), "utf8");
  const graphs = fs
    .readdirSync(skill)
    .flatMap((file) => [...fs.readFileSync(path.join(skill, file), "utf8").matchAll(/```json\n([\s\S]*?)```/g)].map((block, i) => [`${file} #${i + 1}`, block[1]!] as const));

  it.each(graphs)("%s is a macro Fusion can read, wired whole, with ids from tools.md", (_, json) => {
    const got = parseGraph(JSON.parse(json));
    expectWhole(serialize(got, "LinkerFusion").setting);
    const listed = (id: string) => new RegExp(`(^|[^\\w.])${id.replace(/\./g, "\\.")}($|[^\\w])`, "m").test(cheatSheet) || id === "MediaIn1";
    const ids = Object.values(got.tools).flatMap((tool) => [tool.type, ...Object.keys(tool.inputs)]);
    expect(ids.filter((id) => !listed(id))).toEqual([]);
  });
});
