// Full access without mistakes: the project is backed up before agents change it.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ResolveConnection } from "./connection.ts";

/** Where a project's backups go, in its working folder. Kept out of the edit history. */
const BACKUPS_DIR = "backups";
/** How many backups a project folder keeps; the oldest go first. */
export const KEEP_BACKUPS = 30;

const pad = (n: number) => String(n).padStart(2, "0");
// Windows file names can't hold ":".
const fileStamp = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;

function backupsFolder(dir: string): string {
  const backups = path.join(dir, BACKUPS_DIR);
  fs.mkdirSync(backups, { recursive: true });
  const ignore = path.join(backups, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  return backups;
}

/** Exports the open Resolve project into the folder's backups/, and keeps the newest KEEP_BACKUPS. */
export async function backupProject(connection: ResolveConnection, dir: string, now = new Date()): Promise<string> {
  const backups = backupsFolder(dir);
  const { file } = await connection.runScript<{ file: string }>(
    "backup_project",
    { dir: backups.replaceAll("\\", "/"), stamp: fileStamp(now) },
    60,
  );
  if (!fs.existsSync(file)) throw new Error(`Resolve said it exported the project, but there is no ${file}.`);
  pruneBackups(backups);
  return path.relative(dir, file);
}

/** Where this computer's copy of the Resolve project goes before a newer one from another device replaces it. */
export function replacedCopyBackup(dir: string, name: string, now = new Date()): string {
  const backups = backupsFolder(dir);
  pruneBackups(backups);
  return path.join(backups, `${name.replace(/[\\/:*?"<>|]/g, "-").trim() || "Project"} ${fileStamp(now)} replaced.drp`);
}

function pruneBackups(backups: string) {
  const files = fs
    .readdirSync(backups)
    .filter((name) => name.endsWith(".drp"))
    .map((name) => ({ file: path.join(backups, name), time: fs.statSync(path.join(backups, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const { file } of files.slice(KEEP_BACKUPS)) fs.rmSync(file, { force: true });
}
