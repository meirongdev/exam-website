CREATE TABLE "assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"test_id" integer NOT NULL,
	"kind" text NOT NULL,
	"path" text NOT NULL,
	"page" integer,
	"width" integer,
	"height" integer
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" serial PRIMARY KEY NOT NULL,
	"part_id" integer NOT NULL,
	"number" integer NOT NULL,
	"type" text NOT NULL,
	"prompt" jsonb NOT NULL,
	"answer" jsonb,
	"answer_source" text,
	"points" integer DEFAULT 1 NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"review_note" text,
	"source_page" integer,
	"explanation" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "papers" (
	"id" serial PRIMARY KEY NOT NULL,
	"test_id" integer NOT NULL,
	"kind" text NOT NULL,
	"duration_min" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "parts" (
	"id" serial PRIMARY KEY NOT NULL,
	"paper_id" integer NOT NULL,
	"number" integer NOT NULL,
	"instructions" text NOT NULL,
	"context" text,
	"source_pages" jsonb NOT NULL,
	"stimulus" jsonb NOT NULL,
	"example" jsonb,
	"audio_asset" text
);
--> statement-breakpoint
CREATE TABLE "tests" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"source_file" text NOT NULL,
	"page_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tests_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_test_id_tests_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."tests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_part_id_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."parts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "papers" ADD CONSTRAINT "papers_test_id_tests_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."tests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_part_number" ON "items" USING btree ("part_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "papers_test_kind" ON "papers" USING btree ("test_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "parts_paper_number" ON "parts" USING btree ("paper_id","number");