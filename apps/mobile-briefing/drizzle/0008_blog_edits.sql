CREATE TABLE `blog_edits` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`origin` text NOT NULL,
	`content_id` text NOT NULL,
	`paragraph_id` text NOT NULL,
	`base_revision` text NOT NULL,
	`before` text NOT NULL,
	`text` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text,
	`result_revision` text,
	`error_code` text,
	`warning` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `blog_edits_owner_key` ON `blog_edits` (`owner_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `blog_edits_pending` ON `blog_edits` (`content_id`,`paragraph_id`) WHERE status='queued';--> statement-breakpoint
CREATE INDEX `blog_edits_status` ON `blog_edits` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `blog_edits_content` ON `blog_edits` (`content_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `blog_outlines` (
	`content_id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`revision` text NOT NULL,
	`paragraphs` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `sources` ADD `blog_edits_at` text;