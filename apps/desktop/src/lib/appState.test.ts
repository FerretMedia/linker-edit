import { describe, expect, it } from "vitest";
import type { AppState, ProjectSummary } from "#shared/protocol.ts";
import { applyServerMessage } from "./appState.ts";

const project = (fields: object) => ({ id: "p", name: "P", ...fields }) as ProjectSummary;

describe("applyServerMessage", () => {
  it("gives each project a kind this page knows, from a server older or newer than it", () => {
    const older = [project({ setup: true }), project({ setup: false }), project({})];
    const state = applyServerMessage(null, { type: "snapshot", state: { projects: older } as unknown as AppState });
    expect(state!.projects.map((entry) => entry.kind)).toEqual(["setup", "video", "video"]);

    applyServerMessage(state, { type: "meta_patch", meta: { projects: [project({ kind: "setup", setup: true }), project({ kind: "graphic", setup: false })] } });
    expect(state!.projects.map((entry) => entry.kind)).toEqual(["setup", "video"]);
  });
});
