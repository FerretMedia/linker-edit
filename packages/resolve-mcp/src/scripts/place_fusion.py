# place_fusion: Linker-Edit's Fusion graphs onto a timeline, which becomes current. Node sends each graph as the steps
# graph.ts build() makes of it, and this script builds it in the comp tool by tool with Fusion's own calls: AddTool,
# SetInput, ConnectInput, AddModifier for modifiers and keyframes, and SetExpression. Resolve doesn't take a pasted macro.
# - An overlay starts as Resolve's own Text+ title, which every Resolve has, so a design made a moment ago needs no
#   restart: it is put at its frame for its length without moving anything else (insert_title, place_title), and its comp
#   gets the graph in place of the Text+. Overlays go on the video track `track`, or the top track named track_name when it
#   is unlocked and free for all of them (or for every span in `spans`, when later scripts place more), or a new top track.
# - A clip's effect goes into the clip's own comp, between MediaOut1 and what fed it, which reaches the graph's tools that
#   read the clip's picture through its PipeRouter. Its earlier graph of the same name is replaced; anything else stays.
# Every tool built carries the graph's name as its "LinkerEdit" data, so the next one knows it.
# Each placement says which of the graph's tools Fusion didn't make, and which inputs the ones it made don't have.
# ARGS: timeline, track_name, track, spans, placements [{start, frames | item, macro (the graph's name), build}]
p = need_project()
t = find_timeline(ARGS.get("timeline"))
placements = ARGS["placements"]
overlays = [x for x in placements if "item" not in x]
track = ARGS.get("track")
p.SetCurrentTimeline(t)
if overlays and not track:
    track = title_track(t, ARGS["track_name"], ARGS.get("spans") or [(x["start"], x["start"] + x["frames"]) for x in overlays])
playhead = call(t, "GetCurrentTimecode")


TAG = "LinkerEdit"


def regid(tool):
    return (call(tool, "GetAttrs") or {}).get("TOOLS_RegID")


def feeding(tool):
    """The output that feeds a tool's main input, or None."""
    return call(call(tool, "FindMainInput", 1), "GetConnectedOutput")


# Each tool's inputs by id, as read last, with the tool so its id stays its own. A Text+ has hundreds: read them once.
listed = {}


def inputs_of(tool, fresh=False):
    """A tool's inputs by id; read again when fresh, since setting one input can add others."""
    if fresh or id(tool) not in listed:
        found = {(call(i, "GetAttrs") or {}).get("INPS_ID"): i for i in (call(tool, "GetInputList") or {}).values()}
        found.pop(None, None)
        listed[id(tool)] = (tool, found)
    return listed[id(tool)][1]


def input_of(tool, input_id):
    return inputs_of(tool).get(input_id) or inputs_of(tool, True).get(input_id)


def reading(tool, input_id):
    """The tool whose output an input reads, or None."""
    return call(call(input_of(tool, input_id), "GetConnectedOutput"), "GetTool")


def output_of(tool, output_id):
    """A tool's output by id; the tool itself, which Fusion reads as its main output, when it doesn't list that one."""
    outputs = (call(tool, "GetOutputList") or {}).values()
    return next((o for o in outputs if (call(o, "GetAttrs") or {}).get("OUTS_ID") == output_id), tool)


def point(value):
    """A value as Fusion takes it: a point [x, y] as a table."""
    return {1: value[0], 2: value[1]} if isinstance(value, list) else value


def animate(tool, input_id, keys):
    """Keyframes on an input through a BezierSpline: each value at its frame, then the handles that set its pace."""
    if not call(tool, "AddModifier", input_id, "BezierSpline"):
        return
    for frame, value, _, _ in keys:
        call(tool, "SetInput", input_id, value, frame)
    frames = {}
    for frame, value, lh, rh in keys:
        frames[frame] = {1: value}
        if lh:
            frames[frame]["LH"] = point(lh)
        if rh:
            frames[frame]["RH"] = point(rh)
    call(reading(tool, input_id), "SetKeyFrames", frames, True)


def build(comp, x):
    """The graph built in the comp from its steps: its tools by name, and the names of those Fusion didn't make."""
    plan = x["build"]
    made, missing = {}, []

    def adopt(name, tool):
        if not tool:
            missing.append(name)
            return None
        call(tool, "SetAttrs", {"TOOLS_Name": name})
        call(tool, "SetData", TAG, x["macro"])
        made[name] = tool
        return tool

    def wire(tool, input_id, name, output):
        spec = plan["tools"].get(name)
        if name in made:
            call(tool, "ConnectInput", input_id, output_of(made[name], output))
        elif spec and spec["at"] is None and name not in missing:
            # A modifier: the first input that reads it makes it.
            if adopt(name, reading(tool, input_id) if call(tool, "AddModifier", input_id, spec["type"]) else None):
                run(name)

    def run(name):
        tool = made[name]
        for step in plan["tools"][name]["steps"]:
            input_id = step["input"]
            if "from" in step:
                wire(tool, input_id, step["from"], step["output"])
            elif "keys" in step:
                animate(tool, input_id, step["keys"])
            elif "path" in step:
                if call(tool, "AddModifier", input_id, "XYPath"):
                    path = reading(tool, input_id)
                    animate(path, "X", step["path"][0])
                    animate(path, "Y", step["path"][1])
            elif "lua" in step:
                # A gradient or polyline only Fusion's Lua makes: the step is numbers, the names ids.
                own = (call(tool, "GetAttrs") or {}).get("TOOLS_Name") or name
                call(comp, "Execute", f'comp:FindTool("{own}"):SetInput("{input_id}", {step["lua"]})')
            else:
                if "value" in step:
                    call(tool, "SetInput", input_id, point(step["value"]))
                if "expression" in step:
                    call(input_of(tool, input_id), "SetExpression", step["expression"])

    call(comp, "Lock")
    try:
        if plan["router"]:
            adopt(plan["router"], call(comp, "AddTool", "PipeRouter", 0, 0))
        nodes = [name for name, spec in plan["tools"].items() if spec["at"] is not None]
        for name in nodes:
            spec = plan["tools"][name]
            adopt(name, call(comp, "AddTool", spec["type"], spec["at"][0], spec["at"][1]))
        for name in nodes:
            if name in made:
                run(name)
    finally:
        call(comp, "Unlock")
    return made, missing


def shown(comp, made, x):
    """MediaOut1 shows the graph's output; False when Fusion didn't make that or connect it."""
    out = x["build"]["output"]
    last, media_out = made.get(out["tool"]), call(comp, "FindTool", "MediaOut1")
    return bool(last and media_out and call(media_out, "ConnectInput", "Input", output_of(last, out["output"])))


def check(made, missing, expect):
    """The graph's tools Fusion didn't make, the inputs it doesn't have by tool, and the tools whose inputs it can't list."""
    unknown, unread = {}, []
    for name, tool in made.items():
        if name not in expect:
            continue
        have = inputs_of(tool)
        if not have or any(i not in have for i in expect[name]):
            have = inputs_of(tool, True)
        if not have:
            unread.append(name)
            continue
        lacking = [i for i in expect[name] if i not in have]
        if lacking:
            unknown[name] = lacking
    return {"missing": missing, "unknown": unknown, "unread": unread}


def overlay(x):
    start, frames = int(x["start"]), int(x["frames"])
    item = insert_title(t, "Text+")
    length = place_title(t, item, track, start, frames)
    notes = []
    if length != frames:
        notes.append(f"Resolve made the title at frame {start} {length} frames long, not {frames}. It still comes in at its start and goes at its end: drag its end in Resolve for another length.")
    comp = call(item, "GetFusionCompByIndex", 1)
    before = list((call(comp, "GetToolList", False) or {}).values()) if comp else []
    made, missing = build(comp, x) if comp else ({}, list(x["build"]["tools"]))
    built, report = shown(comp, made, x), check(made, missing, x["build"]["expect"])
    # The comp holds the graph, wired to its output, and nothing else; or, when it didn't take, the Text+ alone.
    for tool in before if built else made.values():
        if regid(tool) != "MediaOut":
            call(tool, "Delete")
    where = call(item, "GetTrackTypeAndIndex") or [None, None]
    placed = {"id": call(item, "GetUniqueId"), "track": where[1], "start": call(item, "GetStart"), "end": call(item, "GetEnd"), "built": built, "notes": notes}
    return dict(placed, **report)


def effect(x):
    item = items_by_id(t, [x["item"]])[0]
    if (call(item, "GetTrackTypeAndIndex") or ["video"])[0] != "video":
        raise Refused(f"{x['item']} isn't a video clip. A Fusion effect goes on a video clip.")
    comp = call(item, "GetFusionCompByIndex", 1) if (call(item, "GetFusionCompCount") or 0) > 0 else call(item, "AddFusionComp")
    if not comp:
        raise Refused(f"Resolve didn't give clip {x['item']} a Fusion composition.")
    output = call(comp, "FindTool", "MediaOut1")
    if not output:
        raise Refused(f"Clip {x['item']}'s Fusion composition has no MediaOut1, so nothing in it would show.")
    # What fed this graph's earlier version from outside it, or MediaOut1; the clip's own picture when Resolve doesn't say.
    old = [tool for tool in (call(comp, "GetToolList", False) or {}).values() if call(tool, "GetData", TAG) == x["macro"]]
    # v2026.12.04 pasted it untagged, as one group under the graph's name.
    pasted = call(comp, "FindTool", x["macro"])
    if regid(pasted) == "GroupOperator":
        old.append(pasted)
    outside = lambda fed: fed and call(call(fed, "GetTool"), "GetData", TAG) != x["macro"]
    source = next((fed for fed in map(feeding, old) if outside(fed)), None) if old else feeding(output)
    source = source or next((tool for tool in (call(comp, "GetToolList", False, "MediaIn") or {}).values()), None)
    for tool in old:
        call(tool, "Delete")
    made, missing = build(comp, x)
    built, report = shown(comp, made, x), check(made, missing, x["build"]["expect"])
    if not built:
        # The clip shows what it showed before its earlier effect, not nothing.
        for tool in made.values():
            call(tool, "Delete")
        if source:
            call(output, "ConnectInput", "Input", source)
    notes = []
    router = x["build"]["router"]
    if built and router and not (source and call(made.get(router), "ConnectInput", "Input", source)):
        notes.append(f"Resolve didn't connect clip {x['item']}'s picture to the effect: open its Fusion page and connect MediaIn1 to {router}.")
    placed = {"id": x["item"], "start": call(item, "GetStart"), "end": call(item, "GetEnd"), "replaced": bool(old), "built": built, "notes": notes}
    return dict(placed, **report)


result = {"timeline": call(t, "GetName"), "track": track, "placed": [effect(x) if "item" in x else overlay(x) for x in placements]}
if overlays:
    call(t, "SetCurrentTimecode", playhead)
