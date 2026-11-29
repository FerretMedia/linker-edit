# reframe, second step: each clip's zoom and position, as Node worked them out. ARGS: timeline, clips ([{id, properties}])
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
clips = ARGS.get("clips") or []
items = items_by_id(t, [clip["id"] for clip in clips])
result = {
    "refused": [
        f"{clip['id']}: {key}"
        for clip, item in zip(clips, items)
        for key, value in clip["properties"].items()
        if not call(item, "SetProperty", key, value)
    ]
}
