// Captions are Resolve's own subtitles. Corrections fix the words Resolve heard wrong on the subtitle track itself.

/**
 * Spelling fixes, as heard → as written: one word each, matched without case or punctuation. A name heard wrong is
 * the commonest mistake in a transcript, and on screen it is the most visible.
 */
export function correctText(text: string, corrections: Record<string, string>): string {
  const fixes = new Map(Object.entries(corrections).map(([heard, written]) => [heard.toLowerCase(), written]));
  if (fixes.size === 0) return text;
  return text.replace(/\S+/g, (word) => {
    const [, before = "", core = "", after = ""] = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(word) ?? [];
    const fix = fixes.get(core.toLowerCase());
    return fix === undefined ? word : `${before}${fix}${after}`;
  });
}
