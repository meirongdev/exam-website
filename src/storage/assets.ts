import fs from "node:fs/promises";
import path from "node:path";

// Asset paths are runtime data (the PVC), never build inputs: every filesystem
// call carries /*turbopackIgnore: true*/ so the build does not trace — and ship —
// the project directory (which may hold copyrighted scans under .data/).

/**
 * Local-disk asset storage (k3s: a PVC mounted at ASSETS_DIR).
 * Paths are always relative to ASSETS_DIR; anything escaping it is rejected.
 */
export function assetsDir(): string {
  return process.env.ASSETS_DIR ?? path.join(process.cwd(), ".data", "assets");
}

export function resolveAsset(rel: string): string {
  const root = path.resolve(/*turbopackIgnore: true*/ assetsDir());
  const full = path.resolve(/*turbopackIgnore: true*/ root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`asset path escapes assets dir: ${rel}`);
  }
  return full;
}

export async function writeAsset(rel: string, data: Buffer): Promise<string> {
  const full = resolveAsset(rel);
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(full), { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ full, data);
  return rel;
}

export async function readAsset(rel: string): Promise<Buffer> {
  return fs.readFile(/*turbopackIgnore: true*/ resolveAsset(rel));
}

export async function removeAssetDir(rel: string): Promise<void> {
  await fs.rm(/*turbopackIgnore: true*/ resolveAsset(rel), { recursive: true, force: true });
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
};

export function mimeFor(rel: string): string {
  return MIME[path.extname(rel).toLowerCase()] ?? "application/octet-stream";
}
