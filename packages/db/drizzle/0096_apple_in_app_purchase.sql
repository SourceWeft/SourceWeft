CREATE TABLE "billing_apple_accounts" (
	"app_account_token" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_apple_accounts_team_id_unique" UNIQUE("team_id")
);
--> statement-breakpoint
CREATE TABLE "billing_apple_subscriptions" (
	"environment" text NOT NULL,
	"original_transaction_id" text NOT NULL,
	"team_id" text NOT NULL,
	"next_check_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_apple_subscriptions_environment_original_transaction_id_pk" PRIMARY KEY("environment","original_transaction_id"),
	CONSTRAINT "billing_apple_subscriptions_environment_check" CHECK ("billing_apple_subscriptions"."environment" in ('production', 'sandbox'))
);
--> statement-breakpoint
ALTER TABLE "billing_orders" DROP CONSTRAINT "billing_orders_provider_check";--> statement-breakpoint
ALTER TABLE "billing_webhook_events" DROP CONSTRAINT "billing_webhook_events_provider_check";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_provider_check";--> statement-breakpoint
CREATE INDEX "billing_apple_subscriptions_team_idx" ON "billing_apple_subscriptions" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "billing_apple_subscriptions_next_check_idx" ON "billing_apple_subscriptions" USING btree ("next_check_at") WHERE "billing_apple_subscriptions"."next_check_at" is not null;--> statement-breakpoint
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_provider_check" CHECK ("billing_orders"."provider" in ('none', 'creem', 'waffo', 'stripe', 'apple', 'manual'));--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD CONSTRAINT "billing_webhook_events_provider_check" CHECK ("billing_webhook_events"."provider" in ('none', 'creem', 'waffo', 'stripe', 'apple', 'manual'));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_provider_check" CHECK ("subscriptions"."provider" in ('none', 'creem', 'waffo', 'stripe', 'apple', 'manual'));