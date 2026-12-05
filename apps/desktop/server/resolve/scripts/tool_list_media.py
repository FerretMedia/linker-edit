# list_media: media pool folders and clips. Read-only. ARGS: bin (folder path), search (text, or a list of its spellings:
# an accented letter may be one character or a letter and an accent, as macOS spells file names), limit
import re

KEEP = ["Type", "File Path", "FPS", "Frames", "Duration", "Resolution", "Start TC", "Audio Ch"]
asked = ARGS.get("search") or []
searches = [str(text).lower() for text in (asked if isinstance(asked, list) else [asked]) if text]
wanted_bin = str(ARGS.get("bin") or "").strip("/")
limit = int(ARGS.get("limit") or 200)
folders = media_folders()
clips = []
more = 0
for path, folder in folders:
    if wanted_bin and not (path == wanted_bin or path.startswith(wanted_bin + "/") or path.endswith("/" + wanted_bin)):
        continue
    for clip in call(folder, "GetClipList") or []:
        name = call(clip, "GetName") or ""
        props = call(clip, "GetClipProperty") or {}
        where = (name + "|" + str(props.get("File Path", ""))).lower()
        if searches and not any(text in where for text in searches):
            continue
        if len(clips) >= limit:
            more += 1
            continue
        info = {"id": call(clip, "GetUniqueId"), "name": name, "bin": path}
        for key in KEEP:
            value = props.get(key)
            if value not in (None, ""):
                info[re.sub(r"\W+", "_", key.lower())] = value
        clips.append(info)
result = {"bins": [path for path, _ in folders], "clips": clips}
if more:
    result["more"] = f"{more} more clips match. Narrow it down with bin or search, or raise limit."
