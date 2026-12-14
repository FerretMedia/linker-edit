// The sizes a new graphic starts at, in pixels. Linker-Edit's UI shows them too, so this file stays free of Node.

export const GRAPHIC_PRESETS = {
  youtube_thumbnail: [1280, 720],
  square: [1080, 1080],
  portrait: [1080, 1350],
  story: [1080, 1920],
} as const;

export type GraphicPreset = keyof typeof GRAPHIC_PRESETS;
