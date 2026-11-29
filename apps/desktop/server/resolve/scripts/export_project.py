# export_project: exports a project from the database Resolve has open to a .drp with its stills and LUTs, for
# another device to import. Works on a project that isn't open too, so handing it off never switches projects.
# ARGS: name, projectId, database, folder, file
name = ARGS["name"]
db = ARGS.get("database")
if db and database(pm.GetCurrentDatabase()) != db:
    raise Refused(f"Resolve has another database open than \"{name}\"'s. Open \"{db['name']}\" in Resolve's Project Manager to hand the project over.")
current = pm.GetCurrentProject()
if current and (current.GetUniqueId() == ARGS["projectId"] if ARGS.get("projectId") else current.GetName() == name):
    # Exported from the database, so what isn't saved yet is saved first.
    pm.SaveProject()
folder = find_folder(name, ARGS.get("folder") or [])
if folder is None:
    raise Refused(f"Resolve has no project \"{name}\" in the database it has open.")
open_folder(folder)
exported = pm.ExportProject(name, ARGS["file"], True)
pm.GotoRootFolder()
if not exported:
    raise Refused(f"Resolve couldn't export \"{name}\" to {ARGS['file']}.")
result = {"file": ARGS["file"], "folder": folder}
