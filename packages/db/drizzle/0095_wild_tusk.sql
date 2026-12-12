CREATE TABLE "memory_tidy_runs" (
	"user_id" text NOT NULL,
	"team_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"last_tidied_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error_code" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_tidy_runs_user_id_team_id_workspace_id_pk" PRIMARY KEY("user_id","team_id","workspace_id")
);
--> statement-breakpoint
CREATE INDEX "memory_tidy_runs_team_idx" ON "memory_tidy_runs" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "memory_tidy_runs_next_attempt_idx" ON "memory_tidy_runs" USING btree ("next_attempt_at");