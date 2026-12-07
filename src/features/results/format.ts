import type { AttemptStatus } from "@/attempts/admin-results";

/** Admin-facing text for the results pages, kept in one place for later translation. */
export const adminResultsCopy = {
  title: "试卷成绩",
  backToTest: "← 返回审核",
  unpublishedNote: "这份试卷已取消发布；学生之前的作答仍然保留。",
  status: { submitted: "已交卷", expired: "已超时未交卷", open: "进行中" } satisfies Record<AttemptStatus, string>,
  expiredNote: "考试已超过截止时间，但学生没有交卷。系统只在学生再次打开这次作答时才会交卷并判分，所以这里不显示得分，只显示已保存的答案。",
  openNote: "这次作答还没有交卷，下面是已保存的答案，尚未判分。",
  notDone: "未作答",
  partialOnly: "仅做了部分题",
  partial: "部分题",
  disabled: "已停用",
  noStudents: "还没有学生账号。",
  mode: { exam: "考试", practice: "练习" },
  retry: "重做",
  savedAnswers: "已保存的答案",
  attemptsOfStudent: "该学生在这份卷子上的所有作答",
  viewAttempt: "查看",
  viewResults: "查看成绩",
  writingToMark: "写作待批改",
  goMark: "去批改",
  toMarkNote: (attempts: number, counted: number) =>
    `${attempts} 份作答的写作还没批改。${counted > 0 ? `其中 ${counted} 份是下表里计入的作答，它们的百分比和上面的统计暂时只含选择和填空题。` : ""}`,
} as const;

/** Whole minutes between two instants, or null if either is missing. Exams only: practice has no real clock. */
export function elapsedMinutes(start: Date, end: Date | null): number | null {
  return end ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000)) : null;
}
