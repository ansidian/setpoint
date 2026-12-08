-- Calendar sets: named choices of which calendars and Todoist projects show, picked from the Calendars menu.
CREATE TABLE `calendar_sets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`position` integer NOT NULL,
	`hidden_calendars` text NOT NULL,
	`hidden_projects` text NOT NULL,
	`calendar_id` integer,
	`project` text,
	`zone` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_sets_name` ON `calendar_sets` (lower("name"));