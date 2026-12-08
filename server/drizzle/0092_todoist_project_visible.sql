-- Calendars' Todoist row shows and hides tasks by project. Todoist hidden as a whole becomes every
-- project hidden, and its calendar's own checkbox goes back on: the projects say what shows now.
ALTER TABLE `todoist_projects` ADD `visible` integer DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE `todoist_projects` SET `visible` = 0 WHERE EXISTS (SELECT 1 FROM `calendars` WHERE `provider` = 'todoist' AND `visible` = 0);--> statement-breakpoint
UPDATE `calendars` SET `visible` = 1 WHERE `provider` = 'todoist';
