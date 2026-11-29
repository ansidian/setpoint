-- Written by hand: ntfy is gone. Its token leaves the secrets store before the table's check
-- narrows, and its server and topics leave the stored Notifications settings, which the strict
-- schema would otherwise refuse (and replace with the defaults, switches and all).
DELETE FROM `secrets` WHERE `name` = 'ntfy_token';--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.ntfy_server', '$.topics') WHERE `section` = 'notifications';--> statement-breakpoint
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
	CONSTRAINT "notifications_kind" CHECK("__new_notifications"."kind" in ('reminder', 'time_to_leave', 'reconnect', 'mail', 'test')),
	CONSTRAINT "notifications_state" CHECK("__new_notifications"."state" in ('sent', 'failed', 'skipped'))
);
--> statement-breakpoint
INSERT INTO `__new_notifications`("id", "kind", "title", "body", "click", "dedupe", "state", "error", "created_at") SELECT "id", "kind", "title", "body", "click", "dedupe", "state", "error", "created_at" FROM `notifications`;--> statement-breakpoint
DROP TABLE `notifications`;--> statement-breakpoint
ALTER TABLE `__new_notifications` RENAME TO `notifications`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_dedupe_unique` ON `notifications` (`dedupe`);--> statement-breakpoint
CREATE TABLE `__new_secrets` (
	`name` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "secrets_name" CHECK("__new_secrets"."name" in ('anthropic_api_key', 'openai_api_key', 'places_api_key', 'airnow_api_key'))
);
--> statement-breakpoint
INSERT INTO `__new_secrets`("name", "ciphertext", "updated_at") SELECT "name", "ciphertext", "updated_at" FROM `secrets`;--> statement-breakpoint
DROP TABLE `secrets`;--> statement-breakpoint
ALTER TABLE `__new_secrets` RENAME TO `secrets`;