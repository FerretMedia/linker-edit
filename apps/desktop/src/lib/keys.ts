/** The key that goes with shortcuts here: ⌘ on a Mac, Ctrl elsewhere. */
export const MODIFIER = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** That key is down. */
export const withModifier = (event: KeyboardEvent | MouseEvent) => (MODIFIER === "⌘" ? event.metaKey : event.ctrlKey);
