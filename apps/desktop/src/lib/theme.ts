// The look is this browser's choice, not the server's: one computer can be open on a light laptop and a dark
// desktop at once. src/app.html applies it before the first paint, from the same keys.
import { COLOR_THEMES, T3_CODE_PREVIEW } from "./themePalettes.ts";

export type Theme = "system" | "light" | "dark";

export const THEME_KEY = "linker-edit.theme";

export function loadTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(theme: Theme) {
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function saveTheme(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private windows: the choice lasts until the page closes.
  }
  applyTheme(theme);
}

/** T3 Code's color roles, each with the variable in app.css it paints. app.css itself is T3 Code's own theme. */
export const THEME_VARIABLES = {
  canvas: "--background",
  text: "--foreground",
  surface: "--card",
  surfaceOverlay: "--popover",
  messageAction: "--primary",
  messageActionForeground: "--primary-foreground",
  focus: "--ring",
  muted: "--muted",
  mutedForeground: "--muted-foreground",
  accentSurface: "--accent",
  messageSurface: "--message",
  border: "--border",
  input: "--input",
  error: "--destructive",
  warning: "--warning",
  warningForeground: "--warning-foreground",
  secondaryLabel: "--secondary-label",
  sidebar: "--sidebar",
  sidebarForeground: "--sidebar-foreground",
  sidebarMutedForeground: "--sidebar-muted-foreground",
  sidebarRowHover: "--sidebar-row-hover",
  sidebarRowActive: "--sidebar-row-active",
  sidebarRowSelected: "--sidebar-row-selected",
  sidebarBorder: "--sidebar-border",
  terminalScrollbar: "--scrollbar-thumb",
} as const;

export type Palette = Readonly<Record<keyof typeof THEME_VARIABLES, string>>;
export type ColorTheme = { id: string; label: string; light: Palette; dark: Palette };
export type ThemePreview = Pick<Palette, "canvas" | "focus" | "messageAction">;
export type ThemeCard = { id: string; label: string; light: ThemePreview; dark: ThemePreview };

const T3_CODE = "t3-code";
export const THEME_CARDS: readonly ThemeCard[] = [{ id: T3_CODE, label: "T3 Code", ...T3_CODE_PREVIEW }, ...COLOR_THEMES];

const COLOR_THEME_KEY = "linker-edit.color-theme";
const COLOR_THEME_CSS_KEY = "linker-edit.color-theme-css";
const COLOR_THEME_STYLE = "color-theme";

/** Beats app.css's :root and .dark wherever it lands, so switching between light and dark needs no script. */
export function colorThemeCss(theme: ColorTheme): string {
  const rule = (selector: string, palette: Palette) =>
    `${selector} {\n${Object.entries(THEME_VARIABLES)
      .map(([role, variable]) => `  ${variable}: ${palette[role as keyof Palette]};`)
      .join("\n")}\n}\n`;
  return rule("html[data-color-theme]", theme.light) + rule("html.dark[data-color-theme]", theme.dark);
}

/** The picked theme's id, or T3 Code's when none is picked or a release dropped the one that was. */
export function loadColorTheme(): string {
  try {
    const saved = localStorage.getItem(COLOR_THEME_KEY);
    return COLOR_THEMES.find((theme) => theme.id === saved)?.id ?? T3_CODE;
  } catch {
    return T3_CODE;
  }
}

/** Also run on start, so a theme's colors changed in a release reach a window that picked it earlier. */
export function saveColorTheme(id: string) {
  const theme = COLOR_THEMES.find((theme) => theme.id === id);
  const css = theme ? colorThemeCss(theme) : "";
  try {
    if (theme) {
      localStorage.setItem(COLOR_THEME_KEY, theme.id);
      localStorage.setItem(COLOR_THEME_CSS_KEY, css);
    } else {
      localStorage.removeItem(COLOR_THEME_KEY);
      localStorage.removeItem(COLOR_THEME_CSS_KEY);
    }
  } catch {
    // Private windows: the choice lasts until the page closes.
  }
  const root = document.documentElement;
  if (theme) root.dataset.colorTheme = theme.id;
  else delete root.dataset.colorTheme;
  let style = document.getElementById(COLOR_THEME_STYLE);
  if (!style) {
    style = document.createElement("style");
    style.id = COLOR_THEME_STYLE;
    document.head.append(style);
  }
  style.textContent = css;
}
