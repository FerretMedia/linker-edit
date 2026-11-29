# Exports stills of timeline frames for view_frames, the preview's compare and thumbnails. Reads only. ARGS: timeline,
# frames (timeline frames) or seconds (from the timeline's start) or count (that many, spread over the timeline), dir
# (Node made it), size (longest edge in pixels, 640 unless said), main (an AI timeline's id -> its main timeline's id:
# a thumbnail's stills come from the main timeline)
p = need_project()
if ARGS.get("count") and not p.GetCurrentTimeline():
    raise Refused("The project has no timeline open in Resolve, so there is nothing to take stills of.")
t = find_timeline(ARGS.get("timeline"))
main = (ARGS.get("main") or {}).get(call(t, "GetUniqueId"))
t = next((other for other in all_timelines() if main and call(other, "GetUniqueId") == main), t)
start = call(t, "GetStartFrame") or 0
rate = float(call(t, "GetSetting", "timelineFrameRate") or 24)
# A time shows the frame it falls in, as the preview's player shows it.
frames = [int(f) for f in list(ARGS.get("frames") or []) + [start + int((float(s) * rate + 1e-6) // 1) for s in ARGS.get("seconds") or []]]
if ARGS.get("count"):
    end, count = int(call(t, "GetEndFrame") or start), int(ARGS["count"])
    # The middle of each of count equal parts, so never a black first or last frame.
    frames = [start + (2 * n + 1) * (end - start) // (2 * count) for n in range(count)]
options = {"outputType": "file", "maxDimension": int(ARGS.get("size") or 640), "quality": 90}


def exported(n, frame):
    """Resolve 21.1.2+ writes the frame itself, leaving the playhead, timeline and page alone. None before that."""
    path = f"{ARGS['dir']}/frame-{n}-{frame}.jpg"
    done = call(t, "ExportFrame", frame - start, dict(options, filePath=path))
    return {"frame": frame, "file": path, "ok": bool(done.get("success"))} if isinstance(done, dict) else None


def at_playhead():
    """Older Resolve: move the playhead to each frame, export it, then put the timeline, playhead and page back."""
    previous = p.GetCurrentTimeline()
    page = resolve.GetCurrentPage()
    p.SetCurrentTimeline(t)
    playhead = call(t, "GetCurrentTimecode")
    out = []
    try:
        for n, frame in enumerate(frames):
            path = f"{ARGS['dir']}/frame-{n}-{frame}.png"
            moved = call(t, "SetCurrentTimecode", frame_timecode(t, frame))
            out.append({"frame": frame, "file": path, "ok": bool(moved and call(p, "ExportCurrentFrameAsStill", path))})
    finally:
        if playhead:
            call(t, "SetCurrentTimecode", playhead)
        if previous and call(previous, "GetUniqueId") != call(t, "GetUniqueId"):
            p.SetCurrentTimeline(previous)
        if page and resolve.GetCurrentPage() != page:
            resolve.OpenPage(page)
    return out


stills = []
for n, frame in enumerate(frames):
    still = exported(n, frame)
    if still is None:
        stills = at_playhead()
        break
    stills.append(still)
result = {"timeline": call(t, "GetName"), "stills": stills}
