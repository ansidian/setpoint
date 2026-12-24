-- The Inbox's colour is Setpoint's own: Todoist refuses changes to its Inbox. One still failed or
-- waiting becomes that colour (the mirror already shows it), and its change is settled with its job,
-- so it no longer holds the project's sync.
ALTER TABLE `todoist_projects` ADD `own_colour` text;--> statement-breakpoint
UPDATE `todoist_projects` SET `own_colour` = `colour` WHERE `inbox` = 1 AND `id` IN (SELECT `target_id` FROM `commands` WHERE `target` = 'project' AND `kind` = 'project_colour' AND `state` IN ('pending', 'failed'));--> statement-breakpoint
UPDATE `jobs` SET `state` = 'done', `finished_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), `lease_until` = NULL WHERE `state` IN ('queued', 'running') AND `command_id` IN (SELECT `id` FROM `commands` WHERE `target` = 'project' AND `kind` = 'project_colour' AND `state` IN ('pending', 'failed') AND `target_id` IN (SELECT `id` FROM `todoist_projects` WHERE `inbox` = 1));--> statement-breakpoint
UPDATE `commands` SET `state` = 'reverted', `settled_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `target` = 'project' AND `kind` = 'project_colour' AND `state` IN ('pending', 'failed') AND `target_id` IN (SELECT `id` FROM `todoist_projects` WHERE `inbox` = 1);
