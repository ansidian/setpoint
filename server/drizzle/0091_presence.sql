CREATE TABLE `presence` (
	`id` integer PRIMARY KEY NOT NULL,
	`zone` text,
	`zones` text NOT NULL,
	`as_of` text NOT NULL,
	`changed_at` text NOT NULL,
	CONSTRAINT "presence_singleton" CHECK("presence"."id" = 1)
);
