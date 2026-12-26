import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { HOME_ENV } from "./home.ts";

// A server of its own: what a computer is for is the whole server's, and turning a role off on the shared one would
// take projects away from the specs running beside this one.
const port = 4395;
const home = path.join(os.tmpdir(), "linker-edit-e2e-roles");
let server: ChildProcess | undefined;

test.beforeAll(async () => {
  fs.rmSync(home, { recursive: true, force: true });
  const projects = path.join(home, "projects");
  const video = path.join(home, "Launch");
  const graphic = path.join(home, "Cover");
  for (const [dir, file] of [
    [video, { version: 1, name: "Launch", resolve: null }],
    [graphic, { version: 2, kind: "graphic", name: "Cover", resolve: null }],
  ] as const) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify(file));
  }
  fs.mkdirSync(projects, { recursive: true });
  // Pinned, so each has its folder in the sidebar, threads or not.
  const entries = [{ id: "launch", dir: video, pinned: true }, { id: "cover", dir: graphic, pinned: true }];
  fs.writeFileSync(path.join(projects, "projects.json"), JSON.stringify({ version: 1, projects: entries }));
  // A video editor's speech engine downloads by itself: these stand for it.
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
      resolveMcp: "",
    }),
  );
  server = spawn(process.execPath, ["server/index.ts"], {
    env: { ...process.env, ...HOME_ENV, LINKER_EDIT_CONFIG: configFile, LINKER_EDIT_FAKE_GIMP: path.join(home, "fake-gimp.jsonl") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`on http://127.0.0.1:${port}`)) resolve();
    });
    server!.on("exit", (code) => reject(new Error(`The roles test's server stopped (exit ${code}).`)));
  });
  // Its first list of computers asks each Tailscale peer, which takes seconds when one of them is asleep.
  await fetch(`http://127.0.0.1:${port}/api/machines`);
});

test.afterAll(() => {
  server?.kill();
});

test("a role turned off takes its projects out of the sidebar, and one role stays on", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("linker-edit.sidebar.project-folders", "true"));
  await page.goto(`http://127.0.0.1:${port}/`);
  const sidebar = page.getByRole("navigation", { name: "Threads" });
  const folder = (name: string) => sidebar.getByTestId("sidebar-project-folder").filter({ hasText: name });
  const role = (name: string) => page.getByRole("switch", { name });
  async function setRoles(changes: Record<string, boolean>) {
    await page.getByRole("button", { name: "Settings" }).click();
    for (const [name, on] of Object.entries(changes)) {
      await role(name).click();
      await expect(role(name)).toHaveAttribute("aria-checked", String(on));
    }
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close" }).click();
  }
  await expect(folder("Launch")).toBeVisible();
  await expect(folder("Cover")).toBeVisible();

  // A manager only: neither project shows, the page says where they are, and the last role on can't go off.
  await setRoles({ Manager: true, "Graphics editor": false, "Video editor": false });
  await expect(folder("Launch")).toHaveCount(0);
  await expect(folder("Cover")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Link your edit computer" })).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(role("Manager")).toBeDisabled();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close" }).click();

  // A thread without a project still starts on a manager-only computer, from the empty state.
  await page.getByRole("button", { name: "Start without a project" }).click();
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await expect(folder("No project")).toBeVisible();
});
