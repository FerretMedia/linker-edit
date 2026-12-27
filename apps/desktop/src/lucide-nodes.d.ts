// Written by scripts/lucide-nodes.ts at build time.
declare module "virtual:lucide-nodes" {
  /** An icon's shapes: each one's SVG tag and attributes. */
  export type LucideNode = [tag: string, attributes: Record<string, string>][];
  export const nodes: Record<string, LucideNode>;
  export const aliases: Record<string, string>;
}
