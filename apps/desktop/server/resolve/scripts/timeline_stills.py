# Exports stills of timeline frames for view_frames and thumbnails, then puts the timeline, playhead and page back.
# Reads only. ARGS: timeline, frames (timeline frames) or count (that many, spread over the timeline), dir (Node made
# it), main (an AI timeline's id → its main timeline's id: a thumbnail's stills come from the main timeline)
p = need_project()
if ARGS.get("count") and not p.GetCurrentTimeline():
    raise Refused("The project has no timeline open in Resolve, so there is nothing to take stills of.")
t = find_timeline(ARGS.get("timeline"))
main = (ARGS.get("main") or {}).get(call(t, "GetUniqueId"))
t = next((other for other in all_timelines() if main and call(other, "GetUniqueId") == main), t)
frames = ARGS.get("frames")
if frames is None:
    start, end, count = int(t.GetStartFrame()), int(t.GetEndFrame()), int(ARGS.get("count") or 0)
    # The middle of each of count equal parts, so never a black first or last frame.
    frames = [start + (2 * n + 1) * (end - start) // (2 * count) for n in range(count)]
previous = p.GetCurrentTimeline()
page = resolve.GetCurrentPage()
p.SetCurrentTimeline(t)
playhead = call(t, "GetCurrentTimecode")
out = []
try:
    for n, frame in enumerate(frames):
        path = f"{ARGS['dir']}/frame-{n}-{int(frame)}.png"
        moved = call(t, "SetCurrentTimecode", frame_timecode(t, frame))
        out.append({"frame": int(frame), "file": path, "ok": bool(moved and call(p, "ExportCurrentFrameAsStill", path))})
finally:
    if playhead:
        call(t, "SetCurrentTimecode", playhead)
    if previous and call(previous, "GetUniqueId") != call(t, "GetUniqueId"):
        p.SetCurrentTimeline(previous)
    if page and resolve.GetCurrentPage() != page:
        resolve.OpenPage(page)
result = {"timeline": call(t, "GetName"), "stills": out}
