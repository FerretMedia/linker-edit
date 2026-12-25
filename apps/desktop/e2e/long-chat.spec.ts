import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { AppState, ChatItem, ClientMessage } from "../shared/protocol.ts";
import { project, templateState, thread } from "./fake-machine.ts";

let template: AppState;

test.beforeAll(async ({}, testInfo) => {
  template = await templateState(String(testInfo.project.use.baseURL));
});

test("Show earlier gets a long chat's earlier part and keeps the scroll place, over a slow line and a dropped one", async ({ page }) => {
  // 400 messages, a question and a longer answer in turn; the stand-in server answers only when told to.
  const items = Array.from({ length: 400 }, (_, i): ChatItem =>
    i % 2 ? { id: `i${i}`, kind: "assistant", text: `Answer ${i}\n\n${"More about it. ".repeat(1 + (i % 7) * 20)}` } : { id: `i${i}`, kind: "user", text: `Question ${i}` },
  );
  const state = { ...template, projects: [project("promo", "Promo", [thread("t1", "Long one")])], projectId: "promo", threadId: "t1", busy: false, approvals: [], blocked: null };
  const sockets: WebSocketRoute[] = [];
  const asked: number[] = [];
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (socket) => {
      sockets.push(socket);
      socket.send(JSON.stringify({ type: "snapshot", state: { ...state, items: items.slice(300), earlier: 300 } }));
      socket.onMessage((data) => {
        const message = JSON.parse(String(data)) as ClientMessage;
        if (message.type === "load_earlier") asked.push(message.before);
      });
    },
  );
  const answer = (from: number, to: number) => sockets.at(-1)!.send(JSON.stringify({ type: "earlier", threadId: "t1", items: items.slice(from, to), earlier: from }));
  const message = (i: number) => page.getByText(`Question ${i}`, { exact: true });
  const top = async (i: number) => (await message(i).boundingBox())!.y;

  await page.goto("/");
  // Safari doesn't keep the place by itself, as Chromium does.
  await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
  await expect(message(398)).toBeInViewport();
  const earlier = page.getByRole("button", { name: "Show earlier" });
  await earlier.click();
  await expect(page.getByRole("button", { name: "Loading…" })).toBeDisabled();
  expect(asked).toEqual([300]);
  // Read on while it's on its way: what's on screen stays put when it comes.
  await message(310).scrollIntoViewIfNeeded();
  const before = await top(310);
  answer(200, 300);
  await expect(message(200)).toBeAttached();
  expect(Math.abs((await top(310)) - before)).toBeLessThan(2);

  // The line drops before the next part comes: what was loaded stays, and the page asks again.
  await earlier.click();
  await expect.poll(() => asked).toEqual([300, 200]);
  await sockets.at(-1)!.close();
  await expect.poll(() => asked).toEqual([300, 200, 200]);
  await expect(message(200)).toBeAttached();
  await message(210).scrollIntoViewIfNeeded();
  const again = await top(210);
  answer(0, 200);
  await expect(message(0)).toBeAttached();
  expect(Math.abs((await top(210)) - again)).toBeLessThan(2);
  await expect(earlier).toHaveCount(0);
});
