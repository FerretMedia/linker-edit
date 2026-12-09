// This repository's own lint rules, which oxlint loads from .oxlintrc.json.
import * as path from "node:path";

const APP = path.join(import.meta.dirname, "apps", "desktop");

// The layers of apps/desktop and the layers each may import. Tests wire layers together on purpose.
const LAYERS = {
  ui: { dir: path.join(APP, "src"), may: ["ui", "shared"] },
  server: { dir: path.join(APP, "server"), may: ["server", "shared"] },
  shared: { dir: path.join(APP, "shared"), may: ["shared"] },
  desktop: { dir: path.join(APP, "desktop"), may: ["desktop", "shared"] },
} as const;
type Layer = keyof typeof LAYERS;

const WHY: Record<Layer, string> = {
  ui: "The UI talks to the server only over /ws, with the types in shared/.",
  server: "The server never imports the UI: move what both need into shared/.",
  shared: "shared/ runs in the browser and in Node, so it imports only shared/.",
  desktop: "The window process imports only desktop/ and shared/; it runs the server as its own process.",
};

const ALIASES: Record<string, string> = { "#lib/": path.join(APP, "src", "lib"), "#shared/": path.join(APP, "shared") };

function layerOf(file: string): Layer | null {
  for (const [layer, { dir }] of Object.entries(LAYERS)) if (file.startsWith(dir + path.sep)) return layer as Layer;
  return null;
}

/** The file a local import names, or null for a package or a Node builtin. */
function target(from: string, specifier: string): string | null {
  if (specifier.startsWith(".")) return path.resolve(path.dirname(from), specifier);
  const alias = Object.keys(ALIASES).find((prefix) => specifier.startsWith(prefix));
  return alias ? path.join(ALIASES[alias] ?? "", specifier.slice(alias.length)) : null;
}

interface Node {
  source?: { value?: unknown } | null;
}
interface Context {
  filename: string;
  report(problem: { node: unknown; message: string }): void;
}

/** Calls check with each import's file and specifier: static, re-exported and dynamic. */
function imports(check: (node: Node, specifier: string) => void) {
  const visit = (node: Node) => {
    if (typeof node.source?.value === "string") check(node, node.source.value);
  };
  return { ImportDeclaration: visit, ExportNamedDeclaration: visit, ExportAllDeclaration: visit, ImportExpression: visit };
}

export default {
  meta: { name: "linker" },
  rules: {
    layers: {
      create(context: Context) {
        const from = layerOf(context.filename);
        if (!from || context.filename.endsWith(".test.ts")) return {};
        return imports((node, specifier) => {
          const file = target(context.filename, specifier);
          const to = file ? layerOf(file) : null;
          const builtin = /^(node:|electron$)/.test(specifier) && (from === "ui" || from === "shared");
          if (builtin || (to && !(LAYERS[from].may as readonly string[]).includes(to))) {
            context.report({ node, message: `${from} can't import ${builtin ? specifier : `from ${to}/`}. ${WHY[from]}` });
          }
        });
      },
    },
    // Node runs the TypeScript itself (node server/index.ts), and it finds a module only by its full name.
    "import-extension": {
      create(context: Context) {
        return imports((node, specifier) => {
          if (target(context.filename, specifier) && !/\.(ts|svelte|js|cjs|mjs|json|css)$/.test(specifier)) {
            context.report({ node, message: `Name the file with its extension: "${specifier}.ts". Node runs this TypeScript itself.` });
          }
        });
      },
    },
    // For tests: a timer that waits real time, Playwright's waitForTimeout, or a retry. A timer on vitest's fake
    // clock (vi.useFakeTimers in the file) or of 0 ms waits no time.
    "no-sleep": {
      create(context: Context) {
        const WAIT = "No sleeps in tests: wait for the event, the promise or the element (vi.waitFor, expect.poll), or use vi.useFakeTimers.";
        let fakeClock = false;
        const timers: unknown[] = [];
        return {
          CallExpression(node: Call) {
            const name = node.callee.type === "MemberExpression" ? node.callee.property?.name : node.callee.name;
            if (name === "useFakeTimers") fakeClock = true;
            if (name === "waitForTimeout") context.report({ node, message: WAIT });
            const delay = node.arguments[1];
            if ((name === "setTimeout" || name === "setInterval") && !(delay?.type === "Literal" && delay.value === 0)) timers.push(node);
          },
          Property(node: { key: { name?: string } }) {
            if (node.key.name === "retry" || node.key.name === "retries") context.report({ node, message: "No retries in tests: a test that needs one waits on time somewhere. Wait for the event." });
          },
          "Program:exit"() {
            if (!fakeClock) for (const node of timers) context.report({ node, message: WAIT });
          },
        };
      },
    },
  },
};

interface Call {
  callee: { type: string; name?: string; property?: { name?: string } };
  arguments: { type: string; value?: unknown }[];
}
