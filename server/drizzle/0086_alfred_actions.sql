CREATE TABLE `alfred_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conversation_id` integer NOT NULL,
	`turn_id` integer,
	`ask_id` text,
	`question` text NOT NULL,
	`kind` text NOT NULL,
	`item_kind` text NOT NULL,
	`item_id` integer NOT NULL,
	`command_id` integer NOT NULL,
	`line` text NOT NULL,
	`after` text NOT NULL,
	`inverse` text,
	`undo_command_id` integer,
	`noted` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`turn_id`) REFERENCES `alfred_turns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`command_id`) REFERENCES `commands`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`undo_command_id`) REFERENCES `commands`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "alfred_actions_kind" CHECK("alfred_actions"."kind" in ('create', 'change'))
);
--> statement-breakpoint
CREATE INDEX `alfred_actions_turn` ON `alfred_actions` (`turn_id`);--> statement-breakpoint
CREATE INDEX `alfred_actions_conversation` ON `alfred_actions` (`conversation_id`);--> statement-breakpoint
ALTER TABLE `alfred_turns` ADD `failed` integer DEFAULT false NOT NULL;