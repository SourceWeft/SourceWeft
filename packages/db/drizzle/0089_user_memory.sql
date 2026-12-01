CREATE TABLE "user_memories" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scope" text NOT NULL,
	"team_id" text,
	"workspace_id" text,
	"content" text NOT NULL,
	"origin" text NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"from_byok" boolean DEFAULT false NOT NULL,
	"source_thread_id" text,
	"source_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "user_memories_scope_check" CHECK ("user_memories"."scope" in ('user', 'workspace')),
	CONSTRAINT "user_memories_origin_check" CHECK ("user_memories"."origin" in ('manual', 'tool', 'auto')),
	CONSTRAINT "user_memories_scope_workspace_check" CHECK (("user_memories"."scope" = 'user' and "user_memories"."team_id" is null and "user_memories"."workspace_id" is null) or ("user_memories"."scope" = 'workspace' and "user_memories"."team_id" is not null and "user_memories"."workspace_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "user_memory_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"memory_id" text NOT NULL,
	"content" text NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_by_origin" text NOT NULL,
	CONSTRAINT "user_memory_versions_origin_check" CHECK ("user_memory_versions"."replaced_by_origin" in ('manual', 'tool', 'auto'))
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "memory_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "memory_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_memories" ADD CONSTRAINT "user_memories_source_thread_id_threads_id_fk" FOREIGN KEY ("source_thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_memory_versions" ADD CONSTRAINT "user_memory_versions_memory_id_user_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."user_memories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_memories_user_scope_idx" ON "user_memories" USING btree ("user_id","scope","workspace_id");--> statement-breakpoint
CREATE INDEX "user_memories_source_thread_idx" ON "user_memories" USING btree ("source_thread_id");--> statement-breakpoint
CREATE INDEX "user_memory_versions_memory_replaced_idx" ON "user_memory_versions" USING btree ("memory_id","replaced_at");