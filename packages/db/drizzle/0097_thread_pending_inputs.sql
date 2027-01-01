CREATE TABLE "thread_pending_inputs" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"author_user_id" text NOT NULL,
	"run_key" text NOT NULL,
	"request_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"hold_code" text,
	"steered_run_id" text,
	"steered_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"started_run_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_pending_inputs_run_key_uq" UNIQUE("team_id","workspace_id","run_key"),
	CONSTRAINT "thread_pending_inputs_status_check" CHECK ("thread_pending_inputs"."status" in ('pending', 'starting', 'started', 'steered', 'cancelled')),
	CONSTRAINT "thread_pending_inputs_steered_run_check" CHECK ("thread_pending_inputs"."status" <> 'steered' or "thread_pending_inputs"."steered_run_id" is not null),
	CONSTRAINT "thread_pending_inputs_started_run_check" CHECK ("thread_pending_inputs"."status" <> 'started' or "thread_pending_inputs"."started_run_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "thread_pending_inputs" ADD CONSTRAINT "thread_pending_inputs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_pending_inputs" ADD CONSTRAINT "thread_pending_inputs_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_pending_inputs" ADD CONSTRAINT "thread_pending_inputs_workspace_team_fk" FOREIGN KEY ("workspace_id","team_id") REFERENCES "public"."workspaces"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_pending_inputs" ADD CONSTRAINT "thread_pending_inputs_thread_workspace_team_fk" FOREIGN KEY ("thread_id","workspace_id","team_id") REFERENCES "public"."threads"("id","workspace_id","team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "thread_pending_inputs_thread_status_created_idx" ON "thread_pending_inputs" USING btree ("team_id","workspace_id","thread_id","status","created_at" desc);--> statement-breakpoint
CREATE INDEX "thread_pending_inputs_steered_run_idx" ON "thread_pending_inputs" USING btree ("steered_run_id") WHERE "thread_pending_inputs"."steered_run_id" is not null;