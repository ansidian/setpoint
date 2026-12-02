PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_notifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`click` text,
	`dedupe` text,
	`state` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	CONSTRAINT "notifications_kind" CHECK("__new_notifications"."kind" in ('reminder', 'time_to_leave', 'reconnect', 'mail', 'test', 'check_in')),
	CONSTRAINT "notifications_state" CHECK("__new_notifications"."state" in ('sent', 'failed', 'skipped'))
);
--> statement-breakpoint
INSERT INTO `__new_notifications`("id", "kind", "title", "body", "click", "dedupe", "state", "error", "created_at") SELECT "id", "kind", "title", "body", "click", "dedupe", "state", "error", "created_at" FROM `notifications`;--> statement-breakpoint
DROP TABLE `notifications`;--> statement-breakpoint
ALTER TABLE `__new_notifications` RENAME TO `notifications`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_dedupe_unique` ON `notifications` (`dedupe`);