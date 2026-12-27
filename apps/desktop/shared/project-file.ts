/** PROJECT.md as the server writes what the user typed: its last line ended, or empty. */
export const projectFileText = (typed: string) => (typed.trim() ? `${typed.trimEnd()}\n` : "");
