import fs from "node:fs/promises";
import path from "node:path";
import { AssetNotFoundError, InvalidAssetPathError, normalizeAssetKey, type AssetStore } from "./store";

// Asset paths are runtime data, never build inputs: every filesystem call
// carries /*turbopackIgnore: true*/ so the build does not trace — and ship —
// the project directory (which may hold copyrighted scans under .data/).

/** Local-disk store rooted at `root`. Anything that would escape the root is rejected. */
export function createFsStore(root: string): AssetStore {
  const base = path.resolve(/*turbopackIgnore: true*/ root);

  function resolve(key: string): string {
    const full = path.resolve(/*turbopackIgnore: true*/ base, normalizeAssetKey(key));
    if (full !== base && !full.startsWith(base + path.sep)) throw new InvalidAssetPathError(key);
    return full;
  }

  return {
    async write(key, data) {
      const full = resolve(key);
      await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(full), { recursive: true });
      await fs.writeFile(/*turbopackIgnore: true*/ full, data);
    },

    async read(key) {
      try {
        return await fs.readFile(/*turbopackIgnore: true*/ resolve(key));
      } catch (e) {
        // EISDIR: the key names a directory, which is "not an object" in S3 terms too.
        if (e instanceof Error && "code" in e && (e.code === "ENOENT" || e.code === "EISDIR")) throw new AssetNotFoundError(key);
        throw e;
      }
    },

    async remove(key) {
      // Only files: `force` ignores a missing key, and a directory is refused rather than emptied.
      await fs.rm(/*turbopackIgnore: true*/ resolve(key), { force: true });
    },

    async removeDir(dir) {
      await fs.rm(/*turbopackIgnore: true*/ resolve(dir), { recursive: true, force: true });
    },
  };
}
