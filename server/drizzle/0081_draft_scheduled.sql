ALTER TABLE `drafts` ADD `scheduled` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- A hold already there is Send later's when its moment is further ahead than Send's own six seconds.
UPDATE `drafts` SET `scheduled` = true WHERE `send_state` = 'held' AND `send_at` > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+6 seconds');
