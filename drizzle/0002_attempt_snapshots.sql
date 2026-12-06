ALTER TABLE "responses" ADD COLUMN "max_score" integer;--> statement-breakpoint
ALTER TABLE "responses" ADD COLUMN "correct_answer" text;--> statement-breakpoint
ALTER TABLE "responses" ADD COLUMN "explanation" text;--> statement-breakpoint
CREATE UNIQUE INDEX "attempts_one_open_exam" ON "attempts" USING btree ("student_id","paper_id") WHERE "attempts"."mode" = 'exam' and "attempts"."submitted_at" is null;