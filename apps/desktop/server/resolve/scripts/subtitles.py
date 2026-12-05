# subtitles: an AI timeline's own Resolve subtitles, the captions' text of record. The user edits them in Resolve, and
# each run reads them as they are now. With make, Resolve makes them from the timeline's audio when it has none; it
# does that in the background, and Node calls again without make until the job is done.
# ARGS: timeline, make, settings {SUBTITLE_*: AUTO_CAPTION_*, number or true}, renames {id: text}, enabled
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)


def first_track():
    """The first subtitle track with subtitles on it, and those subtitles."""
    for index in range(1, int(call(t, "GetTrackCount", "subtitle") or 0) + 1):
        items = call(t, "GetItemListInTrack", "subtitle", index) or []
        if items:
            return index, items
    return None, []


job = lambda: plain(call(p, "GetCreateSubtitlesFromAudioStatus")) or {}
track, items = first_track()
result = {}
if not items and ARGS.get("make") and job().get("JobStatus") not in ("Initializing", "Analyzing", "Cancelling"):
    constant = lambda name: getattr(resolve, name, None) if isinstance(name, str) else name
    settings = {constant(key): constant(value) for key, value in (ARGS.get("settings") or {}).items()}
    settings = {key: value for key, value in settings.items() if key is not None and value is not None}
    p.SetCurrentTimeline(t)
    if not call(t, "CreateSubtitlesFromAudio", settings):
        result["refused"] = "Resolve didn't make subtitles from the audio."
    track, items = first_track()

for item in items:
    text = (ARGS.get("renames") or {}).get(call(item, "GetUniqueId"))
    if text is not None:
        call(item, "SetName", text)
if track and ARGS.get("enabled") is not None:
    call(t, "SetTrackEnable", "subtitle", track, bool(ARGS["enabled"]))
result.update({
    "timeline": call(t, "GetName"),
    "track": track,
    "subtitles": [
        {"id": call(i, "GetUniqueId"), "start": call(i, "GetStart"), "end": call(i, "GetEnd"), "text": call(i, "GetName") or ""}
        for i in items
    ],
    "job": job(),
})
