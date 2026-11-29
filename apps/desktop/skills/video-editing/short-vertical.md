# Short vertical

Under about 90 seconds, 9:16, watched on a phone, often without sound at first.

- **One idea.** When it needs "and also", it is two videos. Offer the second one in your note.
- **The first 2 seconds** hold a question, a claim, a result or a movement that raises one. No logo, no greeting, no slow pan. The first frame already shows something to look at.
- **Length.** As short as the idea allows, and inside what the brief says. 15 to 45 seconds suits most.
- **Frame.** 1080 by 1920. Turn wide footage vertical with `reframe`, from the wide edit or on a vertical timeline you built. It zooms each clip to fill the frame, and Resolve's Smart Reframe follows its subject. Check the frame it shows for each clip. Where it framed the wrong subject or none, call `reframe` again on the vertical timeline with that clip in `clips`, at the point in its own picture where the subject is (`x` is 0 at the left edge and 1 at the right). A clip placed that way doesn't follow a subject that moves, so look at its start and end with `view_frames`. 4K stays sharp, with about 1.1 times to spare for punch-ins. 1080p gets soft, and `reframe` says so: tell the user. Titles and graphics stay where they were, so place them again for the tall frame.
- **Phone buttons** cover the bottom fifth, the top tenth and the right edge. Keep faces, titles and anything to read in the middle.
- **Pace.** A change every 1 to 3 seconds: a cut, a size, a picture, a title. Cut every pause that doesn't mean something.
- **Without sound.** A title that says what it is about, in the first 2 seconds, when the picture doesn't. Captions only when the user or the rules ask for them.
- **Ending.** Stop on the point. A last frame that leads back to the first makes it loop.
