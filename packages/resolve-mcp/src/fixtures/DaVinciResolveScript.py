# A stand-in for Resolve's scripting module, for testing Linker-Edit's scripts without Resolve. State comes
# from the JSON file in FAKE_RESOLVE; every call that changes something is logged to FAKE_RESOLVE + ".log".
import json
import math
import os

STATE = json.load(open(os.environ["FAKE_RESOLVE"], encoding="utf8"))
if STATE.get("persist"):
    # What a script changed is there for the next one, as in Resolve.
    import atexit

    atexit.register(lambda: json.dump(STATE, open(os.environ["FAKE_RESOLVE"], "w", encoding="utf8")))
# A small grey PNG, for exported stills.
def png(width=4, height=4):
    import struct
    import zlib

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    rows = b"".join(b"\x00" + b"\x80\x80\x80" * width for _ in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


PNG = png()
# CreateSubtitlesFromAudio makes the subtitles in STATE["auto_captions"]. Since 21.1.1 Resolve makes them in the
# background, so they appear from the next script on: this file says which timeline has them. With "stuck_captions" the
# job stays at Initializing and makes none, as Resolve 21.2's did behind its dialog.
MADE = os.environ["FAKE_RESOLVE"] + ".subtitles"


def log(*args):
    with open(os.environ["FAKE_RESOLVE"] + ".log", "a", encoding="utf8") as f:
        f.write(json.dumps(args) + "\n")


class Clip:
    def __init__(self, data):
        self.data = data

    def GetUniqueId(self):
        return self.data["id"]

    def GetName(self):
        return self.data["name"]

    def GetClipProperty(self, key=None):
        props = dict(self.data.get("props", {}), **{"File Path": self.data.get("path", "")})
        return props if key is None else props.get(key)

    def TranscribeAudio(self, speakers=None, nested=False):
        log("TranscribeAudio", self.data["id"], speakers)
        return True

    def GetTranscription(self, nested=False):
        return self.data.get("transcription")

    def SetClipColor(self, color):
        log("SetClipColor", self.data["id"], color)
        return color != "Rainbow"

    def AddFlag(self, color):
        log("AddFlag", self.data["id"], color)
        return True

    def SetMetadata(self, metadata):
        log("SetMetadata", self.data["id"], metadata)
        return True


class Folder:
    def __init__(self, data):
        self.data = data
        self.subs = [Folder(sub) for sub in data.get("folders", [])]
        self.clips = [Clip(clip) for clip in data.get("clips", [])]

    def GetName(self):
        return self.data["name"]

    def GetClipList(self):
        return self.clips

    def GetSubFolderList(self):
        return self.subs


class Item:
    def __init__(self, data, track_type, track, pool, timeline=None):
        self.data, self.track_type, self.track, self.pool, self.timeline = data, track_type, track, pool, timeline

    def GetUniqueId(self):
        if STATE.get("log_ids"):
            log("GetUniqueId", self.data["id"])
        return self.data["id"]

    def GetName(self):
        return self.data.get("name")

    def SetName(self, name):
        log("SetName", self.data["id"], name)
        if self.data["id"] in STATE.get("refuse_rename", []):
            return False
        self.data["name"] = name
        return True

    def GetStart(self):
        return self.data["start"]

    def GetEnd(self):
        return self.data["end"]

    def GetSourceStartFrame(self):
        return self.data.get("source_start")

    def GetSourceEndFrame(self):
        return self.data.get("source_end")

    def GetMediaPoolItem(self):
        return self.pool.clip(self.data.get("media"))

    def GetClipEnabled(self):
        return self.data.get("enabled", True)

    def SetClipEnabled(self, value):
        log("SetClipEnabled", self.data["id"], value)
        return True

    def GetProperty(self, key=None):
        return self.data.get("properties", {"ZoomX": 1.0})

    # Added in 21.1.0, GetEffects in 21.1.2: an older Resolve answers None.
    def GetProperties(self):
        return None if STATE.get("resolve_before_21_1") else self.GetProperty()

    def GetType(self):
        if STATE.get("resolve_before_21_1"):
            return None
        return self.data.get("type", "generator" if self.data.get("title") else self.track_type)

    def GetSpeed(self):
        return None if STATE.get("resolve_before_21_1") else {"Percentage": self.data.get("speed", 100.0), "PitchCorrection": False}

    # As Resolve's Change Clip Speed: the clip keeps its length unless RippleTimeline, which fits the length to the
    # new speed and moves the clips after it on its track.
    def SetSpeed(self, options):
        log("SetSpeed", self.data["id"], options)
        if STATE.get("resolve_before_21_1"):
            return None
        before = self.data.get("speed", 100.0)
        self.data["speed"] = options["Percentage"]
        if options.get("RippleTimeline"):
            end = self.data["end"]
            self.data["end"] = self.data["start"] + round((end - self.data["start"]) * before / options["Percentage"])
            for other in self.timeline.tracks(self.track_type)[self.track - 1]:
                if other["start"] >= end:
                    other["start"] += self.data["end"] - end
                    other["end"] += self.data["end"] - end
        return True

    def GetEffects(self, category):
        if STATE.get("resolve_before_21_1"):
            return None
        return [Effect(e) for e in self.data.get("effects", []) if e["category"] == category]

    def GetLinkedItems(self):
        ids = self.data.get("linked", [])
        return [i for kind in ("video", "audio") for n in range(1, self.timeline.GetTrackCount(kind) + 1) for i in self.timeline.GetItemListInTrack(kind, n) if i.GetUniqueId() in ids]

    def GetClipColor(self):
        return self.data.get("color", "")

    def SetProperty(self, key, value):
        log("SetProperty", self.data["id"], key, value)
        return key != "Nonsense"

    def GetFades(self):
        return self.data.get("fades", {"FadeIn": 5, "FadeOut": 0})

    def SetFades(self, fades):
        log("SetFades", self.data["id"], fades)
        return True

    def GetTrackTypeAndIndex(self):
        return [self.track_type, self.track]

    # An audio clip's sound as one source track (STATE item "audio_mapping"); Resolve sets exactly one track.
    def GetSourceAudioChannelMapping(self):
        if self.track_type != "audio":
            return ""
        stereo = {"embedded_audio_channels": 2, "linked_audio": {}, "track_mapping": {"1": {"channel_idx": [1, 2], "mute": False, "type": "Stereo"}}}
        return json.dumps(self.data.get("audio_mapping", stereo))

    def SetSourceAudioChannelMapping(self, mapping):
        log("SetSourceAudioChannelMapping", self.data["id"], json.loads(mapping))
        return self.track_type == "audio" and len(json.loads(mapping).get("track_mapping", {})) == 1

    # A title can grow by its "right_offset" frames (STATE "title_extends", 10000 by default).
    def GetRightOffset(self, subframe=False):
        return self.data.get("right_offset", 0)

    def SetRightOffset(self, offset, subframe=False, linked=True):
        log("SetRightOffset", self.data["id"], offset)
        if offset < 0:
            return False
        # Resolve 21.1.2 moves an end in by a frame less than asked where the media's frames fall between the timeline's.
        if self.data.get("between_frames") and offset > self.data.get("right_offset", 0):
            offset -= 1
        self.data["end"] += self.data.get("right_offset", 0) - offset
        self.data["right_offset"] = offset
        return True

    def GetFusionCompCount(self):
        return 1 if self.data.get("title") or self.data.get("fusion") else 0

    def GetFusionCompByIndex(self, index):
        return Comp(self.data) if self.GetFusionCompCount() else None

    def AddFusionComp(self):
        log("AddFusionComp", self.data["id"])
        if STATE.get("no_fusion_comp"):
            return None
        self.data["fusion"] = True
        return Comp(self.data)

    def GetNodeGraph(self, layer=None):
        return Graph(self.data["id"])

    def SetCDL(self, cdl):
        log("SetCDL", self.data["id"], cdl)
        return True

    def CopyGrades(self, items):
        log("CopyGrades", self.data["id"], [i.GetUniqueId() for i in items])
        return True

    # True, False when Resolve couldn't, or None as when this Resolve has no Smart Reframe.
    def SmartReframe(self):
        log("SmartReframe", self.data["id"])
        return self.data.get("smart_reframe", True)


class Effect:
    def __init__(self, data):
        self.data = data

    def GetInfo(self):
        return {"category": self.data["category"], "id": self.data["name"].replace(" ", ""), "name": self.data["name"]}


class Graph:
    def __init__(self, item_id):
        self.item_id = item_id

    def SetLUT(self, node, path):
        log("SetLUT", self.item_id, node, path)
        return path.endswith(".cube")


class TextTool:
    def __init__(self, item_id):
        self.item_id = item_id

    def SetInput(self, name, value):
        log("SetInput", self.item_id, name, value)
        return True


class FusionInput:
    def __init__(self, tool, name):
        self.tool, self.name = tool, name

    def GetAttrs(self):
        return {"INPS_ID": self.name}

    def GetConnectedOutput(self):
        source = self.tool.comp.links.get(f"{self.tool.name}.{self.name}")
        return FusionOutput(self.tool.comp.FindTool(source)) if source and self.tool.comp.FindTool(source) else None

    def SetExpression(self, expression):
        log("SetExpression", self.tool.comp.data["id"], self.tool.name, self.name, expression)
        self.tool.comp.expressions[f"{self.tool.name}.{self.name}"] = expression
        return True


class FusionOutput:
    def __init__(self, tool, name="Output"):
        self.tool, self.name = tool, name

    def GetTool(self):
        return self.tool

    def GetAttrs(self):
        return {"OUTS_ID": self.name}


class FusionTool:
    """A tool in a clip's comp. It has Input and the inputs it was given, less those Fusion's tool of its RegID lacks
    (STATE "lacking")."""

    def __init__(self, comp, name, kind):
        self.comp, self.name, self.kind = comp, name, kind

    def given(self, input_id):
        """Whether the tool has the input, which it now lists."""
        if input_id in STATE.get("lacking", {}).get(self.kind, []):
            return False
        listed = self.comp.inputs.setdefault(self.name, ["Input"])
        if input_id not in listed:
            listed.append(input_id)
        return True

    def GetAttrs(self):
        return {"TOOLS_Name": self.name, "TOOLS_RegID": self.kind}

    def SetAttrs(self, attrs):
        name = attrs.get("TOOLS_Name")
        if name and not self.comp.FindTool(name):
            self.comp.rename(self.name, name)
            self.name = name
        return True

    def SetData(self, key, value):
        self.comp.tags.setdefault(self.name, {})[key] = value

    def GetData(self, key):
        return self.comp.tags.get(self.name, {}).get(key)

    def Delete(self):
        log("Delete", self.comp.data["id"], self.name)
        self.comp.tools[:] = [tool for tool in self.comp.tools if tool[0] != self.name]
        for key in [key for key in self.comp.links if key.split(".")[0] == self.name]:
            del self.comp.links[key]

    def SetInput(self, input_id, value, time=None):
        log("SetInput", self.comp.data["id"], self.name, input_id, value, *([] if time is None else [time]))
        if self.given(input_id):
            if time is None:
                self.comp.values[f"{self.name}.{input_id}"] = value
            else:
                self.comp.keys.setdefault(f"{self.name}.{input_id}", {})[str(time)] = value
        return True

    def ConnectInput(self, name, target):
        source = target.GetTool() if isinstance(target, FusionOutput) else target
        log("ConnectInput", self.comp.data["id"], self.name, name, source.name)
        if not self.given(name):
            return False
        self.comp.links[f"{self.name}.{name}"] = source.name
        return True

    def AddModifier(self, input_id, kind):
        """A modifier of that RegID, made to feed the input."""
        log("AddModifier", self.comp.data["id"], self.name, input_id, kind)
        if kind in STATE.get("unknown_types", []) or not self.given(input_id):
            return False
        self.comp.links[f"{self.name}.{input_id}"] = self.comp.add(kind).name
        return True

    # A spline's keyframes, as {frame: {1: value, "LH": point, "RH": point}}.
    def SetKeyFrames(self, frames, replace=False):
        log("SetKeyFrames", self.comp.data["id"], self.name, frames)
        self.comp.splines[self.name] = {str(frame): key for frame, key in frames.items()}
        return True

    def FindMainInput(self, index):
        return FusionInput(self, "Input")

    def GetInputList(self):
        names = self.comp.inputs.get(self.name, ["Input"])
        return {i + 1: FusionInput(self, name) for i, name in enumerate(names)}

    def GetOutputList(self):
        return {1: FusionOutput(self)}


class Comp:
    """A clip's comp: MediaIn1 into MediaOut1, or for a Text+ title a TextPlus named Template into MediaOut1. AddTool and
    AddModifier make a tool of any RegID but STATE "unknown_types", named after it until SetAttrs names it. What its tools
    are given is kept: values, keyframes (by tool.input, and splines by name), expressions, links and SetData's tags."""

    def __init__(self, data):
        self.data = data
        first = ["Template", "TextPlus"] if data.get("title") else ["MediaIn1", "MediaIn"]
        self.tools = data.setdefault("comp", [first, ["MediaOut1", "MediaOut"]])
        self.links = data.setdefault("links", {"MediaOut1.Input": first[0]})
        self.inputs = data.setdefault("inputs", {})
        self.tags = data.setdefault("tags", {})
        self.values = data.setdefault("values", {})
        self.keys = data.setdefault("keys", {})
        self.splines = data.setdefault("splines", {})
        self.expressions = data.setdefault("expressions", {})

    def add(self, kind):
        n = 1
        while self.FindTool(f"{kind}{n}"):
            n += 1
        self.tools.append([f"{kind}{n}", kind])
        return FusionTool(self, f"{kind}{n}", kind)

    def rename(self, old, new):
        for tool in self.tools:
            if tool[0] == old:
                tool[0] = new
        for table in (self.inputs, self.tags, self.splines):
            if old in table:
                table[new] = table.pop(old)
        for table in (self.links, self.values, self.keys, self.expressions):
            for key in [key for key in table if key.split(".")[0] == old]:
                table[new + key[len(old):]] = table.pop(key)
        for key, source in self.links.items():
            if source == old:
                self.links[key] = new

    def AddTool(self, kind, x=None, y=None):
        log("AddTool", self.data["id"], kind)
        return None if kind in STATE.get("unknown_types", []) else self.add(kind)

    def GetToolList(self, selected, kind=None):
        if kind == "TextPlus":
            return {1: TextTool(self.data["id"])}
        tools = [FusionTool(self, name, regid) for name, regid in self.tools if kind is None or regid == kind]
        return {i + 1: tool for i, tool in enumerate(tools)}

    def FindTool(self, name):
        return next((FusionTool(self, n, regid) for n, regid in self.tools if n == name), None)

    def Lock(self):
        return True

    def Unlock(self):
        return True

    def Execute(self, script):
        """Lua; only the one form Linker-Edit runs takes: comp:FindTool("Name"):SetInput("Id", value)."""
        import re

        log("Execute", self.data["id"], script)
        found = re.match(r'comp:FindTool\("(\w+)"\):SetInput\("([\w.]+)", (.*)\)$', script)
        tool = found and self.FindTool(found.group(1))
        if tool and tool.given(found.group(2)):
            self.values[f"{tool.name}.{found.group(2)}"] = found.group(3)


class Timeline:
    def __init__(self, data, project):
        self.data, self.project = data, project
        if os.path.exists(MADE) and open(MADE).read() == data["id"] and not data.get("subtitle") and not STATE.get("stuck_captions"):
            self.tracks("subtitle").append([dict(item) for item in STATE["auto_captions"]])

    def GetUniqueId(self):
        return self.data["id"]

    def GetName(self):
        return self.data["name"]

    def GetSetting(self, key):
        defaults = {"timelineFrameRate": 25, "timelineResolutionWidth": "1920", "timelineResolutionHeight": "1080"}
        return dict(defaults, **self.data.get("settings", {})).get(key)

    def SetSetting(self, key, value):
        log("SetSetting", self.data["name"], key, value)
        if key == "timelineFrameRate":
            # Resolve 21.2 refuses "59.94" and takes "59" for it; it reads the rate back as a number.
            rates = {"23.976": 23.976, "24": 24, "25": 25, "29.97": 29.97, "30": 30, "50": 50, "59": 59.94, "60": 60}
            if value not in rates:
                return False
            value = rates[value]
        self.data.setdefault("settings", {})[key] = value
        return True

    def fps(self):
        """A drop-frame rate reads "29.97 DF", as Resolve's scripting README says."""
        return float(str(self.GetSetting("timelineFrameRate")).split()[0])

    def frame_of(self, timecode):
        """The frame a timecode names, whatever its separators. On a drop-frame timeline (a rate of "29.97 DF", or
        timelineDropFrameTimecode "1") it is SMPTE drop-frame timecode: each minute but every tenth skips its first 2
        frame numbers at 29.97, 4 at 59.94."""
        base = round(self.fps())
        dropped = base // 15 if "DF" in str(self.GetSetting("timelineFrameRate")) or self.GetSetting("timelineDropFrameTimecode") == "1" else 0
        h, m, s, f = (int(part) for part in timecode.replace(";", ":").split(":"))
        minutes = h * 60 + m
        return (minutes * 60 + s) * base + f - dropped * (minutes - minutes // 10)

    def GetStartFrame(self):
        return self.frame_of(self.GetStartTimecode())

    def GetEndFrame(self):
        return max([i["end"] for kind in ("video", "audio") for t in self.data.get(kind, []) for i in t], default=self.GetStartFrame())

    def GetStartTimecode(self):
        return self.data.get("start_timecode", "01:00:00:00")

    def tracks(self, kind):
        return self.data.setdefault(kind, [])

    def GetTrackCount(self, kind):
        return len(self.tracks(kind))

    def GetTrackName(self, kind, index):
        return self.data.get("track_names", {}).get(f"{kind} {index}", f"{kind.title()} {index}")

    def is_open(self):
        """Resolve reads and changes whether a track is on or locked only on the timeline it has open: on another every
        track reads as off and unlocked, and changing one fails (21.1.2)."""
        return self.project.current is not None and self.project.current.GetUniqueId() == self.GetUniqueId()

    def GetIsTrackEnabled(self, kind, index):
        return self.is_open() and f"{kind} {index}" not in self.data.get("tracks_off", [])

    def GetIsTrackLocked(self, kind, index):
        return self.is_open() and f"{kind} {index}" in self.data.get("tracks_locked", [])

    # An audio track's channel format; blank for other tracks.
    def GetTrackSubType(self, kind, index):
        return self.data.get("track_formats", {}).get(f"{kind} {index}", "stereo" if kind == "audio" else "")

    def GetItemListInTrack(self, kind, index):
        return [Item(i, kind, index, self.project.pool, self) for i in self.tracks(kind)[index - 1]]

    def AddTrack(self, kind, sub=None):
        log("AddTrack", self.data["name"], kind)
        self.tracks(kind).append([])
        return True

    def DeleteTrack(self, kind, index):
        """Takes the track and its clips off; the tracks above it move down, with their names."""
        log("DeleteTrack", self.data["name"], kind, index)
        tracks = self.tracks(kind)
        if not 1 <= index <= len(tracks):
            return False
        del tracks[index - 1]
        names = self.data.get("track_names", {})
        for n in range(index, len(tracks) + 1):
            names.pop(f"{kind} {n}", None)
            if f"{kind} {n + 1}" in names:
                names[f"{kind} {n}"] = names.pop(f"{kind} {n + 1}")
        return True

    def DeleteClips(self, items, ripple=False):
        log("DeleteClips", self.data["name"], [i.GetUniqueId() for i in items], ripple)
        gone = [i.GetUniqueId() for i in items]
        for kind in ("video", "audio", "subtitle"):
            for track in self.tracks(kind):
                track[:] = [i for i in track if i["id"] not in gone]
        return True

    def MoveItems(self, items, position, linked=True, subframe=False):
        """Moves the leftmost item (lowest track on ties) to position, the others with it, without moving anything else.
        Fails when one would overlap a clip, or its track doesn't exist or is locked."""
        if STATE.get("resolve_before_21_1_2"):
            raise AttributeError("MoveItems")
        log("MoveItems", self.data["name"], [i.GetUniqueId() for i in items], position)
        if STATE.get("no_move_items"):
            return False
        first = min(items, key=lambda i: (i.data["start"], i.track))
        shift = position.get("startFrame", first.data["start"]) - first.data["start"]
        rise = position.get("trackIndex", first.track) - first.track
        moving = [i.data for i in items]
        for i in items:
            index, start, end = i.track + rise, i.data["start"] + shift, i.data["end"] + shift
            tracks = self.tracks(i.track_type)
            if not 1 <= index <= len(tracks) or f"{i.track_type} {index}" in self.data.get("tracks_locked", []):
                return False
            if any(other["start"] < end and start < other["end"] for other in tracks[index - 1] if other not in moving):
                return False
        for i in items:
            self.tracks(i.track_type)[i.track - 1].remove(i.data)
            i.track += rise
            self.tracks(i.track_type)[i.track - 1].append(i.data)
            i.data["start"] += shift
            i.data["end"] += shift
        return True

    def GetMarkers(self):
        return {str(m["frame"]): {k: v for k, v in m.items() if k != "frame"} for m in self.data.get("markers", [])}

    def AddMarker(self, frame, color, name, note, duration, custom=""):
        log("AddMarker", self.data["name"], frame, color, name, note, duration)
        return frame not in [m["frame"] for m in self.data.get("markers", [])]

    def GetCurrentTimecode(self):
        return self.data.get("playhead", self.GetStartTimecode())

    def SetCurrentTimecode(self, timecode):
        log("SetCurrentTimecode", self.data["name"], timecode)
        # The playhead stays on the timeline: on an empty one, at its start.
        if self.frame_of(timecode) > self.GetEndFrame():
            return False
        self.data["playhead"] = timecode
        return True

    def ExportFrame(self, offset, options):
        if STATE.get("resolve_before_21_1_2"):
            raise AttributeError("ExportFrame")
        log("ExportFrame", self.data["name"], offset, {k: v for k, v in options.items() if k != "filePath"})
        if offset < 0 or self.GetStartFrame() + offset >= self.GetEndFrame():
            return {"success": False, "error": "Frame offset is outside the timeline."}
        open(options["filePath"], "wb").write(PNG)
        return {"success": True, "error": "", "width": 4, "height": 4}

    def Export(self, path, kind, subtype):
        log("Export", self.data["name"], os.path.basename(path), kind, subtype)
        open(path, "w").write("exported")
        return True

    def SetName(self, name):
        log("SetName", self.data["name"], name)
        if self.data["id"] in STATE.get("refuse_rename", []):
            return False
        # Resolve only takes a name no other timeline has.
        if any(t is not self and t.data["name"] == name for t in self.project.timelines):
            return False
        self.data["name"] = name
        return True

    def SetTrackName(self, kind, index, name):
        log("SetTrackName", kind, index, name)
        self.data.setdefault("track_names", {})[f"{kind} {index}"] = name
        return True

    def SetTrackEnable(self, kind, index, value):
        log("SetTrackEnable", kind, index, value)
        return self.is_open()

    def SetTrackLock(self, kind, index, value):
        log("SetTrackLock", kind, index, value)
        return self.is_open() and kind != "subtitle"

    def DeleteMarkerAtFrame(self, frame):
        markers = self.data.get("markers", [])
        found = [m for m in markers if m["frame"] == frame]
        self.data["markers"] = [m for m in markers if m["frame"] != frame]
        return bool(found)

    def DeleteMarkersByColor(self, color):
        self.data["markers"] = [m for m in self.data.get("markers", []) if color != "All" and m["color"] != color]
        return True

    def InsertFusionTitleIntoTimeline(self, name):
        """A title Resolve knows (STATE "titles"), 5 seconds long at the playhead on the top video track, unless that is
        locked. As any insert edit, it pushes every clip at or after the playhead on the unlocked tracks later, splitting
        one it falls in."""
        log("InsertFusionTitleIntoTimeline", self.data["name"], name, self.GetCurrentTimecode())
        tracks = self.tracks("video")
        locked = self.data.get("tracks_locked", [])
        if name not in STATE.get("titles", ["Text+"]) or f"video {len(tracks)}" in locked:
            return None
        start, length = self.frame_of(self.GetCurrentTimecode()), 125
        for kind in ("video", "audio"):
            for n, track in enumerate(self.tracks(kind), 1):
                for item in [] if f"{kind} {n}" in locked else list(track):
                    if item["start"] >= start:
                        item.update(start=item["start"] + length, end=item["end"] + length)
                    elif item["end"] > start:
                        track.append(dict(item, id=item["id"] + "-split", start=start + length, end=item["end"] + length))
                        item["end"] = start
        STATE["inserted"] = STATE.get("inserted", 0) + 1
        data = {"id": f"title-{STATE['inserted']}", "name": name, "start": start, "end": start + length, "title": True, "right_offset": STATE.get("title_extends", 10000)}
        tracks[-1].append(data)
        return Item(data, "video", len(tracks), self.project.pool, self)

    def CreateSubtitlesFromAudio(self, settings=None):
        log("CreateSubtitlesFromAudio", self.data["name"], settings or {})
        if "auto_captions" not in STATE:
            return False
        open(MADE, "w").write(self.data["id"])
        STATE["captioning"] = True
        return True

    def DetectSceneCuts(self):
        log("DetectSceneCuts", self.data["name"])
        self.data.setdefault("video", [[]])[0].append({"id": "cut", "start": 0, "end": 1})
        return True

    def DuplicateTimeline(self, name):
        log("DuplicateTimeline", self.data["name"], name)
        copy = json.loads(json.dumps(self.data))
        # The copy's clips get ids of their own, as in Resolve.
        for track in copy.get("video", []) + copy.get("audio", []):
            for item in track:
                item["id"] = f"{item['id']}-copy"
        return self.project.add_timeline(dict(copy, id=f"dup-{len(self.project.timelines)}", name=name))


class MediaPool:
    def __init__(self, project):
        self.project = project
        self.root = Folder(STATE["media"])
        self.current = self.root

    def clip(self, clip_id):
        def walk(folder):
            for c in folder.clips:
                if c.GetUniqueId() == clip_id:
                    return c
            for sub in folder.subs:
                found = walk(sub)
                if found:
                    return found
            return None

        return walk(self.root)

    def GetRootFolder(self):
        return self.root

    def GetCurrentFolder(self):
        return self.current

    def SetCurrentFolder(self, folder):
        log("SetCurrentFolder", folder.GetName())
        self.current = folder
        return True

    def AddSubFolder(self, parent, name):
        log("AddSubFolder", parent.GetName(), name)
        sub = Folder({"name": name})
        parent.subs.append(sub)
        return sub

    def MoveClips(self, clips, folder):
        log("MoveClips", [c.GetUniqueId() for c in clips], folder.GetName())
        return True

    def RelinkClips(self, clips, folder):
        # Resolve looks for each clip's file in folder and its subfolders; the stand-in finds it right in folder.
        log("RelinkClips", [c.GetUniqueId() for c in clips], folder)
        for c in clips:
            c.data["path"] = folder + "/" + c.data["path"].replace("\\", "/").split("/")[-1]
        return True

    def ImportTimelineFromFile(self, path, options=None):
        options = dict(options or {})
        options["sourceClipsFolders"] = [f.GetName() for f in options.get("sourceClipsFolders", [])]
        log("ImportTimelineFromFile", os.path.basename(path), options)
        if not path.endswith(".otio"):
            return None
        return self.project.add_timeline({"id": "imported", "name": "Timeline 1", "video": [[{"id": "x", "start": 90000, "end": 90010}]], "audio": []})

    def CreateEmptyTimeline(self, name, timecode=None):
        log("CreateEmptyTimeline", name)
        return self.project.add_timeline({"id": f"new-{len(self.project.timelines)}", "name": name, "video": [[]], "audio": [[]]})

    def AppendToTimeline(self, infos):
        timeline = self.project.current
        log("AppendToTimeline", timeline.GetName(), [dict(info, mediaPoolItem=info["mediaPoolItem"].GetUniqueId()) for info in infos])
        out = []
        for info in infos:
            clip = info["mediaPoolItem"]
            # A subtitle file's subtitles go on subtitle track 1 after the timeline's end, whatever recordFrame and
            # trackIndex say, and only the first comes back, as in Resolve 21.1.2 and 21.2.
            if "cues" in clip.data:
                tracks = timeline.tracks("subtitle")
                if not tracks:
                    tracks.append([])
                end = timeline.GetEndFrame()
                for k, cue in enumerate(clip.data["cues"]):
                    data = {"id": f"{clip.GetUniqueId()}-{k + 1}", "name": cue["text"], "start": end + cue["start"], "end": end + cue["end"]}
                    tracks[0].append(data)
                    if k == 0:
                        out.append(Item(data, "subtitle", 1, self, timeline))
                continue
            kind = {1: "video", 2: "audio"}.get(info.get("mediaType"), "video")
            track = info.get("trackIndex", 1)
            # Without recordFrame, after the timeline's last clip. As in Resolve 21.1.2, the source range is rounded to
            # whole frames, and source frame n falls at floor(n * rate) timeline frames into the media. A still image
            # gets Resolve's standard still length, whatever frames it is given, and can be any length.
            last = [i["end"] for k in ("video", "audio") for lane in timeline.tracks(k) for i in lane]
            start = info.get("recordFrame", max(last, default=timeline.GetStartFrame()))
            still = clip.GetClipProperty("Type") == "Still"
            fps = timeline.fps()
            rate = fps / float(clip.GetClipProperty("FPS") or fps)
            first, end = (math.floor(info.get(key, default) + 0.5) for key, default in (("startFrame", 0), ("endFrame", 10)))
            length = STATE.get("still_frames", 125) if still else math.floor(end * rate) - math.floor(first * rate)
            n = STATE["appended"] = STATE.get("appended", -1) + 1
            data = {"id": f"added-{n}", "name": clip.GetName(), "start": start, "end": start + length, "media": clip.GetUniqueId()}
            frames = clip.GetClipProperty("Frames")
            if still:
                data["right_offset"] = 10000
            elif frames:
                data.update(right_offset=math.floor((float(frames) - first) * rate) - length, between_frames=rate != int(rate))
            lanes = timeline.tracks(kind)
            while len(lanes) < track:
                lanes.append([])
            lanes[track - 1].append(data)
            out.append(Item(data, kind, track, self, timeline))
        return out


class MediaStorage:
    def AddItemListToMediaPool(self, paths):
        log("AddItemListToMediaPool", PROJECT.pool.current.GetName(), paths)
        return [Clip({"id": f"imported-{n}", "name": os.path.basename(p), "path": p}) for n, p in enumerate(paths)]


class Project:
    def __init__(self, data):
        self.data = data
        self.timelines = []
        self.pool = MediaPool(self)
        for timeline in data["timelines"]:
            self.add_timeline(timeline)
        self.current = next((t for t in self.timelines if t.GetName() == data.get("current")), None)

    def add_timeline(self, data):
        if not any(data is known for known in self.data["timelines"]):
            self.data["timelines"].append(data)
        timeline = Timeline(data, self)
        self.timelines.append(timeline)
        return timeline

    def GetName(self):
        return self.data["name"]

    def GetUniqueId(self):
        return self.data["id"]

    def GetTimelineCount(self):
        return len(self.timelines)

    def GetTimelineByIndex(self, index):
        return self.timelines[index - 1]

    def GetCurrentTimeline(self):
        return self.current

    def SetCurrentTimeline(self, timeline):
        log("SetCurrentTimeline", timeline.GetName())
        self.current = timeline
        return True

    def GetMediaPool(self):
        return self.pool

    def GetSetting(self, key):
        defaults = {"timelineFrameRate": 25, "timelineResolutionWidth": "1920", "timelineResolutionHeight": "1080"}
        return dict(defaults, **self.data.get("settings", {})).get(key)

    def GetTranscribeAudioStatus(self):
        return {"JobStatus": "Inactive"}

    def GetCreateSubtitlesFromAudioStatus(self):
        if STATE.get("stuck_captions") and os.path.exists(MADE):
            return {"JobStatus": "Initializing"}
        return {"JobStatus": "Analyzing", "CompletionPercentage": 0} if STATE.get("captioning") else {"JobStatus": "Inactive"}

    def GetDetectSceneCutsStatus(self):
        return {"JobStatus": "Complete", "CompletionPercentage": 100}

    def GetSmartReframeStatus(self):
        return {"JobStatus": "Complete", "CompletionPercentage": 100}

    def ExportCurrentFrameAsStill(self, path):
        log("ExportCurrentFrameAsStill", self.current.GetCurrentTimecode(), os.path.basename(path))
        open(path, "wb").write(PNG)
        return True

    # Rendering: a job finishes the moment it starts, writing a file named as the settings say.
    def GetCurrentRenderFormatAndCodec(self):
        return {"format": "mov", "codec": "ProRes422HQ"}

    def GetRenderPresetList(self):
        return ["H.264 Master", "YouTube - 1080p"]

    def GetRenderFormats(self):
        return {"MP4": "mp4", "QuickTime": "mov", "Wave": "wav"}

    def GetRenderCodecs(self, fmt):
        return {
            "mp4": {"H.264": "H264", "H.265": "H265"},
            "mov": {"Apple ProRes 422 HQ": "ProRes422HQ"},
            "wav": {"Linear PCM": "LinearPCM"},
        }.get(fmt, {})

    def DeleteRenderPreset(self, name):
        return True

    def SaveAsNewRenderPreset(self, name):
        return True

    def LoadRenderPreset(self, name):
        log("LoadRenderPreset", name)
        return name in self.GetRenderPresetList() or name == "Linker-Edit restore"

    def SetCurrentRenderFormatAndCodec(self, fmt, codec):
        log("SetCurrentRenderFormatAndCodec", fmt, codec)
        STATE["render_ext"] = fmt
        return True

    def SetCurrentRenderMode(self, mode):
        return True

    def SetRenderSettings(self, settings):
        log("SetRenderSettings", settings)
        STATE["render_settings"] = settings
        return True

    def AddRenderJob(self):
        return "job-1"

    def GetRenderJobList(self):
        settings = STATE.get("render_settings", {})
        name = settings.get("CustomName")
        return [{"JobId": "job-1", "TargetDir": settings.get("TargetDir"), "OutputFilename": name + "." + STATE.get("render_ext", "mov")}]

    def StartRendering(self, jobs, interactive=False):
        job = self.GetRenderJobList()[0]
        target = os.path.join(job["TargetDir"], job["OutputFilename"])
        # STATE "render_source" is a real media file to render as, for what works on the rendered file.
        if STATE.get("render_source"):
            import shutil

            shutil.copyfile(STATE["render_source"], target)
        else:
            open(target, "w").write("rendered")
        log("StartRendering", job["OutputFilename"])
        return True

    def IsRenderingInProgress(self):
        return False

    def GetRenderJobStatus(self, job):
        # Each script runs in a new process, so a finished job reads as done whatever came before.
        return {"JobStatus": "Complete", "CompletionPercentage": 100}

    def StopRendering(self):
        log("StopRendering")
        return True

    def DeleteRenderJob(self, job):
        log("DeleteRenderJob", job)
        return True


PROJECT = Project(STATE["project"])
# The Project Manager's folders: STATE "library" is {"projects": [...], "folders": {name: library}}, by default
# the open project alone in the root. A script starts in the root, as Resolve does after starting.
PM_FOLDER = []


class ProjectManager:
    def folder(self):
        node = STATE.get("library") or {"projects": [PROJECT.GetName()]}
        for name in PM_FOLDER:
            node = node["folders"][name]
        return node

    def GotoRootFolder(self):
        PM_FOLDER.clear()
        return True

    def GotoParentFolder(self):
        if PM_FOLDER:
            PM_FOLDER.pop()
        return True

    def OpenFolder(self, name):
        if name not in self.folder().get("folders", {}):
            return False
        PM_FOLDER.append(name)
        return True

    def GetProjectListInCurrentFolder(self):
        return list(self.folder().get("projects", []))

    def GetFolderListInCurrentFolder(self):
        return list(self.folder().get("folders", {}))

    def GetCurrentProject(self):
        return PROJECT

    def GetCurrentDatabase(self):
        return {"DbType": "Disk", "DbName": "Local Database"}

    def GetDatabaseList(self):
        return [self.GetCurrentDatabase()]

    def SaveProject(self):
        log("SaveProject")
        return True

    def ExportProject(self, name, path, with_stills_and_luts=True):
        log("ExportProject", name, os.path.basename(path), with_stills_and_luts)
        # Resolve only finds the project in the folder its Project Manager shows.
        if STATE.get("export_fails") or name not in self.GetProjectListInCurrentFolder():
            return False
        open(path, "w").write("drp")
        return True


class Resolve:
    def GetProjectManager(self):
        return ProjectManager()

    def GetProductName(self):
        return "DaVinci Resolve Studio"

    def GetVersionString(self):
        return "21.1.2"

    def GetCurrentPage(self):
        return STATE.get("page", "edit")

    def GetMediaStorage(self):
        return MediaStorage()

    def OpenPage(self, page):
        log("OpenPage", page)
        return True

    def __getattr__(self, name):
        # The auto caption settings' keys and values, as their own names.
        if name.startswith(("SUBTITLE_", "AUTO_CAPTION_")):
            return name
        raise AttributeError(name)

    EXPORT_OTIO = "otio"
    EXPORT_EDL = "edl"
    EXPORT_FCPXML_1_10 = "fcpxml"
    EXPORT_FCP_7_XML = "fcp7xml"
    EXPORT_AAF = "aaf"
    EXPORT_TEXT_CSV = "csv"
    EXPORT_DRT = "drt"
    EXPORT_NONE = "none"
    EXPORT_AAF_NEW = "aaf-new"


def scriptapp(name):
    return Resolve()
