CREATE TABLE "chat_activity" (
	"message_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"team_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"thread_origin" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_activity_sent_user_idx" ON "chat_activity" USING btree ("sent_at","user_id");--> statement-breakpoint
CREATE INDEX "chat_activity_user_sent_idx" ON "chat_activity" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "chat_activity_thread_sent_idx" ON "chat_activity" USING btree ("thread_id","sent_at");--> statement-breakpoint
-- Messages that already exist. Only conversations a person started: earlier
-- messages cannot tell a person's turn from a system-started one anywhere else.
INSERT INTO "chat_activity" ("message_id", "user_id", "thread_id", "team_id", "workspace_id", "thread_origin", "sent_at")
SELECT m."id", m."created_by", m."thread_id", m."team_id", m."workspace_id", t."origin", m."created_at"
FROM "messages" m
JOIN "threads" t ON t."id" = m."thread_id"
WHERE m."role" = 'user' AND m."created_by" IS NOT NULL AND t."origin" = 'user'
ON CONFLICT ("message_id") DO NOTHING;
