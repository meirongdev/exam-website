/**
 * Round-trips real objects through the configured S3 bucket using the application's own storage
 * layer. Run it against the homelab Garage (kubectl --context k3s-homelab -n garage port-forward
 * svc/garage 3900:3900) after the bucket and key exist and before the app is pointed at them:
 *
 *   S3_ENDPOINT=http://127.0.0.1:3900 S3_BUCKET=exam-assets S3_ACCESS_KEY_ID=... \
 *   S3_SECRET_ACCESS_KEY=... pnpm s3:check
 *
 * It writes only under `_s3check/<random>/` and removes everything it wrote.
 * --bulk also writes 1,001 objects to prove directory removal pages through the listing and
 * the 1,000-per-call delete limit (slow on a server that fsyncs every write; the default is enough
 * to prove access).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { AssetNotFoundError, readAsset, removeAssetDir, writeAsset } from "@/storage/assets";

if (!process.env.S3_BUCKET) {
  console.error("S3_BUCKET is not set: nothing to check (assets would go to local disk).");
  process.exit(1);
}

const bulk = process.argv.includes("--bulk");
const base = `_s3check/${randomUUID()}`;
const sibling = `${base}-sibling`;

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok   ${what}`);
}

async function exists(key: string): Promise<boolean> {
  try {
    await readAsset(key);
    return true;
  } catch (e) {
    if (e instanceof AssetNotFoundError) return false;
    throw e;
  }
}

async function main() {
  const png = randomBytes(300_000); // not tiny: also exercises a body that is not one TCP packet
  await writeAsset(`${base}/pages/p1.png`, png);
  await writeAsset(`${sibling}/pages/p1.png`, Buffer.from("sibling"));
  check((await readAsset(`${base}/pages/p1.png`)).equals(png), "write and read back 300 KB byte for byte");
  check(!(await exists(`${base}/pages/missing.png`)), "a missing key is reported as not found");

  if (bulk) {
    const keys = Array.from({ length: 1001 }, (_, i) => `${base}/bulk/${String(i).padStart(4, "0")}.png`);
    for (let i = 0; i < keys.length; i += 50) await Promise.all(keys.slice(i, i + 50).map((k) => writeAsset(k, Buffer.from("x"))));
    check(await exists(keys[1000]), "1,001 objects written");
  }

  await removeAssetDir(base);
  check(!(await exists(`${base}/pages/p1.png`)), "removing a directory removes its files");
  if (bulk) check(!(await exists(`${base}/bulk/1000.png`)), "removing a directory with 1,001 objects removes them all");
  check(await exists(`${sibling}/pages/p1.png`), "a directory with a similar name is untouched");
}

main()
  .then(async () => {
    await removeAssetDir(sibling);
    console.log("S3 CHECK OK");
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await removeAssetDir(base).catch(() => {});
    await removeAssetDir(sibling).catch(() => {});
    process.exit(1);
  });
