CREATE TABLE "writing_ai_drafts" (
	"attempt_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"score" integer,
	"max_score" integer,
	"feedback" text,
	"details" jsonb,
	"model" text,
	"prompt_version" text,
	"error" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "writing_ai_drafts_attempt_id_item_id_pk" PRIMARY KEY("attempt_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "writing_ai_drafts" ADD CONSTRAINT "writing_ai_drafts_response_fk" FOREIGN KEY ("attempt_id","item_id") REFERENCES "public"."responses"("attempt_id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "writing_ai_drafts_queue" ON "writing_ai_drafts" USING btree ("status","queued_at");