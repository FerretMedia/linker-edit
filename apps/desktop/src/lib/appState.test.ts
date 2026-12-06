import { describe, expect, it } from "vitest";
import type { AppState, ProjectSummary } from "#shared/protocol.ts";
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

describe("takesMessageNow", () => {
  it("takes a message while the agent works, but not on an older server, which would drop it", () => {
    expect(takesMessageNow({ busy: true, followUp: "steer" })).toBe(true);
    expect(takesMessageNow({ busy: true, followUp: "queue" })).toBe(true);
    expect(takesMessageNow({ busy: true })).toBe(false);
    expect(takesMessageNow({ busy: false })).toBe(true);
  });
});
