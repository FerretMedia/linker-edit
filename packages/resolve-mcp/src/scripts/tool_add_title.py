# add_title: a Fusion title (Text+ by default) with text on a timeline, which becomes current: from a frame for a
# length, on the top video track named "Titles" when it is unlocked and free then, or on a new top track. Nothing
# else moves.
# ARGS: timeline, text, frame, duration, title, size, font
p = need_project()
t = find_timeline(ARGS.get("timeline"))
text = str(ARGS.get("text") or "")
if not text.strip():
    raise Refused("Pass the title's text.")
p.SetCurrentTimeline(t)
playhead = call(t, "GetCurrentTimecode")
start = int(ARGS["frame"]) if ARGS.get("frame") is not None else timecode_frame(t, playhead)
duration = ARGS.get("duration")
if duration is not None and int(duration) < 1:
    raise Refused("duration is a whole number of frames.")
# Resolve's standard length for a title is 5 seconds.
frames = int(duration) if duration is not None else round(5 * frame_rate(t))
# The track first, so the title goes in on top of a track that isn't locked; a track added for it goes again if it doesn't.
before = int(call(t, "GetTrackCount", "video") or 0)
track = title_track(t, "Titles", [(start, start + frames)])
try:
    item = insert_title(t, ARGS.get("title") or "Text+")
except Refused:
    if track > before:
        call(t, "DeleteTrack", "video", track)
    raise
made = place_title(t, item, track, start, frames)
note = None
comp = call(item, "GetFusionCompByIndex", 1)
tools = list((call(comp, "GetToolList", False, "TextPlus") or {}).values()) if comp else []
if tools:
    tools[0].SetInput("StyledText", text)
    if ARGS.get("size") is not None:
        tools[0].SetInput("Size", float(ARGS["size"]))
    if ARGS.get("font"):
        tools[0].SetInput("Font", str(ARGS["font"]))
else:
    note = "This title has no Text+ tool, so its text wasn't set."
if made != frames:
    note = " ".join(filter(None, [note, f"Resolve made it {made} frames long, not {frames}."]))
call(t, "SetCurrentTimecode", playhead)
result = {
    "timeline": call(t, "GetName"),
    "id": call(item, "GetUniqueId"),
    "name": call(item, "GetName"),
    "track": track,
    "start": call(item, "GetStart"),
    "end": call(item, "GetEnd"),
}
if note:
    result["note"] = note
