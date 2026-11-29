// Templates stack like skills: Your own, then a brand's, its sub-brand's and its series'. The server lists a project's
// templates this way, and Add project shows them this way.

/** Lists of templates, the most general first, as one list by name: a later one of the same name, in any case, wins. */
export function stackTemplates<T extends { name: string }>(lists: readonly (readonly T[])[]): T[] {
  const byName = new Map<string, T>();
  for (const list of lists) for (const template of list) byName.set(template.name.toLowerCase(), template);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
