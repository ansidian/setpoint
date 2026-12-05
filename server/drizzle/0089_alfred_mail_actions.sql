PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_alfred_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conversation_id` integer NOT NULL,
	`turn_id` integer,
	`ask_id` text,
	`question` text NOT NULL,
	`kind` text NOT NULL,
	`item_kind` text,
	`item_id` integer,
	`occurrence_start` text,
	`command_id` integer,
	`line` text NOT NULL,
	`after` text NOT NULL,
	`inverse` text,
	`undo_command_id` integer,
	`undone_at` text,
	`noted` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`turn_id`) REFERENCES `alfred_turns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`command_id`) REFERENCES `commands`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`undo_command_id`) REFERENCES `commands`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "alfred_actions_kind" CHECK("__new_alfred_actions"."kind" in ('create', 'change', 'complete', 'delete', 'fix', 'mail'))
);
--> statement-breakpoint
INSERT INTO `__new_alfred_actions`("id", "conversation_id", "turn_id", "ask_id", "question", "kind", "item_kind", "item_id", "occurrence_start", "command_id", "line", "after", "inverse", "undo_command_id", "undone_at", "noted", "created_at") SELECT "id", "conversation_id", "turn_id", "ask_id", "question", "kind", "item_kind", "item_id", "occurrence_start", "command_id", "line", "after", "inverse", "undo_command_id", "undone_at", "noted", "created_at" FROM `alfred_actions`;--> statement-breakpoint
DROP TABLE `alfred_actions`;--> statement-breakpoint
ALTER TABLE `__new_alfred_actions` RENAME TO `alfred_actions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `alfred_actions_turn` ON `alfred_actions` (`turn_id`);--> statement-breakpoint
CREATE INDEX `alfred_actions_conversation` ON `alfred_actions` (`conversation_id`);--> statement-breakpoint
ALTER TABLE `alfred_turns` ADD `mail` text DEFAULT '[]' NOT NULL;