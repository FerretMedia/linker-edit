import {
  PARENT_KINDS,
  type ClientMessage,
  type CollectionIcon,
  type CollectionKind,
  type CollectionMessage,
  type CollectionSummary,
  type IconColor,
  type LinkerOrg,
  type TemplateSummary,
  type SkillImportResult,
  type SkillSync,
  type SkippedFile,
} from "../../shared/protocol.ts";
import { folderName } from "../../shared/folder-name.ts";
import { COLLECTION_LABEL, parentWords } from "../../shared/collection-labels.ts";
import { expandHome } from "../folders.ts";
import { graphicNames } from "../gimp/tools.ts";
import { PROJECT_KINDS } from "../../shared/project-kind.ts";
import type { ProjectCollection, SavedProject } from "../projects/store.ts";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { agentRules, AUTONOMOUS_RULES, chatRules, designRules, graphicRules, LEARNING_RULES, PROJECT_NOTES_FILE, PROJECT_RULES, readProjectNotes, setupRules, type RuleSource } from "../rules.ts";
import { formatBytes, SKILL_IMPORT_LIMITS } from "../../shared/skillImport.ts";
import { parseGitLink } from "../../shared/gitSource.ts";
import { GitError, skillsFromGit, updatesFromGit } from "../skills/git.ts";
import { parseSkillImport, type ImportedSkill } from "../skills/import.ts";
import { listSkills, removeSkill, savedSkills, skillsSection, writeSkills, type SkillRoot } from "../skills/skills.ts";
import { createSkillSync, type SkillsApi, type SyncFolder } from "../skills/sync.ts";
import type { TemplateRoot } from "../templates/templates.ts";
import { exampleName, RULES_FILE, skillBody, type CollectionStore, type SavedCollection } from "./store.ts";

/** What the brands, sub-brands and series need from the app around them. */
export interface CollectionsHost {
  store: CollectionStore;
  /** This computer's projects folder: projects in no brand go here, and the brands' folders by default. */
  projectsDir: string;
  /** Linker-Edit's skills, which every project gets. */
  skills: SkillRoot[];
  /** Where your own skills are, which every project gets too. */
  ownSkills?: string;
  /** Your own templates' folder, under every brand's; none in tests that leave it out. */
  templates?: string;
  /** A folder of templates as clients see it, with each one's preview. */
  templateSummaries?: (root: TemplateRoot) => TemplateSummary[];
  projects(): SavedProject[];
  /** The Linker orgs of the person signed in, as Linker last listed them; null when nobody is signed in. */
  orgs(): LinkerOrg[] | null;
  /** Linker's copy of your own skills and each brand's; without it they stay on this computer. */
  linkerSkills?: {
    api: SkillsApi;
    /** Linker's id for the person signed in; null when nobody is. */
    account(): string | null;
    /** Where a skill changed both here and on Linker keeps this computer's copy. */
    bin: string;
  };
  /** Saves the project in its new brand, sub-brand or series, or in none; commitMessage is for its edit history. */
  setCollection(projectId: string, collection: ProjectCollection | null, commitMessage: string): void;
  /** Takes a deleted collection's setup threads out of the app. */
  removeProject(projectId: string): void;
  /** Clients and the agents' rules need to see a change. */
  changed(): void;
}

/**
 * A change to the brief an agent proposes. The user sees `shows` and accepts or declines; apply() makes the
 * change and returns what the agent is told.
 */
export interface BriefProposal {
  shows: Record<string, unknown>;
  apply(): string;
}

const MAX_LESSONS = 60;
const MAX_LESSON = 400;
const MAX_FEEDBACK = 600;
const MAX_EXAMPLE = 30_000;
const MAX_EDITS = 30;

export const ICON_COLORS: readonly IconColor[] = ["gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"];

/** A collection's own skills and templates, next to its SKILL.md. */
const SKILLS_DIR = "skills";
const TEMPLATES_DIR = "templates";
const KINDS = Object.keys(PARENT_KINDS) as CollectionKind[];
const MAX_NAME = 80;
// SKILL.md is for a style guide, not a book; this keeps a paste accident out of every prompt.
const MAX_RULES = 20_000;

const isMessage = (message: ClientMessage): message is CollectionMessage =>
  ["create_collection", "update_collection", "set_collection_location", "delete_collection", "move_project", "remove_lesson", "remove_example"].includes(message.type);

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const now = () => new Date().toISOString();

export function isCollectionIcon(value: unknown): value is CollectionIcon {
  if (!value || typeof value !== "object") return false;
  const icon = value as Record<string, unknown>;
  if (!ICON_COLORS.includes(icon.color as IconColor)) return false;
  switch (icon.kind) {
    case "lucide":
      return typeof icon.name === "string" && /^[a-z0-9-]{1,40}$/.test(icon.name);
    case "emoji":
      return typeof icon.emoji === "string" && icon.emoji.length > 0 && icon.emoji.length <= 16;
    case "monogram":
      return typeof icon.text === "string" && icon.text.length <= 3;
    default:
      return false;
  }
}

/** A new collection gets letters from its name, on a color picked by the name. */
function defaultIcon(name: string): CollectionIcon {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return { kind: "monogram", text: "", color: ICON_COLORS[1 + (hash % (ICON_COLORS.length - 1))]! };
}

/** A collection and what it is in, root first: its brand, then its sub-brand, then itself. */
function lineage(collections: Map<string, SavedCollection>, collection: SavedCollection | undefined): SavedCollection[] {
  const chain: SavedCollection[] = [];
  // PARENT_KINDS only points up, so this ends within its few levels.
  for (let at = collection; at; at = at.parentId ? collections.get(at.parentId) : undefined) chain.unshift(at);
  return chain;
}

/** Root first: the brand, then the sub-brand and the series when there are any. Empty for a project in none. */
export function collectionChain(collections: Map<string, SavedCollection>, project: SavedProject): SavedCollection[] {
  return lineage(collections, project.collection ? collections.get(project.collection.id) : undefined);
}

/** Why a collection of this kind can't go in one of parentKind (null: in nothing); null when it can. */
export function parentRefusal(kind: CollectionKind, parentKind: CollectionKind | null): string | null {
  if (PARENT_KINDS[kind].includes(parentKind)) return null;
  const { lower } = COLLECTION_LABEL[kind];
  return PARENT_KINDS[kind].includes(null) ? `A ${lower} can't go inside anything.` : `A ${lower} can only go in a ${parentWords(kind)}.`;
}

/**
 * Brands, sub-brands and series: groups above projects, each with its own rules for the agent. A brand is a
 * Linker org; inside it go sub-brands and series as PARENT_KINDS allows, and projects in any of them.
 */
export function createCollections(host: CollectionsHost) {
  const { store } = host;
  const collections = new Map<string, SavedCollection>();
  for (const collection of store.load()) {
    if (KINDS.includes(collection.kind)) collections.set(collection.id, collection);
  }
  // One whose parent went missing or can't hold it waits under "Not in a brand" rather than disappearing.
  for (const collection of collections.values()) {
    const parent = collection.parentId ? collections.get(collection.parentId) : undefined;
    if (collection.parentId && (!parent || parentRefusal(collection.kind, parent.kind))) collection.parentId = null;
  }

  const label = (collection: SavedCollection) => `${COLLECTION_LABEL[collection.kind].one} "${collection.name}"`;
  const GONE = `That ${COLLECTION_LABEL.brand.lower}, ${COLLECTION_LABEL.subbrand.lower} or ${COLLECTION_LABEL.series.lower} is gone.`;

  /** A collection's part of the brief as agents read it: its rules, its lessons, and where its example notes are. */
  function briefText(collection: SavedCollection): string {
    const examples = store.examples(collection.id);
    return [
      collection.rules.trim(),
      collection.lessons.length
        ? `Lessons from the user's feedback, each accepted by the user. They win over the rules above where they disagree:\n${collection.lessons.map((lesson) => `- ${lesson.rule}`).join("\n")}`
        : "",
      examples.length
        ? `Notes on ${examples.length} example video${examples.length === 1 ? "" : "s"} are in ${path.dirname(examples[0]!.file)} (${examples.map((example) => example.name).join(", ")}). Read one when you need a reference.`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** Where its new projects' folders go on this computer: the folder picked here, else its default. */
  const location = (collection: SavedCollection): string => store.location(collection.id) ?? defaultLocation(collection);

  /** Its parent's location, or the projects folder at the top, and in it a folder named after it. */
  function defaultLocation(collection: SavedCollection): string {
    const parent = collection.parentId ? collections.get(collection.parentId) : undefined;
    return path.join(parent ? location(parent) : host.projectsDir, folderName(collection.name));
  }

  /** set_collection_location: a full path, or null or the default to go back to the default. */
  function setLocation(id: string, dir: unknown): string | null {
    const collection = collections.get(id);
    if (!collection) return null;
    const picked = typeof dir === "string" ? expandHome(dir) : "";
    if (picked && !path.isAbsolute(picked)) return "Pick the folder by its full path.";
    store.setLocation(id, picked && path.resolve(picked) !== path.resolve(defaultLocation(collection)) ? path.resolve(picked) : null);
    return null;
  }

  /** Whether this project's agent makes the first cut without asking: its own choice, else its nearest collection's. */
  function autonomous(project: SavedProject): boolean {
    return project.autonomous ?? collectionChain(collections, project).at(-1)?.autonomous === true;
  }

  function skillsDir(id: string): string | null {
    const file = store.rulesFile(id);
    return file && path.join(path.dirname(file), SKILLS_DIR);
  }

  const OWN_TEMPLATES = "Your own";

  /** One folder of templates: Your own for null, else the collection's; null when there is none. */
  function templateRoot(collectionId: string | null): TemplateRoot | null {
    if (collectionId === null) return host.templates ? { collectionId: null, label: OWN_TEMPLATES, dir: host.templates } : null;
    const collection = collections.get(collectionId);
    const file = collection && store.rulesFile(collection.id);
    return file ? { collectionId, label: label(collection), dir: path.join(path.dirname(file), TEMPLATES_DIR) } : null;
  }

  /** The templates folders a graphic in this collection (null: in none) starts from: Your own, then its brand, sub-brand and series. */
  function templateRoots(collectionId: string | null): TemplateRoot[] {
    const chain = collectionId === null ? [] : lineage(collections, collections.get(collectionId));
    return [null, ...chain.map((part) => part.id)].flatMap((id) => templateRoot(id) ?? []);
  }

  const skillRootsOf = (chain: SavedCollection[]): SkillRoot[] =>
    chain.flatMap((part) => {
      const dir = skillsDir(part.id);
      return dir ? [{ label: label(part), dir }] : [];
    });

  /** The skills every project gets: Linker-Edit's, then your own. */
  const sharedRoots: SkillRoot[] = [...host.skills, ...(host.ownSkills ? [{ label: "Your own", dir: host.ownSkills }] : [])];

  /** Where this project's skills are, most general first. */
  const skillRoots = (project: SavedProject): SkillRoot[] => [...sharedRoots, ...skillRootsOf(collectionChain(collections, project))];

  /** Your own skills' folder for null, else the collection's; null when it's gone. */
  const skillsOf = (id: string | null): string | null => (id === null ? (host.ownSkills ?? null) : collections.has(id) ? skillsDir(id) : null);
  // A skill of the same name as one above it adds to that one, so it needs no description.
  const skillsAbove = (id: string | null) =>
    new Set(listSkills(id === null ? host.skills : [...sharedRoots, ...skillRootsOf(lineage(collections, collections.get(id)).slice(0, -1))]).map((skill) => skill.name));
  /** Into a folder that syncs, Linker takes them first. */
  const write = async (dir: string, skills: ImportedSkill[], skipped: SkippedFile[]): Promise<SkillImportResult | { error: string }> => {
    const written = await (sync ? sync.write(dir, skills) : writeSkills(dir, skills));
    if ("error" in written) return written;
    if (written.imported.length) host.changed();
    return { ...written, skipped: [...skipped, ...written.skipped] };
  };
  const fromGit = async (run: () => Promise<SkillImportResult | { error: string }>): Promise<SkillImportResult | { error: string }> => {
    try {
      return await run();
    } catch (error) {
      return { error: error instanceof GitError ? error.message : `Couldn't get the skills from Git: ${error instanceof Error ? error.message : String(error)}` };
    }
  };

  /** Why nothing new can go in this collection's brand: the person isn't in its Linker org, or isn't signed in. */
  function closedRefusal(collection: SavedCollection): string | null {
    const root = lineage(collections, collection)[0]!;
    const orgs = host.orgs();
    if (root.kind !== "brand" || orgs?.some((org) => org.id === root.orgId)) return null;
    return orgs
      ? `You're not in "${root.name}" on Linker any more, so it takes nothing new.`
      : `Sign in to Linker to put things in the ${COLLECTION_LABEL.brand.lower} "${root.name}".`;
  }

  /** The folders of skills that sync with Linker: your own, and each brand's whose org the person is in. */
  function syncFolders(): SyncFolder[] {
    const orgs = host.orgs() ?? [];
    return [
      ...(host.ownSkills ? [{ dir: host.ownSkills, owner: "me", name: "your own skills" }] : []),
      ...[...collections.values()].flatMap((collection) => {
        const dir = skillsDir(collection.id);
        const { orgId } = collection;
        return collection.kind === "brand" && orgId && dir && orgs.some((org) => org.id === orgId) ? [{ dir, owner: orgId, name: collection.name }] : [];
      }),
    ];
  }

  const linkerSkills = host.linkerSkills;
  const sync = linkerSkills && createSkillSync({ ...linkerSkills, folders: syncFolders, changed: () => host.changed() });

  /** How a collection's skills stand with Linker, or your own for null. */
  function skillSync(collection: SavedCollection | null): SkillSync {
    const dir = collection ? skillsDir(collection.id) : host.ownSkills;
    const status = dir && sync?.status(dir);
    if (status) return status;
    const local = (text: string): SkillSync => ({ state: "local", text, skipped: [] });
    if (collection && collection.kind !== "brand") return local(`On this computer only, like the ${COLLECTION_LABEL[collection.kind].lower} itself`);
    if (!linkerSkills?.account()) return local("On this computer only. Sign in to Linker to sync them");
    return local(collection ? `On this computer only. You're not in ${collection.name} on Linker` : "On this computer only");
  }

  /** Why a collection of this kind can't go in parentId; null when it can. */
  function placeRefusal(kind: CollectionKind, parentId: string | null): string | null {
    const parent = parentId === null ? null : collections.get(parentId);
    if (parent === undefined) return GONE;
    return parentRefusal(kind, parent?.kind ?? null) ?? (parent && closedRefusal(parent));
  }

  /** The collection a project can go in, or why it can't: it's gone, or its brand is closed to the person. */
  function place(collectionId: string): { collection: SavedCollection } | { refusal: string } {
    const collection = collections.get(collectionId);
    if (!collection) return { refusal: GONE };
    const refusal = closedRefusal(collection);
    return refusal ? { refusal } : { collection };
  }

  function cleanName(name: unknown): string | null {
    if (typeof name !== "string") return null;
    const cleaned = name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
    return cleaned || null;
  }

  /** Projects keep the name of their collection in linker-edit.json; a rename updates it there. */
  function renameInProjects(collection: SavedCollection) {
    for (const project of host.projects()) {
      if (project.collection?.id === collection.id && project.collection.name !== collection.name) {
        host.setCollection(project.id, { id: collection.id, name: collection.name }, `${label(collection)} renamed`);
      }
    }
  }

  function create(message: Extract<CollectionMessage, { type: "create_collection" }>): string | null {
    if (message.kind === "brand") return `${COLLECTION_LABEL.brand.many} are your Linker orgs: make one in Linker and it shows up here.`;
    if (!KINDS.includes(message.kind)) return `Pick a ${COLLECTION_LABEL.subbrand.lower} or a ${COLLECTION_LABEL.series.lower}.`;
    const name = cleanName(message.name);
    if (!name) return "Give it a name.";
    const parentId = message.parentId ?? null;
    const refusal = placeRefusal(message.kind, parentId);
    if (refusal) return refusal;
    const icon = isCollectionIcon(message.icon) ? message.icon : defaultIcon(name);
    const collection = store.create({ kind: message.kind, name, parentId, orgId: null, icon, rules: "", updatedAt: now() });
    collections.set(collection.id, collection);
    return null;
  }

  function update(message: Extract<CollectionMessage, { type: "update_collection" }>): string | null {
    const current = collections.get(message.id);
    if (!current) return null;
    const next = { ...current, updatedAt: now() };
    if (message.name !== undefined) {
      if (current.kind === "brand") return `A ${COLLECTION_LABEL.brand.lower}'s name comes from Linker. Change it there.`;
      const name = cleanName(message.name);
      if (!name) return "Give it a name.";
      next.name = name;
    }
    if (message.icon !== undefined) {
      if (!isCollectionIcon(message.icon)) return null;
      next.icon = message.icon;
    }
    if (message.rules !== undefined) {
      if (typeof message.rules !== "string") return null;
      if (message.rules.length > MAX_RULES) return `Rules can be up to ${MAX_RULES.toLocaleString("en-US")} characters.`;
      next.rules = message.rules;
    }
    if (message.parentId !== undefined && message.parentId !== current.parentId) {
      const refusal = placeRefusal(next.kind, message.parentId);
      if (refusal) return refusal;
      next.parentId = message.parentId;
    }
    if (typeof message.autonomous === "boolean") next.autonomous = message.autonomous;
    collections.set(next.id, next);
    store.save(next);
    if (next.name !== current.name) renameInProjects(next);
    return null;
  }

  function remove(id: string): string | null {
    const collection = collections.get(id);
    if (!collection) return null;
    if (collection.kind === "brand") return `${label(collection)} is a Linker org, so it stays.`;
    const inside = [...collections.values()].filter((other) => other.parentId === id);
    const inIt = host.projects().filter((project) => project.collection?.id === id);
    const projects = inIt.filter((project) => project.kind !== "setup" && project.kind !== "chat").length;
    if (inside.length || projects) {
      const what = [
        ...KINDS.flatMap((kind) => {
          const count = inside.filter((other) => other.kind === kind).length;
          return count ? [`${count} ${count === 1 ? COLLECTION_LABEL[kind].lower : COLLECTION_LABEL[kind].lowerMany}`] : [];
        }),
        ...(projects ? [`${projects} project${projects === 1 ? "" : "s"}`] : []),
      ].join(" and ");
      return `${label(collection)} still has ${what} in it. Move ${inside.length + projects === 1 ? "it" : "them"} out first.`;
    }
    collections.delete(id);
    store.remove(id);
    // Its setup threads go with it; their folder stays on disk like any project's.
    for (const project of inIt) host.removeProject(project.id);
    return null;
  }

  /**
   * The collection a brief tool writes to: one of the project's chain by kind (the nearest by default), or a
   * series by name next to the project's own, made by save_brief when there is none.
   */
  function target(project: SavedProject, input: Record<string, unknown>): { collection: SavedCollection } | { create: string; parentId: string } | { error: string } {
    const chain = collectionChain(collections, project);
    const nearest = chain.at(-1);
    if (!nearest) {
      return {
        error: `This project isn't in a ${COLLECTION_LABEL.brand.lower}, ${COLLECTION_LABEL.subbrand.lower} or ${COLLECTION_LABEL.series.lower}, so it has no brief. The user puts it in one in the project's settings.`,
      };
    }
    const kind = KINDS.find((candidate) => candidate === input.for) ?? nearest.kind;
    const own = chain.find((part) => part.kind === kind);
    if (kind !== "series") {
      return own ? { collection: own } : { error: `This project isn't in a ${COLLECTION_LABEL[kind].lower}. Pass for: "${nearest.kind}".` };
    }
    const name = cleanName(input.series);
    if (!name) return own ? { collection: own } : { error: `Name the ${COLLECTION_LABEL.series.lower} in series.` };
    if (own && own.name.toLowerCase() === name.toLowerCase()) return { collection: own };
    // Another series goes next to the project's own, in its brand or sub-brand.
    const home = chain.findLast((part) => part.kind !== "series");
    if (!home) {
      return { error: `This project's ${COLLECTION_LABEL.series.lower} isn't in a ${parentWords("series")}, so it can only change its own.` };
    }
    const found = [...collections.values()].find(
      (candidate) => candidate.kind === "series" && candidate.parentId === home.id && candidate.name.toLowerCase() === name.toLowerCase(),
    );
    if (found) return { collection: found };
    const closed = closedRefusal(home);
    return closed ? { error: closed } : { create: name, parentId: home.id };
  }

  function saveRules(found: { collection: SavedCollection } | { create: string; parentId: string }, rules: string): SavedCollection {
    if ("create" in found) {
      const created = store.create({ kind: "series", name: found.create, parentId: found.parentId, orgId: null, icon: defaultIcon(found.create), rules, updatedAt: now() });
      collections.set(created.id, created);
      return created;
    }
    const next = { ...collections.get(found.collection.id)!, rules, updatedAt: now() };
    collections.set(next.id, next);
    store.save(next);
    return next;
  }

  /** Gives a collection another id; what is in it, and its projects, follow. */
  function rekey(from: string, to: string) {
    store.rekey(from, to);
    // In place, keeping the order they were made in.
    const entries = [...collections.values()].map((collection) => (collection.id === from ? { ...collection, id: to } : collection));
    collections.clear();
    for (const collection of entries) {
      if (collection.parentId !== from) {
        collections.set(collection.id, collection);
        continue;
      }
      const moved = { ...collection, parentId: to };
      collections.set(moved.id, moved);
      store.save(moved);
    }
    for (const project of host.projects()) {
      if (project.collection?.id === from) host.setCollection(project.id, { ...project.collection, id: to }, `${label(collections.get(to)!)} has its Linker org's id`);
    }
  }

  function change(id: string, update: (collection: SavedCollection) => SavedCollection): SavedCollection | null {
    const current = collections.get(id);
    if (!current) return null;
    const next = { ...update(current), updatedAt: now() };
    collections.set(id, next);
    store.save(next);
    return next;
  }

  function move(projectId: string, collectionId: string | null): string | null {
    const project = host.projects().find((candidate) => candidate.id === projectId);
    if (!project) return null;
    if (project.kind === "setup") return "Training threads stay with what they train.";
    if (project.kind === "chat") return "Chats aren't in a brand.";
    if (collectionId === null) {
      if (project.collection) host.setCollection(projectId, null, `Take the project out of "${project.collection.name}"`);
      return null;
    }
    if (project.collection?.id === collectionId) return null;
    const placed = place(collectionId);
    if ("refusal" in placed) return placed.refusal;
    const { collection } = placed;
    host.setCollection(projectId, { id: collection.id, name: collection.name }, `Put the project in ${label(collection)}`);
    return null;
  }

  return {
    /** Brands first, then sub-brands, then series, each in the order they were made. */
    summaries(): CollectionSummary[] {
      const projects = host.projects();
      const orgs = host.orgs();
      return [...collections.values()]
        .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
        .map((collection) => ({
          id: collection.id,
          kind: collection.kind,
          name: collection.name,
          parentId: collection.parentId,
          org: collection.orgId === null ? null : orgSummary(collection.orgId, orgs),
          icon: collection.icon,
          rules: collection.rules,
          rulesFile: store.rulesFile(collection.id) ?? "",
          projectIds: projects.filter((project) => project.collection?.id === collection.id && project.kind !== "setup" && project.kind !== "chat").map((project) => project.id),
          autonomous: collection.autonomous,
          lessons: collection.lessons,
          examples: store.examples(collection.id),
          skills: savedSkills(skillsDir(collection.id) ?? ""),
          skillsSync: skillSync(collection),
          templates: host.templateSummaries?.(templateRoot(collection.id)!),
          location: { dir: location(collection), picked: store.location(collection.id) !== null },
          setupProjectId: projects.find((project) => project.kind === "setup" && project.collection?.id === collection.id)?.id ?? null,
          edits: collection.edits,
        }));
    },

    /** Linker-Edit's skills, each with the kind of project it is for. */
    sharedSkills: () => listSkills(host.skills).map(({ name, description, kind }) => ({ name, description, ...(kind ? { kind } : {}) })),

    ownSkills: () => (host.ownSkills ? savedSkills(host.ownSkills) : []),

    ownSkillsSync: () => skillSync(null),

    /** Brings your own skills and your brands' together with Linker's; on start, on signing in, and every minute. */
    syncSkills: async () => sync?.sync(),

    /**
     * import_skills: the skills in dropped files, written to your own (id null) or a collection's. Into a folder that
     * syncs, Linker takes them first.
     */
    async importSkills(id: string | null, dropped: { path: string; base64: string }[]): Promise<SkillImportResult | { error: string }> {
      const dir = skillsOf(id);
      if (!dir) return { error: id === null ? "This Linker-Edit keeps no skills of your own." : GONE };
      const files = Array.isArray(dropped)
        ? dropped.flatMap((file) => (typeof file?.path === "string" && typeof file.base64 === "string" ? [{ path: file.path, bytes: Buffer.from(file.base64, "base64") }] : []))
        : [];
      const size = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
      if (size > SKILL_IMPORT_LIMITS.dropBytes) return { error: `That's ${formatBytes(size)}. Drop up to ${formatBytes(SKILL_IMPORT_LIMITS.dropBytes)} at a time.` };
      const { skills, skipped } = parseSkillImport(files, { above: skillsAbove(id) });
      return write(dir, skills, skipped);
    },

    /** import_skills_from_git: the skills in a repo, or in its folder the link points at. */
    async importSkillsFromGit(id: string | null, url: unknown): Promise<SkillImportResult | { error: string }> {
      const dir = skillsOf(id);
      if (!dir) return { error: id === null ? "This Linker-Edit keeps no skills of your own." : GONE };
      const source = typeof url === "string" ? parseGitLink(url) : null;
      if (!source) return { error: "That isn't a link to a Git repository, such as https://github.com/owner/repo." };
      return fromGit(async () => {
        const { skills, skipped, from } = await skillsFromGit(source, skillsAbove(id));
        const written = await write(dir, skills, skipped);
        return "error" in written ? written : { ...written, from: [from] };
      });
    },

    /** update_skills_from_git: what changed in Git since, for the skills imported from it. */
    async updateSkillsFromGit(id: string | null): Promise<SkillImportResult | { error: string }> {
      const dir = skillsOf(id);
      if (!dir) return { error: id === null ? "This Linker-Edit keeps no skills of your own." : GONE };
      return fromGit(async () => {
        const { skills, skipped, current, from } = await updatesFromGit(dir, skillsAbove(id));
        const written = await write(dir, skills, skipped);
        return "error" in written ? written : { ...written, current, from };
      });
    },

    /** remove_skill: deletes the skill's folder, and Linker's copy when the folder syncs. Returns why it couldn't, or null. */
    async removeSkill(id: string | null, name: string): Promise<string | null> {
      const dir = skillsOf(id);
      if (!dir || typeof name !== "string") return null;
      const refusal = await (sync ? sync.remove(dir, name) : removeSkill(dir, name));
      if (!refusal) host.changed();
      return refusal;
    },

    get: (id: string): SavedCollection | undefined => collections.get(id),

    /** Every brand, sub-brand and series, parents before what is in them. */
    all: (): SavedCollection[] => [...collections.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)),

    /** A brand, sub-brand or series as Google Drive has it, newer there or new here. A brand keeps Linker's name. */
    fromDrive(drive: SavedCollection) {
      const current = collections.get(drive.id);
      const parent = drive.parentId ? collections.get(drive.parentId) : undefined;
      const next: SavedCollection = {
        ...drive,
        name: current?.kind === "brand" ? current.name : drive.name,
        parentId: parent && !parentRefusal(drive.kind, parent.kind) ? parent.id : null,
      };
      collections.set(next.id, next);
      if (current) store.save(next);
      else store.create(next);
      if (current && current.name !== next.name) renameInProjects(next);
      host.changed();
    },

    /** The project's brand, sub-brand and series, root first. */
    chain: (project: SavedProject): SavedCollection[] => collectionChain(collections, project),

    place,

    /** Where a new project's folder goes on this computer: in the location of its brand, sub-brand or series, or the projects folder. */
    location: (collectionId: string | null): string => {
      const collection = collectionId === null ? undefined : collections.get(collectionId);
      return collection ? location(collection) : host.projectsDir;
    },

    /**
     * Makes a brand for each Linker org that has none yet, and follows a rename in Linker. A brand is never deleted here.
     * A brand's id is its org's, so it is the same brand on every computer; one made before that takes it now.
     */
    syncBrands() {
      let changed = false;
      for (const brand of [...collections.values()]) {
        if (brand.kind === "brand" && brand.orgId && brand.id !== brand.orgId && !collections.has(brand.orgId)) {
          rekey(brand.id, brand.orgId);
          changed = true;
        }
      }
      for (const org of host.orgs() ?? []) {
        const name = cleanName(org.name) ?? "Linker org";
        const brand = collections.get(org.id);
        if (!brand) {
          const made = store.create({ id: org.id, kind: "brand", name, parentId: null, orgId: org.id, icon: defaultIcon(name), rules: "" });
          collections.set(made.id, made);
        } else if (brand.name !== name) {
          const renamed = { ...brand, name };
          collections.set(renamed.id, renamed);
          store.save(renamed);
          renameInProjects(renamed);
        } else continue;
        changed = true;
      }
      if (changed) host.changed();
    },

    /**
     * The agent's rules for this project: the editing rules, then those of its brand, sub-brand, series and its
     * own, each with the lessons learned there, and the skills for its kind. A setup thread gets the setup assistant's
     * rules instead, without skills: it writes a brief and changes nothing, and skills say how to do the work. A graphic
     * or a graphic design gets the rules of the program it's made in, with only its collections' and its skills, and a
     * chat the chat rules, with its skills.
     */
    rulesFor(project: SavedProject): string {
      const chain = collectionChain(collections, project);
      const nearest = chain.at(-1);
      if (project.kind === "setup" && nearest) {
        const parts = [...chain, ...[...collections.values()].filter((other) => other.parentId === nearest.id)];
        const state = parts.map((part) => `## ${label(part)}\n\n${briefText(part) || "Nothing yet."}`).join("\n\n");
        return setupRules(label(nearest), state);
      }
      // Like a repository inside folders with instructions of their own: each heading names the file it is from.
      const sources: RuleSource[] = chain.map((part) => ({ heading: `${label(part)} (${store.rulesFile(part.id) ?? RULES_FILE})`, text: briefText(part) }));
      const skills = skillsSection(listSkills(skillRoots(project), project.kind));
      const { worksIn } = PROJECT_KINDS[project.kind];
      if (!worksIn) return chatRules(skills);
      if (worksIn === "figma") return designRules(sources, skills, project.figma ?? null);
      if (worksIn === "gimp") {
        const { template } = project;
        if (!template) return graphicRules(sources, skills, graphicNames({ projectDir: project.dir }));
        const from = templateRoots(project.collection?.id ?? null).find((root) => path.resolve(root.dir) === path.resolve(path.dirname(template)));
        return graphicRules(sources, skills, [], { name: path.basename(template, path.extname(template)), file: template, from: from?.label ?? path.dirname(template) });
      }
      sources.push({ heading: `This project (${PROJECT_NOTES_FILE} in the working folder)`, text: readProjectNotes(project.dir) });
      return agentRules(sources, [PROJECT_RULES, ...(autonomous(project) ? [AUTONOMOUS_RULES] : []), ...(nearest ? [LEARNING_RULES] : []), ...(skills ? [skills] : [])]);
    },

    skillRoots,

    templateRoot,

    templateRoots,

    autonomous,

    /** save_brief: new rules for one of the project's collections or a series, shown to the user as a change. */
    proposeBrief(project: SavedProject, input: Record<string, unknown>): BriefProposal | { error: string } {
      const found = target(project, input);
      if ("error" in found) return found;
      const rules = typeof input.rules === "string" ? skillBody(input.rules).trim() : "";
      if (!rules) return { error: "Pass the full new rules in rules." };
      if (rules.length > MAX_RULES) return { error: `Rules can be up to ${MAX_RULES.toLocaleString("en-US")} characters; these are ${rules.length.toLocaleString("en-US")}. Make them shorter.` };
      const name = "create" in found ? `New ${COLLECTION_LABEL.series.lower} "${found.create}"` : label(found.collection);
      return {
        shows: { for: name, summary: text(input.summary).slice(0, 600), was: "create" in found ? "" : found.collection.rules, rules },
        apply() {
          const saved = saveRules(found, `${rules}\n`);
          host.changed();
          return `Saved the rules of ${label(saved)}.`;
        },
      };
    },

    /** add_lesson: one rule learned from feedback, shown to the user next to their own words. */
    proposeLesson(project: SavedProject, input: Record<string, unknown>, projectName: string): BriefProposal | { error: string } {
      const found = target(project, input);
      if ("error" in found) return found;
      if ("create" in found) return { error: `There is no ${COLLECTION_LABEL.series.lower} "${found.create}" next to this project's.` };
      const rule = text(input.rule);
      const feedback = text(input.feedback);
      if (!rule || !feedback) return { error: "Pass the rule, and the user's own words it comes from in feedback." };
      if (rule.length > MAX_LESSON) return { error: `A lesson is one short rule, up to ${MAX_LESSON} characters. For more, change the rules with save_brief.` };
      const { collection } = found;
      if (collection.lessons.length >= MAX_LESSONS) {
        return { error: `${label(collection)} has ${MAX_LESSONS} lessons already. Fold them into its rules with save_brief; the user removes lessons on the Brands page.` };
      }
      return {
        shows: { for: label(collection), feedback: feedback.slice(0, MAX_FEEDBACK), rule },
        apply() {
          const lesson = { id: randomUUID(), rule, feedback: feedback.slice(0, MAX_FEEDBACK), addedAt: new Date().toISOString(), project: projectName };
          change(collection.id, (current) => ({ ...current, lessons: [...current.lessons, lesson] }));
          host.changed();
          return `Added the lesson to ${label(collection)}.`;
        },
      };
    },

    /** save_example: the agent's notes on one example video. They are its own notes, so nobody is asked. */
    saveExample(project: SavedProject, input: Record<string, unknown>): string {
      const found = target(project, input);
      if ("error" in found) throw new Error(found.error);
      if ("create" in found) throw new Error(`There is no ${COLLECTION_LABEL.series.lower} "${found.create}" yet. Save its rules with save_brief first, or leave series out.`);
      const name = text(input.name);
      const notes = text(input.notes);
      if (!name || !notes) throw new Error("Pass the video's name and your notes.");
      if (notes.length > MAX_EXAMPLE) throw new Error(`Notes on one example can be up to ${MAX_EXAMPLE.toLocaleString("en-US")} characters.`);
      const file = store.saveExample(found.collection.id, name, `# ${name}\n\n${notes}\n`);
      if (!file) throw new Error(`${label(found.collection)} is gone.`);
      host.changed();
      return `Saved the notes on "${exampleName(name)}" for ${label(found.collection)}: ${file}`;
    },

    /** An AI timeline of this project became its main one, after this many rounds of feedback. */
    recordEdit(project: SavedProject, projectName: string, rounds: number) {
      const nearest = collectionChain(collections, project).at(-1);
      if (!nearest) return;
      const edit = { at: new Date().toISOString(), project: projectName, rounds };
      change(nearest.id, (current) => ({ ...current, edits: [edit, ...current.edits].slice(0, MAX_EDITS) }));
      host.changed();
    },

    /** Handles the brand, sub-brand and series messages; others are left alone. Returns why it was refused, if it was. */
    handle(message: ClientMessage): string | null {
      if (!isMessage(message)) return null;
      let refusal: string | null = null;
      switch (message.type) {
        case "create_collection":
          refusal = create(message);
          break;
        case "update_collection":
          refusal = update(message);
          break;
        case "set_collection_location":
          refusal = setLocation(message.id, message.dir);
          break;
        case "delete_collection":
          refusal = remove(message.id);
          break;
        case "move_project":
          refusal = move(message.projectId, message.collectionId ?? null);
          break;
        case "remove_lesson":
          change(message.id, (current) => ({ ...current, lessons: current.lessons.filter((lesson) => lesson.id !== message.lessonId) }));
          break;
        case "remove_example":
          if (typeof message.name === "string") store.removeExample(message.id, message.name);
          break;
      }
      if (!refusal) host.changed();
      return refusal;
    },
  };
}

/** A brand's org as clients see it: its picture, and whether Linker last listed the person in it. */
function orgSummary(orgId: string, orgs: LinkerOrg[] | null): CollectionSummary["org"] {
  const org = orgs?.find((candidate) => candidate.id === orgId);
  return { id: orgId, imageUrl: org?.imageUrl ?? null, member: !!org };
}

export type Collections = ReturnType<typeof createCollections>;
