# place_titles: Linker-Edit's compiled Fusion titles onto an AI timeline, which becomes current. Each one starts as
# Resolve's own Text+ title, which every Resolve has, so a design made a moment ago needs no restart: it is inserted
# at its frame and made its length, and its Fusion comp gets the macro from the .setting file Node wrote in place of
# the Text+. They go on the video track `track`, or the top track named track_name when it is free for all of them, or
# a new top track. ARGS: timeline, track_name, track, titles [{start, frames, setting, macro}]
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
name = ARGS["track_name"]
titles = ARGS["titles"]


def free(index):
    items = [(call(i, "GetStart"), call(i, "GetEnd")) for i in call(t, "GetItemListInTrack", "video", index) or []]
    return all(end <= x["start"] or start >= x["start"] + x["frames"] for x in titles for start, end in items)


track = ARGS.get("track")
if not track:
    track = int(call(t, "GetTrackCount", "video") or 0)
    if not (track and call(t, "GetTrackName", "video", track) == name and free(track)):
        if not t.AddTrack("video"):
            raise Refused("Resolve couldn't add a video track.")
        track = int(t.GetTrackCount("video"))
        call(t, "SetTrackName", "video", track, name)
p.SetCurrentTimeline(t)


def replace_comp(item, setting, macro):
    """The title's comp holds the pasted macro, wired to its output, and nothing else. False when it didn't take."""
    comp = call(item, "GetFusionCompByIndex", 1)
    if not comp:
        return False
    before = list((call(comp, "GetToolList", False) or {}).values())
    # Fusion reads the .setting as a Lua table and pastes its tools; Lua's long brackets keep a Windows path as it is.
    call(comp, "Execute", "comp:Paste(bmd.readfile([==[" + setting + "]==]))")
    pasted = call(comp, "FindTool", macro)
    output = call(comp, "FindTool", "MediaOut1")
    if not (pasted and output and call(output, "ConnectInput", "Input", pasted)):
        return False
    for tool in before:
        if (call(tool, "GetAttrs") or {}).get("TOOLS_RegID") != "MediaOut":
            call(tool, "Delete")
    return True


placed = []
for title in titles:
    start, frames = int(title["start"]), int(title["frames"])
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
    pasted = replace_comp(item, title["setting"], title["macro"])
    where = call(item, "GetTrackTypeAndIndex") or [None, None]
    placed.append({"id": call(item, "GetUniqueId"), "track": where[1], "start": call(item, "GetStart"), "end": call(item, "GetEnd"), "pasted": pasted, "notes": notes})

result = {"timeline": call(t, "GetName"), "track": track, "titles": placed}
