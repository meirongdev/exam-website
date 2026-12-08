import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type DeleteObjectsCommandOutput,
  type GetObjectCommandOutput,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";
import { AssetNotFoundError, type AssetStore } from "./store";

export type S3Config = {
  bucket: string;
  /** Always explicit. Garage in the cluster: http://garage.garage.svc:3900 */
  endpoint: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Garage and MinIO want path-style (`endpoint/bucket/key`); default on. */
  forcePathStyle: boolean;
};

/**
 * S3 is used exactly when S3_BUCKET is set; otherwise assets live on local disk.
 * S3_ENDPOINT is then required: the exam material is copyrighted and stays on our own object
 * storage (Garage in the homelab cluster), so there is deliberately no default that would send
 * it to AWS. S3_REGION (default "garage"), S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (both or
 * neither; neither = the SDK's default credential chain) and S3_FORCE_PATH_STYLE (default true)
 * tune it.
 */
export function s3ConfigFromEnv(env: Record<string, string | undefined> = process.env): S3Config | null {
  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) return null;
  const endpoint = env.S3_ENDPOINT?.trim();
  if (!endpoint) throw new Error("S3_BUCKET is set but S3_ENDPOINT is not: refusing to guess an object store");
  const accessKeyId = env.S3_ACCESS_KEY_ID || undefined;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY || undefined;
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new Error("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together");
  }
  return {
    bucket,
    endpoint,
    region: env.S3_REGION?.trim() || "garage",
    accessKeyId,
    secretAccessKey,
    forcePathStyle: env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() !== "false",
  };
}

export function createS3Client(cfg: S3Config): S3Client {
  return new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    credentials: cfg.accessKeyId && cfg.secretAccessKey ? { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } : undefined,
    // Newer SDK versions checksum every request by default; S3-compatible servers
    // are not all happy with the extra headers. Only do it where S3 requires it.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
    // A stuck object store must fail a request, not hang it forever.
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
  });
}

/** The one method of S3Client we use; a fake can stand in for it in tests. */
export type S3Sender = { send(command: unknown): Promise<unknown> };

function isNotFound(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err.name === "NoSuchKey" || err.name === "NotFound" || err.$metadata?.httpStatusCode === 404;
}

const DELETE_BATCH = 1000; // S3 limit per DeleteObjects call

export function createS3Store(client: S3Sender, bucket: string): AssetStore {
  return {
    async write(key, data, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, ContentType: contentType, ContentLength: data.length }));
    },

    async read(key) {
      let out: GetObjectCommandOutput;
      try {
        out = (await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))) as GetObjectCommandOutput;
      } catch (e) {
        if (isNotFound(e)) throw new AssetNotFoundError(key);
        throw e;
      }
      if (!out.Body) throw new AssetNotFoundError(key);
      return Buffer.from(await out.Body.transformToByteArray());
    },

    async remove(key) {
      // S3 answers 204 for a key that is not there, so this is idempotent as it stands.
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async removeDir(dir) {
      // The trailing slash matters: `tests/ket-1` must not take `tests/ket-10` with it.
      const prefix = `${dir}/`;
      let token: string | undefined;
      do {
        const page = (await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }))) as ListObjectsV2CommandOutput;
        const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [o.Key] : []));
        for (let i = 0; i < keys.length; i += DELETE_BATCH) {
          const res = (await client.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: { Objects: keys.slice(i, i + DELETE_BATCH).map((Key) => ({ Key })), Quiet: true },
            }),
          )) as DeleteObjectsCommandOutput;
          if (res.Errors?.length) {
            throw new Error(`failed to delete ${res.Errors.length} object(s) under ${prefix}: ${res.Errors[0]?.Key} ${res.Errors[0]?.Code}`);
          }
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    },
  };
}
