# create_timeline: a new, empty "AI - " timeline, made current. ARGS: name, width, height, frame_rate, start_timecode, replaces
p = need_project()
pool = p.GetMediaPool()
# The timeline this one is a new version of, which it may replace once the user approves it.
replaces = find_timeline(ARGS["replaces"]) if ARGS.get("replaces") else None
name = ai_name(ARGS.get("name"))
t = pool.CreateEmptyTimeline(name, ARGS["start_timecode"]) if ARGS.get("start_timecode") else pool.CreateEmptyTimeline(name)
if not t:
    raise Refused(f'Resolve couldn\'t create the timeline "{name}".')


def set_frame_rate(rate):
    """Sets the frame rate and reads it back. Resolve 21.2 refuses "59.94" and takes "59" for it, so a fractional
    rate is tried by its whole part too."""
    rate = float(rate)
    for given in dict.fromkeys([f"{rate:g}", str(int(rate))]):
        if t.SetSetting("timelineFrameRate", given):
            read = call(t, "GetSetting", "timelineFrameRate")
            if read is not None and min(abs(float(read) - float(n)) for n in (rate, given)) < 0.01:
                return True
    return False


custom = {"timelineResolutionWidth": ARGS.get("width"), "timelineResolutionHeight": ARGS.get("height")}
custom = {k: str(v) for k, v in custom.items() if v not in (None, "")}
rate = ARGS.get("frame_rate")
refused = []
if custom or rate not in (None, ""):
    t.SetSetting("useCustomSettings", "1")
    for key, value in custom.items():
        if not t.SetSetting(key, value):
            refused.append(key)
    if rate not in (None, "") and not set_frame_rate(rate):
        refused.append("timelineFrameRate")
p.SetCurrentTimeline(t)
result = timeline_summary(t)
if refused:
    result["refused_settings"] = refused
if replaces:
    result["replaces"] = {"id": call(replaces, "GetUniqueId"), "name": call(replaces, "GetName")}
