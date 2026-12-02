import { describe, expect, it } from "vitest";
import type { CollectionSummary, ProjectSummary, ThreadSummary } from "#shared/protocol.ts";
import { STUDY_PARTS, trainingChoices, trainingMessage, trainingOf, type StudyPart, type TrainingStart } from "./training.ts";

const at = "2026-12-01T10:00:00.000Z";

function thread(fields: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: "t",
    title: "New thread",
    createdAt: at,
    updatedAt: at,
    archived: false,
    busy: false,
    waiting: false,
    pinnedAt: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastReadAt: null,
    lastSentAt: null,
    turnEndedAt: null,
    ...fields,
  };
}

function project(id: string, fields: Partial<ProjectSummary> = {}): ProjectSummary {
  return { id, name: id, kind: "video", dir: `/projects/${id}`, link: null, local: {}, open: false, threads: [], icon: null, pinned: false, archived: false, setup: false, autonomous: false, ...fields };
}

function collection(id: string, fields: Partial<CollectionSummary> = {}): CollectionSummary {
  return {
    id,
    kind: "series",
    name: id,
    parentId: null,
    org: null,
    icon: { kind: "monogram", text: id.slice(0, 2), color: "gray" },
    rules: "",
    rulesFile: `/collections/${id}/SKILL.md`,
    projectIds: [],
    autonomous: false,
    lessons: [],
    examples: [],
    setupProjectId: null,
    edits: [],
    ...fields,
  };
}

const examples = (...names: string[]) => names.map((name) => ({ name, file: `/collections/weekly/examples/${name}.md` }));
const setup = (...threads: ThreadSummary[]) => project("setup", { kind: "setup", setup: true, threads });

describe("trainingOf", () => {
  it("is untrained until a training thread is started, even with its project made", () => {
    expect(trainingOf(collection("weekly"), [])).toEqual({ state: "untrained" });
    expect(trainingOf(collection("weekly", { setupProjectId: "setup" }), [setup(thread())])).toEqual({ state: "untrained" });
  });

  it("is in training once a message went to its thread, and trained once it kept notes on an example", () => {
    const started = setup(thread({ lastSentAt: at }));
    expect(trainingOf(collection("weekly", { setupProjectId: "setup" }), [started])).toEqual({ state: "training", now: false, examples: 0 });
    expect(trainingOf(collection("weekly", { setupProjectId: "setup", examples: examples("episode-9", "episode-10") }), [started])).toEqual({
      state: "trained",
      examples: 2,
    });
  });

  it("is training now while its agent works or waits for an approval, also when it was trained before", () => {
    const weekly = collection("weekly", { setupProjectId: "setup", examples: examples("episode-9") });
    expect(trainingOf(weekly, [setup(thread({ busy: true, lastSentAt: at }))])).toEqual({ state: "training", now: true, examples: 1 });
    expect(trainingOf(weekly, [setup(thread({ waiting: true, lastSentAt: at }))])).toEqual({ state: "training", now: true, examples: 1 });
  });

  it("leaves archived training threads out", () => {
    expect(trainingOf(collection("weekly", { setupProjectId: "setup" }), [setup(thread({ archived: true, lastSentAt: at }))])).toEqual({ state: "untrained" });
  });

  it("is trained from notes a training of its brand kept, with no training of its own", () => {
    expect(trainingOf(collection("weekly", { examples: examples("episode-9") }), [])).toEqual({ state: "trained", examples: 1 });
  });
});

describe("trainingChoices", () => {
  it("lists Linker-Edit's projects with a Resolve project, those in what it trains ticked first, then the rest of Resolve's library once", () => {
    const brand = collection("north", { kind: "brand", name: "Studio North", projectIds: ["pilot"] });
    const weekly = collection("weekly", { name: "Weekly", parentId: "north", projectIds: ["ep11"] });
    const projects = [
      project("launch", { name: "Launch film", link: { kind: "local", name: "Launch film", projectId: null }, local: { folder: ["Clients"] } }),
      project("ep11", { name: "Episode 11", link: { kind: "local", name: "Episode 11", projectId: null }, local: { folder: [] } }),
      project("pilot", { name: "Pilot", link: { kind: "cloud", name: "Pilot", projectId: null } }),
      project("bakery", { name: "Bakery promo" }),
      setup(),
    ];
    const library = {
      database: { type: "Disk", name: "Local Database" },
      databases: [],
      projects: [
        { name: "Episode 11", folder: [] },
        { name: "Launch film", folder: ["Clients"] },
        { name: "Launch film", folder: ["Archive"] },
        { name: "Episode 9", folder: ["Studio North"] },
      ],
    };
    const choices = trainingChoices(brand, [brand, weekly], projects, library);
    expect(choices.map(({ source, inside }) => [source.name, source.kind, inside])).toEqual([
      ["Episode 11", "project", true],
      ["Pilot", "project", true],
      ["Launch film", "project", false],
      ["Launch film", "library", false],
      ["Episode 9", "library", false],
    ]);
    expect(choices[0]!.source).toMatchObject({ place: "Studio North / Weekly" });
    expect(choices.at(-1)!.source).toEqual({ kind: "library", name: "Episode 9", folder: ["Studio North"], database: "Local Database" });
    expect(new Set(choices.map(({ key }) => key)).size).toBe(choices.length);
  });
});

describe("trainingMessage", () => {
  const all = Object.keys(STUDY_PARTS) as StudyPart[];
  const start = (fields: Partial<TrainingStart>): TrainingStart => ({ name: "Weekly", projects: [], folders: { finished: "", raw: "", assets: "" }, study: all, notes: "", ...fields });

  it("names each project with where it lives, the folders picked, everything to study, and asks for depth with cutting in the most detail", () => {
    const text = trainingMessage(
      start({
        projects: [
          { kind: "project", id: "ep11", name: "Episode 11", place: "Studio North / Weekly" },
          { kind: "library", name: "Pilot", folder: ["Studio North", "Archive"], database: "Local Database" },
          { kind: "library", name: "Launch film", folder: [], database: null },
        ],
        folders: { finished: "/edit/Published", raw: "", assets: "/edit/Brand" },
        notes: "Episodes 1 to 3 had another editor.",
      }),
    );
    expect(text.split("\n")[0]).toBe("Learn how Weekly is edited, and propose its rules.");
    expect(text).toContain(
      [
        "Finished Resolve projects to learn from:",
        '- "Episode 11", in Linker-Edit',
        '- "Pilot", in Resolve\'s library (Local Database), in the folder Studio North / Archive',
        '- "Launch film", at the top of Resolve\'s library',
        "",
        "Finished videos: /edit/Published",
        "Brand assets: /edit/Brand",
      ].join("\n"),
    );
    expect(text).not.toContain("Raw footage");
    expect(text).toContain(["Study all of it:", ...Object.values(STUDY_PARTS).map((part) => `- ${part}`)].join("\n"));
    expect(text).toMatch(/long, in-depth analysis.* Cutting gets the most detail/);
    expect(text.endsWith("\n\nEpisodes 1 to 3 had another editor.")).toBe(true);
  });

  it("with nothing picked, has the agent look itself and ask", () => {
    const text = trainingMessage(start({}));
    expect(text).toContain("I haven't picked anything: look in Linker-Edit and Resolve's library for finished projects yourself, and ask me");
    expect(text).not.toContain("Finished Resolve projects to learn from");
  });

  it("focuses a training on the parts left on, and only asks for cutting in detail when cutting is one", () => {
    const text = trainingMessage(start({ study: ["sound", "structure"] }));
    expect(text).toContain("Study only these this time, and leave the rest of the rules as they are:\n- Structure\n- Sound and music\n");
    expect(text).toContain("in-depth analysis");
    expect(text).not.toContain("Cutting");
  });
});
