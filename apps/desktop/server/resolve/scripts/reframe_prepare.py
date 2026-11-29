# reframe, first step: the AI timeline to reframe at width × height, filling its frame, and its video clips with
# their picture sizes. An AI timeline already that size is reframed itself; any other is copied to a new one.
# ARGS: timeline, width, height, name, shape, by_hand (only clips placed by hand change)
SIZING = "timelineInputResMismatchBehavior"
p = need_project()
source = find_timeline(ARGS.get("timeline"))
source_name = call(source, "GetName") or "Timeline"
wanted = [int(ARGS["width"]), int(ARGS["height"])]
size = lambda t: [int(float(call(t, "GetSetting", key) or 0)) for key in ("timelineResolutionWidth", "timelineResolutionHeight")]
in_place = source_name.startswith(AI_PREFIX) and size(source) == wanted
t = source if in_place else source.DuplicateTimeline(ai_name(ARGS.get("name") or f"{source_name} {ARGS['shape']}"))
if not t:
    raise Refused(f'Resolve couldn\'t copy "{source_name}".')
settings = [] if in_place else [("timelineResolutionWidth", str(wanted[0])), ("timelineResolutionHeight", str(wanted[1]))]
# Pictures of another shape fill the frame, cropped, as Resolve's Smart Reframe expects. Not when only some clips
# are placed again: the timeline's other clips are sized for what it has.
if not (in_place and ARGS.get("by_hand")):
    settings.append((SIZING, "scaleToCrop"))
if settings:
    t.SetSetting("useCustomSettings", "1")
for key, value in settings:
    t.SetSetting(key, value)
if size(t) != wanted:
    raise Refused(f'Resolve made "{call(t, "GetName")}" but wouldn\'t change its size to {wanted[0]} × {wanted[1]}.')
items = track_items(t, "video")
originals = items if in_place else track_items(source, "video")
clips = []
for (track, item), (_, original) in zip(items, originals):
    media = call(call(item, "GetMediaPoolItem"), "GetClipProperty") or {}
    clips.append({
        "id": call(item, "GetUniqueId"),
        "source_id": call(original, "GetUniqueId"),
        "name": call(item, "GetName"),
        "track": track,
        "start": call(item, "GetStart"),
        "end": call(item, "GetEnd"),
        "resolution": media.get("Resolution"),
        "file": media.get("File Path"),
    })
p.SetCurrentTimeline(t)
result = dict(timeline_summary(t), in_place=in_place, sizing=call(t, "GetSetting", SIZING), clips=clips)
if not in_place:
    result["copied_from"] = {"id": call(source, "GetUniqueId"), "name": source_name}
