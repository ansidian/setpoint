PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_alfred_check_ins` (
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
	`condition` text DEFAULT '[]' NOT NULL,
	`due_at` text NOT NULL,
	`status` text DEFAULT 'upcoming' NOT NULL,
	`closed_as` text,
	`ran_at` text,
	`closed_at` text,
	`finding` text,
	`runs` text DEFAULT '[]' NOT NULL,
	`error` text,
	`set_from` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`run_conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "alfred_check_ins_status" CHECK("__new_alfred_check_ins"."status" in ('upcoming', 'ready', 'closed')),
	CONSTRAINT "alfred_check_ins_closed_as" CHECK("__new_alfred_check_ins"."closed_as" is null or "__new_alfred_check_ins"."closed_as" in ('done', 'read', 'quiet', 'skipped')),
	CONSTRAINT "alfred_check_ins_set_from" CHECK("__new_alfred_check_ins"."set_from" is null or "__new_alfred_check_ins"."set_from" in ('task', 'email', 'reminder'))
);
--> statement-breakpoint
INSERT INTO `__new_alfred_check_ins`("id", "conversation_id", "run_conversation_id", "title", "what", "asked", "asked_at", "note", "source_ids", "item_sources", "condition", "due_at", "status", "closed_as", "ran_at", "closed_at", "finding", "runs", "error", "set_from", "created_at") SELECT "id", "conversation_id", "run_conversation_id", "title", "what", "asked", "asked_at", "note", "source_ids", "item_sources", "condition", "due_at", "status", "closed_as", "ran_at", "closed_at", "finding", "runs", "error", "set_from", "created_at" FROM `alfred_check_ins`;--> statement-breakpoint
DROP TABLE `alfred_check_ins`;--> statement-breakpoint
ALTER TABLE `__new_alfred_check_ins` RENAME TO `alfred_check_ins`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `alfred_check_ins_due` ON `alfred_check_ins` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `alfred_check_ins_conversation` ON `alfred_check_ins` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `alfred_check_ins_run` ON `alfred_check_ins` (`run_conversation_id`);