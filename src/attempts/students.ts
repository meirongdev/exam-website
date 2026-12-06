import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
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

export type StudentSummary = { id: number; username: string; displayName: string; disabled: boolean; createdAt: Date };

export async function createStudent(db: Db, input: { username: string; displayName: string; password: string }): Promise<number> {
  const username = Username.parse(input.username);
  const displayName = DisplayName.parse(input.displayName);
  const passwordHash = await hashPassword(Password.parse(input.password));
  const existing = await db.select({ id: students.id }).from(students).where(eq(students.username, username));
  if (existing.length) throw new DuplicateUsernameError(`用户名 ${username} 已存在`);
  const [row] = await db.insert(students).values({ username, displayName, passwordHash }).returning({ id: students.id });
  return row.id;
}

export async function listStudents(db: Db): Promise<StudentSummary[]> {
  return db
    .select({ id: students.id, username: students.username, displayName: students.displayName, disabled: students.disabled, createdAt: students.createdAt })
    .from(students)
    .orderBy(asc(students.username));
}

export async function setStudentPassword(db: Db, id: number, password: string): Promise<void> {
  await db.update(students).set({ passwordHash: await hashPassword(Password.parse(password)) }).where(eq(students.id, id));
}

export async function setStudentDisabled(db: Db, id: number, disabled: boolean): Promise<void> {
  await db.update(students).set({ disabled }).where(eq(students.id, id));
}

/** Returns the student id when the credentials are valid and the account is active. */
export async function authenticateStudent(db: Db, username: string, password: string): Promise<number | null> {
  const parsed = Username.safeParse(username);
  if (!parsed.success) return null;
  const [row] = await db.select().from(students).where(eq(students.username, parsed.data));
  if (!row || row.disabled) return null;
  return (await verifyPassword(password, row.passwordHash)) ? row.id : null;
}

export async function getActiveStudent(db: Db, id: number): Promise<{ id: number; displayName: string; username: string } | null> {
  const [row] = await db.select().from(students).where(eq(students.id, id));
  if (!row || row.disabled) return null;
  return { id: row.id, displayName: row.displayName, username: row.username };
}
