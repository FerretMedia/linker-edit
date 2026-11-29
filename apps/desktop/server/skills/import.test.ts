import { describe, expect, it } from "vitest";
import { parseSkillImport, type DroppedFile } from "./import.ts";
import { zip } from "./testing.ts";
import { unzip, zipPaths } from "./zip.ts";

const text = (path: string, body: string): DroppedFile => ({ path, bytes: new TextEncoder().encode(body) });
const skill = (name: string, description: string, body = "Do it well.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

/** What a user sees of an import: each skill's name, description and files, and each skip. */
function imported(files: DroppedFile[], above: string[] = []) {
  const { skills, skipped } = parseSkillImport(files, { above: new Set(above) });
  return {
    skills: skills.map((found) => ({ name: found.name, description: found.description, files: [...found.files.keys()].sort() })),
    skipped: skipped.map((entry) => `${entry.path}: ${entry.reason}`),
  };
}

describe("importing skills", () => {
  it.each<[string, DroppedFile[], ReturnType<typeof imported>]>([
    [
      "one SKILL.md, named by its front matter",
      [text("SKILL.md", skill("Color Grading", "Grading footage."))],
      { skills: [{ name: "color-grading", description: "Grading footage.", files: ["SKILL.md"] }], skipped: [] },
    ],
    [
      "a skill's folder, with its nested files, named by the folder",
      [
        text("podcast/skill.md", "---\ndescription: Cutting podcasts.\n---\n\nRead references/interview.md."),
        text("podcast/references/interview.md", "Two cameras."),
        text("podcast/scripts/levels.py", "print('ok')"),
      ],
      { skills: [{ name: "podcast", description: "Cutting podcasts.", files: ["SKILL.md", "references/interview.md", "scripts/levels.py"] }], skipped: [] },
    ],
    [
      "a folder of skills, one inside another's folder, and loose notes",
      [
        text("mine/README.md", "# My skills"),
        text("mine/color/SKILL.md", skill("color", "Grading.")),
        text("mine/color/skin.md", "Skin on the line."),
        text("mine/color/print/SKILL.md", skill("print", "Grading for print.")),
        text("mine/color/print/paper.md", "Matte."),
        text("mine/hooks.md", "# Hooks\n\nThe first three seconds sell the video.\n\nMore."),
        text("mine/notes.txt", "Not a skill."),
      ],
      {
        skills: [
          { name: "color", description: "Grading.", files: ["SKILL.md", "skin.md"] },
          { name: "print", description: "Grading for print.", files: ["SKILL.md", "paper.md"] },
          { name: "hooks", description: "The first three seconds sell the video.", files: ["SKILL.md"] },
        ],
        skipped: ["mine/README.md: A README isn't a skill.", "mine/notes.txt: It isn't in a skill: there's no SKILL.md in its folder or above it."],
      },
    ],
    [
      "hidden files, binaries, big files and bad paths left out with a reason",
      [
        text("color/SKILL.md", skill("color", "Grading.")),
        text("color/.git/config", "[core]"),
        text("color/.git/HEAD", "ref"),
        text("__MACOSX/color/._SKILL.md", "x"),
        { path: "color/logo.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]) },
        { path: "color/latin1.md", bytes: new Uint8Array([0x63, 0x61, 0x66, 0xe9]) },
        text("color/huge.md", "x".repeat(300 * 1024)),
        text("../outside.md", "x"),
      ],
      {
        skills: [{ name: "color", description: "Grading.", files: ["SKILL.md"] }],
        skipped: [
          "color/.git: It's hidden.",
          "__MACOSX: It's hidden.",
          "color/logo.png: It isn't a text file.",
          "color/latin1.md: It isn't a text file.",
          "color/huge.md: It's over 256 KB.",
          "../outside.md: Its path points outside what was dropped.",
        ],
      },
    ],
    [
      "a skill with no description, unless it adds to one above it",
      [text("a/SKILL.md", "# Only a heading"), text("sound/SKILL.md", "---\nname: sound\n---\n\n# Louder")],
      { skills: [], skipped: ["a: It doesn't say what work it's for. Add a description to its front matter.", "sound: It doesn't say what work it's for. Add a description to its front matter."] },
    ],
    [
      "two skills of one name, and one with no name",
      [text("a/SKILL.md", skill("color", "One.")), text("b/SKILL.md", skill("color", "Two.")), text("SKILL.md", "---\ndescription: Nameless.\n---\n")],
      {
        skills: [{ name: "color", description: "One.", files: ["SKILL.md"] }],
        skipped: ["b: Another skill here is called color too.", "SKILL.md: It has no name. Give it one in its front matter, such as name: color-grading."],
      },
    ],
    [
      "a skill with too many files",
      [text("big/SKILL.md", skill("big", "Big.")), ...Array.from({ length: 64 }, (_, index) => text(`big/refs/${index}.md`, "x"))],
      { skills: [], skipped: ["big: It has over 64 files."] },
    ],
  ])("%s", (_, files, expected) => {
    expect(imported(files)).toEqual(expected);
  });

  it("takes only folders with a SKILL.md from a repo, and keeps the reasons for what is left out of them", () => {
    const files = [
      text("skills/README.md", "# Skills"),
      text("skills/CONTRIBUTING.md", "Open a PR."),
      text("skills/docs/guide.md", "# Guide\n\nHow to write one."),
      text("skills/.github/workflows/ci.yml", "on: push"),
      text("skills/package.json", "{}"),
      { path: "skills/examples.zip", bytes: zip({ "x/SKILL.md": skill("x", "X.") }) },
      text("skills/pdf/SKILL.md", skill("pdf", "PDFs.")),
      text("skills/pdf/forms.md", "Fill them."),
      { path: "skills/pdf/logo.png", bytes: new Uint8Array([0x89, 0, 1]) },
      text("skills/pdf/.DS_Store", "x"),
    ];
    const { skills, skipped } = parseSkillImport(files, { repo: true });
    expect(skills.map((found) => [found.name, found.folder, [...found.files.keys()]])).toEqual([["pdf", "skills/pdf", ["SKILL.md", "forms.md"]]]);
    expect(skipped).toEqual([
      { path: "skills/pdf/logo.png", reason: "It isn't a text file." },
      { path: "skills/pdf/.DS_Store", reason: "It's hidden." },
    ]);
  });

  it("lets a skill without a description add to one of its name above it", () => {
    expect(imported([text("sound/SKILL.md", "---\nname: sound\n---\n\n# Louder")], ["sound"]).skills).toEqual([{ name: "sound", description: "", files: ["SKILL.md"] }]);
  });

  it("writes the name and description into SKILL.md, and keeps its other front matter and body", () => {
    const [found] = parseSkillImport([
      text("x/My Skill.md", "---\nlicense: MIT\nname: \"My Skill\"\nmetadata:\n  author: Mila\n---\n\n# Title\n\nDon't cut\nmid-word.\n"),
      text("y/SKILL.md", "---\nname: y\ndescription: >\n  Kept as\n  written.\nlicense: MIT\n---\n\nBody.\n"),
    ]).skills;
    expect(found!.files.get("SKILL.md")).toBe("---\nname: my-skill\ndescription: 'Don''t cut mid-word.'\nlicense: MIT\nmetadata:\n  author: Mila\n---\n\n# Title\n\nDon't cut\nmid-word.\n");
    const kept = parseSkillImport([text("y/SKILL.md", "---\nname: Why\ndescription: >\n  Kept as\n  written.\nlicense: MIT\n---\n\nBody.\n")]).skills[0]!;
    expect(kept.description).toBe("Kept as written.");
    expect(kept.files.get("SKILL.md")).toBe("---\nname: why\ndescription: >\n  Kept as\n  written.\nlicense: MIT\n---\n\nBody.\n");
  });

  it("unpacks zips and .skill exports into a folder named after them", () => {
    const files = [
      text("loose/SKILL.md", skill("loose", "Loose.")),
      { path: "Brand Pack.zip", bytes: zip({ "color/SKILL.md": skill("color", "Grading."), "color/references/skin.md": "Skin.", "__MACOSX/color/._SKILL.md": "x", "titles/": "" }) },
      { path: "sound.skill", bytes: zip({ "SKILL.md": "---\ndescription: Music.\n---\n\nUnder speech." }, { stored: true }) },
      { path: "broken.zip", bytes: new Uint8Array([1, 2, 3]) },
      // As Windows PowerShell's Compress-Archive makes them: backslashes, and an entry for each empty folder.
      { path: "grade.zip", bytes: zip({ "grade\\SKILL.md": skill("grade", "Grading warm."), "grade\\assets\\": "", "grade\\references\\": "", "grade\\references\\look.md": "Warm." }) },
    ];
    expect(imported(files)).toEqual({
      skills: [
        { name: "color", description: "Grading.", files: ["SKILL.md", "references/skin.md"] },
        { name: "grade", description: "Grading warm.", files: ["SKILL.md", "references/look.md"] },
        { name: "loose", description: "Loose.", files: ["SKILL.md"] },
        { name: "sound", description: "Music.", files: ["SKILL.md"] },
      ],
      skipped: ["Brand Pack/__MACOSX: It's hidden.", "broken.zip: It isn't a zip file."],
    });
  });

  it("refuses a zip that unpacks to too much, whatever sizes it claims", () => {
    const bomb = zip({ "a/SKILL.md": "x".repeat(40 * 1024 * 1024) }, { claimedSize: 10 });
    expect(bomb.byteLength).toBeLessThan(100 * 1024);
    expect(imported([{ path: "bomb.zip", bytes: bomb }]).skipped).toEqual([expect.stringMatching(/^bomb\.zip: It's damaged, or unpacks to more than 32 MB\.$/)]);
    expect(() => unzip(zip({ a: "1", b: "2", c: "3" }), { entries: 2, bytes: 100 })).toThrow("more than 2 files");
    expect(() => unzip(zip({ a: "x".repeat(200) }), { entries: 2, bytes: 100 })).toThrow("more than");
  });

  it("never inflates or counts the files a zip is read without", () => {
    const repo = zip({ "r-1/docs/bomb.bin": "x".repeat(40 * 1024 * 1024), "r-1/docs/a.md": "A", "r-1/color/SKILL.md": "Grading.", "r-1/color/skin.md": "Skin." });
    expect(zipPaths(repo)).toEqual(["r-1/docs/bomb.bin", "r-1/docs/a.md", "r-1/color/SKILL.md", "r-1/color/skin.md"]);
    const { files } = unzip(repo, { entries: 2, bytes: 100 }, (path) => path.startsWith("r-1/color/"));
    expect(files.map((file) => [file.path, new TextDecoder().decode(file.bytes)])).toEqual([
      ["r-1/color/SKILL.md", "Grading."],
      ["r-1/color/skin.md", "Skin."],
    ]);
    expect(() => unzip(repo, { entries: 2, bytes: 100 }, (path) => path.startsWith("r-1/docs/"))).toThrow("more than");
  });
});
