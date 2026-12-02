CREATE TABLE "browser_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"connection_id" text,
	"heartbeat_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "browser_invocations" (
	"id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"action" text NOT NULL,
	"args" jsonb,
	"args_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"url_redacted" text,
	"deadline" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_invocations_status_check" CHECK ("browser_invocations"."status" in ('pending', 'accepted', 'succeeded', 'failed', 'cancelled', 'outcome_unknown'))
);
--> statement-breakpoint
CREATE TABLE "browser_pairings" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"challenge" text NOT NULL,
	"name" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_browser_bindings" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "browser_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "browser_invocations" ADD CONSTRAINT "browser_invocations_device_id_browser_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."browser_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_invocations" ADD CONSTRAINT "browser_invocations_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_browser_bindings" ADD CONSTRAINT "thread_browser_bindings_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_browser_bindings" ADD CONSTRAINT "thread_browser_bindings_device_id_browser_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."browser_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "browser_devices_token_uq" ON "browser_devices" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "browser_invocations_device_status_idx" ON "browser_invocations" USING btree ("device_id","status");--> statement-breakpoint
CREATE INDEX "browser_invocations_thread_idx" ON "browser_invocations" USING btree ("thread_id");