import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BRIEF_TOOLS } from "../collections/tools.ts";
import { APP_ROOT } from "../config.ts";
import { GRAPHIC_TOOLS } from "../gimp/tools.ts";
import { LIBRARY_TOOLS } from "../library/tools.ts";
import { RESOLVE_TOOLS } from "../resolve/tools.ts";
import { AUTONOMOUS_RULES } from "../rules.ts";
import { STUDY_TOOLS } from "../study/study.ts";
import { listSkills, READ_SKILL_TOOL, readSkill, removeSkill, savedSkills, saveSkill, skillsSection, type SkillRoot } from "./skills.ts";

let dir: string;
let roots: SkillRoot[];

function write(root: string, file: string, text: string) {
  const full = path.join(dir, root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-skills-"));
  roots = [
    { label: "Linker-Edit", dir: path.join(dir, "shipped") },
    { label: 'Workspace "Ferret"', dir: path.join(dir, "workspace") },
    { label: 'Series "Reels"', dir: path.join(dir, "series") },
  ];
  write("shipped", "color/SKILL.md", '---\nname: color\ndescription: "Grading \\"footage\\"."\n---\n\nBalance first.\n');
  write("shipped", "color/skin.md", "Skin on the line.");
  write("shipped", "sound/SKILL.md", "---\r\nname: sound\r\ndescription: Music and levels.\r\n---\r\n\r\nMusic under speech.\r\n");
});

describe("skills saved from Settings", () => {
  const own = () => path.join(dir, "series");
  const save = (skill: Parameters<typeof saveSkill>[1]) => saveSkill(own(), skill, listSkills(roots.slice(0, 2)));

  it("are written as skills the agent reads, and keep a hand-written file's other fields", () => {
    expect(save({ name: "Podcast Clips!", description: "Cutting Mila's\n clips: D:\\ short.", text: "One idea per clip.\r\nNo more.", isNew: true })).toBeNull();
    expect(savedSkills(own())).toEqual([
      { name: "podcast-clips", description: "Cutting Mila's clips: D:\\ short.", text: "One idea per clip.\nNo more.\n", file: path.join(own(), "podcast-clips", "SKILL.md") },
    ]);
    expect(readSkill(roots, "podcast-clips")).toContain("One idea per clip.");

    write("series", "color/SKILL.md", "---\r\nname: color\r\ndescription: >\r\n  Old\r\n  words.\r\nlicense: MIT\r\n---\r\n\r\nTeal.\r\n");
    expect(save({ name: "color", description: "", text: "Warm." })).toBeNull();
    expect(fs.readFileSync(path.join(own(), "color", "SKILL.md"), "utf8")).toBe("---\nname: color\nlicense: MIT\n---\n\nWarm.\n");
    expect(save({ name: "color", description: "Reels color.", text: "Warm." })).toBeNull();
    expect(listSkills(roots).find((skill) => skill.name === "color")!.description).toBe("Reels color.");
  });

  it.each([
    [{ name: "..", description: "x", text: "x" }, /name/],
    [{ name: "a".repeat(41), description: "x", text: "x" }, /name/],
    [{ name: "new", description: " ", text: "x" }, /what work/],
    [{ name: "new", description: "x", text: " " }, /Write what/],
    [{ name: "new", description: "x", text: "x".repeat(20_001) }, /20,000/],
    [{ name: "new", description: "x".repeat(301), text: "x" }, /300/],
    [{ name: 1, description: null, text: {} }, /name/],
  ])("are refused: %#", (skill, reason) => {
    expect(save(skill)).toMatch(reason);
    expect(savedSkills(own())).toEqual([]);
  });

  it("keep the kind of project a hand-written file names, and say it", () => {
    write("series", "thumbnails/SKILL.md", "---\nname: thumbnails\nkind: graphic\n---\n\nYellow.");
    expect(save({ name: "thumbnails", description: "Ours.", text: "Red." })).toBeNull();
    expect(savedSkills(own())).toMatchObject([{ name: "thumbnails", kind: "graphic", text: "Red.\n" }]);
    expect(savedSkills(path.join(dir, "shipped"))[0]).not.toHaveProperty("kind");
  });

  it("never replace one by mistake, and are removed by name only", () => {
    expect(save({ name: "color", description: "", text: "Warm.", isNew: true })).toBeNull();
    expect(save({ name: "Color", description: "", text: "Cold.", isNew: true })).toMatch(/already is/);
    expect(removeSkill(own(), "../shipped")).toBeNull();
    expect(readSkill(roots, "color")).toContain("Warm.");
    expect(listSkills(roots.slice(0, 1))).toHaveLength(2);
    expect(removeSkill(own(), "color")).toBeNull();
    expect(savedSkills(own())).toEqual([]);
  });
});

describe("skills", () => {
  it("lists every skill once, with where each part comes from and the most specific description", () => {
    write("series", "color/SKILL.md", "---\nname: color\ndescription: The Reels grade.\n---\n\nWarm.");
    write("workspace", "color/SKILL.md", "Teal shadows.");
    write("workspace", "Not A Skill/SKILL.md", "No.");
    write("workspace", "empty/notes.md", "No SKILL.md.");
    expect(skillsSection(listSkills(roots)).split("\n").filter((line) => line.startsWith("- "))).toEqual([
      '- color: The Reels grade. (Linker-Edit, Workspace "Ferret", Series "Reels")',
      "- sound: Music and levels. (Linker-Edit)",
    ]);
    expect(listSkills(roots.slice(0, 1))[0]!.description).toBe('Grading "footage".');
    for (const [written, read] of [
      ["description: >\n  Grading\n  footage.", "Grading footage."],
      ["# mine\ndescription: 'Don''t'", "Don't"],
      ["description: >-\n  One: two.\nother: x", "One: two."],
    ] as const) {
      write("workspace", "color/SKILL.md", `---\n${written}\n---\n\nTeal.`);
      expect(listSkills(roots.slice(0, 2))[0]!.description).toBe(read);
      expect(readSkill(roots.slice(0, 2), "color")).toMatch(/SKILL\.md\)\n\nTeal\.$/);
    }
    expect(skillsSection(listSkills([{ label: "None", dir: path.join(dir, "missing") }]))).toBe("");
  });

  it("gives the parts most general first, without their front matter", () => {
    const color = path.join(dir, "shipped", "color", "SKILL.md");
    expect(readSkill(roots, "color")).toBe(`## Linker-Edit (${color})\n\nBalance first.`);
    write("series", "color/SKILL.md", "---\nname: color\n---\n\nWarm.");
    expect(readSkill(roots, "color")).toBe(
      `Later parts add to earlier ones and win where they disagree.\n\n## Linker-Edit (${color})\n\nBalance first.\n\n## Series "Reels" (${path.join(dir, "series", "color", "SKILL.md")})\n\nWarm.`,
    );
  });

  it("gives a file of a skill from the most specific place that has it, and nothing outside the skill", () => {
    write("series", "color/SKILL.md", "Warm.");
    expect(readSkill(roots, "color", "skin.md")).toBe("Skin on the line.");
    write("series", "color/skin.md", "Warmer skin.");
    expect(readSkill(roots, "color", "skin.md")).toBe("Warmer skin.");
    // Also where only the file is changed, and not the skill.
    write("workspace", "sound/rock.md", "Loud.");
    expect(readSkill(roots, "sound", "rock.md")).toBe("Loud.");
    expect(readSkill(roots, "color", "")).toBe(readSkill(roots, "color"));
    // Asked for as if it were a skill.
    expect(readSkill(roots, "skin")).toBe("Warmer skin.");
    expect(() => readSkill(roots, "../color/skin")).toThrow(/no skill/);
    write("shipped", "secret.md", "No.");
    for (const file of ["../secret.md", "..\\secret.md", path.join(dir, "shipped", "secret.md"), "SKILL.md.bak"]) {
      expect(() => readSkill(roots, "color", file)).toThrow(/isn't a file name/);
    }
    expect(() => readSkill(roots, "color", "gone.md")).toThrow(/no file/);
    expect(() => readSkill(roots, "../color")).toThrow('There is no skill "../color". There are: color, sound.');
  });

  it("are listed and read only in projects of the kind their front matter names, and without one in every project", () => {
    write("shipped", "thumbnails/SKILL.md", "---\nname: thumbnails\nkind: graphic\ndescription: Big words.\n---\n\nThree words at most.");
    write("shipped", "color/SKILL.md", "---\nkind: 'Video'\ndescription: Grading.\n---\n\nBalance first.");
    write("workspace", "logo/SKILL.md", "---\nkind: banner\ndescription: Where the logo goes.\n---\n\nTop left.");
    const names = (kind?: "video" | "graphic" | "setup") => listSkills(roots, kind).map(({ name }) => name);
    expect(names("graphic")).toEqual(["logo", "sound", "thumbnails"]);
    expect(names("video")).toEqual(["color", "logo", "sound"]);
    expect(names("setup")).toEqual(["logo", "sound"]);
    expect(listSkills(roots).map(({ name, kind }) => [name, kind])).toEqual([
      ["color", "video"],
      ["logo", null],
      ["sound", null],
      ["thumbnails", "graphic"],
    ]);

    expect(readSkill(roots, "thumbnails", undefined, "graphic")).toContain("Three words at most.");
    expect(() => readSkill(roots, "color", undefined, "graphic")).toThrow('There is no skill "color". There are: logo, sound, thumbnails.');
    expect(() => readSkill(roots, "skin", undefined, "graphic")).toThrow(/no skill "skin"/);
    expect(readSkill(roots, "skin", undefined, "video")).toBe("Skin on the line.");

    // A brand's part without a kind keeps Linker-Edit's; one with a kind moves the whole skill.
    write("workspace", "thumbnails/SKILL.md", "Yellow words.");
    expect(names("video")).not.toContain("thumbnails");
    write("series", "thumbnails/SKILL.md", "---\nkind: video\n---\n\nFor the video's end card.");
    expect(names("video")).toContain("thumbnails");
    expect(names("graphic")).not.toContain("thumbnails");
  });

  it("cuts off a skill that is too long", () => {
    write("shipped", "color/SKILL.md", "x".repeat(30_000));
    expect(readSkill(roots, "color").length).toBeLessThan(20_500);
  });
});

describe("the skills Linker-Edit ships", () => {
  const shipped = path.join(APP_ROOT, "skills");
  const skills = listSkills([{ label: "Linker-Edit", dir: shipped }]);
  const files = skills.flatMap(({ name, kind }) => fs.readdirSync(path.join(shipped, name)).map((file) => [name, file, kind] as const));
  /** A tool's name, its arguments' names, and the values an argument takes from a list. */
  const words = (tools: { name: string; inputSchema: { properties?: object } }[]) =>
    tools.flatMap(({ name, inputSchema }) => [
      name,
      ...Object.entries(inputSchema.properties ?? {}).flatMap(([argument, schema]) => [argument, ...((schema as { enum?: string[] }).enum ?? [])]),
    ]);
  // transcribe is linkerMcp.ts's own; list_luts is on Resolve's MCP server.
  const video = new Set(["transcribe", "list_luts", ...words([...RESOLVE_TOOLS, ...LIBRARY_TOOLS, ...STUDY_TOOLS, ...BRIEF_TOOLS, READ_SKILL_TOOL])]);
  const graphic = new Set(words([...GRAPHIC_TOOLS, READ_SKILL_TOOL]));

  it("have video-editing, which the rules for working alone start from, and say when to read them and for which kind of project", () => {
    expect(AUTONOMOUS_RULES).toContain("video-editing skill");
    expect(skills.map(({ name }) => name)).toContain("video-editing");
    for (const skill of skills) {
      expect(skill.description.length, skill.name).toBeGreaterThan(40);
      expect(["video", "graphic"], skill.name).toContain(skill.kind);
    }
  });

  it.each(files)("%s/%s can be read, is short, and names only tools, skills and files its kind of project has", (name, file, kind) => {
    const text = file === "SKILL.md" ? readSkill([{ label: "Linker-Edit", dir: shipped }], name) : readSkill([{ label: "Linker-Edit", dir: shipped }], name, file);
    expect(text.length).toBeLessThan(6_000);
    const named = [...text.matchAll(/`([a-z]+(?:[_-][a-z]+)*(?:\.md)?)`/g)].map((match) => match[1]!);
    const exists = (word: string) =>
      word.endsWith(".md")
        ? fs.existsSync(path.join(shipped, name, word))
        : word.includes("-")
          ? skills.some((skill) => skill.name === word && skill.kind === kind)
          : !word.includes("_") || (kind === "graphic" ? graphic : video).has(word);
    expect(named.filter((word) => !exists(word))).toEqual([]);
  });
});
