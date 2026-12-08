import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import { createS3Store, s3ConfigFromEnv } from "./s3-store";
import { AssetNotFoundError } from "./store";

/** An in-memory stand-in for the four S3 calls the store makes. */
function fakeS3(opts: { pageSize?: number; failDeleteKey?: string } = {}) {
  const objects = new Map<string, { body: Buffer; contentType?: string }>();
  const calls: unknown[] = [];
  const pageSize = opts.pageSize ?? 1000;
  return {
    objects,
    calls,
    async send(command: unknown): Promise<unknown> {
      calls.push(command);
      if (command instanceof PutObjectCommand) {
        const { Key, Body, ContentType } = command.input;
        objects.set(Key!, { body: Buffer.from(Body as Buffer), contentType: ContentType });
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const hit = objects.get(command.input.Key!);
        if (!hit) throw Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        return { Body: { transformToByteArray: async () => new Uint8Array(hit.body) } };
      }
      if (command instanceof ListObjectsV2Command) {
        // Like real S3, the continuation token is a cursor (the last key returned), not an offset,
        // so deleting what was already listed does not shift the next page.
        const after = command.input.ContinuationToken;
        const keys = [...objects.keys()].filter((k) => k.startsWith(command.input.Prefix ?? "") && (after === undefined || k > after)).sort();
        const page = keys.slice(0, pageSize);
        const more = keys.length > pageSize;
        return { Contents: page.map((Key) => ({ Key })), IsTruncated: more, NextContinuationToken: more ? page[page.length - 1] : undefined };
      }
      if (command instanceof DeleteObjectCommand) {
        objects.delete(command.input.Key!);
        return {};
      }
      if (command instanceof DeleteObjectsCommand) {
        const errors: { Key: string; Code: string }[] = [];
        for (const { Key } of command.input.Delete!.Objects!) {
          if (Key === opts.failDeleteKey) errors.push({ Key: Key!, Code: "AccessDenied" });
          else objects.delete(Key!);
        }
        return { Errors: errors };
      }
      throw new Error(`unexpected command ${(command as object).constructor.name}`);
    },
  };
}

describe("s3 store", () => {
  it("round-trips bytes and stores the content type", async () => {
    const s3 = fakeS3();
    const store = createS3Store(s3, "exam-assets");
    await store.write("tests/a/crops/c1.png", Buffer.from([9, 8, 7]), "image/png");
    expect([...(await store.read("tests/a/crops/c1.png"))]).toEqual([9, 8, 7]);
    expect(s3.objects.get("tests/a/crops/c1.png")?.contentType).toBe("image/png");
    expect((s3.calls[0] as PutObjectCommand).input.Bucket).toBe("exam-assets");
  });

  it("removes one object, and removing a missing one is not an error", async () => {
    const s3 = fakeS3();
    const store = createS3Store(s3, "b");
    await store.write("tests/a/audio/p1.mp3", Buffer.from("1"), "audio/mpeg");
    await store.write("tests/a/audio/p2.mp3", Buffer.from("2"), "audio/mpeg");
    await store.remove("tests/a/audio/p1.mp3");
    await store.remove("tests/a/audio/p1.mp3");
    expect([...s3.objects.keys()]).toEqual(["tests/a/audio/p2.mp3"]);
    expect((s3.calls.at(-1) as DeleteObjectCommand).input).toEqual({ Bucket: "b", Key: "tests/a/audio/p1.mp3" });
  });

  it("maps NoSuchKey to AssetNotFoundError and lets other failures through", async () => {
    const store = createS3Store(fakeS3(), "b");
    await expect(store.read("tests/a/missing.png")).rejects.toBeInstanceOf(AssetNotFoundError);

    const down = createS3Store({ send: async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { name: "Error" }); } }, "b");
    const err = await down.read("tests/a/x.png").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AssetNotFoundError);
  });

  it("removes a whole directory across list pages and delete batches, never its siblings", async () => {
    const s3 = fakeS3({ pageSize: 2 });
    const store = createS3Store(s3, "b");
    for (let i = 1; i <= 5; i++) await store.write(`tests/ket-1/pages/p${i}.png`, Buffer.from("x"), "image/png");
    await store.write("tests/ket-10/pages/p1.png", Buffer.from("y"), "image/png");
    await store.write("tests/ket-1.png", Buffer.from("z"), "image/png");

    await store.removeDir("tests/ket-1");

    expect([...s3.objects.keys()].sort()).toEqual(["tests/ket-1.png", "tests/ket-10/pages/p1.png"]);
    const lists = s3.calls.filter((c): c is ListObjectsV2Command => c instanceof ListObjectsV2Command);
    expect(lists.every((c) => c.input.Prefix === "tests/ket-1/")).toBe(true);
    expect(lists.length).toBe(3); // 5 keys at 2 per page
  });

  it("fails loudly when S3 refuses to delete an object", async () => {
    const s3 = fakeS3({ failDeleteKey: "tests/a/p2.png" });
    const store = createS3Store(s3, "b");
    await store.write("tests/a/p1.png", Buffer.from("x"), "image/png");
    await store.write("tests/a/p2.png", Buffer.from("x"), "image/png");
    await expect(store.removeDir("tests/a")).rejects.toThrow(/AccessDenied/);
  });

  it("removing an empty directory sends no delete", async () => {
    const s3 = fakeS3();
    await createS3Store(s3, "b").removeDir("tests/none");
    expect(s3.calls.some((c) => c instanceof DeleteObjectsCommand)).toBe(false);
  });
});

describe("s3ConfigFromEnv", () => {
  it("is off without S3_BUCKET", () => {
    expect(s3ConfigFromEnv({})).toBeNull();
    expect(s3ConfigFromEnv({ S3_BUCKET: "  " })).toBeNull();
  });

  it("reads the Garage-style configuration with sensible defaults", () => {
    expect(
      s3ConfigFromEnv({ S3_BUCKET: "exam-assets", S3_ENDPOINT: "http://garage.garage.svc:3900", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" }),
    ).toEqual({
      bucket: "exam-assets",
      endpoint: "http://garage.garage.svc:3900",
      region: "garage",
      accessKeyId: "k",
      secretAccessKey: "s",
      forcePathStyle: true,
    });
  });

  it("allows turning path-style off and overriding the region", () => {
    const cfg = s3ConfigFromEnv({ S3_BUCKET: "b", S3_ENDPOINT: "http://garage:3900", S3_REGION: "eu-west-1", S3_FORCE_PATH_STYLE: "false" });
    expect(cfg).toMatchObject({ region: "eu-west-1", forcePathStyle: false, accessKeyId: undefined });
  });

  it("rejects half a credential pair", () => {
    const base = { S3_BUCKET: "b", S3_ENDPOINT: "http://garage:3900" };
    expect(() => s3ConfigFromEnv({ ...base, S3_ACCESS_KEY_ID: "k" })).toThrow(/together/);
    expect(() => s3ConfigFromEnv({ ...base, S3_SECRET_ACCESS_KEY: "s" })).toThrow(/together/);
  });

  it("refuses to run without an endpoint instead of defaulting to AWS S3", () => {
    expect(() => s3ConfigFromEnv({ S3_BUCKET: "exam-assets" })).toThrow(/S3_ENDPOINT/);
    expect(() => s3ConfigFromEnv({ S3_BUCKET: "exam-assets", S3_ENDPOINT: "  " })).toThrow(/S3_ENDPOINT/);
  });
});
