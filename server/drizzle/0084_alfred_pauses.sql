CREATE TABLE `alfred_pauses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ask_id` text,
	`conversation_id` integer,
	`tool` text NOT NULL,
	`line` text NOT NULL,
	`created_at` text NOT NULL,
	`deadline` text NOT NULL,
	`outcome` text,
	`answered_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `alfred_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "alfred_pauses_outcome" CHECK("alfred_pauses"."outcome" is null or "alfred_pauses"."outcome" in ('allowed', 'denied', 'expired', 'stopped'))
);
--> statement-breakpoint
CREATE INDEX `alfred_pauses_waiting` ON `alfred_pauses` (`outcome`,`deadline`);