# add_clips: media pool clips onto an AI timeline, which becomes current. ARGS: timeline, clips
# A clip is {media, source_start, source_end, start, track, type}: the same fields get_timeline and the
# edit history's cuts.json and audio.json use, so a saved timeline's rows can be passed back as they are.
TYPES = {"video": 1, "audio": 2}
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
clips = ARGS.get("clips") or []
if not clips:
    raise Refused("Pass at least one clip in clips.")
media = dict(zip([str(c.get("media")) for c in clips], find_media([c.get("media") for c in clips])))
first = call(t, "GetStartFrame")
early = [s for s in (float(c["start"]) for c in clips if c.get("start") is not None) if first is not None and s < first]
if early:
    raise Refused(f"A clip can't start at frame {early[0]:.12g}: this timeline's first frame is {first}. Nothing was added.")
# Clips with a source range and no start go back to back after the timeline's last clip, one run per track. Resolve
# appending them rounds each one's length to whole frames, and the rounding adds up: 25 fps pieces on a 59.94
# timeline drifted by frames. Here each start and length is the exact time laid before it, rounded once, and the
# source end follows from the length.
fps = float(call(t, "GetSetting", "timelineFrameRate") or 24)
after = max((call(item, "GetEnd") for kind in ("video", "audio") for _, item in track_items(t, kind)), default=first)
laid = {}
for clip in clips:
    if clip.get("start") is not None or clip.get("source_start") is None or clip.get("source_end") is None:
        continue
    rate = float(call(media[str(clip["media"])], "GetClipProperty", "FPS") or fps)
    run = (clip.get("type") or "both", clip.get("track") or 1)
    before = laid.get(run, 0.0)
    laid[run] = before + (float(clip["source_end"]) - float(clip["source_start"])) / rate
    start, end = round(before * fps), round(laid[run] * fps)
    clip["start"] = after + start
    clip["source_start"] = round(float(clip["source_start"]))
    clip["source_end"] = clip["source_start"] + (end - start) * rate / fps
infos = []
for clip in clips:
    kind = clip.get("type") or "both"
    if kind not in ("video", "audio", "both"):
        raise Refused(f'A clip\'s type is "video", "audio" or "both", not "{kind}".')
    info = {"mediaPoolItem": media[str(clip.get("media"))]}
    if clip.get("source_start") is not None:
        info["startFrame"] = float(clip["source_start"])
    if clip.get("source_end") is not None:
        info["endFrame"] = float(clip["source_end"])
    if clip.get("start") is not None:
        info["recordFrame"] = float(clip["start"])
    if kind != "both":
        info["mediaType"] = TYPES[kind]
    if clip.get("track") is not None:
        track = int(clip["track"])
        info["trackIndex"] = track
        # Resolve won't add to a track that doesn't exist yet.
        for track_type in (["video", "audio"] if kind == "both" else [kind]):
            while int(t.GetTrackCount(track_type) or 0) < track:
                if not t.AddTrack(track_type):
                    raise Refused(f"Resolve couldn't add {track_type} track {track}.")
    infos.append(info)
p.SetCurrentTimeline(t)
added = p.GetMediaPool().AppendToTimeline(infos) or []
if not added:
    raise Refused(
        "Resolve added none of the clips. Check the media ids and frames, "
        "and that each source range lies inside its clip."
    )
out = []
for item in added:
    track = call(item, "GetTrackTypeAndIndex") or [None, None]
    out.append({
        "id": call(item, "GetUniqueId"),
        "name": call(item, "GetName"),
        "type": track[0],
        "track": track[1],
        "start": call(item, "GetStart"),
        "end": call(item, "GetEnd"),
    })
result = {"timeline": call(t, "GetName"), "added": out}
