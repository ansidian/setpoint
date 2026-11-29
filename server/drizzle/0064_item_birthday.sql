ALTER TABLE `items` ADD `birthday` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Added by hand: rows synced before this column. Google's birthdays are its only read-only events
-- that repeat yearly all day; Google expands an all-day series, so its occurrences follow it.
UPDATE `items` SET `birthday` = 1 WHERE `read_only` = 1 AND `all_day` = 1 AND `recurrence` LIKE '%FREQ=YEARLY%';--> statement-breakpoint
UPDATE `items` SET `birthday` = 1 WHERE `read_only` = 1 AND `recurring_item_id` IN (SELECT `id` FROM `items` WHERE `birthday` = 1);
