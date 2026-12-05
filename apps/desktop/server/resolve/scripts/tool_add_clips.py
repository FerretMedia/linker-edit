# add_clips: media pool clips onto an AI timeline, which becomes current. ARGS: timeline, clips
# A clip is {media, source_start, source_end, start, track, type}: the same fields get_timeline and the
# edit history's cuts.json and audio.json use, so a saved timeline's rows can be passed back as they are.
# Resolve appends a subtitle file wherever it likes, whatever start and track say, so it is moved into place after.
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
infos, subtitles = [], []
for clip in clips:
    mpi = media[str(clip.get("media"))]
    kind = clip.get("type") or ("subtitle" if call(mpi, "GetClipProperty", "Type") == "Subtitle" else "both")
    if kind not in ("video", "audio", "both", "subtitle"):
        raise Refused(f'A clip\'s type is "video", "audio", "both" or "subtitle", not "{kind}".')
    info = {"mediaPoolItem": mpi}
    if clip.get("source_start") is not None:
        info["startFrame"] = float(clip["source_start"])
    if clip.get("source_end") is not None:
        info["endFrame"] = float(clip["source_end"])
    track = int(clip["track"]) if clip.get("track") is not None else None
    if track is not None:
        # Resolve won't add to a track that doesn't exist yet.
        for track_type in (["video", "audio"] if kind == "both" else [kind]):
            while int(t.GetTrackCount(track_type) or 0) < track:
                if not t.AddTrack(track_type):
                    raise Refused(f"Resolve couldn't add {track_type} track {track}.")
    if kind == "subtitle":
        place = {"trackIndex": track, "startFrame": float(clip["start"]) if clip.get("start") is not None else None}
        subtitles.append((info, {key: value for key, value in place.items() if value is not None}))
        continue
    if clip.get("start") is not None:
        info["recordFrame"] = float(clip["start"])
    if kind != "both":
        info["mediaType"] = TYPES[kind]
    if track is not None:
        info["trackIndex"] = track
    infos.append(info)
p.SetCurrentTimeline(t)
pool = p.GetMediaPool()
added = list(pool.AppendToTimeline(infos) or []) if infos else []
notes = []
for info, place in subtitles:
    items = list(pool.AppendToTimeline([info]) or [])
    # The first subtitle goes to place and the rest keep their distance from it, rippling nothing.
    if items and place and not call(t, "MoveItems", items, place):
        notes.append(
            f"Resolve didn't move the subtitles of {call(info['mediaPoolItem'], 'GetName')} where you asked, so they "
            "are where Resolve put them. Move them in Resolve, or take them off with remove_clips."
        )
    added += items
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
if notes:
    result["notes"] = notes
