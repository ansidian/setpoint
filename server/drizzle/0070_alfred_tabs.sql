CREATE TABLE `alfred_tabs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conversation_id` integer NOT NULL,
	`opened_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alfred_tabs_conversation_id_unique` ON `alfred_tabs` (`conversation_id`);