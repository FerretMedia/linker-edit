import { expect, test } from "@playwright/test";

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
  await expect(queued).toHaveText([/Add a title.*queued, next in line/, /Use the blue logo.*queued, 1 ahead/]);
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
