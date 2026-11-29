---
name: templates
kind: graphic
description: Filling in a template or changing a graphic someone else designed, such as a new title and photo in a channel's thumbnail. Read it before you change a graphic that has words or pictures you didn't put there.
---

# Templates

A template is someone's design. Your part is the new words and pictures, and the design stays theirs: a viewer should see the same series with a new episode.

## Read it first

- `graphic_layers` tells you which layers are text, the words to change, and which are slots like {photo}, for pictures. It gives each text's font, size, color and box, and names fonts this computer lacks.
- `render` it once before you change anything, so you can compare afterwards.
- A missing font: say so. Pick the closest from `list_fonts` only when there is no other way, and name it in your note.

## Change only what was asked

- New words go into the template's own text layer with `set_text`, and only `text`: keep its font, size and color unless the user asks. Keep its capitals too: when the template's words are all caps, so are the new ones.
- Longer words than before: when the layer's box is fixed, `fit` shrink wraps them inside it. A dynamic box grows with the text, and `fit` measures against the old words' size, which is too small: pass `box` with the space the design leaves for the words, and break lines with \n where they read best. When the words would end up much smaller than the template's, say which shorter words would fit.
- A photo goes into its slot with `place_image`, mode `cover`, and `focus` on the face or the subject. The slot keeps its place and size.
- Don't add, move, restyle or delete layers you weren't asked about, and add no effects to make it pop. Hidden layers stay hidden: they are often the designer's alternatives.

## Check

`render`, with `small` true for a thumbnail, and compare with the first render. The layout, fonts and colors are the same, only the words and pictures differ, and the words fit their place and read small. Then `export`.

In your note: what you changed, layer by layer, and what you couldn't keep, such as a missing font or a title that had to shrink.
