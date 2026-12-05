# get_timeline: a timeline's clips, subtitles and markers. Read-only.
# ARGS: timeline, track_type ("video" | "audio" | "subtitle"), track, from_frame, to_frame, properties (bool: also clip, track and media details)
t = find_timeline(ARGS.get("timeline"))
lo, hi = ARGS.get("from_frame"), ARGS.get("to_frame")
details = ARGS.get("properties")
media = {}
out = timeline_summary(t)


def clip_details(item, track_type):
    """Only what this Resolve answers: GetProperties, GetType and GetSpeed need 21.1, GetEffects 21.1.2."""
    found = {"properties": plain(call(item, "GetProperties") or call(item, "GetProperty")) or {}}
    kind = call(item, "GetType")
    if kind:
        found["type"] = kind
    speed = call(item, "GetSpeed")
    if isinstance(speed, dict) and isinstance(speed.get("Percentage"), (int, float)):
        found["speed"] = speed["Percentage"]
    own = call(item, "GetUniqueId")
    linked = [i for i in (call(other, "GetUniqueId") for other in call(item, "GetLinkedItems") or []) if i and i != own]
    if linked:
        found["linked"] = linked
    color = call(item, "GetClipColor")
    if color:
        found["color"] = color
    comps = call(item, "GetFusionCompCount")
    if comps:
        found["fusion_comps"] = comps
    effects = [(call(e, "GetInfo") or {}).get("name") for group in (("ofx", "fusion") if track_type == "video" else ("audio",)) for e in call(item, "GetEffects", group) or []]
    if [e for e in effects if e]:
        found["effects"] = [e for e in effects if e]
    return found


off = set()
if details:
    # Resolve reads a track as on or off only on the timeline it has open, and every track as off on another: this one
    # is opened to read them, then the one that was open again.
    p = need_project()
    was = p.GetCurrentTimeline()
    elsewhere = not was or call(was, "GetUniqueId") != call(t, "GetUniqueId")
    if elsewhere:
        p.SetCurrentTimeline(t)
    off = {(kind, i) for kind in ("video", "audio") for i in range(1, int(call(t, "GetTrackCount", kind) or 0) + 1) if call(t, "GetIsTrackEnabled", kind, i) is False}
    if elsewhere and was:
        p.SetCurrentTimeline(was)

for track_type in ("video", "audio", "subtitle"):
    tracks = []
    if ARGS.get("track_type") in (None, track_type):
        for index in range(1, int(call(t, "GetTrackCount", track_type) or 0) + 1):
            if ARGS.get("track") is not None and int(ARGS["track"]) != index:
                continue
            items = []
            for item in call(t, "GetItemListInTrack", track_type, index) or []:
                start, end = call(item, "GetStart"), call(item, "GetEnd")
                if (hi is not None and start is not None and start > hi) or (lo is not None and end is not None and end < lo):
                    continue
                if track_type == "subtitle":
                    items.append({"id": call(item, "GetUniqueId"), "start": start, "end": end, "text": call(item, "GetName") or ""})
                    continue
                source_start, source_end = source_range(item)
                mpi = call(item, "GetMediaPoolItem")
                media_id = call(mpi, "GetUniqueId") if mpi else None
                if media_id and media_id not in media:
                    media[media_id] = {"name": call(mpi, "GetName"), "path": call(mpi, "GetClipProperty", "File Path") or "", "fps": call(mpi, "GetClipProperty", "FPS")}
                    if details:
                        for key, name in (("type", "Type"), ("frames", "Frames")):
                            value = call(mpi, "GetClipProperty", name)
                            if value not in (None, ""):
                                media[media_id][key] = value
                clip = {"id": call(item, "GetUniqueId"), "name": call(item, "GetName"), "start": start, "end": end, "source_start": source_start, "source_end": source_end, "media": media_id}
                if call(item, "GetClipEnabled") is False:
                    clip["enabled"] = False
                if details:
                    clip.update(clip_details(item, track_type))
                items.append(clip)
            track = {"track": index, "name": call(t, "GetTrackName", track_type, index), "items": items}
            if details:
                if (track_type, index) in off:
                    track["enabled"] = False
                fmt = call(t, "GetTrackSubType", track_type, index)
                if fmt:
                    track["format"] = fmt
            tracks.append(track)
    out[track_type] = tracks
markers = plain(call(t, "GetMarkers")) or {}
out["markers"] = [dict(frame=int(float(frame)), **info) for frame, info in sorted(markers.items(), key=lambda m: float(m[0]))]
out["media"] = media
result = out
