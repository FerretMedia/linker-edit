# set_clip_properties: transform, crop, opacity, speed and the like on an AI timeline's clips.
# ARGS: timeline, item_ids, properties ({name: value}), enabled (bool), fade_in, fade_out (frames), speed (percent), ripple (bool)
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
items = items_by_id(t, ARGS.get("item_ids"))
properties = ARGS.get("properties") or {}
enabled = ARGS.get("enabled")
fades = {key: int(ARGS[arg]) for key, arg in (("FadeIn", "fade_in"), ("FadeOut", "fade_out")) if ARGS.get(arg) is not None}
speed = ARGS.get("speed")
ripple = bool(ARGS.get("ripple"))
if not properties and enabled is None and not fades and speed is None:
    raise Refused("Pass properties to set, fades, speed, or enabled.")
if speed is not None and not float(speed) > 0:
    raise Refused("speed is a percentage above 0: 200 plays a clip twice as fast, 50 at half speed.")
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
if refused:
    result["refused"] = refused
    result["note"] = (
        "Resolve refused these. Check the property names and value types with search_scripting_api, "
        "or get_scripting_docs section 'Looking up Timeline item properties'."
    )
