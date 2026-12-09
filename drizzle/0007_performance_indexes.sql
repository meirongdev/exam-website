CREATE INDEX "assets_test_kind" ON "assets" USING btree ("test_id","kind");--> statement-breakpoint
CREATE INDEX "attempts_student_paper" ON "attempts" USING btree ("student_id","paper_id","started_at");--> statement-breakpoint
CREATE INDEX "attempts_paper_id" ON "attempts" USING btree ("paper_id");--> statement-breakpoint
CREATE INDEX "responses_manual_ungraded" ON "responses" USING btree ("attempt_id") WHERE "responses"."status" = 'manual' and "responses"."graded_at" is null;