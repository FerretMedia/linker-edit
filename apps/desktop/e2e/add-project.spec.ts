import { expect, test, type WebSocketRoute } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { hasPython } from "@linker-edit/resolve-mcp/testing.ts";
import type { ClientMessage } from "../shared/protocol.ts";
import { project, templateState, thread } from "./fake-machine.ts";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts puts a project folder at <tmp>/linker-edit-e2e/team/Promo.
const team = path.join(os.tmpdir(), "linker-edit-e2e", "team");

test("a project folder is picked from the list instead of typed out", async ({ page }) => {
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("tab", { name: "Folder" }).click();

  const field = page.getByRole("combobox", { name: "Project folder" });
  // It starts in the home folder, written out in full.
  await expect(field).toHaveValue(new RegExp(`^${escape(os.homedir())}`));
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeDisabled();

  await field.fill(team + path.sep + "pr");
  const promo = page.getByRole("option", { name: /Promo/ });
  await expect(promo).toContainText("Linker-Edit project");
  await expect(promo).toHaveAttribute("aria-selected", "true");

  // Enter goes into the chosen folder; Enter again, with nothing chosen, adds it.
  await field.press("Enter");
  await expect(field).toHaveValue(path.join(team, "Promo") + path.sep);
  await expect(page.getByRole("option", { name: ".." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  await field.press("Enter");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("navigation").getByText("Promo")).toBeVisible();
});

test("the sidebar doesn't say there are no projects while they load", async ({ page }) => {
  let answer = () => {};
  await page.routeWebSocket(/\/ws/, (socket) => {
    const server = socket.connectToServer();
    const waiting: (string | Buffer)[] = [];
    let hold = true;
    server.onMessage((message) => (hold ? void waiting.push(message) : socket.send(message)));
    answer = () => {
      hold = false;
      for (const message of waiting) socket.send(message);
    };
  });
  const opened = page.waitForEvent("websocket");
  await page.goto("/");
  await opened;
  await expect(page.getByRole("navigation", { name: "Threads" })).toBeVisible();
  await expect(page.getByText("No projects yet")).toHaveCount(0);
  answer();
  await expect(page.getByRole("button", { name: /^Projects/ })).toBeVisible();
});

test("Add project and a look at an unread thread wait for a connection that's still opening", async ({ page, baseURL }) => {
  const template = await templateState(baseURL!);
  const state = { ...template, projects: [project("promo", "Promo", [thread("t1", "Trims", { turnEndedAt: new Date().toISOString() })])], projectId: "promo", threadId: "t1", items: [], busy: false, approvals: [], blocked: null };
  const got: ClientMessage[] = [];
  let connections = 0;
  let open = () => {};
  let opening = Promise.resolve();
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    async (route) => {
      // The page's socket is connecting until this returns.
      connections += 1;
      await opening;
      socket = route;
      route.onMessage((data) => void got.push(JSON.parse(String(data)) as ClientMessage));
      route.send(JSON.stringify({ type: "snapshot", state }));
    },
  );
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Projects/ })).toBeVisible();

  opening = new Promise((resolve) => (open = resolve));
  await socket!.close();
  await expect.poll(() => connections).toBe(2);
  got.length = 0;
  // Back in view, as after a sleep: the thread that finished meanwhile is marked read.
  for (const shown of ["hidden", "visible"]) {
    await page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, shown);
  }
  await openAddProject(page);
  await page.getByRole("tab", { name: "Resolve projects" }).click();
  await expect(page.getByRole("heading", { name: "Add project" })).toBeVisible();
  expect(got).toEqual([]);
  open();
  await expect.poll(() => got.map(({ type }) => type)).toContain("load_library");
});

test("a project comes from Resolve, Google Drive or a folder, never from Blackmagic Cloud by name", async ({ page }) => {
  await page.goto("/");
  await openAddProject(page);
  await expect(page.getByRole("tab")).toHaveText(["New", "Open in Resolve", "Resolve projects", "Google Drive", "Folder"]);
});

test.describe("from Resolve", () => {
  // A server of its own with a stand-in Resolve that has Promo open, and Teaser in its library.
  const port = 4393;
  const home = path.join(os.tmpdir(), "linker-edit-e2e-add-project");
  const projects = path.join(home, "projects");
  const clients = path.join(home, "Clients");
  let server: ChildProcess | undefined;

  test.skip(!hasPython, "The stand-in Resolve runs its scripts in Python.");

  test.beforeAll(async () => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.mkdirSync(clients, { recursive: true });
    const edit = { id: "t1", name: "Edit", video: [], audio: [] };
    const library = { projects: ["Promo"], folders: { Archive: { projects: ["Teaser"] } } };
    fs.writeFileSync(path.join(home, "resolve.json"), JSON.stringify({ project: { name: "Promo", id: "promo-id", current: "Edit", timelines: [edit] }, media: { name: "Master", clips: [], folders: [] }, library }));
    // Resolve being found makes this an edit computer, whose speech engine is set up at once: these stand for it.
    const tools = path.join(home, "tools");
    fs.mkdirSync(path.join(tools, "models"), { recursive: true });
    for (const file of ["whisper-cli", "models/ggml-large-v3-turbo-q8_0.bin", "models/ggml-silero-v5.1.2.bin"]) fs.writeFileSync(path.join(tools, file), "");
    const configFile = path.join(home, "linker-edit.config.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        port,
        workspaceDir: path.join(home, "workspace"),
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
        LINKER_EDIT_CONFIG: configFile,
        LINKER_EDIT_FAKE_RESOLVE: path.join(home, "resolve.json"),
        LINKER_EDIT_FAKE_AGENTS: path.join(os.tmpdir(), "linker-edit-e2e", "agents.json"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes(`on http://127.0.0.1:${port}`)) resolve();
      });
      server!.on("exit", (code) => reject(new Error(`The add project test's server stopped (exit ${code}).`)));
    });
  });

  test.afterAll(() => {
    server?.kill();
  });

  const linkedIn = (folder: string) => {
    const file = path.join(folder, "linker-edit.json");
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { resolve: unknown }).resolve : null;
  };

  test("a project from Resolve gets its folder where the user says, from the sidebar or Resolve projects", async ({ page }) => {
    await page.goto(`http://127.0.0.1:${port}/`);
    const dialog = page.getByRole("dialog", { name: "Add project" });

    // The open project, added from the sidebar, goes straight on to where its folder goes.
    await page.getByRole("button", { name: "Add Promo, open in Resolve" }).click();
    await expect(dialog.getByRole("tab")).toHaveCount(0);
    const location = dialog.getByRole("button", { name: /^Location:/ });
    await expect(location).toHaveAccessibleName(`Location: ${projects}. Change`);
    await expect(dialog.getByText("New folder: Promo")).toBeVisible();
    await location.click();
    const picker = page.getByRole("dialog", { name: "Where the project's folder goes" });
    await picker.getByRole("combobox", { name: "Location" }).fill(clients + path.sep);
    await picker.getByRole("button", { name: "Choose folder" }).click();
    await expect(location).toHaveAccessibleName(`Location: ${clients}. Change`);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => linkedIn(path.join(clients, "Promo"))).toMatchObject({ kind: "local", name: "Promo" });
    // The empty sidebar's Add project button goes away once the first project is in the list.
    await expect(page.getByRole("navigation", { name: "Threads" }).getByText("Promo")).toBeVisible();

    // One from Resolve's library too, after going back to the list once.
    await openAddProject(page);
    await dialog.getByRole("tab", { name: "Resolve projects" }).click();
    await dialog.getByRole("button", { name: /Teaser/ }).click();
    await dialog.getByRole("button", { name: "Resolve projects" }).click();
    await dialog.getByRole("button", { name: /Teaser/ }).click();
    await expect(dialog.getByText("New folder: Teaser")).toBeVisible();
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => linkedIn(path.join(projects, "Teaser"))).toMatchObject({ kind: "local", name: "Teaser" });
  });
});

function escape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
