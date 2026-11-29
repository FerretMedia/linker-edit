# relink_clips: points media pool clips at their files in a folder, which Resolve searches with its subfolders, and
# saves the project. For a project another computer handed over, whose media is in this computer's copy of its
# folder. ARGS: ids, folder
clips = find_media(ARGS["ids"])
relinked = need_project().GetMediaPool().RelinkClips(clips, ARGS["folder"])
call(resolve.GetProjectManager(), "SaveProject")
result = {"relinked": bool(relinked), "paths": {call(c, "GetUniqueId"): call(c, "GetClipProperty", "File Path") or "" for c in clips}}
