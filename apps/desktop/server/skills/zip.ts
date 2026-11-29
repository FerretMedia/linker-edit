import { inflateRawSync } from "node:zlib";

/** The files in a zip: stored and deflated ones, which is what Claude's skill exports and every zip tool make. */
export interface Unzipped {
  files: { path: string; bytes: Uint8Array }[];
  /** Files it can't unpack, and why. */
  skipped: { path: string; reason: string }[];
}

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;

function reader(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  return {
    u16: (at: number) => view.getUint16(at, true),
    u32: (at: number) => view.getUint32(at, true),
    fits: (at: number, length: number) => at >= 0 && at + length <= zip.byteLength,
  };
}

interface Entry {
  path: string;
  flags: number;
  method: number;
  packedSize: number;
  size: number;
  local: number;
}

/** The entries of a zip's central directory, folders left out. Throws when it isn't a zip or is damaged. */
function entries(zip: Uint8Array): Entry[] {
  const { u16, u32, fits } = reader(zip);

  // The end record is in the last 22 bytes, or before a comment of up to 64 KB.
  let end = zip.byteLength - 22;
  while (end >= Math.max(0, zip.byteLength - 22 - 0xffff) && u32(end) !== END) end -= 1;
  if (end < 0 || !fits(end, 22) || u32(end) !== END) throw new Error("It isn't a zip file.");
  const count = u16(end + 10);
  let at = u32(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error("It's a Zip64 file, which can't be read here.");

  const found: Entry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!fits(at, 46) || u32(at) !== ENTRY) throw new Error("It's damaged.");
    const nameLength = u16(at + 28);
    const path = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    // Windows PowerShell and .NET end a folder's entry with a backslash.
    if (!/[/\\]$/.test(path)) found.push({ path, flags: u16(at + 8), method: u16(at + 10), packedSize: u32(at + 20), size: u32(at + 24), local: u32(at + 42) });
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
  }
  return found;
}

/** The paths of the files in a zip, read without unpacking any. */
export const zipPaths = (zip: Uint8Array): string[] => entries(zip).map((entry) => entry.path);

/**
 * Unpacks a zip's files, or those `keep` wants: the rest are never inflated and count toward no limit. Throws when it
 * isn't a zip, or what it unpacks is more than `entries` files or more than `bytes`, which is how a zip bomb looks.
 */
export function unzip(zip: Uint8Array, limits: { entries: number; bytes: number }, keep: (path: string) => boolean = () => true): Unzipped {
  const { u16, u32, fits } = reader(zip);
  const wanted = entries(zip).filter((entry) => keep(entry.path));
  if (wanted.length > limits.entries) throw new Error(`It holds more than ${limits.entries.toLocaleString("en-US")} files.`);

  const files: Unzipped["files"] = [];
  const skipped: Unzipped["skipped"] = [];
  let unpacked = 0;
  for (const { path, flags, method, packedSize, size, local } of wanted) {
    if (flags & 1) {
      skipped.push({ path, reason: "It's encrypted." });
      continue;
    }
    if (method !== 0 && method !== 8) {
      skipped.push({ path, reason: "It's packed in a way that can't be read here." });
      continue;
    }
    if (!fits(local, 30) || u32(local) !== LOCAL) throw new Error("It's damaged.");
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (!fits(start, packedSize)) throw new Error("It's damaged.");
    const packed = zip.subarray(start, start + packedSize);
    const left = limits.bytes - unpacked;
    if (size > left) throw new Error(`It unpacks to more than ${Math.round(limits.bytes / 1024 / 1024)} MB.`);
    let bytes: Uint8Array;
    try {
      // The size it states can lie, so inflating stops at what is left.
      bytes = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, left) });
    } catch {
      throw new Error(`It's damaged, or unpacks to more than ${Math.round(limits.bytes / 1024 / 1024)} MB.`);
    }
    unpacked += bytes.byteLength;
    if (unpacked > limits.bytes) throw new Error(`It unpacks to more than ${Math.round(limits.bytes / 1024 / 1024)} MB.`);
    files.push({ path, bytes });
  }
  return { files, skipped };
}
