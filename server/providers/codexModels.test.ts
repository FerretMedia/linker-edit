import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { listCodexModels, parseCodexModels } from "./codexModels.ts";

// Recorded from model/list of `codex app-server`.
const fixture = new URL("./fixtures/codex-models.json", import.meta.url);
const recorded = JSON.parse(fs.readFileSync(fixture, "utf8")) as { data: Parameters<typeof parseCodexModels>[0] };

/** A stand-in app server that answers model/list in two pages, as a longer list would come. */
function fakeServer(): { command: string; args: string[] } {
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-codex-")), "server.mjs");
  fs.writeFileSync(
    script,
    `import * as fs from "node:fs";
import * as readline from "node:readline";
const { data } = JSON.parse(fs.readFileSync(${JSON.stringify(fs.realpathSync(new URL(fixture)))}, "utf8"));
const pages = [data.slice(0, 1), data.slice(1)];
let ready = false;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") return console.log(JSON.stringify({ id: message.id, result: {} }));
  if (message.method === "initialized") return (ready = true);
  if (message.method === "model/list" && ready) {
    const page = message.params.cursor === "2" ? 1 : 0;
    console.log(JSON.stringify({ method: "thread/started", params: {} }));
    console.log(JSON.stringify({ id: message.id, result: { data: pages[page], nextCursor: page === 0 ? "2" : null } }));
  }
});
`,
  );
  return { command: process.execPath, args: [script] };
}

describe("Codex's models", () => {
  it("lists the models Codex shows, its default first, with their effort levels", () => {
    const [first, ...rest] = recorded.data;
    const models = parseCodexModels([{ ...rest[0]!, hidden: true }, ...rest.slice(1), first!]);
    expect(models.map((model) => model.id)).toEqual(["gpt-6-luna", "gpt-5.6-luna"]);
    expect(models[0]).toEqual({ id: "gpt-6-luna", name: "GPT-6-Luna", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" });
  });

  it("asks the app server page by page", async () => {
    expect(await listCodexModels(fakeServer())).toEqual(parseCodexModels(recorded.data));
  });

  it("fails when the app server stops without an answer", async () => {
    await expect(listCodexModels({ command: process.execPath, args: ["-e", "process.exit(3)"] })).rejects.toThrow("Codex stopped (3)");
  });
});
