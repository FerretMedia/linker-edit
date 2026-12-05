---
name: fusion-animation
kind: video
description: Any animation in the picture as a Fusion comp the user can change, from shapes, backgrounds, particles, text animated letter by letter, logo reveals and glitches to a zoom, shake or mask reveal on a clip. Read it before add_fusion.
---

# Fusion animation

`add_fusion` builds a Fusion comp from Fusion's own tools, wired as you say. The user opens it on the Fusion page and changes anything, its tools named as you named them. Lower thirds, title cards and captions are quicker with `titles-and-captions`.

## The loop

1. Sketch the nodes: what makes the picture, what moves it, which tool is the result. Start from a graph in `examples.md`, with ids from `tools.md`.
2. `add_fusion` with the `graph` and a `target`.
3. Read the result. Under missing_tools are tools whose type this Fusion doesn't have; under unknown_inputs, ids a tool doesn't have. Fusion skipped those: fix them and add it again.
4. `view_frames` at the frames the result names. Is it there, the size and place you meant, moving as you meant? Change the graph and add it again until it is.
5. Adding it again on a clip replaces the clip's earlier effect. A clip of its own stays: take the old one off with `remove_clips`.
6. Will it come back, as a brand's logo reveal or a series' opener? `save_design` with a `name` and the `graph`, its controls being what changes each time. Then `add_fusion` with `design` and `values`.

## Where it goes

- `target` {"clip": id}: an effect on that clip, in the clip's own comp after anything already there. MediaIn1 is the clip's picture.
- `target` {"frame", "duration", "track"}: a clip of its own on a top video track, "Graphics" unless you name another. Where it is transparent, the video under it shows: a full-frame card needs a Background.
- Frames in a graph count from its clip's first frame, 0, up to its length.

## The graph

```json
{
  "tools": {
    "Box": {"type": "sRectangle", "inputs": {"Width": 0.4, "Height": 0.1, "Red": 1}},
    "Shape": {"type": "sRender", "inputs": {"Input": {"from": "Box"}}}
  },
  "output": "Shape",
  "controls": [{"tool": "Box", "input": ["Red", "Green", "Blue"], "name": "Color"}]
}
```

- A tool's name is yours: a letter, then letters, digits or _. MediaIn1, MediaOut1 and Template are taken.
- "type" is Fusion's RegID, case and all: TextPlus, not Text+. Reactor's Fuses (Fuse.Name) and OpenFX plugins work when this computer has them.
- "output" is the tool whose image is the result. An input you leave out keeps Fusion's default.
- "controls" name an input, or a row of them such as a color's Red, Green and Blue. `values` sets them by name for one placement: a list for a row. A design saved with `save_design` shows them in its Inspector.
- "ease" sets the pace of every keyframe that doesn't name one.

Values:
- A number, or text such as a font's name.
- A point [x, y]: shares of the frame from its bottom left. [0.5, 0.5] is the middle.
- {"from": "Tool"}: another tool's image, or a mask's or modifier's value. {"from": "Tool", "output": "X"} takes another of its outputs.
- {"fuid": "Screen"}: one of a list, such as a Merge's ApplyMode.
- {"keys": [[0, 0], [8, 1, "ease_out"], [40, 1]]}: keyframes at whole frames. A key's third item is the pace from it to the next: linear, ease_in, ease_out, ease_in_out or overshoot. Keys of points move along a path.
- {"expression": "time * 3"}: see below. "value" is what is left when the user removes it.
- {"gradient": [[0, [1, 1, 1, 1]], [1, [0, 0, 0, 1]]]}: colors (red, green, blue, alpha from 0 to 1) at positions from 0 to 1, for a Background's or FastNoise's Gradient.
- {"polyline": [[-0.2, -0.1], [0, 0.2], [0.2, -0.1]], "closed": true}: a PolylineMask's shape, around its Center.

## Movement

- In, hold, out: about a third of a second each way (8 frames at 24 fps). ease_out coming in, ease_in going out, overshoot for a pop. Nothing moves at one speed in real life: linear only for a spin or a scroll.
- Expressions for what never stops: a float, a pulse, a flicker. `time` is the comp's frame. They call only math: sin, cos, abs, min, max, floor, ceil, sqrt, iif(test, a, b), and Point(x, y) for a point. They read other inputs as Tool.Input, and Lua's and, or and %. No strings, tables or other calls.
  - Angle: "time * 3" turns 3 degrees a frame.
  - Center: "Point(0.5, 0.5 + sin(time / 8) * 0.01)" floats.
  - Blend: "iif(floor(time / 2) % 5 == 0, 0, 1)" flickers.
- Modifiers feed an input: a Shake's Position jitters a Center, its X a number; an XYPath moves a point along keys of X and Y.

## The picture

- Keep what matters inside the part of the frame a phone's buttons don't cover: away from the bottom fifth and the right edge.
- Sizes are shares of the frame; Size and Gain are 1 at 100%; angles in degrees, counterclockwise.
- Brand colors and fonts from the rules. Fusion colors are 0 to 1: #1E90FF is 0.118, 0.565, 1.
- Quiet beats busy: one idea, moving once, then still.
