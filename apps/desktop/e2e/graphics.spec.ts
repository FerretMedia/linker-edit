import { expect, test } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { hasPython } from "@linker-edit/resolve-mcp/testing.ts";
import { HOME_ENV } from "./home.ts";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts gives the server a stand-in GIMP that logs each call here, and a recorded graphic turn.
const gimpLog = path.join(os.tmpdir(), "linker-edit-e2e", "fake-gimp.jsonl");

const calls = () =>
  fs.existsSync(gimpLog)
    ? fs
        .readFileSync(gimpLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { op: string; at: number })
    : [];

test("a graphic project shows each render as the agent makes it, GIMP's state in the footer, and each version in its history", async ({ page }) => {
  // chat.spec.ts may switch the server to Supervised meanwhile: then each graphic change asks first.
  await page.addLocatorHandler(page.getByText(/^Allow GIMP:/), () => page.getByRole("button", { name: "Allow", exact: true }).click());
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("radio", { name: "Graphic", exact: true }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Thumbnail");
  await page.getByRole("radio", { name: /YouTube thumbnail/ }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();

  const sidebar = page.getByRole("navigation", { name: "Threads" });
  await expect(sidebar.getByText("Thumbnail").first()).toBeVisible();
  // Its graphic panel opens with it, before anything is rendered.
  await expect(page.getByText("Thumbnail.xcf")).toBeVisible();
  await expect(page.getByText("No render yet.")).toBeVisible();
  // The footer says how GIMP is.
  const footer = page.getByRole("button", { name: /GIMP stand-in/ });
  await expect(footer).toContainText("Graphic tools ready");

  // When the render shows, by the page's clock, which is the computer's like the stand-in's.
  await page.evaluate(() => {
    document.addEventListener(
      "load",
      (event) => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.alt.startsWith("Latest render")) (window as { shownAt?: number }).shownAt ??= Date.now();
      },
      true,
    );
  });
  await page.getByRole("textbox").last().fill("Make a YouTube thumbnail that says I TRIED A GIMP MCP");
  await page.getByRole("button", { name: "Send" }).click();
  const render = page.getByRole("img", { name: "Latest render of Thumbnail" });
  await expect(render).toBeVisible();
  await expect(render).toHaveJSProperty("complete", true);
  await expect(page.getByText("The title reads at thumbnail size.")).toBeVisible();

  const ops = calls().map((call) => call.op);
  expect(ops.indexOf("graphic_new")).toBeLessThan(ops.indexOf("add_layer"));
  expect(ops.indexOf("add_layer")).toBeLessThan(ops.indexOf("render"));
  const shown = (await page.evaluate(() => (window as { shownAt?: number }).shownAt))!;
  // The bridge answers a render as soon as it has it: from there to the panel showing it.
  const rendered = calls().findLast((call) => call.op === "render" && call.at <= shown)!.at;
  console.log(`Render to panel: ${shown - rendered} ms`);
  expect(shown - rendered).toBeLessThan(1000);

  // The turn ended in a version in the history panel, with its render. The next adds another title layer.
  const dir = (await page.locator("header").getByText("Thumbnail", { exact: true }).getAttribute("title"))!;
  const layers = () => (JSON.parse(fs.readFileSync(path.join(dir, "graphics", "Thumbnail.xcf"), "utf8")) as { layers: unknown[] }).layers.length;
  await expect(page.getByText(/^Saved to edit history/)).toHaveCount(1);
  await page.getByRole("textbox").last().fill("Make the title red");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/^Saved to edit history/)).toHaveCount(2);
  expect(layers()).toBe(3);

  await page.getByRole("tab", { name: "History" }).click();
  const history = page.getByRole("tabpanel", { name: "History" });
  const versions = history.getByRole("img", { name: /^Thumbnail in [0-9a-f]+$/ });
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toHaveJSProperty("naturalWidth", 1);
  const first = history.getByRole("listitem").filter({ hasText: "Make a YouTube thumbnail" });
  const commit = (await first.locator("span.font-mono").textContent())!;

  // Restore brings the first version back as a third.
  await first.getByRole("button", { name: "Restore" }).click();
  await expect(versions).toHaveCount(3);
  await expect(history.getByText(`Restored ${commit}: Make a YouTube thumbnail`)).toBeVisible();
  expect(layers()).toBe(2);
  expect(fs.readFileSync(path.join(dir, "graphics", "Thumbnail.xcf"))).toEqual(execFileSync("git", ["show", `${commit}:graphics/Thumbnail.xcf`], { cwd: dir }));

  // A video project's footer isn't GIMP's.
  await sidebar.getByText("workspace").first().click();
  await expect(footer).toHaveCount(0);
});

test.describe("a video's Thumbnail button", () => {
  // A server of its own: the shared one has no Resolve, and a Resolve it found would link its videos. This one has a
  // stand-in Resolve with the video's project open, whose scripts run in Python, and the stand-in GIMP.
  const port = 4396;
  const home = path.join(os.tmpdir(), "linker-edit-e2e-thumbnail");
  const projects = path.join(home, "projects");
  let server: ChildProcess | undefined;

  test.skip(!hasPython, "The stand-in Resolve runs its scripts in Python.");

  test.beforeAll(async () => {
    fs.rmSync(home, { recursive: true, force: true });
    const video = path.join(home, "Launch");
    fs.mkdirSync(video, { recursive: true });
    fs.writeFileSync(path.join(video, "linker-edit.json"), JSON.stringify({ version: 1, name: "Launch", resolve: { kind: "local", name: "Launch", projectId: "launch-id" } }));
    fs.writeFileSync(path.join(video, "PROJECT.md"), `# How we cut the launch\n\n## Footage\n- ${home}\n`);
    // Your own thumbnail template, a GIMP file of the stand-in's.
    fs.mkdirSync(path.join(home, "templates"));
    const title = { name: "{title}", kind: "text", x: 60, y: 260, width: 600, height: 120, text: "TITLE" };
    fs.writeFileSync(path.join(home, "templates", "Thumbnail.xcf"), JSON.stringify({ width: 1280, height: 720, layers: [title] }));
    const resolveState = path.join(home, "resolve.json");
    const edit = { id: "t1", name: "Edit", video: [[{ id: "i1", start: 90000, end: 90300, media: "m1" }]], audio: [] };
    const media = { name: "Master", clips: [{ id: "m1", name: "m1.mov", path: path.join(home, "m1.mov") }], folders: [] };
    fs.writeFileSync(resolveState, JSON.stringify({ project: { name: "Launch", id: "launch-id", current: "Edit", timelines: [edit] }, media }));
    // Resolve being found makes this an edit computer, whose speech engine is set up at once: these stand for it.
    const tools = path.join(home, "tools");
    fs.mkdirSync(path.join(tools, "models"), { recursive: true });
    for (const file of ["whisper-cli", "models/ggml-large-v3-turbo-q8_0.bin", "models/ggml-silero-v5.1.2.bin"]) fs.writeFileSync(path.join(tools, file), "");
    const configFile = path.join(home, "linker-edit.config.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        port,
        workspaceDir: video,
        projectsDir: projects,
        previewDir: path.join(home, "previews"),
        transcriptsDir: path.join(home, "transcripts"),
        toolsDir: tools,
        whisperCli: path.join(tools, "whisper-cli"),
      }),
    );
    server = spawn(process.execPath, ["server/index.ts"], {
      env: {
        ...process.env,
        ...HOME_ENV,
        LINKER_EDIT_CONFIG: configFile,
        LINKER_EDIT_FAKE_RESOLVE: resolveState,
        LINKER_EDIT_FAKE_GIMP: path.join(home, "fake-gimp.jsonl"),
        LINKER_EDIT_REPLAY: path.join("server", "providers", "fixtures", "claude-turn.jsonl"),
        LINKER_EDIT_REPLAY_GRAPHIC: path.join("server", "providers", "fixtures", "claude-graphic-turn.jsonl"),
        // The shared server's agents, signed in.
        LINKER_EDIT_FAKE_AGENTS: path.join(os.tmpdir(), "linker-edit-e2e", "agents.json"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes(`on http://127.0.0.1:${port}`)) resolve();
      });
      server!.on("exit", (code) => reject(new Error(`The thumbnail test's server stopped (exit ${code}).`)));
    });
  });

  test.afterAll(() => {
    server?.kill();
  });

  test("makes a graphic project from 6 stills of the video in Resolve, and its agent starts on the thumbnail", async ({ page }) => {
    await page.goto(`http://127.0.0.1:${port}/`);
    // The video is open in the stand-in Resolve, and the page lands on it.
    await expect(page.getByRole("button", { name: /Launch · Edit/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Project: Launch" })).toBeVisible();
    await page.getByRole("button", { name: "Thumbnail", exact: true }).click();

    const sidebar = page.getByRole("navigation", { name: "Threads" });
    await expect(sidebar.getByText("Launch thumbnail")).toBeVisible();
    // Its first message, which names the thread.
    await expect(page.getByRole("heading", { name: 'Make the YouTube thumbnail for the video "How we cut the launch".', level: 1 })).toBeVisible();
    await expect(page.getByText(/6 stills from its timeline "Edit" are in stills\//)).toBeVisible();
    // The agent works on the copy of the template, and its render shows beside the chat.
    await expect(page.getByRole("img", { name: "Latest render of Thumbnail" })).toBeVisible();
    await expect(page.getByText("The title reads at thumbnail size.")).toBeVisible();

    const stills = path.join(projects, "Launch thumbnail", "stills");
    expect(fs.readdirSync(stills)).toEqual(["still-1.jpg", "still-2.jpg", "still-3.jpg", "still-4.jpg", "still-5.jpg", "still-6.jpg"]);
    const exported = fs
      .readFileSync(path.join(home, "resolve.json.log"), "utf8")
      .split("\n")
      .filter((line) => line.includes("ExportFrame"));
    expect(exported).toHaveLength(6);
    // A video project has the button; a graphic project doesn't.
    await expect(page.getByRole("button", { name: "Thumbnail", exact: true })).toHaveCount(0);
  });
});
