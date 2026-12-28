CREATE TABLE `invoice` (
	`id` text PRIMARY KEY NOT NULL,
	`number` text NOT NULL,
	`client_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`issued_date` text NOT NULL,
	`due_date` text NOT NULL,
	`payment_method` text,
	`notes` text,
	`status` text DEFAULT 'unpaid' NOT NULL,
	`paid_date` text,
	`income_id` text,
	`deleted_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `invoice_issued_date_idx` ON `invoice` (`issued_date`);--> statement-breakpoint
CREATE INDEX `invoice_client_idx` ON `invoice` (`client_id`);--> statement-breakpoint
CREATE INDEX `invoice_status_idx` ON `invoice` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `invoice_number_live_idx` ON `invoice` (`number`) WHERE "invoice"."deleted_at" IS NULL;