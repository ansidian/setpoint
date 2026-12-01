CREATE TABLE `alfred_check_ins` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conversation_id` integer,
	`run_conversation_id` integer,
	`title` text NOT NULL,
	`what` text NOT NULL,
	`asked` text NOT NULL,
	`asked_at` text NOT NULL,
	`note` text NOT NULL,
	`source_ids` text DEFAULT '[]' NOT NULL,
	`item_sources` text DEFAULT '[]' NOT NULL,
	`due_at` text NOT NULL,
	`status` text DEFAULT 'upcoming' NOT NULL,
	`closed_as` text,
	`ran_at` text,
	`closed_at` text,
	`finding` text,
	`error` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`run_conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "alfred_check_ins_status" CHECK("alfred_check_ins"."status" in ('upcoming', 'ready', 'closed')),
	CONSTRAINT "alfred_check_ins_closed_as" CHECK("alfred_check_ins"."closed_as" is null or "alfred_check_ins"."closed_as" in ('done', 'read', 'quiet'))
);
--> statement-breakpoint
CREATE INDEX `alfred_check_ins_due` ON `alfred_check_ins` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `alfred_check_ins_conversation` ON `alfred_check_ins` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `alfred_check_ins_run` ON `alfred_check_ins` (`run_conversation_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`source_id` integer,
	`command_id` integer,
	`message_id` integer,
	`news_source_id` integer,
	`draft_id` integer,
	`state` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`run_at` text NOT NULL,
	`lease_until` text,
	`last_error` text,
	`last_error_at` text,
	`created_at` text NOT NULL,
	`finished_at` text,
	`again` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`command_id`) REFERENCES `commands`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`news_source_id`) REFERENCES `news_sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`draft_id`) REFERENCES `drafts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "jobs_kind" CHECK("__new_jobs"."kind" in ('sync', 'sweep', 'push', 'command', 'triage', 'extract', 'news', 'news_sort', 'jobs_read', 'search_terms', 'mailpieces', 'send', 'check_in')),
	CONSTRAINT "jobs_state" CHECK("__new_jobs"."state" in ('queued', 'running', 'done', 'failed'))
);
--> statement-breakpoint
INSERT INTO `__new_jobs`("id", "kind", "key", "source_id", "command_id", "message_id", "news_source_id", "draft_id", "state", "attempts", "run_at", "lease_until", "last_error", "last_error_at", "created_at", "finished_at", "again") SELECT "id", "kind", "key", "source_id", "command_id", "message_id", "news_source_id", "draft_id", "state", "attempts", "run_at", "lease_until", "last_error", "last_error_at", "created_at", "finished_at", "again" FROM `jobs`;--> statement-breakpoint
DROP TABLE `jobs`;--> statement-breakpoint
ALTER TABLE `__new_jobs` RENAME TO `jobs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_active_key` ON `jobs` (`key`) WHERE "jobs"."state" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX `jobs_due` ON `jobs` (`state`,`run_at`);--> statement-breakpoint
ALTER TABLE `alfred_conversations` ADD `name` text;--> statement-breakpoint
ALTER TABLE `alfred_conversations` ADD `archived_at` text;