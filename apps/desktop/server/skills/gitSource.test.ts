import { describe, expect, it } from "vitest";
import { parseGitLink, repoLabel, sourceUrl, webUrl, type GitSource } from "../../shared/gitSource.ts";

const at = (repo: string, ref: string | null = null, path = ""): GitSource => ({ repo, ref, path });

describe("a pasted Git link", () => {
  it.each<[string, GitSource | null]>([
    ["https://github.com/anthropics/skills", at("https://github.com/anthropics/skills")],
    ["  github.com/anthropics/skills/  ", at("https://github.com/anthropics/skills")],
    ["https://github.com/anthropics/skills.git", at("https://github.com/anthropics/skills")],
    ["https://www.github.com/anthropics/skills?tab=readme-ov-file#readme", at("https://github.com/anthropics/skills")],
    ["https://github.com/anthropics/skills/tree/main", at("https://github.com/anthropics/skills", "main")],
    ["https://github.com/anthropics/skills/tree/main/skills/pdf", at("https://github.com/anthropics/skills", "main", "skills/pdf")],
    ["https://github.com/o/r/tree/v1.2/my%20skills/", at("https://github.com/o/r", "v1.2", "my skills")],
    ["https://github.com/o/r/blob/main/skills/pdf/SKILL.md", at("https://github.com/o/r", "main", "skills/pdf")],
    ["https://github.com/o/r/blob/main/SKILL.md", at("https://github.com/o/r", "main", "")],
    ["https://github.com/o/r/tree/HEAD/skills", at("https://github.com/o/r", null, "skills")],
    // Fetching finds out the branch is feat/x.
    ["https://github.com/o/r/tree/feat/x/skills", at("https://github.com/o/r", "feat", "x/skills")],
    ["https://github.com/o/r/issues/3", at("https://github.com/o/r")],
    ["git@github.com:o/r.git", at("git@github.com:o/r.git")],
    ["ssh://git@github.com/o/r", at("ssh://git@github.com/o/r")],
    ["https://gitlab.com/group/sub/repo.git", at("https://gitlab.com/group/sub/repo.git")],
    ["https://gitlab.com/group/repo/-/tree/main/skills/color", at("https://gitlab.com/group/repo", "main", "skills/color")],
    ["https://gitlab.com/group/repo/-/blob/dev/color/SKILL.md", at("https://gitlab.com/group/repo", "dev", "color")],
    ["git@gitlab.com:group/repo.git", at("git@gitlab.com:group/repo.git")],
    ["https://git.example.com/team/skills.git#release/2:shared/color", at("https://git.example.com/team/skills.git", "release/2", "shared/color")],
    ["file:///C:/repos/skills.git#:color", at("file:///C:/repos/skills.git", null, "color")],
    ["https://github.com/anthropics", null],
    ["github.com", null],
    ["my skills", null],
    ["", null],
    ["C:\\repos\\skills", null],
    ["--upload-pack=touch /tmp/x", null],
  ])("%s", (link, source) => {
    expect(parseGitLink(link)).toEqual(source);
  });

  it.each<GitSource>([
    at("https://github.com/o/r"),
    at("https://github.com/o/r", "main", "skills/pdf"),
    at("https://github.com/o/r", null, "my skills/pdf"),
    at("https://github.com/o/r", "v2", ""),
    at("https://gitlab.com/group/repo.git", "release/2", "shared/color"),
    at("git@host.example:team/skills.git", null, "color"),
    at("file:///tmp/skills.git"),
  ])("reads back the link written for %j", (source) => {
    expect(parseGitLink(sourceUrl(source))).toEqual(source);
  });

  it("is named owner/repo and links to a page where there is one", () => {
    expect([at("git@github.com:o/r.git", "main", "pdf"), at("https://gitlab.com/group/sub/repo.git"), at("git@host:team/skills.git"), at("file:///C:/x/skills.git")].map((source) => [repoLabel(source), webUrl(source)])).toEqual([
      ["o/r", "https://github.com/o/r/tree/main/pdf"],
      ["sub/repo", "https://gitlab.com/group/sub/repo"],
      ["team/skills", null],
      ["x/skills", null],
    ]);
  });
});
