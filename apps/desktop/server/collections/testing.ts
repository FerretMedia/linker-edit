import type { LinkerOrg } from "../../shared/protocol.ts";
import type { LinkerService } from "../linker.ts";
import { exampleName, NEW_COLLECTION, RULES_FILE, type CollectionStore, type SavedCollection } from "./store.ts";

/** A CollectionStore in memory, for app tests. */
export function memoryCollectionStore(
  initial: SavedCollection[] = [],
): CollectionStore & { collections: Map<string, SavedCollection>; exampleNotes: Map<string, string> } {
  const collections = new Map(initial.map((collection) => [collection.id, structuredClone(collection)]));
  const locations = new Map<string, string>();
  // "<collection id>/<example name>" → its notes.
  const exampleNotes = new Map<string, string>();
  const exampleFile = (id: string, name: string) => `/collections/${id}/examples/${name}.md`;
  let next = 0;
  return {
    collections,
    exampleNotes,
    load: () => [...collections.values()].map((collection) => structuredClone(collection)),
    create(fields) {
      next += 1;
      const collection: SavedCollection = { ...structuredClone(NEW_COLLECTION), ...structuredClone(fields), id: fields.id ?? `collection-${next}` };
      collections.set(collection.id, structuredClone(collection));
      return collection;
    },
    save(collection) {
      if (collections.has(collection.id)) collections.set(collection.id, structuredClone(collection));
    },
    remove(id) {
      collections.delete(id);
      locations.delete(id);
    },
    rekey(from, to) {
      // In place, keeping the order they were made in.
      const entries = [...collections].map(([id, collection]) => (id === from ? ([to, { ...collection, id: to }] as const) : ([id, collection] as const)));
      collections.clear();
      for (const [id, collection] of entries) collections.set(id, collection);
      const location = locations.get(from);
      locations.delete(from);
      if (location) locations.set(to, location);
    },
    rulesFile: (id) => (collections.has(id) ? `/collections/${id}/${RULES_FILE}` : null),
    examples: (id) =>
      [...exampleNotes.keys()]
        .filter((key) => key.startsWith(`${id}/`))
        .sort()
        .map((key) => ({ name: key.slice(id.length + 1), file: exampleFile(id, key.slice(id.length + 1)) })),
    saveExample(id, name, text) {
      if (!collections.has(id)) return null;
      exampleNotes.set(`${id}/${exampleName(name)}`, text);
      return exampleFile(id, exampleName(name));
    },
    removeExample(id, name) {
      exampleNotes.delete(`${id}/${exampleName(name)}`);
    },
    location: (id) => locations.get(id) ?? null,
    setLocation(id, dir) {
      if (dir) locations.set(id, dir);
      else locations.delete(id);
    },
  };
}

/** A Linker account signed in with these orgs, for app tests: each org is a brand. */
export function linkerWithOrgs(orgs: LinkerOrg[], userId = "user_jane"): LinkerService {
  return {
    status: () => ({ state: "signed_in", name: "Jane", email: null, picture: null, plan: null, appUrl: "https://app.example" }),
    onStatus: () => {},
    orgs: () => orgs,
    listOrgs: async () => {},
    userId: () => userId,
  } as Partial<LinkerService> as LinkerService;
}
