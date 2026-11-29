import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createGraphicHistory, renderAt } from "./graphics.ts";
import type { AgentTurn } from "./history.ts";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-graphic-history-"));
  fs.mkdirSync(path.join(dir, "graphics"));
  fs.mkdirSync(path.join(dir, "renders"));
  const file = (name: string) => path.join(dir, ...name.split("/"));
  return {
    dir,
    history: createGraphicHistory(dir),
    write: (name: string, bytes: string | Buffer) => fs.writeFileSync(file(name), bytes),
    read: (name: string) => fs.readFileSync(file(name)),
    git: (...args: string[]) => execFileSync("git", args, { cwd: dir }),
  };
}

const turn = (prompt: string, actions: string[]): AgentTurn => ({ provider: "claude", prompt, actions, summary: "", thread: "thread-1" });

// A GIMP file starts with this, and holds bytes Git must keep as they are.
const xcf = (title: string) => Buffer.concat([Buffer.from("gimp xcf v011\0"), Buffer.from(`\r\n${title}\0\xff`, "latin1")]);

describe("graphic history", () => {
  it("saves a version after each turn that changed a graphic, and a restore as a new one with the first version's bytes", async () => {
    const { dir, history, write, read, git } = setup();
    write("graphics/Thumbnail.xcf", xcf("white title"));
    write("renders/Thumbnail.png", "white png");
    write("renders/Thumbnail-small.png", "white small png");
    const first = await history.record(turn("Make a thumbnail", ['add_layer {"name":"Thumbnail","kind":"text"}', 'render {"name":"Thumbnail"}']));
    expect(first).toMatchObject({ changes: ['"Thumbnail": new graphic'] });

    write("graphics/Thumbnail.xcf", xcf("red title"));
    write("renders/Thumbnail.png", "red png");
    // Hashed in while the turn still runs, so its save has less to do.
    await history.hashAhead!("Thumbnail");
    await history.hashAhead!("Banner");
    expect(git("cat-file", "-t", git("hash-object", "graphics/Thumbnail.xcf").toString().trim()).toString()).toBe("blob\n");
    const second = await history.record(turn("Make the title red", ['set_text {"name":"Thumbnail","layer":"title","color":"#ff0000"}']));
    expect(second).toMatchObject({ changes: ['"Thumbnail": changed'] });
    // A turn that changed nothing saves nothing.
    expect(await history.record(turn("What fonts are there?", []))).toBeNull();

    expect(await history.restore!(first!.commit)).toMatchObject({ graphics: ["Thumbnail"] });
    expect(read("graphics/Thumbnail.xcf").equals(xcf("white title"))).toBe(true);
    expect(git("show", "HEAD:graphics/Thumbnail.xcf").equals(xcf("white title"))).toBe(true);
    expect(read("renders/Thumbnail.png").toString()).toBe("white png");
    expect(git("status", "--porcelain").toString()).toBe("");

    const log = await history.log();
    expect(log).toMatchObject([
      { agent: null, subject: `Restored ${first!.commit}: Make a thumbnail`, prompt: null, changes: [`"Thumbnail": restored from ${first!.commit}`], graphics: ["Thumbnail"] },
      {
        commit: second!.commit,
        agent: "claude",
        subject: "Make the title red",
        prompt: "Make the title red",
        actions: ['set_text {"name":"Thumbnail","layer":"title","color":"#ff0000"}'],
        thread: "thread-1",
        graphics: ["Thumbnail"],
      },
      { commit: first!.commit, agent: "claude", changes: ['"Thumbnail": new graphic'], graphics: ["Thumbnail"], timelines: [] },
    ]);
    expect(git("log", "-1", "--format=%B", first!.commit).toString()).toContain('GIMP actions:\n- add_layer {"name":"Thumbnail","kind":"text"}\n');

    // Each version's render, for the history panel.
    expect((await renderAt(dir, first!.commit, "Thumbnail"))?.toString()).toBe("white png");
    expect((await renderAt(dir, second!.commit, "Thumbnail"))?.toString()).toBe("red png");
    expect(await renderAt(dir, second!.commit, "Banner")).toBeNull();
    expect(await renderAt(dir, "--output=x", "Thumbnail")).toBeNull();
    // The restore is a version like the others: restoring the red one undoes it.
    await history.restore!(second!.commit);
    expect(read("graphics/Thumbnail.xcf").equals(xcf("red title"))).toBe(true);
    expect(read("renders/Thumbnail-small.png").toString()).toBe("white small png");
  });

  it("keeps what the user saved in GIMP as a version of its own before a turn and before a restore, and leaves a new graphic to the turn", async () => {
    const { dir, history, write, read } = setup();
    write("graphics/Thumbnail.xcf", xcf("blank"));
    // Made by Linker-Edit when the project was added, not by the user.
    expect(await history.record()).toBeNull();
    const first = await history.record(turn("Add a title", ["add_layer"]));

    write("graphics/Thumbnail.xcf", xcf("moved by hand"));
    expect(await history.record()).toMatchObject({ changes: ['"Thumbnail": changed'] });
    write("renders/Thumbnail.png", "png");
    expect(await history.record(turn("Render it", ["render"]))).toMatchObject({ changes: ['"Thumbnail": rendered again'] });

    write("graphics/Thumbnail.xcf", xcf("nudged by hand"));
    const restored = await history.restore!(first!.commit);
    expect(read("graphics/Thumbnail.xcf").equals(xcf("blank"))).toBe(true);
    // The first version had no render yet.
    expect(fs.existsSync(path.join(dir, "renders", "Thumbnail.png"))).toBe(false);
    expect((await history.log()).map((entry) => `${entry.agent ?? "user"}: ${entry.subject}`)).toEqual([
      `user: Restored ${first!.commit}: Add a title`,
      "user: Changes made in GIMP",
      "claude: Render it",
      "user: Changes made in GIMP",
      "claude: Add a title",
    ]);
    // Restoring what's there already saves nothing.
    expect(await history.restore!(restored!.commit)).toBeNull();
    await expect(history.restore!("--output=x")).rejects.toThrow("The edit history has no version --output=x.");
    await expect(history.restore!("abcdef1")).rejects.toThrow("The edit history has no version abcdef1.");
  });
});
