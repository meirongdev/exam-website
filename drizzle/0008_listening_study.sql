CREATE TABLE "dictation_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"student_id" integer NOT NULL,
	"part_id" integer NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"score" integer,
	"max_score" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "part_study_materials" (
	"part_id" integer PRIMARY KEY NOT NULL,
	"script_blocks" jsonb NOT NULL,
	"vocabulary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tests" ADD COLUMN "study_collection" text;--> statement-breakpoint
ALTER TABLE "tests" ADD COLUMN "study_order" integer;--> statement-breakpoint
ALTER TABLE "tests" ADD COLUMN "study_label" text;--> statement-breakpoint
ALTER TABLE "dictation_attempts" ADD CONSTRAINT "dictation_attempts_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dictation_attempts" ADD CONSTRAINT "dictation_attempts_part_id_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."parts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "part_study_materials" ADD CONSTRAINT "part_study_materials_part_id_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."parts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dictation_attempts_student_part" ON "dictation_attempts" USING btree ("student_id","part_id","started_at");