# place_overlay: a rendered overlay (captions, a title) onto the top video track of an AI timeline, which becomes
# current. The file is imported into a bin once and reused after. The top track is used again when it has the same
# name and nothing on it from start to end, so titles added one after another share a track; otherwise a new top
# track is added. Once it is there, the subtitle track it shows, if any, is turned off so the captions don't show
# twice. ARGS: timeline, file, bin, start, end, track_name, subtitle_track
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
file = str(ARGS.get("file") or "")
name = str(ARGS.get("track_name") or "Overlay")
if not file:
    raise Refused("Pass the overlay's file.")
pool = p.GetMediaPool()
folder = ensure_folder(ARGS.get("bin"))
key = lambda value: str(value or "").replace("\\", "/").lower()
base = file.replace("\\", "/").rsplit("/", 1)[-1]
clip = next(
    (c for c in call(folder, "GetClipList") or [] if key(call(c, "GetClipProperty", "File Path")) == key(file)
     or call(c, "GetName") == base),
    None,
)
reused = clip is not None
if not clip:
    previous = pool.GetCurrentFolder()
    pool.SetCurrentFolder(folder)
    try:
        items = resolve.GetMediaStorage().AddItemListToMediaPool([file]) or []
    finally:
        if previous:
            pool.SetCurrentFolder(previous)
    if not items:
        raise Refused("Resolve couldn't import the overlay file. Resolve reads ProRes 4444; is the file there?")
    clip = items[0]

start, end = float(ARGS["start"]), float(ARGS["end"])
track = int(call(t, "GetTrackCount", "video") or 0)
free = lambda index: all(
    call(i, "GetEnd") <= start or call(i, "GetStart") >= end for i in call(t, "GetItemListInTrack", "video", index) or []
)
if not (track and call(t, "GetTrackName", "video", track) == name and free(track)):
    if not t.AddTrack("video"):
        raise Refused("Resolve couldn't add a video track.")
    track = int(t.GetTrackCount("video"))
    call(t, "SetTrackName", "video", track, name)
p.SetCurrentTimeline(t)
added = pool.AppendToTimeline([{"mediaPoolItem": clip, "recordFrame": start, "trackIndex": track, "mediaType": 1}]) or []
if not added:
    raise Refused(f"Resolve didn't put the overlay on video track {track}. Is the track locked?")
item = added[0]
subtitles = ARGS.get("subtitle_track")
result = {
    "timeline": call(t, "GetName"),
    "media_id": call(clip, "GetUniqueId"),
    "reused_media": reused,
    "bin": call(folder, "GetName"),
    "id": call(item, "GetUniqueId"),
    "track": track,
    "start": call(item, "GetStart"),
    "end": call(item, "GetEnd"),
}
if subtitles:
    result["subtitles_off"] = bool(call(t, "SetTrackEnable", "subtitle", int(subtitles), False))
