import { PARENT_KINDS, type CollectionKind } from "./protocol.ts";

/**
 * What brands, sub-brands and series are called, in the app and in the agent's rules. Renaming them is a change
 * here. In code they are collections.
 */
export const COLLECTION_LABEL: Record<CollectionKind, { one: string; many: string; lower: string; lowerMany: string }> = {
  brand: { one: "Brand", many: "Brands", lower: "brand", lowerMany: "brands" },
  subbrand: { one: "Sub-brand", many: "Sub-brands", lower: "sub-brand", lowerMany: "sub-brands" },
  series: { one: "Series", many: "Series", lower: "series", lowerMany: "series" },
};

/** The words for a kind; an older computer still says "workspace", which is a sub-brand now. */
export const collectionLabel = (kind: CollectionKind) => COLLECTION_LABEL[kind] ?? COLLECTION_LABEL.subbrand;

/** "brand or sub-brand": the kinds a collection of this kind can go in, in words. */
export const parentWords = (kind: CollectionKind) =>
  PARENT_KINDS[kind].flatMap((parent) => (parent ? [COLLECTION_LABEL[parent].lower] : [])).join(" or ");

/** "sub-brands and series": what can go in a collection of this kind, in words; empty when nothing can. */
export const childWords = (kind: CollectionKind) =>
  (Object.keys(PARENT_KINDS) as CollectionKind[])
    .filter((child) => PARENT_KINDS[child].includes(kind))
    .map((child) => COLLECTION_LABEL[child].lowerMany)
    .join(" and ");
