# Shared by every script Linker-Edit runs through Resolve's own MCP server (its run_script tool).
# The server runs each script in a fresh, sandboxed Python with `resolve` and `project` already set,
# and returns what the script puts in `result`. There is no os, sys or open() in there: Node does the
# file work. Linker-Edit puts `ARGS` (the call's input) and this file in front of each script.

class Refused(Exception):
    """A refusal or error meant for the agent or the user; Node shows only its message."""


def call(obj, method, *args):
    """obj.method(*args), or None when the method is missing or raises: Resolve's API varies by version."""
    fn = getattr(obj, method, None)
    if fn is None:
        return None
    try:
        return fn(*args)
    except Exception:
        return None


def plain(value):
    """Only what JSON can carry; Resolve objects become None."""
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    return None


def need_project():
    if not resolve:
        raise Refused("Resolve isn't reachable.")
    current = resolve.GetProjectManager().GetCurrentProject()
    if not current:
        raise Refused("No project is open in Resolve.")
    return current


def all_timelines():
    p = need_project()
    found = (p.GetTimelineByIndex(i) for i in range(1, int(p.GetTimelineCount() or 0) + 1))
    return [t for t in found if t]


def find_timeline(ref):
    """A timeline by id or exact name; the current one when ref is empty."""
    p = need_project()
    if not ref:
        current = p.GetCurrentTimeline()
        if not current:
            raise Refused("Resolve has no timeline open. Say which timeline with `timeline`.")
        return current
    timelines = all_timelines()
    for t in timelines:
        if call(t, "GetUniqueId") == ref:
            return t
    for t in timelines:
        if call(t, "GetName") == ref:
            return t
    raise Refused(f'There is no timeline "{ref}" in this project. list_timelines shows them.')


def unique_name(name, taken=None):
    """The timeline name without "/" (Resolve refuses it), made unique among the project's timelines: "Cut", "Cut 2"."""
    name = str(name or "").replace("/", "-").strip()
    if not name:
        raise Refused("Give the timeline a name.")
    if taken is None:
        taken = {call(t, "GetName") for t in all_timelines()}
    candidate = name
    number = 2
    while candidate in taken:
        candidate = f"{name} {number}"
        number += 1
    return candidate


def timeline_summary(t):
    setting = lambda key: call(t, "GetSetting", key)
    return {
        "id": call(t, "GetUniqueId"),
        "name": call(t, "GetName"),
        "frame_rate": setting("timelineFrameRate"),
        "width": setting("timelineResolutionWidth"),
        "height": setting("timelineResolutionHeight"),
        "start_frame": call(t, "GetStartFrame"),
        "end_frame": call(t, "GetEndFrame"),
        "start_timecode": call(t, "GetStartTimecode"),
    }


def track_items(t, track_type):
    """(track index, item) for every item on the timeline's tracks of this type."""
    out = []
    for index in range(1, int(call(t, "GetTrackCount", track_type) or 0) + 1):
        for item in call(t, "GetItemListInTrack", track_type, index) or []:
            out.append((index, item))
    return out


def items_by_id(t, ids):
    """The timeline's clips with these ids, in that order. Only a clip's own id says it is the one, and each id asked is a
    call to Resolve: for a few clips, the ones around where Node last saw them (ARGS["starts"], clipStarts.ts) go first."""
    wanted = [str(i) for i in ids or []]
    if not wanted:
        raise Refused("Pass the clips' ids in item_ids. get_timeline lists them.")
    kinds = ("video", "audio", "subtitle")
    rows = [call(t, "GetItemListInTrack", kind, index) or [] for kind in kinds for index in range(1, int(call(t, "GetTrackCount", kind) or 0) + 1)]
    left, found, asked = set(wanted), {}, set()

    def ask(row, at):
        if 0 <= at < len(row) and id(row[at]) not in asked:
            asked.add(id(row[at]))
            item_id = call(row[at], "GetUniqueId")
            if item_id in left:
                left.remove(item_id)
                found[item_id] = row[at]

    def ask_around(item_id, start):
        spots = []
        for row in rows:
            at = spot_at(row, start)
            ask(row, at)
            if item_id in found:
                return
            spots.append((row, at))
        # Clips taken off or added before it with ripple moved it by a few places.
        for away in range(1, 50):
            for row, at in spots:
                ask(row, at - away)
                ask(row, at + away)
            if item_id in found:
                return

    starts = ARGS.get("starts") or {}
    # Finding a start costs calls too: worth it while that is under half of asking every clip.
    if len(wanted) * sum(len(row).bit_length() for row in rows) * 2 < sum(len(row) for row in rows):
        for item_id in wanted:
            if item_id in left and item_id in starts:
                ask_around(item_id, starts[item_id])
    for row in rows:
        for at in range(len(row)):
            if not left:
                break
            ask(row, at)
    missing = [i for i in wanted if i in left]
    if missing:
        raise Refused(f"These clips aren't on the timeline: {', '.join(missing)}. get_timeline lists its clips.")
    return [found[i] for i in wanted]


def spot_at(row, start):
    """The place in a track's clips, which are in time order, of the last one that starts at or before this frame."""
    low, high = 0, len(row)
    while low < high:
        middle = (low + high) // 2
        if (call(row[middle], "GetStart") or 0) <= start:
            low = middle + 1
        else:
            high = middle
    return low - 1


def require_unlocked(t, items):
    """Resolve changes no clip on a locked track, and only answers False: say which track and how to unlock it. Opens
    the timeline: Resolve reads a track as locked only on the timeline it has open."""
    need_project().SetCurrentTimeline(t)
    locked = []
    for item in items:
        kind, index = call(item, "GetTrackTypeAndIndex") or [None, None]
        if kind and call(t, "GetIsTrackLocked", kind, index) and (kind, index) not in locked:
            locked.append((kind, index))
    if locked:
        unlock = ", ".join(f'{{"type": "{kind}", "index": {index}, "locked": false}}' for kind, index in locked)
        raise Refused(f"Resolve changes no clip on a locked track, so nothing was changed. These are locked; set_tracks unlocks them: [{unlock}].")


def source_range(item):
    start, end = call(item, "GetSourceStartFrame"), call(item, "GetSourceEndFrame")
    if start is None:
        offset, duration = call(item, "GetLeftOffset"), call(item, "GetDuration")
        if offset is not None and duration is not None:
            start, end = offset, offset + duration
    return start, end


def media_folders():
    """(path, folder) for every media pool folder, the root first; paths read like "Master/Interviews"."""
    root = need_project().GetMediaPool().GetRootFolder()
    out = []

    def walk(folder, path, depth):
        out.append((path, folder))
        if depth >= 20:
            return
        for sub in call(folder, "GetSubFolderList") or []:
            walk(sub, f"{path}/{call(sub, 'GetName')}", depth + 1)

    walk(root, call(root, "GetName") or "Master", 0)
    return out


def media_by_id(ids):
    """The media pool items with these ids, by id. One that isn't in the pool is left out."""
    wanted = {str(i) for i in ids or []}
    found = {}
    for _, folder in media_folders():
        for clip in call(folder, "GetClipList") or []:
            clip_id = call(clip, "GetUniqueId")
            if clip_id in wanted:
                found[clip_id] = clip
        if len(found) == len(wanted):
            break
    return found


def find_media(ids):
    """Media pool items by id, in the order asked; refuses when one is missing."""
    wanted = [str(i) for i in ids or []]
    found = media_by_id(wanted)
    missing = [i for i in wanted if i not in found]
    if missing:
        raise Refused(f"These media ids aren't in the media pool: {', '.join(missing)}. list_media shows them.")
    return [found[i] for i in wanted]


def frame_rate(t):
    """The timeline's frames per second. Resolve's scripting README gives a drop-frame rate as "29.97 DF"."""
    return float(str(call(t, "GetSetting", "timelineFrameRate") or 24).split()[0])


def timecode_counting(t):
    """(frames a timecode second counts, frame numbers its timecode skips each minute but every tenth). SMPTE drop-frame
    timecode skips 2 at 29.97 and 4 at 59.94. Resolve says a timeline drops frames with a rate of "29.97 DF" or with
    timelineDropFrameTimecode "1"."""
    base = int(round(frame_rate(t)))
    drop = "DF" in str(call(t, "GetSetting", "timelineFrameRate")) or call(t, "GetSetting", "timelineDropFrameTimecode") in ("1", 1)
    return base, base // 15 if drop and base in (30, 60) else 0


def frame_timecode(t, frame):
    """A timeline frame (as get_timeline counts them) as the timecode Resolve's playhead takes: drop-frame, written with
    ";" before the frames, on a drop-frame timeline."""
    base, dropped = timecode_counting(t)
    f = int(frame)
    if dropped:
        tens, rest = divmod(f, base * 600 - 9 * dropped)
        f += 9 * dropped * tens + dropped * max(0, (rest - dropped) // (base * 60 - dropped))
    last = ";" if dropped else ":"
    return f"{f // (base * 3600):02d}:{f // (base * 60) % 60:02d}:{f // base % 60:02d}{last}{f % base:02d}"


def timecode_frame(t, timecode):
    """A playhead timecode as a timeline frame: frame_timecode the other way."""
    base, dropped = timecode_counting(t)
    h, m, s, f = (int(part) for part in str(timecode).replace(";", ":").split(":"))
    minutes = h * 60 + m
    return (minutes * 60 + s) * base + f - dropped * (minutes - minutes // 10)


def title_track(t, name, spans):
    """The top video track when it is named `name`, unlocked, and free over every (start, end) span, or a new top track
    so named. Open t first: Resolve reads a track as locked only on the timeline it has open."""
    track = int(call(t, "GetTrackCount", "video") or 0)
    taken = [(call(i, "GetStart"), call(i, "GetEnd")) for i in (call(t, "GetItemListInTrack", "video", track) or [] if track else [])]
    free = all(end <= a or start >= b for a, b in spans for start, end in taken)
    if track and call(t, "GetTrackName", "video", track) == name and not call(t, "GetIsTrackLocked", "video", track) and free:
        return track
    if not t.AddTrack("video"):
        raise Refused("Resolve couldn't add a video track.")
    track = int(t.GetTrackCount("video"))
    call(t, "SetTrackName", "video", track, name)
    return track


def insert_title(t, name):
    """The Fusion title `name`, inserted at the timeline's end. Resolve inserts at the playhead, pushing every clip after it
    on every unlocked track later, and nothing comes after the end. place_title puts it where it goes."""
    end = int(call(t, "GetEndFrame"))
    if not call(t, "SetCurrentTimecode", frame_timecode(t, end)):
        raise Refused(f"Resolve couldn't move the playhead to the timeline's end, frame {end}, where a title goes in without moving anything.")
    item = call(t, "InsertFusionTitleIntoTimeline", name)
    if not item:
        # Every Resolve has Text+: when it goes in, the title asked for is what's missing.
        control = name != "Text+" and call(t, "InsertFusionTitleIntoTimeline", "Text+")
        if control:
            call(t, "DeleteClips", [control], False)
            raise Refused(f'Resolve has no Fusion title "{name}". Install it, or pass the name its Effects library lists under Titles.')
        raise Refused("Resolve couldn't insert a title, not even Text+. Is a video track locked?")
    at = call(item, "GetStart")
    if at is not None and at < end:
        raise Refused(f"Resolve put a title in at frame {at}, not at the timeline's end, frame {end}, so clips after it may have moved later. Undo that in Resolve.")
    return item


def place_title(t, item, track, start, frames):
    """A title from insert_title made `frames` long, where Resolve allows, and moved to `start` on video track `track`
    without moving anything else. When Resolve can't move it, it is taken off again."""
    length = lambda: int(call(item, "GetEnd") - call(item, "GetStart"))
    # SetRightOffset takes the frames left available past the end, as GetRightOffset gives them.
    available = call(item, "GetRightOffset")
    if length() != frames and available is not None:
        call(item, "SetRightOffset", available + length() - frames)
    if not call(t, "MoveItems", [item], {"trackIndex": track, "startFrame": start}):
        call(t, "DeleteClips", [item], False)
        raise Refused(f"Resolve couldn't move a title to frame {start} on video track {track}, so it isn't added. That needs Resolve 21.1.2 or later, and room on the track.")
    return length()


def ensure_folder(path):
    """The media pool bin at "Master/A/B" or "A/B" (under the root), made when missing."""
    pool = need_project().GetMediaPool()
    folder = pool.GetRootFolder()
    parts = [part.strip() for part in str(path or "").split("/") if part.strip()]
    if parts and parts[0] == call(folder, "GetName"):
        parts = parts[1:]
    for name in parts:
        sub = next((f for f in call(folder, "GetSubFolderList") or [] if call(f, "GetName") == name), None)
        folder = sub or pool.AddSubFolder(folder, name)
        if not folder:
            raise Refused(f'Resolve couldn\'t make the bin "{name}".')
    return folder
