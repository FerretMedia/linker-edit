# set_clip_properties: transform, crop, opacity, speed and the like on an AI timeline's clips.
# ARGS: timeline, item_ids, properties ({name: value}), enabled (bool), fade_in, fade_out (frames)
import re
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
items = items_by_id(t, ARGS.get("item_ids"))
properties = ARGS.get("properties") or {}
enabled = ARGS.get("enabled")
fades = {key: int(ARGS[arg]) for key, arg in (("FadeIn", "fade_in"), ("FadeOut", "fade_out")) if ARGS.get(arg) is not None}
if not properties and enabled is None and not fades:
    raise Refused("Pass properties to set, fades, or enabled.")


def still_scale(item):
    """Timeline pixels one unit of Pan and Tilt moves a still: Resolve counts them in the still's own pixels, then sizes
    the still to the timeline as its timelineInputResMismatchBehavior says. None for other clips."""
    clip = call(item, "GetMediaPoolItem")
    size = re.match(r"\s*(\d+)\s*[x×]\s*(\d+)", str(call(clip, "GetClipProperty", "Resolution") or ""))
    if call(clip, "GetClipProperty", "Type") != "Still" or not size:
        return None
    x = float(call(t, "GetSetting", "timelineResolutionWidth")) / int(size[1])
    y = float(call(t, "GetSetting", "timelineResolutionHeight")) / int(size[2])
    sizing = {"scaleToCrop": (max(x, y),) * 2, "centerCrop": (1, 1), "stretch": (x, y)}
    pan, tilt = sizing.get(call(t, "GetSetting", "timelineInputResMismatchBehavior"), (min(x, y),) * 2)
    return {"id": call(item, "GetUniqueId"), "pan": round(pan, 4), "tilt": round(tilt, 4)}


refused = []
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
result = {"timeline": call(t, "GetName"), "clips": len(items)}
stills = [found for found in map(still_scale, items) if found] if "Pan" in properties or "Tilt" in properties else []
if stills:
    result["timeline_pixels_per_unit"] = stills
if refused:
    result["refused"] = refused
    result["note"] = (
        "Resolve refused these. Check the property names and value types with search_scripting_api, "
        "or get_scripting_docs section 'Looking up Timeline item properties'."
    )
