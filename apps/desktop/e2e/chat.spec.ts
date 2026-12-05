import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

test("a turn streams in, waits for each change to be approved, and finishes", async ({ page }) => {
  await page.goto("/");
  // Full access by default, like T3 Code; supervised asks before each change.
  await page.getByRole("button", { name: "Full access" }).click();
  await expect(page.getByRole("button", { name: "Supervised" })).toBeVisible();
  await page.getByRole("textbox").fill("Check whether Resolve is reachable");
  await page.getByRole("button", { name: "Send" }).click();

  const approval = page.getByText(/^Allow (Resolve|tool):/).locator("..");
  // A script through Resolve's own run_script shows the script itself.
  await expect(approval).toHaveText(/Allow Resolve:\s*run_script/);
  await expect(page.locator("pre").filter({ hasText: "result = resolve.GetVersionString()" }).first()).toBeVisible();
  // A message sent while Claude works goes to it mid-turn; the change waiting for an OK still waits.
  await page.getByRole("textbox").fill("Keep the logo");
  await page.getByRole("textbox").press("Enter");
  await expect(page.getByText("Keep the logo")).toBeVisible();
  await expect(page.getByText("Waiting for the agent to read this.")).toBeVisible();
  await expect(approval).toHaveText(/Allow Resolve:\s*run_script/);
  // The modifier with Shift + Enter queues instead, for that message.
  for (const text of ["Add a title", "Use the blue logo"]) {
    await page.getByRole("textbox").fill(text);
    await expect(page.getByRole("button", { name: "Steer message" })).toBeVisible();
    await page.getByRole("textbox").press("ControlOrMeta+Shift+Enter");
  }
  const queued = page.getByRole("listitem", { name: /^Queued message \d of \d, not sent$/ });
  await expect(queued).toHaveText([/Add a title/, /Use the blue logo/]);
  // Steer sends one into the turn now; Edit puts one back in the composer.
  await queued.first().getByRole("button", { name: "Steer" }).click();
  await expect(page.getByText("Add a title")).toHaveCount(1);
  await queued.first().getByRole("button", { name: "Edit queued message" }).click();
  await expect(queued).toHaveCount(0);
  await expect(page.getByRole("textbox")).toHaveValue("Use the blue logo");
  await page.getByRole("textbox").fill("");
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  await expect(approval).toHaveText(/Allow tool:\s*Write/);
  await page.getByRole("button", { name: "Deny", exact: true }).click();

  await expect(page.getByText("DaVinci Resolve is reachable.")).toBeVisible();
  // The recorded turn's result says Claude took every message.
  await expect(page.getByText("Steered the active turn")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await expect(approval).toHaveCount(0);

  // The recorded turn ends with about 45K of Claude's 1M-token window in use.
  await expect(page.getByRole("button", { name: "Context: 4% used" })).toBeVisible();

  // The thread's next message goes to the model and effort picked in the composer.
  const model = page.getByTitle("Agent and model");
  const effort = page.getByTitle(/^Effort/);
  await expect(model).toHaveText("Opus 5.5");
  await model.click();
  await page.getByRole("menuitemradio", { name: "Fable 5.2" }).click();
  // An effort is sent with the model the composer shows, so the pick has to be back from the server first.
  await expect(model).toHaveText("Fable 5.2");
  await effort.click();
  await page.getByRole("menuitemradio", { name: "Max" }).click();
  await expect(model).toHaveText("Fable 5.2");
  await expect(effort).toHaveText("Max");

  // A new thread starts empty, on the agent's default model; the first one is still there to go back to.
  const sidebar = page.getByRole("navigation");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.getByText("What are we editing?")).toBeVisible();
  await expect(model).toHaveText("Opus 5.5");
  await sidebar.getByRole("button", { name: /Check whether Resolve is reachable/ }).click();
  await expect(page.getByText("DaVinci Resolve is reachable.")).toBeVisible();
  await expect(effort).toHaveText("Max");
});

test.describe("Claude's questions", () => {
  // Its own server, replaying a turn that asks: the shared one replays the turn above.
  const port = 4392;
  const home = path.join(os.tmpdir(), "linker-edit-e2e-questions");
  let server: ChildProcess | undefined;

  test.beforeAll(async () => {
    fs.rmSync(home, { recursive: true, force: true });
    // A video editor's speech engine downloads by itself: these stand for it.
    const tools = path.join(home, "tools");
    fs.mkdirSync(path.join(tools, "models"), { recursive: true });
    for (const file of ["whisper-cli", "models/ggml-large-v3-turbo-q8_0.bin", "models/ggml-silero-v5.1.2.bin"]) fs.writeFileSync(path.join(tools, file), "");
    const configFile = path.join(home, "linker-edit.config.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        port,
        workspaceDir: path.join(home, "workspace"),
        projectsDir: path.join(home, "projects"),
        previewDir: path.join(home, "previews"),
        transcriptsDir: path.join(home, "transcripts"),
        toolsDir: tools,
        whisperCli: path.join(tools, "whisper-cli"),
        resolveMcp: "",
      }),
    );
    server = spawn(process.execPath, ["server/index.ts"], {
      env: {
        ...process.env,
        LINKER_EDIT_CONFIG: configFile,
        LINKER_EDIT_REPLAY: path.join("server", "providers", "fixtures", "claude-question-turn.jsonl"),
        // The shared server's agents, signed in.
        LINKER_EDIT_FAKE_AGENTS: path.join(os.tmpdir(), "linker-edit-e2e", "agents.json"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes(`on http://127.0.0.1:${port}`)) resolve();
      });
      server!.on("exit", (code) => reject(new Error(`The questions test's server stopped (exit ${code}).`)));
    });
  });

  test.afterAll(() => {
    server?.kill();
  });

  test("a question waits for an answer, and the turn goes on with it", async ({ page }) => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole("textbox").fill("Cut a teaser");
    await page.getByRole("button", { name: "Send" }).click();

    const card = page.getByRole("group", { name: "Claude's question" });
    await expect(card).toContainText("Which cut should I make first?");
    await expect(card).toContainText("1 of 2");
    await expect(page.getByText(/^Working for/)).toHaveCount(0);
    const tool = page.getByRole("button", { name: /AskUserQuestion\s*Which cut should I make first\?/ });
    await expect(tool).toContainText("Running");

    // A single pick moves on; several can be picked, by click or number key, and each shows its preview.
    await card.getByRole("radio", { name: /Short/ }).click();
    await expect(card).toContainText("2 of 2");
    await expect(card.getByRole("button", { name: "Submit" })).toBeDisabled();
    await card.getByRole("checkbox", { name: /The hook/ }).click();
    await expect(card.getByLabel("Preview")).toContainText("I tried every way to edit with AI.");
    await page.keyboard.press("3");
    await expect(card.getByRole("checkbox", { name: /B-roll/ })).toBeChecked();
    await card.getByRole("button", { name: "Submit" }).click();

    await expect(card).toHaveCount(0);
    await expect(page.getByText("A short teaser it is, opening on the hook and then B-roll.")).toBeVisible();
    await expect(tool).not.toContainText("Running");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  });
});

test("a starred model is listed under Favorites at the top of the composer's menu, also after a reload", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByTitle("Agent and model");
  const menu = page.getByRole("menu", { name: "Agent and model" });
  const favorites = menu.getByRole("group", { name: "Favorites" });
  await trigger.click();
  await expect(favorites).toHaveCount(0);

  // Starring keeps the menu open, and the model stays under Claude too.
  await menu.getByRole("button", { name: "Add Opus 5.5 to favorites" }).click();
  await expect(favorites.getByRole("menuitemradio", { name: "Opus 5.5" })).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: "Opus 5.5" })).toHaveCount(2);

  await page.reload();
  await trigger.click();
  await expect(favorites.getByRole("menuitemradio", { name: "Opus 5.5" })).toBeVisible();

  // Unstarred, it stays put until the menu closes.
  await favorites.getByRole("button", { name: "Remove Opus 5.5 from favorites" }).click();
  await expect(favorites.getByRole("button", { name: "Add Opus 5.5 to favorites" })).toBeVisible();
  await page.keyboard.press("Escape");
  await trigger.click();
  await expect(favorites).toHaveCount(0);
});
