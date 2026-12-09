import "server-only";
import { cache } from "react";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getActiveStudent } from "@/attempts/students";
import { getDb } from "@/db";
import { safeEqual, sign } from "./admin";

/**
 * Student sessions: an HMAC-signed cookie "<studentId>.<expires>.<mac>".
 * Each request also checks the account still exists and is not disabled,
 * so disabling a student logs them out immediately.
 */

export const STUDENT_COOKIE = "exam_student";
const MAX_AGE_S = 60 * 60 * 24 * 30;

export function createStudentToken(studentId: number, now: number): string {
  const expires = String(now + MAX_AGE_S * 1000);
  return `${studentId}.${expires}.${sign(`student:${studentId}:${expires}`)}`;
}

export function verifyStudentToken(token: string | undefined, now: number): number | null {
  if (!token) return null;
  const [id, expires, mac] = token.split(".");
  if (!/^\d+$/.test(id ?? "") || !/^\d+$/.test(expires ?? "") || !mac) return null;
  if (Number(expires) < now) return null;
  return safeEqual(mac, sign(`student:${id}:${expires}`)) ? Number(id) : null;
}

export type CurrentStudent = { id: number; displayName: string; username: string };

export const getCurrentStudent = cache(async (): Promise<CurrentStudent | null> => {
  const token = (await cookies()).get(STUDENT_COOKIE)?.value;
  await io(); // expiry check reads the clock
  const id = verifyStudentToken(token, Date.now());
  if (id == null) return null;
  return getActiveStudent(await getDb(), id);
});

/** Call at the top of every student page and server action. */
export async function requireStudent(): Promise<CurrentStudent> {
  const s = await getCurrentStudent();
  if (!s) redirect("/login");
  return s;
}

export async function startStudentSession(studentId: number): Promise<void> {
  (await cookies()).set(STUDENT_COOKIE, createStudentToken(studentId, Date.now()), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}

export async function endStudentSession(): Promise<void> {
  (await cookies()).delete(STUDENT_COOKIE);
}
