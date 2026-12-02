# place_fusion: Linker-Edit's Fusion macros onto an AI timeline, which becomes current. Node writes each macro's
# .setting file; Fusion pastes it whole.
# - An overlay starts as Resolve's own Text+ title, which every Resolve has, so a macro made a moment ago needs no
#   restart: it is inserted at its frame and made its length, and its comp gets the macro in place of the Text+. Overlays
#   go on the video track `track`, or the top track named track_name when it is free for all of them, or a new top track.
# Each placement says which of the macro's tools Fusion didn't make, and which inputs the ones it made don't have.
# ARGS: timeline, track_name, track, placements [{start, frames, setting, macro, expect {tool: [input ids]}}]
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
placements = ARGS["placements"]
overlays = placements


def free(index):
    items = [(call(i, "GetStart"), call(i, "GetEnd")) for i in call(t, "GetItemListInTrack", "video", index) or []]
    return all(end <= x["start"] or start >= x["start"] + x["frames"] for x in overlays for start, end in items)


track = ARGS.get("track")
if overlays and not track:
    name = ARGS["track_name"]
    track = int(call(t, "GetTrackCount", "video") or 0)
    if not (track and call(t, "GetTrackName", "video", track) == name and free(track)):
        if not t.AddTrack("video"):
            raise Refused("Resolve couldn't add a video track.")
        track = int(t.GetTrackCount("video"))
        call(t, "SetTrackName", "video", track, name)
p.SetCurrentTimeline(t)


def regid(tool):
    return (call(tool, "GetAttrs") or {}).get("TOOLS_RegID")


def paste(comp, x):
    """The macro pasted into the comp: the new group, or None when Fusion didn't take it."""
    # Fusion reads the .setting as a Lua table and pastes its tools; Lua's long brackets keep a Windows path as it is.
    call(comp, "Execute", "comp:Paste(bmd.readfile([==[" + x["setting"] + "]==]))")
    return call(comp, "FindTool", x["macro"])


def check(comp, expect):
    """The macro's tools Fusion didn't make, the inputs it doesn't have by tool, and the tools whose inputs it can't list."""
    missing, unknown, unread = [], {}, []
    for name, inputs in expect.items():
        tool = call(comp, "FindTool", name)
        if not tool:
            missing.append(name)
            continue
        have = {(call(i, "GetAttrs") or {}).get("INPS_ID") for i in (call(tool, "GetInputList") or {}).values()} - {None}
        if not have:
            unread.append(name)
            continue
        lacking = [i for i in inputs if i not in have]
        if lacking:
            unknown[name] = lacking
    return {"missing": missing, "unknown": unknown, "unread": unread}


def overlay(x):
    start, frames = int(x["start"]), int(x["frames"])
    if not call(t, "SetCurrentTimecode", frame_timecode(t, start)):
        raise Refused(f"Resolve couldn't move the playhead to frame {start}.")
    item = call(t, "InsertFusionTitleIntoTimeline", "Text+")
    if not item:
        raise Refused(f"Resolve didn't insert a Text+ title at frame {start}. Is a video track there locked?")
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
        notes.append(f"Resolve didn't move the title at frame {start} to video track {track}, so it is where Resolve put it. Moving one needs Resolve 21.1.2 or later.")
    if length() < frames:
        set_length(frames)
    if length() != frames:
        notes.append(f"Resolve made the title at frame {start} {length()} frames long, not {frames}. It still comes in at its start and goes at its end: drag its end in Resolve for another length.")
    comp = call(item, "GetFusionCompByIndex", 1)
    before = list((call(comp, "GetToolList", False) or {}).values()) if comp else []
    group = paste(comp, x) if comp else None
    output = call(comp, "FindTool", "MediaOut1") if comp else None
    pasted = bool(group and output and call(output, "ConnectInput", "Input", group))
    if pasted:
        # The comp holds the macro, wired to its output, and nothing else.
        for tool in before:
            if regid(tool) != "MediaOut":
                call(tool, "Delete")
    where = call(item, "GetTrackTypeAndIndex") or [None, None]
    placed = {"id": call(item, "GetUniqueId"), "track": where[1], "start": call(item, "GetStart"), "end": call(item, "GetEnd"), "pasted": pasted, "notes": notes}
    return dict(placed, **check(comp, x["expect"])) if pasted else placed


result = {"timeline": call(t, "GetName"), "track": track, "placed": [overlay(x) for x in placements]}
