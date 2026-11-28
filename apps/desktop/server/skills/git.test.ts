import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseGitLink } from "../../shared/gitSource.ts";
import { skillsFromGit, updatesFromGit } from "./git.ts";
import { savedSkills, skillOrigin, writeSkills } from "./skills.ts";
import { zip } from "./testing.ts";

const skill = (name: string, description: string, body = "Do it well.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `linker-edit-${name}-`));

/** A repo with these files committed, pushed to a bare one that file:// URLs reach. Returns how to commit again. */
function gitRepo(files: Record<string, string | null>) {
  const root = temp("git-repo");
  const work = path.join(root, "work");
  const bare = path.join(root, "skills.git");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: work, encoding: "utf8" }).trim();
  fs.mkdirSync(work);
  git("init", "-q", "-b", "main");
  const commit = (changes: Record<string, string | null>) => {
    for (const [file, text] of Object.entries(changes)) {
      const full = path.join(work, file);
      if (text === null) fs.rmSync(full, { recursive: true, force: true });
      else fs.mkdirSync(path.dirname(full), { recursive: true }), fs.writeFileSync(full, text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "change");
    git("push", "-q", bare, "main");
    return git("rev-parse", "HEAD");
  };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const first = commit(files);
  return { url: `file:///${bare.split(path.sep).join("/").replace(/^\//, "")}`, first, commit };
}

describe("skills from a Git repo", () => {
  it("imports the folders with a SKILL.md, then updates the ones that changed and reports one gone", async () => {
    const repo = gitRepo({
      "README.md": "# Our skills",
      "docs/writing.md": "# How we write skills",
      "skills/color/SKILL.md": skill("color", "Grading."),
      "skills/color/references/skin.md": "Skin on the line.",
      "skills/color/.DS_Store": "x",
      "skills/sound/SKILL.md": skill("sound", "Levels."),
    });
    const dir = temp("git-skills");
    const source = parseGitLink(repo.url)!;

    const found = await skillsFromGit(source, new Set());
    expect(found.from).toMatch(/^linker-edit-git-repo-\w+\/skills$/);
    expect(found.skipped).toEqual([{ path: "skills/skills/color/.DS_Store", reason: "It's hidden." }]);
    expect(writeSkills(dir, found.skills)).toEqual({ imported: ["color", "sound"], replaced: [], skipped: [] });
    expect(fs.readFileSync(path.join(dir, "color", "references", "skin.md"), "utf8")).toBe("Skin on the line.");
    expect(skillOrigin(fs.readFileSync(path.join(dir, "color", "SKILL.md"), "utf8"))).toEqual({ source: `${repo.url}#:skills/color`, commit: repo.first });
    expect(savedSkills(dir).map((saved) => saved.source)).toEqual([`${repo.url}#:skills/color`, `${repo.url}#:skills/sound`]);

    // Nothing new: the remote is asked, nothing is cloned.
    expect(await updatesFromGit(dir, new Set())).toMatchObject({ skills: [], current: ["color", "sound"], skipped: [] });

    // Only color changes; the docs change doesn't make sound a new version.
    const second = repo.commit({ "skills/color/SKILL.md": skill("color", "Grading, warmer."), "docs/writing.md": "# Shorter" });
    const update = await updatesFromGit(dir, new Set());
    expect(update).toMatchObject({ current: ["sound"], skipped: [{ path: "color/.DS_Store", reason: "It's hidden." }] });
    expect(update.skills.map((updated) => updated.name)).toEqual(["color"]);
    expect(writeSkills(dir, update.skills)).toMatchObject({ imported: ["color"], replaced: ["color"] });
    expect(savedSkills(dir).find((saved) => saved.name === "color")!.description).toBe("Grading, warmer.");
    expect(skillOrigin(fs.readFileSync(path.join(dir, "color", "SKILL.md"), "utf8"))!.commit).toBe(second);
    // Its files are replaced whole, as an import does.
    expect(fs.existsSync(path.join(dir, "color", "references", "skin.md"))).toBe(true);

    repo.commit({ "skills/sound": null });
    expect(await updatesFromGit(dir, new Set())).toMatchObject({
      skills: [],
      current: ["color"],
      skipped: [{ path: "sound", reason: expect.stringMatching(/^It's no longer in .+\/skills\. It stays here until you remove it\.$/) }],
    });
    expect(fs.existsSync(path.join(dir, "sound", "SKILL.md"))).toBe(true);
  });

  it("imports the folder a link points at, and says when there are no skills there", async () => {
    const repo = gitRepo({ "skills/color/SKILL.md": skill("color", "Grading."), "skills/sound/SKILL.md": skill("sound", "Levels."), "docs/a.md": "A" });
    const color = await skillsFromGit(parseGitLink(`${repo.url}#main:skills/color`)!, new Set());
    expect(color.skills.map((found) => [found.name, skillOrigin(found.files.get("SKILL.md")!)!.source])).toEqual([["color", `${repo.url}#main:skills/color`]]);
    await expect(skillsFromGit(parseGitLink(`${repo.url}#:docs`)!, new Set())).rejects.toThrow(/^There are no skills in .+\/skills\/docs: no folder in it has a SKILL\.md\.$/);
    await expect(skillsFromGit(parseGitLink(`${repo.url}#nope`)!, new Set())).rejects.toThrow(/^There's no branch or tag nope in /);
  });

  it("says plainly when it needs Git and it isn't installed", async () => {
    await expect(skillsFromGit(parseGitLink("https://gitlab.com/group/skills")!, new Set(), { git: "git-that-is-not-installed" })).rejects.toThrow(
      "Install Git to import from gitlab.com, or download the repo as a zip and drop it here.",
    );
  });
});

describe("skills from GitHub", () => {
  const sha = (n: number) => String(n).repeat(40);
  let server: http.Server;
  let options: { github: { api: string; codeload: string }; git: string };
  const asked: string[] = [];
  // What the fake GitHub has: each ref's commit, and each commit's zip.
  const commits = new Map<string, string>();
  const zips = new Map<string, Uint8Array>();

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      asked.push(request.url!);
      const ref = /^\/api\/repos\/ferret\/skills\/commits\/(.+)$/.exec(request.url!)?.[1];
      const zipped = /^\/codeload\/ferret\/skills\/zip\/(\w+)$/.exec(request.url!)?.[1];
      if (ref !== undefined) {
        const commit = commits.get(decodeURIComponent(ref));
        response.writeHead(commit ? 200 : 422).end(commit ?? "{}");
      } else if (zipped && zips.has(zipped)) response.writeHead(200, { "content-type": "application/zip" }).end(zips.get(zipped));
      else response.writeHead(404).end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    options = { github: { api: `${base}/api`, codeload: `${base}/codeload` }, git: "git-that-is-not-installed" };
  });
  afterAll(() => server.close());

  it("takes a public repo's zip without Git, unpacking only its skills, and updates from it", async () => {
    commits.set("HEAD", sha(1));
    commits.set("feat/titles", sha(1));
    const big = "x".repeat(40 * 1024 * 1024);
    zips.set(sha(1), zip({ [`skills-${sha(1)}/docs/huge.txt`]: big, [`skills-${sha(1)}/README.md`]: "# Skills", [`skills-${sha(1)}/skills/titles/SKILL.md`]: skill("titles", "Lower thirds.") }));
    const dir = temp("github-skills");

    const found = await skillsFromGit(parseGitLink("https://github.com/ferret/skills")!, new Set(), options);
    expect(found).toMatchObject({ from: "ferret/skills", skipped: [] });
    expect(found.skills.map((imported) => [imported.name, skillOrigin(imported.files.get("SKILL.md")!)])).toEqual([
      ["titles", { source: "https://github.com/ferret/skills/tree/HEAD/skills/titles", commit: sha(1) }],
    ]);
    writeSkills(dir, found.skills);

    // A branch with a "/" in it, from a link to a folder on it.
    const branch = await skillsFromGit(parseGitLink("https://github.com/ferret/skills/tree/feat/titles/skills/titles")!, new Set(), options);
    expect(skillOrigin(branch.skills[0]!.files.get("SKILL.md")!)!.source).toBe("https://github.com/ferret/skills/tree/feat/titles/skills/titles");

    asked.length = 0;
    expect(await updatesFromGit(dir, new Set(), options)).toMatchObject({ skills: [], current: ["titles"], from: ["ferret/skills"] });
    expect(asked).toEqual(["/api/repos/ferret/skills/commits/HEAD"]);

    commits.set("HEAD", sha(2));
    zips.set(sha(2), zip({ [`skills-${sha(2)}/skills/titles/SKILL.md`]: skill("titles", "Lower thirds, bigger.") }));
    const update = await updatesFromGit(dir, new Set(), options);
    expect(update.skills.map((updated) => [updated.name, updated.description])).toEqual([["titles", "Lower thirds, bigger."]]);
  });

  it("goes through Git for a repo GitHub won't zip, such as a private one", async () => {
    await expect(skillsFromGit(parseGitLink("https://github.com/ferret/private")!, new Set(), options)).rejects.toThrow(
      "Install Git to import from github.com, or download the repo as a zip and drop it here.",
    );
  });
});
