# Exports stills of timeline frames for view_frames and the preview's compare. Reads only. ARGS: timeline, frames
# (timeline frames) or seconds (from the timeline's start), dir (Node made it), size (longest edge in pixels, 640 unless said)
p = need_project()
t = find_timeline(ARGS.get("timeline"))
start = call(t, "GetStartFrame") or 0
rate = float(call(t, "GetSetting", "timelineFrameRate") or 24)
frames = [int(f) for f in list(ARGS.get("frames") or []) + [start + round(float(s) * rate) for s in ARGS.get("seconds") or []]]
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
