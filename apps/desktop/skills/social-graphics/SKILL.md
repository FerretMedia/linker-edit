---
name: social-graphics
kind: graphic
description: Sizes and safe areas for posts, stories, covers and banners on Instagram, TikTok, Facebook, LinkedIn, X and YouTube. Read it before you pick a size or place words on a social graphic.
---

# Social graphics

Pick the size from where it will be posted. Then keep the words and faces where no app covers or crops them: each app puts its own buttons, names and crops on top.

## Sizes and safe areas

| Where it goes | Make it at | Keep words and faces |
| --- | --- | --- |
| YouTube thumbnail | preset youtube_thumbnail, 1280×720 | out of the bottom-right 320×170 px, where the video's length shows |
| Instagram or Facebook feed | preset portrait, 1080×1350, the most room in the feed | in the middle 1010 px of the width: the profile grid shows posts at 3:4 and cuts the sides |
| The same, square | preset square, 1080×1080 | in the middle 810 px of the width, for the same grid |
| LinkedIn post | preset square or portrait | 60 px from each edge |
| Story, Reels, TikTok or Shorts | preset story, 1080×1920 | out of the top 250 px (name, progress bar), the bottom 400 px (caption, reply bar) and the right 130 px (buttons) |
| Reels cover | preset story | also in the middle 1440 px of the height: the profile grid cuts it to 3:4 |
| X post | 1600×900 | 60 px from each edge |
| Image of a shared link (Facebook, LinkedIn, X) | 1200×630 | in the middle: some apps show it smaller or cut it square |
| YouTube channel banner | 2560×1440 | in the middle 1546×423 px: phones show only that |

A size that isn't a preset is `graphic_new` with `width` and `height`.

## Words

- One message per graphic, read in two seconds.
- A post is about 400 px wide on a phone. At 1080 wide, words under 40 px are small print. Headlines start around 90 px.
- Nothing that matters within 60 px of any edge, also inside the safe area: apps round corners and crop a little.
- The same post in several sizes: make each with `graphic_new` and move and resize the layers with `set_layer`, instead of shrinking the whole design.

## Check

After you `render`, compare each word and face with the table. `graphic_layers` gives every layer's position and size in pixels, so a layer that ends past a safe line shows there before your eye finds it. In your note, name the size and where the graphic is for.
