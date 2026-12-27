import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createResolveConnection, type ResolveConnection } from "./connection.ts";
import { hasPython } from "./testing.ts";

type Clip = { id: string; start: number; end: number };
const row = (name: string): Clip[] => Array.from({ length: 150 }, (_, i) => ({ id: `${name}${i}`, start: i * 50, end: i * 50 + 50 }));
const project = () => ({ video: [row("v"), [] as Clip[]], audio: [row("a")], other: [row("o")], current: "Edit" });

let connection: ResolveConnection | null = null;
afterEach(() => {
  connection?.close();
  delete process.env.LINKER_EDIT_FAKE_RESOLVE;
});

/** Reads the timeline, lets `meanwhile` change it as the user would in Resolve, then zooms clip v30: the clips whose ids were asked, and the clips changed. */
async function zoomV30(meanwhile: (now: ReturnType<typeof project>) => void = () => {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-starts-")), "state.json");
  const write = ({ video, audio, other, current }: ReturnType<typeof project>) =>
    fs.writeFileSync(file, JSON.stringify({ log_ids: true, project: { name: "Doc", id: "p", current, timelines: [{ id: "t1", name: "Edit", video, audio }, { id: "t2", name: "Other", video: other, audio: [] }] }, media: { name: "Master", clips: [] } }));
  const now = project();
  write(now);
  process.env.LINKER_EDIT_FAKE_RESOLVE = file;
  connection = createResolveConnection({ command: process.execPath, args: [path.join(import.meta.dirname, "fixtures", "fakeResolveMcp.mjs")], processes: async () => ({ resolve: null, scriptServer: false }) });
  await connection.runScript("tool_get_timeline", {});
  meanwhile(now);
  write(now);
  fs.writeFileSync(`${file}.log`, "");
  const refused = await connection.runScript("tool_set_clip_properties", { item_ids: ["v30"], properties: { ZoomX: 2 } }).then(() => null, (error: Error) => error.message);
  const calls = fs.readFileSync(`${file}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as [string, string]);
  const of = (method: string) => calls.filter(([name]) => name === method).map(([, id]) => id);
  return { asked: new Set(of("GetUniqueId")).size, changed: of("SetProperty"), refused };
}

describe.skipIf(!hasPython)("finding a clip by where it was last seen", () => {
  it("asks that clip for its id, not every clip on the timeline", async () => {
    expect(await zoomV30()).toEqual({ asked: 1, changed: ["v30"], refused: null });
  });

  it("asks only the clips around it when clips before it were removed with ripple", async () => {
    const { asked, changed } = await zoomV30(({ video, audio }) => {
      for (const track of [video[0]!, audio[0]!]) {
        track.splice(3, 2);
        for (const clip of track.slice(3)) Object.assign(clip, { start: clip.start - 100, end: clip.end - 100 });
      }
    });
    expect(changed).toEqual(["v30"]);
    expect(asked).toBeLessThan(15);
  });

  it.each<[string, Parameters<typeof zoomV30>[0]]>([
    ["another clip took its place", ({ video: [track] }) => {
      [track![30]!.id, track![120]!.id] = [track![120]!.id, track![30]!.id];
    }],
    ["it moved to another track", ({ video }) => void video[1]!.push({ ...video[0]!.splice(30, 1)[0]!, start: 9000, end: 9050 })],
  ])("changes the right clip when %s", async (_what, meanwhile) => {
    expect(await zoomV30(meanwhile)).toMatchObject({ changed: ["v30"], refused: null });
  });

  it.each<[string, Parameters<typeof zoomV30>[0]]>([
    ["it was deleted", ({ video }) => void video[0]!.splice(30, 1)],
    ["another timeline is open", (now) => void (now.current = "Other")],
  ])("changes nothing when %s", async (_what, meanwhile) => {
    expect(await zoomV30(meanwhile)).toMatchObject({ changed: [], refused: expect.stringContaining("These clips aren't on the timeline: v30") });
  });
});
