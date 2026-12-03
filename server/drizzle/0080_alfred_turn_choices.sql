ALTER TABLE `alfred_turns` ADD `choices` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `alfred_turns` ADD `pressed` integer DEFAULT false NOT NULL;