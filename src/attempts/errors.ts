export type AttemptErrorCode = "not_found" | "not_submitted" | "unpublished" | "exam_in_progress" | "invalid";

export class AttemptError extends Error {
  readonly code: AttemptErrorCode;

  constructor(message: string, code: AttemptErrorCode = "invalid") {
    super(message);
    this.name = "AttemptError";
    this.code = code;
  }
}
