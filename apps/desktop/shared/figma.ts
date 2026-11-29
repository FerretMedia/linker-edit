// What Linker-Edit's Figma plugin and the server say to each other on /figma: one JSON object per WebSocket message.
// The plugin's code.ts imports only types from here, which leave nothing behind when its types are stripped.

/** What the plugin can do in its file: the graphic tools by the GIMP tools' names, and figma_run. */
export type FigmaOp =
  | "graphic_new"
  | "graphic_layers"
  | "set_text"
  | "place_image"
  | "set_layer"
  | "add_layer"
  | "delete_layer"
  | "layer_effect"
  | "render"
  | "export"
  | "list_fonts"
  | "figma_run";

/** The plugin's first message: the file it runs in. */
export interface FigmaHello {
  hello: {
    /** The id the plugin keeps in the file itself (figma.root's plugin data), so it survives a rename. */
    file: string;
    name: string;
    /** The file's key in its figma.com address, when Figma gives it to the plugin; null when it doesn't. */
    key: string | null;
    version: string;
  };
}

export type FigmaRequest = { id: number; op: FigmaOp; args: Record<string, unknown> };
export type FigmaReply = { id: number; ok: unknown } | { id: number; error: string };

/** A Figma file's address, by the key in it. */
export const figmaFileUrl = (key: string) => `https://www.figma.com/design/${encodeURIComponent(key)}`;
