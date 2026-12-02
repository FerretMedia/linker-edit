# Fusion's tools

Each line: RegID, then its main input ids. They come from Blackmagic's own templates; (?) marks one they don't use, so check the result's unknown_inputs for it. Input is the image a tool works on; an image tool's result is its Output. Leave out what you don't change.

## Images from nothing

- Background: TopLeftRed, TopLeftGreen, TopLeftBlue, TopLeftAlpha (a flat color). Type {"fuid": "Gradient"} with Gradient, GradientType {"fuid": "Radial"}, Start and End points.
- TextPlus: StyledText (the words), Font, Style ("Bold"), Size (0.08 by default), Center, CharacterSpacing, LineSpacing, HorizontalJustificationNew, VerticalJustificationNew, Red1, Green1, Blue1, Alpha1, Opacity1. An outline is element 2: Enabled2 1, Thickness2, Red2.
- FastNoise: Detail, Contrast, Brightness, XScale, Seethe, SeetheRate (how fast it boils), Center, Gradient.
- Plasma: Scale, Circle1Center to Circle4Center.

## Shapes

Vectors: combine, move and outline them, then make an image of them with sRender.
- sRectangle: Width, Height, CornerRadius, Angle, Translate.X, Translate.Y (from the middle), Solid, BorderWidth; Red, Green, Blue, Alpha (?).
- sEllipse: Width, Height, Solid, BorderWidth, Translate.Y; Red, Green, Blue, Alpha (?).
- sStar: Points, Depth, Width, Height, Red, Green, Blue.
- sNGon: Sides, Width, Height, Angle.
- sMerge: Input1, Input2, … in order, bottom first.
- sTransform: Input, XOffset, YOffset, XSize, YSize, ZRotation.
- sOutline: Input, Thickness. sExpand: Input, Amount. sGrid: Input, CellsX, CellsY.
- sBoolean: Input1, Input2, Red, Green, Blue, Alpha.
- sRender: Input. Its Output is the image.

## Putting images together

- Merge: Background, Foreground, Center, Size, Angle, Blend (0 to 1), ApplyMode {"fuid": "Screen"} (Normal, Screen, Multiply, Overlay…).
- Transform: Input, Center, Size, Angle, Pivot, XSize, Edges.
- Dissolve: Background, Foreground, Mix (0 to 1).
- ChannelBoolean: Background, Foreground, ToRed, ToGreen, ToBlue (which channel goes where).
- Letterbox: Input, Width, Height.

## Masks

Wire one into a tool's EffectMask: the tool works only inside it. In a Merge's EffectMask, the Foreground shows only there.
- RectangleMask: Center, Width, Height, CornerRadius, Angle, SoftEdge, Invert, Level, BorderWidth.
- EllipseMask: Center, Width, Height, Angle, SoftEdge, Invert.
- PolylineMask: Polyline, Center, SoftEdge, Invert.

## Looks

- Blur: Input, XBlurSize, Blend.
- Glow: Input, Glow (strength), XGlowSize, Blend. SoftGlow: Input, Gain, Threshold, XGlowSize.
- DirectionalBlur: Input, Type, Length, Angle, Center.
- BrightnessContrast: Input, Gain, Brightness, Contrast, Saturation, Gamma, Alpha.
- ColorCorrector: Input, MasterRGBGain, MasterRGBContrast, MasterRGBBrightness, WheelSaturation1.
- Displace: Input, Foreground (the map, such as a FastNoise), Type, XChannel, XOffset, XRefraction, RefractionStrength.
- CameraShake: Input, OverallStrength, Speed, Randomness, RotationDeviation, Edges.

## Particles

pEmitter, then forces, then pRender, whose Output is the image. Each takes the one before as Input.
- pEmitter: Number (each frame), NumberVariance, Lifespan, LifespanVariance, Velocity, VelocityVariance, Angle, AngleVariance, Spin, Region {"fuid": "RectRgn"} (SphereRgn, CubeRgn), RectRgn.Width, RectRgn.Height, RectRgn.Translate.Y, Style {"fuid": "ParticleStyleBlob"} (ParticleStyleNGon, ParticleStyleLine), ParticleStyle.Size, ParticleStyle.SizeVariance, ParticleStyle.Red, ParticleStyle.Green, ParticleStyle.Blue, ParticleStyle.Alpha, ParticleStyle.FadeIn, ParticleStyle.FadeOut, RandomSeed.
- pTurbulence: Input, XStrength, YStrength. pDirectionalForce: Input, Strength, Direction.
- pRender: Input.

## 3D

Shape3D and Text3D, into Merge3D with a Camera3D, into Renderer3D, whose Output is the image.
- Shape3D: Shape {"fuid": "SurfaceSphereInputs"} (SurfaceCubeInputs, SurfaceCylinderInputs, SurfaceTorusInputs), SurfaceSphereInputs.Radius, MtlStdInputs.Diffuse.Color.Red, MtlStdInputs.Diffuse.Color.Green, MtlStdInputs.Diffuse.Color.Blue, Transform3DOp.Rotate.Y.
- Text3D: StyledText, Font, Size, ExtrusionDepth.
- Merge3D: SceneInput1, SceneInput2, …, Transform3DOp.Translate.X, Transform3DOp.Translate.Y, Transform3DOp.Translate.Z, Transform3DOp.Rotate.Y.
- Transform3D: SceneInput, Transform3DOp.Rotate.Y, Transform3DOp.Scale.X.
- Camera3D: AoV, Transform3DOp.Translate.Z.
- Renderer3D: SceneInput, RendererType.

## Modifiers

They feed one input of another tool through {"from": …}, and don't show as nodes.
- StyledTextFollower: Text, Delay (frames between letters), Opacity1, Offset1 (a point), CharacterSizeX, CharacterSizeY, CharacterRotation, Red1. Wire it into a TextPlus's StyledText, and keyframe it: each letter plays its keys Delay frames after the one before.
- Shake: Smoothness, XMinimum, XMaximum, YMinimum, YMaximum, RandomSeed. Outputs Position (a point, by default), X and Y (numbers).
- Calculation: FirstOperand, SecondOperand, Operator. Output Result.
- XYPath: X, Y. Keys of points make one for you.
