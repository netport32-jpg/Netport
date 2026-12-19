ALTER TABLE "platform_receiving_settings" ADD COLUMN "paystack_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ADD COLUMN "paystack_secret_enc" text;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ADD COLUMN "paystack_secret_last4" text;