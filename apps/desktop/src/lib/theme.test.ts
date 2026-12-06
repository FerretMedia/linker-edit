import { afterEach, describe, expect, it, vi } from "vitest";
import { colorThemeCss, loadColorTheme } from "./theme.ts";
import { COLOR_THEMES } from "./themePalettes.ts";

describe("color themes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads the picked theme, and T3 Code's when the picked one is gone", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null });
    expect(loadColorTheme()).toBe("t3-code");
    saved.set("linker-edit.color-theme", "grove");
    expect(loadColorTheme()).toBe("grove");
    saved.set("linker-edit.color-theme", "a-theme-a-release-dropped");
    expect(loadColorTheme()).toBe("t3-code");
  });

  it("paints the light side, and the dark side under .dark", () => {
    const grove = COLOR_THEMES.find((theme) => theme.id === "grove")!;
    const rules = Object.fromEntries([...colorThemeCss(grove).matchAll(/^(\S.*) \{\n([^}]*)\}/gm)].map(([, selector, body]) => [selector, body]));
    expect(Object.keys(rules)).toEqual(["html[data-color-theme]", "html.dark[data-color-theme]"]);
    expect(rules["html[data-color-theme]"]).toContain("--background: oklch(0.972369 0.005497 157.15);");
    expect(rules["html[data-color-theme]"]).toContain("--primary: oklch(0.535028 0.106403 77.549);");
    expect(rules["html.dark[data-color-theme]"]).toContain("--background: oklch(0.260865 0.02152 162.75);");
    expect(rules["html.dark[data-color-theme]"]).toContain("--primary: oklch(0.791603 0.129713 83.299);");
  });
});
