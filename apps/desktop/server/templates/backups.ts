// Edit template opens a template as a graphic project that changes the template itself, in the library. So that a bad
// change can be undone, the template as it is goes into the project's backups/ folder before each of its turns and
// before the user opens it in GIMP, unless the newest copy there is the same. Putting a copy back first backs up what
// it replaces, so putting back is undone the same way.
import * as fs from "node:fs";
import * as path from "node:path";

export const BACKUPS_DIR = "backups";

export interface TemplateBackup {
  /** Its file name in backups/. */
  name: string;
  /** When it was copied, ISO 8601. */
  savedAt: string;
}

const stem = (template: string) => path.basename(template, path.extname(template));

/** "Thumbnail 2026-11-29T10-42-13.123Z.xcf": the template's name, and when it was copied, with no colons for Windows. */
const BACKUP = /^(.+) (\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)\.xcf$/;

/** The template's copies in the project's backups/, newest first. */
export function templateBackups(projectDir: string, template: string): TemplateBackup[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(projectDir, BACKUPS_DIR));
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const match = BACKUP.exec(name);
      if (!match || match[1] !== stem(template)) return [];
      return [{ name, savedAt: match[2]!.replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3") }];
    })
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Copies the template into backups/ unless the newest copy there is the same. The copy made, or null. */
export function backupTemplate(projectDir: string, template: string, now = new Date()): string | null {
  if (!fs.existsSync(template)) return null;
  const newest = templateBackups(projectDir, template)[0];
  const dir = path.join(projectDir, BACKUPS_DIR);
  if (newest && fs.readFileSync(path.join(dir, newest.name)).equals(fs.readFileSync(template))) return null;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${stem(template)} ${now.toISOString().replaceAll(":", "-")}.xcf`);
  fs.copyFileSync(template, file, fs.constants.COPYFILE_EXCL);
  return file;
}

/** Puts a copy from backups/ back as the template, after backing up the template as it is. */
export function restoreTemplate(projectDir: string, template: string, backup: string, now = new Date()) {
  if (!templateBackups(projectDir, template).some((candidate) => candidate.name === backup)) throw new Error(`There is no copy ${backup} of this template.`);
  backupTemplate(projectDir, template, now);
  fs.copyFileSync(path.join(projectDir, BACKUPS_DIR, backup), template);
}
