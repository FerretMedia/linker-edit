// Lucide icons by name, for project icons; loaded as one chunk, and only once a project uses one. As in T3 Code.

import type { LucideNode } from "virtual:lucide-nodes";

type Lucide = typeof import("virtual:lucide-nodes");

let loading: Promise<Lucide> | null = null;

export const loadLucide = (): Promise<Lucide> => (loading ??= import("virtual:lucide-nodes"));

// Without hyphens, because projects saved before have Lucide's grid-2x2 as grid-2x-2.
const key = (name: string) => name.replaceAll("-", "");

let byKey: Map<string, LucideNode> | null = null;

/** Older names (code-2) resolve too, through Lucide's aliases. */
export function iconByName({ nodes, aliases }: Lucide, name: string): LucideNode | undefined {
  byKey ??= new Map([
    ...Object.entries(aliases).map(([alias, icon]) => [key(alias), nodes[icon]!] as const),
    ...Object.entries(nodes).map(([icon, node]) => [key(icon), node] as const),
  ]);
  return byKey.get(key(name));
}

export const iconNames = ({ nodes }: Lucide): string[] => Object.keys(nodes);
