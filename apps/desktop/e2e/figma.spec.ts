import { expect, test } from "@playwright/test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { connectFakePlugin, type FakePlugin } from "@linker-edit/figma-mcp/fakePlugin.ts";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts gives the server a recorded design turn; the server writes the Figma plugin, with the token a
// plugin needs, next to its config.
const dir = path.join(os.tmpdir(), "linker-edit-e2e");
const port = 4399;

let plugin: FakePlugin | undefined;
test.afterEach(async () => plugin?.close());

test("a graphic design project takes the file the Figma plugin runs in, and shows each render as the agent makes it", async ({ page }) => {
  // chat.spec.ts may switch the server to Supervised meanwhile: then each change in the file asks first.
  await page.addLocatorHandler(page.getByText(/^Allow Figma:/), () => page.getByRole("button", { name: "Allow", exact: true }).click());
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("radio", { name: "Graphic design" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Channel art");
  await expect(page.getByText("Linker-Edit's plugin isn't running in Figma")).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();

  const sidebar = page.getByRole("navigation", { name: "Threads" });
  await expect(sidebar.getByText("Channel art").first()).toBeVisible();
  // The footer says the plugin isn't running, and the panel how to connect a file.
  const footer = page.getByRole("button", { name: /^Figma/ });
  await expect(footer).toContainText("Figma plugin not running");
  await expect(page.getByText("No Figma file yet.")).toBeVisible();

  // Running the plugin in a file links the project to it.
  const token = fs.readFileSync(path.join(dir, "figma-plugin", "token"), "utf8").trim();
  plugin = await connectFakePlugin({ port, token, file: "e2e-file", name: "Thumbnails", key: "e2eKey" });
  await expect(footer).toContainText("Figma · Thumbnails");
  await expect(page.getByRole("link", { name: "Open in Figma" })).toHaveAttribute("href", "https://www.figma.com/design/e2eKey");

  await page.getByRole("textbox").last().fill("Make a YouTube thumbnail that says I TRIED A FIGMA PLUGIN");
  await page.getByRole("button", { name: "Send" }).click();
  const render = page.getByRole("img", { name: "Latest render of Thumbnail" });
  await expect(render).toBeVisible();
  await expect(render).toHaveJSProperty("complete", true);
  await expect(page.getByText("The title reads at thumbnail size.")).toBeVisible();
  expect(plugin.requests.map((request) => request.op)).toEqual(["graphic_new", "add_layer", "render"]);
  expect(plugin.requests[0]!.args).toMatchObject({ name: "Thumbnail", width: 1280, height: 720 });

  // A video project's footer isn't Figma's.
  await sidebar.getByText("workspace").first().click();
  await expect(footer).toHaveCount(0);
});
