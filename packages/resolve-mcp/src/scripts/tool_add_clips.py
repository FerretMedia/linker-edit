# add_clips: media pool clips onto a timeline, which becomes current. ARGS: timeline, clips, skip_missing (restore_timeline
# only: clips whose media isn't in the pool are left off and their media ids come back in missing, instead of a refusal)
# A clip is {media, source_start, source_end, start, track, type}: the same fields get_timeline and the
# edit history's cuts.json and audio.json use, so a saved timeline's rows can be passed back as they are.
# A clip of a set length goes on by itself and is trimmed to it before the clips after it go on: a still image, which
# Resolve makes its standard still length whatever frames it is asked for, and each clip laid from exact times (below).
# Resolve appends a subtitle file wherever it likes, whatever start and track say, so it is moved into place after.
TYPES = {"video": 1, "audio": 2}
p = need_project()
t = find_timeline(ARGS.get("timeline"))
clips = ARGS.get("clips") or []
if not clips:
    raise Refused("Pass at least one clip in clips.")
asked = [str(c.get("media")) for c in clips]
if ARGS.get("skip_missing"):
    media = media_by_id(asked)
    clips = [c for c in clips if str(c.get("media")) in media]
else:
    media = dict(zip(asked, find_media(asked)))
first = call(t, "GetStartFrame")
early = [s for s in (float(c["start"]) for c in clips if c.get("start") is not None) if first is not None and s < first]
if early:
    raise Refused(f"A clip can't start at frame {early[0]:.12g}: this timeline's first frame is {first}. Nothing was added.")
# Clips with a source range and no start go back to back after the timeline's last clip, one run per track. Resolve
# rounds each one to whole frames of its media and of the timeline, and the rounding adds up: 25 fps pieces on a 59.94
# timeline drifted by frames. Here each starts at the exact time laid before it, rounded once, and is trimmed to end
# where the next starts.
fps = frame_rate(t)
after = max((call(item, "GetEnd") for kind in ("video", "audio") for _, item in track_items(t, kind)), default=first)
laid, exact = {}, {}
for clip in clips:
    if clip.get("start") is not None or clip.get("source_start") is None or clip.get("source_end") is None:
        continue
    mpi = media[str(clip["media"])]
    # A still lasts as many timeline frames as its source range.
    rate = fps if call(mpi, "GetClipProperty", "Type") == "Still" else float(call(mpi, "GetClipProperty", "FPS") or fps)
    run = (clip.get("type") or "both", clip.get("track") or 1)
    before = laid.get(run, 0.0)
    laid[run] = before + (float(clip["source_end"]) - float(clip["source_start"])) / rate
    start, end = round(before * fps), round(laid[run] * fps)
    clip["start"] = after + start
    clip["source_start"] = round(float(clip["source_start"]))
    clip["source_end"] = clip["source_start"] + (end - start) * rate / fps
    exact[id(clip)] = end - start
infos, lengths, subtitles = [], [], []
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
    still = call(info["mediaPoolItem"], "GetClipProperty", "Type") == "Still" and clip.get("source_end") is not None
    length = exact.get(id(clip)) or (float(clip["source_end"]) - float(clip.get("source_start") or 0) if still else 0)
    lengths.append(length if length > 0 else None)
p.SetCurrentTimeline(t)
pool = p.GetMediaPool()


def append(batch):
    return (pool.AppendToTimeline(batch) or []) if batch else []


def set_length(item, length):
    """Moves an item's end, and its linked clips' ends, to make it length frames long. Where its media's frames fall
    between the timeline's, Resolve 21.1.2 moves an end in by a frame less than asked, so then it is asked once more."""
    for extra in (0, 1):
        have, available = call(item, "GetEnd") - call(item, "GetStart"), call(item, "GetRightOffset")
        if have == length or available is None:
            return
        call(item, "SetRightOffset", available + have - length + (extra if have > length else 0))


added, run = [], []
for info, length in zip(infos, lengths):
    if length is None:
        run.append(info)
        continue
    added += append(run)
    run = []
    for item in append([info]):
        set_length(item, length)
        added.append(item)
added += append(run)
notes = []
for info, place in subtitles:
    # Resolve returns only the first subtitle of the file, so the rest are the new ones on the subtitle tracks.
    before = {call(item, "GetUniqueId") for _, item in track_items(t, "subtitle")}
    pool.AppendToTimeline([info])
    items = sorted((item for _, item in track_items(t, "subtitle") if call(item, "GetUniqueId") not in before), key=lambda item: call(item, "GetStart"))
    # The first subtitle goes to place and the rest keep their distance from it, rippling nothing.
    if items and place and not call(t, "MoveItems", items, place):
        notes.append(
            f"Resolve didn't move the subtitles of {call(info['mediaPoolItem'], 'GetName')} where you asked, so they "
            "are where Resolve put them. Move them in Resolve, or take them off with remove_clips."
        )
    added += items
if clips and not added:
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
        "media": call(call(item, "GetMediaPoolItem"), "GetUniqueId"),
    })
# For Node, which checks the files' sound.
files = {media_id: call(clip, "GetClipProperty", "File Path") for media_id, clip in media.items()}
result = {"timeline": call(t, "GetName"), "added": out, "files": files}
if ARGS.get("skip_missing"):
    result["missing"] = sorted(set(asked) - set(media))
if notes:
    result["notes"] = notes
