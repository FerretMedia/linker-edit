# animated_title: a title from one of Linker-Edit's Fusion templates on an AI timeline, which becomes current. It goes on
# the top video track named track_name when that track is free from start for `frames`, or on a new top track, and the
# plan fills it in: values for the template's tools, and keyframes for its splines. Resolve finds a new template only
# when it starts; without the template, the result is {"inserted": False}.
# ARGS: timeline, template, start, frames, track_name, inputs ({tool: {input: value}}), splines ({name: {keys, linear}})
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
start, frames, name = int(ARGS["start"]), int(ARGS["frames"]), ARGS["track_name"]


def free(index):
    return all(call(i, "GetEnd") <= start or call(i, "GetStart") >= start + frames for i in call(t, "GetItemListInTrack", "video", index) or [])


track = int(call(t, "GetTrackCount", "video") or 0)
if not (track and call(t, "GetTrackName", "video", track) == name and free(track)):
    if not t.AddTrack("video"):
        raise Refused("Resolve couldn't add a video track.")
    track = int(t.GetTrackCount("video"))
    call(t, "SetTrackName", "video", track, name)
p.SetCurrentTimeline(t)
if not call(t, "SetCurrentTimecode", frame_timecode(t, start)):
    raise Refused(f"Resolve couldn't move the playhead to frame {start}.")
item = call(t, "InsertFusionTitleIntoTimeline", ARGS["template"])

if not item:
    result = {"inserted": False}
else:
    notes = []

    def length():
        return int(call(item, "GetEnd") - call(item, "GetStart"))

    def set_length(want):
        # SetRightOffset takes the frames left available past the end, as GetRightOffset gives them.
        available = call(item, "GetRightOffset")
        return available is not None and bool(call(item, "SetRightOffset", available + length() - want))

    # Shorter first, so the title fits where it goes; longer once it is there.
    if length() > frames:
        set_length(frames)
    if not call(item, "SetPosition", {"trackIndex": track, "startFrame": start}):
        notes.append(f"Resolve didn't move the title to video track {track} at frame {start}, so it is where Resolve put it. Moving one needs Resolve 21.1.2 or later.")
    if length() < frames:
        set_length(frames)
    if length() != frames:
        notes.append(f"Resolve made the title {length()} frames long, not {frames}. It still comes in at its start and goes at its end: drag its end in Resolve for another length.")

    comp = call(item, "GetFusionCompByIndex", 1)
    missing = []
    for tool_name, values in ARGS["inputs"].items():
        tool = call(comp, "FindTool", tool_name)
        if not tool:
            missing.append(tool_name)
            continue
        for key, value in values.items():
            tool.SetInput(key, value)
    for spline_name, spline in ARGS["splines"].items():
        tool = call(comp, "FindTool", spline_name)
        if not tool:
            missing.append(spline_name)
            continue
        keys = {}
        for frame, value in spline["keys"]:
            keys[frame] = {1: value, "Flags": {"Linear": True}} if spline["linear"] else {1: value}
        tool.SetKeyFrames(keys, True)
    if missing:
        notes.append(f"The title's Fusion comp has no {', '.join(missing)}, so its text, look or animation may be off. Was the template changed?")

    where = call(item, "GetTrackTypeAndIndex") or [None, None]
    result = {
        "inserted": True,
        "timeline": call(t, "GetName"),
        "id": call(item, "GetUniqueId"),
        "track": where[1],
        "start": call(item, "GetStart"),
        "end": call(item, "GetEnd"),
    }
    if notes:
        result["notes"] = notes
