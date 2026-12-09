import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { TtlCache, type CacheStats } from "@/cache/ttl-cache";
import type { Db } from "@/db";
import { isPgErrorCode } from "@/db/errors";
import { students } from "@/db/schema";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `${salt.toString("base64")}:${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltB64, hashB64] = stored.split(":");
  if (!saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

export const Username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{2,32}$/, "用户名只能包含字母、数字、. _ -，长度 2–32");
export const Password = z.string().min(6, "密码至少 6 位").max(128);
export const DisplayName = z.string().trim().min(1, "请填写姓名").max(40);

export class DuplicateUsernameError extends Error {}

export type StudentSummary = {
  id: number;
  username: string;
  displayName: string;
  disabled: boolean;
  lockedUntil: Date | null;
  createdAt: Date;
};

/** Wrong passwords in a row before the account is locked. */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MS = 15 * 60_000;

export type ActiveStudent = { id: number; displayName: string; username: string };

/**
 * Short-lived per-Db cache for active student lookups (used on every student page,
 * autosave, and `/api/assets/*` request). Mutations (`setStudentDisabled`) invalidate
 * immediately so disabling a student still logs them out at once in this process.
 */
const ACTIVE_STUDENT_TTL_MS = 30_000;
const activeStudentCaches = new WeakMap<Db, TtlCache<number, ActiveStudent | null>>();

function activeStudentCache(db: Db): TtlCache<number, ActiveStudent | null> {
  let c = activeStudentCaches.get(db);
  if (!c) {
    c = new TtlCache({ ttlMs: ACTIVE_STUDENT_TTL_MS, maxEntries: 500 });
    activeStudentCaches.set(db, c);
  }
  return c;
}

export async function createStudent(db: Db, input: { username: string; displayName: string; password: string }): Promise<number> {
  const username = Username.parse(input.username);
  const displayName = DisplayName.parse(input.displayName);
  const passwordHash = await hashPassword(Password.parse(input.password));
  const existing = await db.select({ id: students.id }).from(students).where(eq(students.username, username));
  if (existing.length) throw new DuplicateUsernameError(`用户名 ${username} 已存在`);
  try {
    const [row] = await db.insert(students).values({ username, displayName, passwordHash }).returning({ id: students.id });
    activeStudentCaches.get(db)?.delete(row.id);
    return row.id;
  } catch (e) {
    if (isPgErrorCode(e, "23505")) throw new DuplicateUsernameError(`用户名 ${username} 已存在`);
    throw e;
  }
}

export async function listStudents(db: Db): Promise<StudentSummary[]> {
  return db
    .select({
      id: students.id,
      username: students.username,
      displayName: students.displayName,
      disabled: students.disabled,
      lockedUntil: students.lockedUntil,
      createdAt: students.createdAt,
    })
    .from(students)
    .orderBy(asc(students.username));
}

/** Resetting the password also lifts a lock: it is how the admin helps a locked-out student. */
export async function setStudentPassword(db: Db, id: number, password: string): Promise<void> {
  await db
    .update(students)
    .set({ passwordHash: await hashPassword(Password.parse(password)), failedLogins: 0, lockedUntil: null })
    .where(eq(students.id, id));
}

export async function setStudentDisabled(db: Db, id: number, disabled: boolean): Promise<void> {
  await db.update(students).set({ disabled }).where(eq(students.id, id));
  activeStudentCaches.get(db)?.delete(id);
}

/** Lets a locked student back in without changing the password. */
export async function unlockStudent(db: Db, id: number): Promise<void> {
  await db.update(students).set({ failedLogins: 0, lockedUntil: null }).where(eq(students.id, id));
}

export type LoginResult = { ok: true; id: number } | { ok: false; reason: "invalid" } | { ok: false; reason: "locked"; until: Date };

/**
 * Checks the credentials. After MAX_FAILED_LOGINS wrong passwords in a row the account is locked
 * for LOCK_MS and even the right password is refused until then, which stops online guessing.
 * Unknown and disabled usernames get the same "invalid" answer as a wrong password.
 */
export async function authenticateStudent(db: Db, username: string, password: string, now: Date): Promise<LoginResult> {
  const parsed = Username.safeParse(username);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const [row] = await db.select().from(students).where(eq(students.username, parsed.data));
  if (!row || row.disabled) return { ok: false, reason: "invalid" };
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: "locked", until: row.lockedUntil };

  if (await verifyPassword(password, row.passwordHash)) {
    if (row.failedLogins > 0 || row.lockedUntil) await unlockStudent(db, row.id);
    return { ok: true, id: row.id };
  }
  // Count atomically so parallel guesses cannot all slip under the limit.
  const [after] = await db
    .update(students)
    .set({ failedLogins: sql`${students.failedLogins} + 1` })
    .where(eq(students.id, row.id))
    .returning({ failedLogins: students.failedLogins });
  if (after.failedLogins >= MAX_FAILED_LOGINS) {
    const until = new Date(now.getTime() + LOCK_MS);
    await db.update(students).set({ failedLogins: 0, lockedUntil: until }).where(eq(students.id, row.id));
    return { ok: false, reason: "locked", until };
  }
  return { ok: false, reason: "invalid" };
}

export function getActiveStudentCacheStats(db: Db): CacheStats | null {
  return activeStudentCaches.get(db)?.stats() ?? null;
}

export function getActiveStudent(db: Db, id: number): Promise<ActiveStudent | null> {
  return activeStudentCache(db).get(id, async () => {
    const [row] = await db
      .select({ id: students.id, displayName: students.displayName, username: students.username, disabled: students.disabled })
      .from(students)
      .where(eq(students.id, id));
    if (!row || row.disabled) return null;
    return Object.freeze({ id: row.id, displayName: row.displayName, username: row.username });
  });
}
