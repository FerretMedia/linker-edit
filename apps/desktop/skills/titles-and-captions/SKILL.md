---
name: titles-and-captions
kind: video
description: Titles, lower thirds, names and captions on screen. Read it before you add or change any text in the picture.
---

# Titles and captions

Text in the picture competes with the face and the voice. Add it when it says something they don't: a name, a number, the subject, a quote worth reading.

## Words

- As few as work. A lower third is a name and a role, nothing else. A title is up to about six words.
- Spell names and companies as the user, the footage or the script spells them. A name you only heard in a transcript is a guess: mark it in your note.
- Use the brand's words, capitals and language from the rules.
- A brand often has finished graphics: look with `library_search` (`kind: graphics`) for its logo, lower thirds and end card before you make a title.

## Making one

- `add_animated_title` for lower thirds and title cards, in a `design`. A lower third takes the name as `text` and the role as `subtitle`. A title card takes up to about six words, and a smaller line under them if you need one.
- It starts at `frame` and lasts `duration` frames. Without `duration` it stays long enough to read twice. It goes on a "Titles" track on top, inside the part of the frame a phone's buttons don't cover. A title that runs over a cut to another person is wrong.
- The stock designs are `lower_third` and `title`, both sliding in. When the rules or the user describe how titles look, save that once with `save_design`, `based_on` the closest stock design, named after the brand: "Northwind lower third". Then use it for every title. A brand font must be installed on this computer. Resolve brings Open Sans.
- How a design comes in and goes out: `slide` unless the rules say otherwise. `fade` for a calm or serious video. `typewriter` for words meant to be read as they appear: a quote, a place, a date. `pop` for a quick, loud video. Or effects of your own: fade, slide, scale and write_on, with seconds, easing and stagger. Use one design for each kind of title in a video.
- A saved design works at once, in every project on this computer. Look for the brand's before you make another: a wrong name lists them.
- `position` moves one title up or down without a new design.
- It is a Fusion title: the user changes its words, font, size and colors in Resolve's Inspector. To change it yourself, take it off with `remove_clips` and add it again.
- `add_title` only when the rules name the brand's own Fusion title. It gets Resolve's standard length, which you can't change, and no animation: place it where that length works and read where it went with `get_timeline`. Its size is 0 to 0.5, and a phone needs at least Resolve's default of 0.08. Move it with Pan and Tilt (`set_clip_properties`).
- Two titles at the same time need two places. Better: don't.
- Animation a design can't do, such as a logo reveal, text per letter, shapes or a zoom on a clip: `add_fusion`, after `fusion-animation`.

## Where

- Inside the middle 90% of the picture, and for vertical video inside the middle: the bottom fifth, the top tenth and the right edge are under the phone's buttons.
- Not on a face, not on text in the picture, not on a busy part. Titles are white with a thin outline and a shadow, so they need a calm part of the picture. Over busy footage, give them a `box`. Where nothing works, say so.
- A name within 10 seconds of the person's first appearance, once they talk, and not on their first word.
- On screen long enough to read twice: about 2 seconds plus a third of a second per word, plus the way in and out. That is the default `duration`.

## Captions

- Only when the user or the rules ask for them. Never add them because it is a short video.
- `add_captions` always makes them as Resolve's own subtitles first, on a subtitle track. That track holds the text: the user edits it in Resolve, and each call reads it as it is now. Add captions last, to the finished cut: the subtitles don't move with a cut made after them.
- With no look named in the rules or by the user, leave out `design`: the subtitles are the captions. Tell the user what tell_user in the result says.
- When a look is named, pass a caption `design`: `clean` (two calm lines), `highlight` (a few words in capitals, the word being said in yellow), `pop` (three big words, the word being said in green, popping in) or `boxed` (on a dark box). When the rules differ from the closest one (font, colors, size, words at once, position, words appearing as said), save the brand's with `save_design`, `based_on` that one, and use it every time. Each caption becomes a Fusion title on a top video track inside the part of the frame a phone's buttons don't cover, and the subtitle track is turned off so they don't show twice.
- Read the captions in the result before you look. A name or number heard wrong goes in `corrections` (as heard → as written), which fixes it on the subtitle track too. With a design, take the old caption clips off with `remove_clips` (their `ids` are in the result) and add them again. Do the same after the user edits the subtitles.
- Never make captions or titles any other way: no text rendered into a video or image file, with ffmpeg, a script or anything else.
- A title and captions don't share a place: move the title above them (`position` 0.5 in vertical video), or keep them apart in time.

## Check

`view_frames` on each title at its start, its middle and its end: for `add_animated_title`, the frames its result names. Is the text there, whole, readable and in the right place? If it isn't there, say so and don't report it as done.

For captions in a design, `view_frames` at a few word times across the video: is the word being said the one that stands out, and is every line whole and readable?
