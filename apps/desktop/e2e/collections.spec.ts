import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { hasPython } from "@linker-edit/resolve-mcp/testing.ts";
import { FAKE_LINKER_PORT, FAKE_ORGS, signedInAccount } from "./fake-linker.ts";
import { HOME_ENV } from "./home.ts";
import { E2E_DIR, PORTS } from "./place.ts";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts gives the server E2E_DIR, signed in at a fake Linker that lists two orgs;
// its first project is the old "workspace" folder.
const dir = E2E_DIR;

async function openBrands(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Brands", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Brands" })).toBeVisible();
}

const setOrgs = (orgs: unknown) => fetch(`http://127.0.0.1:${FAKE_LINKER_PORT}/fake/orgs`, { method: "PUT", body: JSON.stringify(orgs) });

test("a project goes in a series inside a sub-brand of a brand, and gets the brand's rules first", async ({ page }) => {
  await openBrands(page);
  // Each Linker org is a brand; the first one is open, with its brief.
  const nav = page.getByRole("navigation", { name: "Brands" });
  await expect(nav.getByRole("button", { name: "Ferret Media" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Studio North" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ferret Media", level: 1 })).toBeVisible();

  await page.getByRole("textbox", { name: "Rules for the agent" }).fill("End every video on the logo.");
  await page.getByRole("button", { name: "Save rules" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();

  // A sub-brand in the brand, and a series in the sub-brand picked.
  await page.getByRole("button", { name: "New sub-brand" }).click();
  await expect(page.getByRole("combobox", { name: "New sub-brand in" })).toHaveValue(/.+/);
  await page.getByRole("textbox", { name: "New sub-brand name" }).fill("Shorts");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("textbox", { name: "Sub-brand name" })).toHaveValue("Shorts");
  await page.getByRole("button", { name: "New series" }).click();
  await expect(page.getByRole("combobox", { name: "New series in" }).locator("option:checked")).toHaveText("Ferret Media / Shorts");
  await page.getByRole("textbox", { name: "New series name" }).fill("Weekly");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("textbox", { name: "Series name" })).toHaveValue("Weekly");
  // Its projects go in a folder of its own inside its sub-brand's and brand's, none of them made yet.
  const weekly = path.join(dir, "projects", "Ferret Media", "Shorts", "Weekly");
  await expect(page.getByRole("button", { name: /^Project location:/ })).toHaveAccessibleName(`Project location: ${weekly}. Change`);

  // A sub-brand with a series in it can't be deleted.
  const tree = page.getByRole("list", { name: /^Ferret Media:/ });
  await tree.getByRole("button", { name: /^Shorts/ }).click();
  await expect(page.getByRole("button", { name: "Delete" })).toBeDisabled();

  // Add project asks for a brand, then a sub-brand or series in it.
  await page.getByRole("button", { name: "Back" }).click();
  await openAddProject(page);
  await page.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Ferret Media" });
  await page.getByRole("combobox", { name: "Sub-brand or series" }).selectOption({ label: "Shorts / Weekly" });
  await page.getByRole("radio", { name: "Graphic", exact: true }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Brand promo");
  await expect(page.getByRole("button", { name: /^Location:/ })).toHaveAccessibleName(`Location: ${weekly}. Change`);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => fs.existsSync(path.join(weekly, "Brand promo", "linker-edit.json"))).toBe(true);

  // And project settings moves one there.
  await page.getByRole("button", { name: "Projects" }).click();
  await page.getByRole("option", { name: "workspace", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  await page.getByRole("combobox", { name: "Brand, sub-brand or series" }).selectOption({ label: "Ferret Media / Shorts / Weekly" });
  await page.getByRole("button", { name: "Save" }).click();

  await openBrands(page);
  await expect(page.getByRole("list", { name: "Projects in Weekly" }).getByRole("listitem")).toHaveText([/^\s*workspace$/, /^\s*Brand promo$/]);

  // Codex reads the rules from AGENTS.md in the project's folder, brand first; Claude gets the same text.
  const agents = path.join(dir, "workspace", "AGENTS.md");
  await expect.poll(() => fs.readFileSync(agents, "utf8")).toContain(`## Brand "Ferret Media" (${path.join(dir, "collections", "ferret-media", "SKILL.md")})\n\nEnd every video on the logo.`);
  expect(JSON.parse(fs.readFileSync(path.join(dir, "workspace", "linker-edit.json"), "utf8")).collection).toMatchObject({ name: "Weekly" });
  expect(fs.readFileSync(path.join(dir, "collections", "ferret-media", "SKILL.md"), "utf8")).toContain("\n---\n\nEnd every video on the logo.");
});

test("a project with no file of its own can start a video from its brief, until its file is saved in the panel", async ({ page }) => {
  await page.goto("/");
  // Not sent here: chat.spec.ts has the one turn that may run.
  // Ctrl+N starts it in the open thread's project, once the app is connected.
  await expect(page.getByRole("button", { name: "New thread", exact: true })).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("button", { name: "New video" }).click();
  const start = page.getByRole("button", { name: "Make the first cut" });
  await page.getByRole("textbox", { name: "Title" }).fill("Promo");
  await expect(start).toBeDisabled();
  await page.getByRole("button", { name: "Footage: choose a folder" }).click();
  const picker = page.getByRole("dialog", { name: "Choose: Footage" });
  await expect(picker.getByRole("combobox", { name: "Footage" })).not.toHaveValue("");
  await picker.getByRole("button", { name: /^Choose/ }).last().click();
  await expect(start).toBeEnabled();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^What should we build in/ })).toBeVisible();

  // The right panel opens on its first tab; the project file has a tab of its own.
  const toggle = page.getByRole("button", { name: "Toggle right panel" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Project file" }).click();
  await expect(page.getByRole("tab", { name: "Project file" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("textbox", { name: "Project file" }).fill("# Promo\n\n## Brief\nThirty seconds, for the launch.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
  // The file is on disk once the server's copy of it is back, its last line ended.
  const saved = "# Promo\n\n## Brief\nThirty seconds, for the launch.\n";
  await expect(page.getByRole("textbox", { name: "Project file" })).toHaveValue(saved);
  expect(fs.readFileSync(path.join(dir, "workspace", "PROJECT.md"), "utf8")).toBe(saved);

  // Refused for its length, the text stays to be made shorter.
  const long = "x".repeat(20_001);
  await page.getByRole("textbox", { name: "Project file" }).fill(long);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/can be up to 20,000 characters/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Project file" })).toHaveValue(long);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Project file" })).toHaveValue(saved);

  // Closed, it opens again on the tab it was on.
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(page.getByRole("tablist", { name: "Right panel" })).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(page.getByRole("tab", { name: "Project file" })).toHaveAttribute("aria-selected", "true");
});

test("a brand is trained in a thread of its own, and can be set to work on its own", async ({ page }) => {
  await openBrands(page);
  await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" }).click();
  await expect(page.getByRole("heading", { name: "Studio North", level: 1 })).toBeVisible();
  const row = page.getByRole("list", { name: /^Studio North:/ }).getByRole("button", { name: /^Studio North/ });
  await expect(row).toContainText("Not trained");

  // The training thread opens in place of the Brands page, without the panels that need a Resolve project.
  await page.getByRole("button", { name: "Train", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Train Linker-Edit on Studio North" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Threads" }).getByTestId("sidebar-row-card").filter({ hasText: "Studio North training" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Toggle right panel" })).toHaveCount(0);

  // No Resolve on this server. Not sent here: chat.spec.ts has this server's one turn.
  await expect(page.getByRole("button", { name: "Start training" })).toBeEnabled();
  await page.getByRole("button", { name: "Finished videos: choose a folder" }).click();
  const picker = page.getByRole("dialog", { name: "Choose: Finished videos" });
  await expect(picker.getByRole("combobox", { name: "Finished videos" })).not.toHaveValue("");
  await picker.getByRole("button", { name: "Cancel" }).click();
  await expect(picker).toHaveCount(0);

  // Nothing went to the agent, so it isn't in training. No project is put in it here: chat.spec.ts expects the shared
  // "workspace" project to start threads the usual way.
  await openBrands(page);
  await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" }).click();
  await expect(row).toContainText("Not trained");
  await expect(page.getByRole("button", { name: "Train", exact: true })).toBeVisible();
  const alone = page.getByRole("switch", { name: "Works on its own" });
  await alone.click();
  await expect(alone).toBeChecked();
});

test.describe("training", () => {
  // Its own server with a stand-in Resolve, so its training turn can run: the shared one has chat.spec.ts's one turn.
  const port = PORTS.training;
  const home = `${E2E_DIR}-training`;
  let server: ChildProcess | undefined;

  test.skip(!hasPython, "The stand-in Resolve runs its scripts in Python.");

  test.beforeAll(async () => {
    fs.rmSync(home, { recursive: true, force: true });
    const episode = path.join(home, "projects", "Episode 11");
    fs.mkdirSync(episode, { recursive: true });
    const resolve = { kind: "local", name: "Episode 11", projectId: "ep11-id" };
    fs.writeFileSync(path.join(episode, "linker-edit.json"), JSON.stringify({ version: 1, name: "Episode 11", resolve, collection: { id: "org_north", name: "Studio North" } }));
    const edit = { id: "t1", name: "Edit", video: [], audio: [] };
    const library = { projects: ["Episode 11"], folders: { "Studio North": { projects: ["Episode 9", "Episode 10"] } } };
    fs.writeFileSync(path.join(home, "resolve.json"), JSON.stringify({ project: { name: "Episode 11", id: "ep11-id", current: "Edit", timelines: [edit] }, media: { name: "Master", clips: [], folders: [] }, library }));
    // Resolve being found makes this an edit computer, whose speech engine is set up at once: these stand for it.
    const tools = path.join(home, "tools");
    fs.mkdirSync(path.join(tools, "models"), { recursive: true });
    for (const file of ["whisper-cli", "models/ggml-large-v3-turbo-q8_0.bin", "models/ggml-silero-v5.1.2.bin"]) fs.writeFileSync(path.join(tools, file), "");
    const configFile = path.join(home, "linker-edit.config.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        port,
        workspaceDir: episode,
        projectsDir: path.join(home, "projects"),
        previewDir: path.join(home, "previews"),
        transcriptsDir: path.join(home, "transcripts"),
        toolsDir: tools,
        whisperCli: path.join(tools, "whisper-cli"),
        linkerAuthServer: `http://127.0.0.1:${FAKE_LINKER_PORT}`,
        linkerAppUrl: `http://127.0.0.1:${FAKE_LINKER_PORT}`,
      }),
    );
    fs.writeFileSync(path.join(home, "linker-account.json"), JSON.stringify(signedInAccount()));
    server = spawn(process.execPath, ["server/index.ts"], {
      env: {
        ...process.env,
        ...HOME_ENV,
        LINKER_EDIT_CONFIG: configFile,
        LINKER_EDIT_FAKE_RESOLVE: path.join(home, "resolve.json"),
        LINKER_EDIT_REPLAY: path.join("server", "providers", "fixtures", "claude-training-turn.jsonl"),
        // The shared server's agents, signed in.
        LINKER_EDIT_FAKE_AGENTS: path.join(dir, "agents.json"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes(`on http://127.0.0.1:${port}`)) resolve();
      });
      server!.on("exit", (code) => reject(new Error(`The training test's server stopped (exit ${code}).`)));
    });
  });

  test.afterAll(() => {
    server?.kill();
  });

  test("a brand trains on a project it has and one from Resolve's library, shows its stages, and is trained once it kept notes", async ({ page }) => {
    await page.goto(`http://127.0.0.1:${port}/#brands`);
    await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" }).click();
    const row = page.getByRole("list", { name: /^Studio North:/ }).getByRole("button", { name: /^Studio North/ });
    await expect(row).toContainText("Not trained");
    await page.getByRole("button", { name: "Train", exact: true }).click();

    // Its own project is ticked; Resolve's library lists the rest, Episode 11 only once.
    const projects = page.getByRole("list", { name: "Finished Resolve projects" });
    await expect(projects.getByRole("listitem")).toHaveText([/Episode 11\s*Linker-Edit · Studio North/, /Episode 9\s*Resolve's library · Studio North/, /Episode 10/]);
    await expect(projects.getByRole("checkbox", { name: /Episode 11/ })).toBeChecked();
    await page.getByRole("textbox", { name: "Search finished Resolve projects" }).fill("10");
    await expect(projects.getByRole("listitem")).toHaveCount(1);
    await projects.getByRole("checkbox", { name: /Episode 10/ }).check();
    await page.getByRole("textbox", { name: "Search finished Resolve projects" }).fill("");
    await expect(projects.getByRole("checkbox", { name: /Episode 9/ })).not.toBeChecked();
    await page.getByRole("button", { name: "Sound and music" }).click();
    await expect(page.getByRole("button", { name: "Sound and music" })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText("Learns from 2 projects")).toBeVisible();
    await page.getByRole("button", { name: "Start training" }).click();

    const message = page.getByText('"Episode 11", in Linker-Edit');
    await expect(message).toContainText("Learn how Studio North is edited, and propose its rules.");
    await expect(message).toContainText(`"Episode 10", in Resolve's library (Local Database), in the folder Studio North`);
    for (const stage of ["Projects", "Videos", "Raw footage", "Notes"]) await expect(page.getByRole("main").getByRole("button", { name: stage, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();

    await page.getByRole("button", { name: "Brands", exact: true }).click();
    await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" }).click();
    await expect(row).toContainText("In training");
    await expect(page.getByRole("button", { name: "Continue training" })).toBeVisible();

    // A replayed turn keeps no notes: these stand for the ones it kept.
    const examples = path.join(home, "collections", "studio-north", "examples");
    fs.mkdirSync(examples, { recursive: true });
    fs.writeFileSync(path.join(examples, "episode-11.md"), "# Episode 11\n");
    await page.reload();
    await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" }).click();
    await expect(row).toContainText("Trained on 1 example");
    await expect(page.getByRole("list", { name: "Examples Studio North learned from" })).toHaveText(/episode-11/);

    await page.getByRole("button", { name: "Train again" }).click();
    await expect(page.getByRole("heading", { name: "Train Linker-Edit on Studio North" })).toBeVisible();
  });
});

test("a brand whose org the person left on Linker is greyed and takes nothing new", async ({ page }) => {
  await setOrgs(FAKE_ORGS.filter((org) => org.id === "org_ferret"));
  try {
    await openBrands(page);
    const north = page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Studio North" });
    await expect(north).toHaveAttribute("title", "You're not in Studio North on Linker any more, so it takes nothing new.");
    await north.click();
    await expect(page.getByText("You're not in Studio North on Linker any more")).toBeVisible();
    await expect(page.getByRole("button", { name: "New sub-brand" })).toHaveCount(0);
    // Add project can't pick it.
    await page.getByRole("button", { name: "Back" }).click();
    await openAddProject(page);
    await expect(page.getByRole("combobox", { name: "Brand", exact: true }).getByRole("option", { name: "Studio North" })).toBeDisabled();
  } finally {
    await setOrgs(FAKE_ORGS);
  }
});
