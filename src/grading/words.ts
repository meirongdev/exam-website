/** Words in a student's text, counted the way the player shows the count: runs of non-space characters. */
export function countWords(s: string): number {
  return s.trim() ? s.trim().split(/\s+/).length : 0;
}
