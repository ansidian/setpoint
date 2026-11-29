CREATE TABLE `after_rule_hits` (
	`rule_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `after_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `after_rule_hits_pair` ON `after_rule_hits` (`rule_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `after_rule_hits_message` ON `after_rule_hits` (`message_id`);--> statement-breakpoint
CREATE TABLE `after_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lane` text NOT NULL,
	`kind` text,
	`enabled` integer DEFAULT true NOT NULL,
	`mark_read` integer DEFAULT false NOT NULL,
	`trash` text DEFAULT 'never' NOT NULL,
	`changed_at` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "after_rules_lane" CHECK("after_rules"."lane" in ('noise', 'fyi')),
	CONSTRAINT "after_rules_kind" CHECK("after_rules"."kind" is null or "after_rules"."kind" in ('deliveries', 'money', 'career', 'security', 'updates', 'people', 'other')),
	CONSTRAINT "after_rules_noise" CHECK("after_rules"."lane" <> 'noise' or "after_rules"."kind" is null),
	CONSTRAINT "after_rules_trash" CHECK("after_rules"."trash" in ('never', 'now', '15m', '1h', '1d', '1w')),
	CONSTRAINT "after_rules_acts" CHECK("after_rules"."mark_read" or "after_rules"."trash" <> 'never')
);
--> statement-breakpoint
-- Written by hand: drizzle-kit quotes the expression as a column. One rule per lane and kind, any kind included.
CREATE UNIQUE INDEX `after_rules_pair` ON `after_rules` (`lane`, coalesce(`kind`, ''));--> statement-breakpoint
ALTER TABLE `messages` ADD `trash_due_after` integer DEFAULT false NOT NULL;