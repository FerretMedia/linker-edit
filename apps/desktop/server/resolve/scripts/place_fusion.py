# place_fusion: Linker-Edit's Fusion macros onto an AI timeline, which becomes current. Node writes each macro's
# .setting file; Fusion pastes it whole.
# - An overlay starts as Resolve's own Text+ title, which every Resolve has, so a macro made a moment ago needs no
#   restart: it is inserted at its frame and made its length, and its comp gets the macro in place of the Text+. Overlays
#   go on the video track `track`, or the top track named track_name when it is free for all of them, or a new top track.
# - A clip's effect goes into the clip's own comp, between MediaOut1 and what fed it, and the macro's MainInput1 reads
#   that. Its earlier macro of the same name is replaced; anything else in the comp stays.
# Each placement says which of the macro's tools Fusion didn't make, and which inputs the ones it made don't have.
# ARGS: timeline, track_name, track, placements [{start, frames | item, setting, macro, expect {tool: [input ids]}}]
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
placements = ARGS["placements"]
overlays = [x for x in placements if "item" not in x]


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


def feeding(tool):
    """The output that feeds a tool's main input, or None."""
    return call(call(tool, "FindMainInput", 1), "GetConnectedOutput")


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


def effect(x):
    item = items_by_id(t, [x["item"]])[0]
    if (call(item, "GetTrackTypeAndIndex") or ["video"])[0] != "video":
        raise Refused(f"{x['item']} isn't a video clip. A Fusion effect goes on a video clip.")
    comp = call(item, "GetFusionCompByIndex", 1) if (call(item, "GetFusionCompCount") or 0) > 0 else call(item, "AddFusionComp")
    if not comp:
        raise Refused(f"Resolve didn't give clip {x['item']} a Fusion composition.")
    output = call(comp, "FindTool", "MediaOut1")
    if not output:
        raise Refused(f"Clip {x['item']}'s Fusion composition has no MediaOut1, so nothing in it would show.")
    # What fed this macro's earlier version, or MediaOut1; the clip's own picture when Resolve doesn't say.
    old = call(comp, "FindTool", x["macro"])
    source = feeding(old if old else output) or next((tool for tool in (call(comp, "GetToolList", False, "MediaIn") or {}).values()), None)
    if old:
        call(old, "Delete")
    group = paste(comp, x)
    pasted = bool(group and call(output, "ConnectInput", "Input", group))
    if not pasted:
        # The clip shows what it showed before its earlier effect, not nothing.
        if group:
            call(group, "Delete")
        if source:
            call(output, "ConnectInput", "Input", source)
    notes = []
    if pasted and x.get("picture") and not (source and call(group, "ConnectInput", "MainInput1", source)):
        notes.append(f"Resolve didn't connect clip {x['item']}'s picture to the effect: open its Fusion page and connect MediaIn1 to {x['macro']}.")
    placed = {"id": x["item"], "start": call(item, "GetStart"), "end": call(item, "GetEnd"), "replaced": bool(old), "pasted": pasted, "notes": notes}
    return dict(placed, **check(comp, x["expect"])) if pasted else placed


result = {"timeline": call(t, "GetName"), "track": track, "placed": [effect(x) if "item" in x else overlay(x) for x in placements]}
