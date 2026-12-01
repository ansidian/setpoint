ALTER TABLE `alfred_turns` ADD `trail` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `alfred_turns` ADD `stopped` integer DEFAULT false NOT NULL;