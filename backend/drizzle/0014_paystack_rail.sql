ALTER TABLE "tenant_collection_accounts" ALTER COLUMN "shortcode" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_collection_accounts" ADD COLUMN "paystack_secret_key_enc" text;--> statement-breakpoint
ALTER TABLE "tenant_collection_accounts" ADD COLUMN "paystack_secret_key_last4" text;--> statement-breakpoint
ALTER TABLE "tenant_collection_accounts" ADD COLUMN "paystack_webhook_secret_enc" text;--> statement-breakpoint
ALTER TABLE "tenant_collection_accounts" ADD CONSTRAINT "collection_accounts_shortcode_ck" CHECK ("tenant_collection_accounts"."type" = 'paystack' or "tenant_collection_accounts"."shortcode" is not null);