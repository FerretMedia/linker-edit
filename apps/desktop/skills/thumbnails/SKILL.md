---
name: thumbnails
kind: graphic
description: YouTube thumbnails, from the idea to the export. Read it before you make or change a thumbnail, also when the user already gives the words and the photo.
---

# Thumbnails

A thumbnail gets half a second, at the size of a stamp, next to a dozen others. It works when someone who has never seen the channel gets it at a glance and wants to know more. Decide for that viewer.

## The idea

- Three things at most: a subject, a few words, a background. Leave out the rest: logos, a second photo, frames, small print.
- The subject is a face or the thing the video is about, and it is big. A face fills a third to half of the height, with the eyes visible and an expression that fits the video. Without a person, show the thing itself, close.
- The words: when the user names them, or asks for the title on it, use exactly those words, all of them. Otherwise the thumbnail doesn't need the title, which YouTube prints right under it: take the two to four words that make someone curious, and say which you took.
- A long title that goes on whole is set in a box that wraps it to two or three lines, as in step 3. One long line shrunk until it fits can't be read small.

## Making it

1. The photo fills the frame: `place_image` into the Background layer with mode `cover` and `focus` on the face. Put the face on one side and leave the other side for the words.
2. Words in a heavy font: look with `list_fonts` for one with Black, Heavy or Bold in its name. Words under about 80 px can't be read at 168×94.
3. Give the words a fixed box: `add_layer` with `kind` text, a `size` of 150 or more, `width` and `height`, or `set_layer` `width` and `height` on a text layer you have. Then `set_text` with `fit` shrink. It wraps the words inside the box and shrinks them only as far as the box needs, never bigger, so start large. Make the box as wide as the words' side allows, and as tall as three lines at the size you want: a line is about 1.2 times the font size. When the result is under 80 px, the words are too many for the space: try a condensed font or a wider box, and say which shorter words would read.
4. Contrast: light words on a dark, calm part of the photo, or dark words on a light one. Over a busy part, add a filled rectangle under the words (`add_layer` with `below`), or darken the photo with `layer_effect` brightness_contrast. An `outline` or `drop_shadow` on the words helps them read on any background. Two or three colors in all, the brand's when its rules name them.
5. Keep 40 px from every edge. Keep words and the face out of the bottom-right corner, about 320×170 px: YouTube puts the video's length there, and at the small size it covers that much.

## Check it small

`render` with `small` true, and look at the 168×94 image first:

- Can you read every word? Can you tell what the subject is?
- Is anything that matters under the bottom-right corner?
- Does it still say one thing?

Fix what fails and render again. Then `export`.

In your note: the words and why you chose them, the font, and what you saw at 168×94.
