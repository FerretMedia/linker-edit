import { describe, expect, it } from "vitest";
import type { AppState, ChatItem, ProjectSummary } from "#shared/protocol.ts";
import { applyServerMessage, takesMessageNow } from "./appState.ts";

const project = (fields: object) => ({ id: "p", name: "P", ...fields }) as ProjectSummary;

describe("applyServerMessage", () => {
  it("gives each project a kind this page knows, from a server older or newer than it", () => {
    const state = applyServerMessage(null, { type: "snapshot", state: { projects: [project({ setup: true }), project({})] } as unknown as AppState });
    expect(state!.projects.map((entry) => entry.kind)).toEqual(["setup", "video"]);

    applyServerMessage(state, { type: "meta_patch", meta: { projects: [project({ kind: "poster", setup: false })] } });
    expect(state!.projects.map((entry) => entry.kind)).toEqual(["video"]);
  });
});

describe("a snapshot of the chat already open, as after a reconnect", () => {
  const user = (id: string, steer?: "read") => ({ id, kind: "user", text: id, ...(steer && { steer }) }) as ChatItem;
  const said = (id: string, text = id) => ({ id, kind: "assistant", text }) as ChatItem;
  const chat = (items: ChatItem[], earlier: number | undefined, fields: Partial<AppState> = {}) =>
    ({ threadId: "t", busy: false, projects: [], items, earlier, ...fields }) as unknown as AppState;
  const after = (before: AppState, next: AppState) => {
    const state = applyServerMessage(before, { type: "snapshot", state: next })!;
    return [state.earlier, state.items.map((item) => ("text" in item ? item.text : item.id)).join(" ")];
  };
  // The chat is u0 a1 u2 a3 u4 a5…; the page had loaded it from a1 on.
  const had = [said("a1"), user("u2"), said("a3"), user("u4"), said("a5")];

  it("keeps the earlier items the page had loaded, and takes the newest from the server", () => {
    expect(after(chat(had, 1), chat([user("u4"), said("a5", "a5 whole"), user("u6")], 4))).toEqual([1, "a1 u2 a3 u4 a5 whole u6"]);
    // From an older server, which had sent the whole chat.
    expect(after(chat([user("u0"), ...had], undefined), chat([user("u4"), said("a5")], 4))).toEqual([0, "u0 a1 u2 a3 u4 a5"]);
  });

  it("goes back to the server's part when the earlier items don't reach it or may have changed since", () => {
    expect(after(chat(had, 1), chat([user("u8"), said("a9")], 8))).toEqual([8, "u8 a9"]);
    expect(after(chat(had, 1, { threadId: "other" }), chat([user("u4"), said("a5")], 4))).toEqual([4, "u4 a5"]);
    // The turn from u2 on, steered at u4, was still running: a3 may say more by now.
    const steered = [said("a1"), user("u2"), said("a3"), user("u4", "read"), said("a5")];
    expect(after(chat(steered, 1, { busy: true }), chat([user("u4", "read"), said("a5")], 4))).toEqual([4, "u4 a5"]);
    expect(after(chat(steered, 1, { busy: true }), chat([user("u2"), said("a3", "a3 whole"), user("u4", "read")], 2))).toEqual([1, "a1 u2 a3 whole u4"]);
  });
});

describe("takesMessageNow", () => {
  it("takes a message while the agent works, but not on an older server, which would drop it", () => {
    expect(takesMessageNow({ busy: true, followUp: "steer" })).toBe(true);
    expect(takesMessageNow({ busy: true, followUp: "queue" })).toBe(true);
    expect(takesMessageNow({ busy: true })).toBe(false);
    expect(takesMessageNow({ busy: false })).toBe(true);
  });
});
