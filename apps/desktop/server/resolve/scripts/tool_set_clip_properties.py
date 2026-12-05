# set_clip_properties: transform, crop, opacity, speed and the like on a timeline's clips; the timeline becomes current.
# ARGS: timeline, item_ids, properties ({name: value}), enabled (bool), fade_in, fade_out (frames), speed (percent), ripple (bool),
# audio_channel
t = find_timeline(ARGS.get("timeline"))
items = items_by_id(t, ARGS.get("item_ids"))
require_unlocked(t, items)
properties = ARGS.get("properties") or {}
enabled = ARGS.get("enabled")
fades = {key: int(ARGS[arg]) for key, arg in (("FadeIn", "fade_in"), ("FadeOut", "fade_out")) if ARGS.get(arg) is not None}
speed = ARGS.get("speed")
ripple = bool(ARGS.get("ripple"))
channel = ARGS.get("audio_channel")
if not properties and enabled is None and not fades and speed is None and channel is None:
    raise Refused("Pass properties to set, fades, speed, audio_channel, or enabled.")
if speed is not None and not float(speed) > 0:
    raise Refused("speed is a percentage above 0: 200 plays a clip twice as fast, 50 at half speed.")


def route(item, channel):
    """Plays one source channel on every channel of an audio clip. Resolve takes exactly one track, as the clip has."""
    tracks = json.loads(call(item, "GetSourceAudioChannelMapping") or "{}").get("track_mapping") or {}
    if len(tracks) != 1:
        return False
    ((key, track),) = tracks.items()
    mapping = {"track_mapping": {key: dict(track, channel_idx=[channel] * len(track.get("channel_idx") or []))}}
    return call(item, "SetSourceAudioChannelMapping", json.dumps(mapping))


def tilt_scale():
    """Timeline pixels one unit of Tilt moves a clip. Pan counts timeline pixels, and so does Tilt on a timeline of the
    project's shape; on another shape Resolve 21.1.2 scales Tilt by the timeline's width/height over the project's,
    stills and video alike (measured: 0.316 on a 1080 x 1920 timeline in a 1920 x 1080 project, 0.5625 on a square one)."""
    shape = lambda owner: float(call(owner, "GetSetting", "timelineResolutionWidth")) / float(call(owner, "GetSetting", "timelineResolutionHeight"))
    return round(shape(t) / shape(need_project()), 4)


refused = []
retimed = []
short = []
for item in items:
    item_id = call(item, "GetUniqueId")
    for key, value in properties.items():
        if not call(item, "SetProperty", key, value):
            refused.append(f"{item_id}: {key}")
    # Both at once, as Resolve takes them: the one not asked for stays as it is.
    if fades and not call(item, "SetFades", {**(call(item, "GetFades") or {}), **fades}):
        refused.append(f"{item_id}: fades")
    if enabled is not None and not call(item, "SetClipEnabled", bool(enabled)):
        refused.append(f"{item_id}: enabled")
    if channel is not None and not route(item, int(channel)):
        refused.append(f"{item_id}: audio_channel")
    if speed is not None:
        before = (call(item, "GetSpeed") or {}).get("Percentage") or 100.0
        length = call(item, "GetEnd") - call(item, "GetStart")
        if not call(item, "SetSpeed", {"Percentage": float(speed), "RippleTimeline": ripple}):
            refused.append(f"{item_id}: speed")
            continue
        # Without ripple Resolve keeps the clip's length: trim it to play the same part of its media.
        needed = round(length * before / float(speed))
        now = call(item, "GetEnd") - call(item, "GetStart")
        if now > needed and not call(item, "SetRightOffset", (call(item, "GetRightOffset") or 0) + now - needed):
            refused.append(f"{item_id}: length")
        elif now < needed:
            short.append(f"{item_id}: plays the first {now} of the {needed} frames it needs at this speed; ripple: true lengthens it")
        retimed.append({"id": item_id, "start": call(item, "GetStart"), "end": call(item, "GetEnd")})
result = {"timeline": call(t, "GetName"), "clips": len(items)}
if retimed:
    result["retimed"] = retimed
if short:
    result["short"] = short
tilt = tilt_scale() if "Tilt" in properties else 1
if abs(tilt - 1) > 0.001:
    result["tilt_pixels_per_unit"] = tilt
if refused:
    result["refused"] = refused
    result["note"] = (
        "Resolve refused these. Check the property names and value types with search_scripting_api, "
        "or get_scripting_docs section 'Looking up Timeline item properties'."
    )
