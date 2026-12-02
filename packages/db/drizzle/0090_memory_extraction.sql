CREATE TABLE "memory_extraction_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_extraction_cursors" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"processed_message_id" text NOT NULL,
	"processed_message_created_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error_code" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "memory_extract_after" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_extraction_calls" ADD CONSTRAINT "memory_extraction_calls_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_extraction_cursors" ADD CONSTRAINT "memory_extraction_cursors_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_extraction_calls_user_created_idx" ON "memory_extraction_calls" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "memory_extraction_calls_thread_idx" ON "memory_extraction_calls" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "threads_memory_sweep_idx" ON "threads" USING btree ("last_message_at") WHERE "threads"."origin" = 'user' and "threads"."parent_thread_id" is null and "threads"."visibility" = 'private' and "threads"."memory_enabled" = true;