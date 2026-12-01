# backup_project: saves the open project and exports it as a .drp file. ARGS: dir (absolute), stamp
p = need_project()
name = call(p, "GetName") or "Project"
safe = "".join("-" if c in '\\/:*?"<>|' else c for c in name).strip() or "Project"
file = f"{str(ARGS['dir']).rstrip('/')}/{safe} {ARGS['stamp']}.drp"
# Exported from the database, so unsaved changes are saved first.
call(pm, "SaveProject")
# Resolve only exports a project from the folder its Project Manager shows, which is often another one.
folder = find_folder(name, [])
if folder is None:
    raise Refused(f"Resolve has no project \"{name}\" in the database it has open.")
open_folder(folder)
exported = pm.ExportProject(name, file, False)
pm.GotoRootFolder()
if not exported:
    raise Refused(f'Resolve couldn\'t export "{name}" to {file}.')
result = {"project": name, "file": file}
