# Worked graphs

Each one works as it is; change the words, colors, sizes and frames. Ids are in `tools.md`.

## A word that comes in letter by letter

A clip of its own, 72 frames: each letter fades up and rises into place two frames after the one before, with a soft glow. Its words and color are in the Inspector.

```json
{
  "tools": {
    "Letters": {"type": "StyledTextFollower", "inputs": {"Text": "NORTHWIND", "Delay": 2,
      "Opacity1": {"keys": [[0, 0], [10, 1]], "ease": "ease_out"},
      "Offset1": {"keys": [[0, [0, -0.04]], [10, [0, 0]]], "ease": "ease_out"}}},
    "Word": {"type": "TextPlus", "inputs": {"StyledText": {"from": "Letters"}, "Font": "Open Sans", "Style": "Bold", "Size": 0.12, "CharacterSpacing": 1.1}},
    "Halo": {"type": "SoftGlow", "inputs": {"Input": {"from": "Word"}, "Gain": 0.6}}
  },
  "output": "Halo",
  "controls": [{"tool": "Letters", "input": "Text", "name": "Words"},
    {"tool": "Word", "input": ["Red1", "Green1", "Blue1"], "name": "Color"}]
}
```

## A card that grows in over a gradient

A full-frame opener, 90 frames: a bar grows from the middle with an overshoot over a dark gradient, and floats.

```json
{
  "tools": {
    "Sky": {"type": "Background", "inputs": {"Type": {"fuid": "Gradient"}, "GradientType": {"fuid": "Radial"},
      "Start": [0.5, 0.5], "End": [1, 1], "Gradient": {"gradient": [[0, [0.12, 0.14, 0.22, 1]], [1, [0.02, 0.02, 0.05, 1]]]}}},
    "Bar": {"type": "sRectangle", "inputs": {"Width": {"keys": [[0, 0], [14, 0.5, "overshoot"], [90, 0.5]]}, "Height": 0.08, "CornerRadius": 0.04,
      "Red": 1, "Green": 0.8, "Blue": 0}},
    "BarImage": {"type": "sRender", "inputs": {"Input": {"from": "Bar"}}},
    "Over": {"type": "Merge", "inputs": {"Background": {"from": "Sky"}, "Foreground": {"from": "BarImage"},
      "Center": {"expression": "Point(0.5, 0.5 + sin(time / 12) * 0.006)", "value": [0.5, 0.5]}}}
  },
  "output": "Over",
  "controls": [{"tool": "Bar", "input": ["Red", "Green", "Blue"], "name": "Bar color"}]
}
```

## Sparks rising over the video

A clip of its own over the picture, any length: no Background, so the video shows through.

```json
{
  "tools": {
    "Sparks": {"type": "pEmitter", "inputs": {"Number": 6, "Lifespan": 60, "LifespanVariance": 20, "Velocity": 0.012, "VelocityVariance": 0.006,
      "Angle": 90, "AngleVariance": 15, "Region": {"fuid": "RectRgn"}, "RectRgn.Width": 1, "RectRgn.Height": 0.02, "RectRgn.Translate.Y": -0.5,
      "Style": {"fuid": "ParticleStyleBlob"}, "ParticleStyle.Size": 0.4, "ParticleStyle.SizeVariance": 0.3,
      "ParticleStyle.Red": 1, "ParticleStyle.Green": 0.6, "ParticleStyle.Blue": 0.2, "ParticleStyle.FadeOut": 0.7}},
    "Drift": {"type": "pTurbulence", "inputs": {"Input": {"from": "Sparks"}, "XStrength": 0.3, "YStrength": 0.1}},
    "Render": {"type": "pRender", "inputs": {"Input": {"from": "Drift"}}},
    "Shine": {"type": "Glow", "inputs": {"Input": {"from": "Render"}, "Glow": 0.5, "XGlowSize": 8}}
  },
  "output": "Shine",
  "controls": [{"tool": "Sparks", "input": "Number", "name": "Sparks a frame"}]
}
```

## A punch-in with a jolt, on a clip

On a clip: it zooms in fast and shakes as it lands, then settles.

```json
{
  "tools": {
    "Zoom": {"type": "Transform", "inputs": {"Input": {"from": "MediaIn1"}, "Size": {"keys": [[0, 1], [6, 1.18, "ease_out"], [40, 1.15]]}, "Edges": 3}},
    "Jolt": {"type": "CameraShake", "inputs": {"Input": {"from": "Zoom"}, "Speed": 0.9, "Randomness": 0.9, "Edges": 3,
      "OverallStrength": {"keys": [[0, 0], [6, 0.6], [24, 0, "ease_out"]]}}}
  },
  "output": "Jolt",
  "controls": [{"tool": "Zoom", "input": "Size", "name": "Zoom"}]
}
```

## An iris reveal with a glitch, on a clip

On a clip: the picture opens from black through a soft circle, and jumps every few frames as it does.

```json
{
  "tools": {
    "Black": {"type": "Background", "inputs": {"TopLeftRed": 0, "TopLeftGreen": 0, "TopLeftBlue": 0, "TopLeftAlpha": 1}},
    "Noise": {"type": "FastNoise", "inputs": {"Detail": 0, "XScale": 30, "Contrast": 3, "SeetheRate": 2}},
    "Glitch": {"type": "Displace", "inputs": {"Input": {"from": "MediaIn1"}, "Foreground": {"from": "Noise"},
      "RefractionStrength": {"expression": "iif(time < 20 and floor(time / 3) % 2 == 0, 0.06, 0)", "value": 0}}},
    "Iris": {"type": "EllipseMask", "inputs": {"Width": {"keys": [[0, 0], [20, 1.6, "ease_in_out"]]},
      "Height": {"keys": [[0, 0], [20, 1.6, "ease_in_out"]]}, "SoftEdge": 0.05}},
    "Reveal": {"type": "Merge", "inputs": {"Background": {"from": "Black"}, "Foreground": {"from": "Glitch"}, "EffectMask": {"from": "Iris"}}}
  },
  "output": "Reveal"
}
```
