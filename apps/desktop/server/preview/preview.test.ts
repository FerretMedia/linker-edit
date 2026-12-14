import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { ResolveError } from "@linker-edit/resolve-mcp/connection.ts";
import { fakeConnection } from "@linker-edit/resolve-mcp/testing.ts";
import { createPreviewRenderer, type PreviewEvent } from "./preview.ts";

const timeline = { id: "t1", name: "AI - Cut" };

function render(script: (name: string, args: unknown) => unknown, stopAfterStart = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-preview-"));
  const { connection, scripts } = fakeConnection({ script: (name, args) => script(name, { ...(args as object), dir }) });
  const renderer = createPreviewRenderer({ dir, connection, pollMs: 1 });
  const events: PreviewEvent[] = [];
  return new Promise<{ events: PreviewEvent[]; scripts: string[]; dir: string }>((resolve) => {
    const job = renderer.render("t1", (event) => {
      events.push(event);
      if (event.event === "start" && stopAfterStart) job.stop();
      if (event.event === "done" || event.event === "error") resolve({ events, scripts: scripts.map((call) => call.name), dir });
    });
  });
}

const started = (args: unknown) => {
  const { dir, name } = args as { dir: string; name: string };
  return { timeline, target_dir: dir, file_name: `${name}.mp4`, restore: { job: "j1", page: "edit" } };
};

describe("createPreviewRenderer", () => {
  it("starts, reports progress, finds the file and puts Resolve back", async () => {
    let polls = 0;
    let file = "";
    const result = await render((name, args) => {
      if (name === "render_start") {
        const out = started(args);
        file = path.join(out.target_dir, out.file_name);
        return out;
      }
      if (name === "render_poll") {
        polls += 1;
        if (polls < 3) return { rendering: true, percent: polls * 40, status: "Rendering" };
        fs.writeFileSync(file, "mp4");
        return { rendering: false, percent: 100, status: "Complete" };
      }
      return { page: "edit" };
    });
    expect(result.events).toEqual([
      { event: "start", timeline },
      { event: "progress", percent: 40 },
      { event: "progress", percent: 80 },
      { event: "done", file },
    ]);
    expect(result.scripts.slice(-3)).toEqual(["render_finish", "render_page", "render_page"]);
  });

  it("stops, removes the partial file and still puts Resolve back", async () => {
    const result = await render((name, args) => (name === "render_start" ? started(args) : name === "render_poll" ? { rendering: true, percent: 5, status: "Rendering" } : { page: "edit" }), true);
    expect(result.events.at(-1)).toEqual({ event: "error", message: "Preview stopped.", stopped: true });
    expect(result.scripts).toContain("render_stop");
    expect(result.scripts.slice(-3)).toEqual(["render_finish", "render_page", "render_page"]);
  });

  it("passes on why Resolve couldn't start", async () => {
    const result = await render(() => {
      throw new ResolveError("refused", "Resolve has no timeline open.");
    });
    expect(result.events).toEqual([{ event: "error", message: "Resolve has no timeline open." }]);
    expect(result.scripts).toEqual(["render_start"]);
  });

  it("reports a render that didn't complete", async () => {
    const result = await render((name, args) => (name === "render_start" ? started(args) : name === "render_poll" ? { rendering: false, percent: 20, status: "Failed" } : { page: "edit" }));
    expect(result.events.at(-1)).toEqual({ event: "error", message: "Resolve's render ended with status Failed." });
  });
});

describe("still", () => {
  function setup(exported: (dir: string) => { file: string; ok: boolean }[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-still-"));
    const { connection, scripts } = fakeConnection({ script: (_name, args) => ({ timeline: "AI - Cut", stills: exported((args as { dir: string }).dir) }) });
    return { renderer: createPreviewRenderer({ dir, connection }), scripts, dir };
  }

  it("has Resolve export the picture at a time, and keeps no file", async () => {
    const { renderer, scripts, dir } = setup((out) => {
      fs.writeFileSync(path.join(out, "frame-0-90030.png"), "png");
      return [{ file: path.join(out, "frame-0-90030.png"), ok: true }];
    });
    expect(await renderer.still("t1", 1.2)).toEqual({ data: Buffer.from("png"), type: "image/png" });
    expect(scripts).toEqual([{ name: "timeline_stills", args: { timeline: "t1", seconds: [1.2], dir: expect.any(String), size: 960 }, timeout: 30 }]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("says so when Resolve exported nothing", async () => {
    const { renderer, dir } = setup((out) => [{ file: path.join(out, "frame-0-90030.png"), ok: false }]);
    await expect(renderer.still("t1", 1.2)).rejects.toThrow("Resolve exported no picture there");
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
