-- Calendars and events keep Google's own colours. A calendar's swatch becomes the nearest of Google's
-- 24 (sync reads Google's own on its next pass); an event's becomes the colour of the colorId Setpoint
-- wrote for it.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_calendars` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`provider_id` text NOT NULL,
	`account_id` integer,
	`name` text NOT NULL,
	`colour` text,
	`position` integer NOT NULL,
	`visible` integer DEFAULT true NOT NULL,
	`listed` integer DEFAULT true NOT NULL,
	`access_role` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "calendars_provider_kind" CHECK("__new_calendars"."provider" in ('google', 'todoist')),
	CONSTRAINT "calendars_colour" CHECK("__new_calendars"."colour" is null or "__new_calendars"."colour" in ('radicchio', 'tangerine', 'citron', 'basil', 'blueberry', 'grape', 'cherry_blossom', 'pumpkin', 'avocado', 'eucalyptus', 'lavender', 'cocoa', 'tomato', 'mango', 'pistachio', 'peacock', 'wisteria', 'graphite', 'flamingo', 'banana', 'sage', 'cobalt', 'amethyst', 'birch') or "__new_calendars"."colour" glob '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')
);
--> statement-breakpoint
INSERT INTO `__new_calendars`("id", "provider", "provider_id", "account_id", "name", "colour", "position", "visible", "listed", "access_role") SELECT "id", "provider", "provider_id", "account_id", "name", CASE "colour" WHEN 'ink2' THEN 'graphite' WHEN 'ink3' THEN 'graphite' WHEN 'cool' THEN 'peacock' WHEN 'warm' THEN 'mango' WHEN 'caution' THEN 'pumpkin' WHEN 'comf' THEN 'eucalyptus' WHEN 'good' THEN 'basil' WHEN 'sun' THEN 'citron' WHEN 'alert' THEN 'flamingo' WHEN 'violet' THEN 'wisteria' WHEN 'cyan' THEN 'eucalyptus' ELSE "colour" END, "position", "visible", "listed", "access_role" FROM `calendars`;--> statement-breakpoint
DROP TABLE `calendars`;--> statement-breakpoint
ALTER TABLE `__new_calendars` RENAME TO `calendars`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `calendars_account_provider` ON `calendars` (`account_id`,`provider`,`provider_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendars_provider` ON `calendars` (`provider`,`provider_id`) WHERE "calendars"."account_id" is null;--> statement-breakpoint
UPDATE `items` SET `colour` = CASE `colour` WHEN 'ink2' THEN 'graphite' WHEN 'ink3' THEN 'graphite' WHEN 'cool' THEN 'blueberry' WHEN 'warm' THEN 'tangerine' WHEN 'caution' THEN 'tangerine' WHEN 'comf' THEN 'sage' WHEN 'good' THEN 'basil' WHEN 'sun' THEN 'banana' WHEN 'alert' THEN 'tomato' WHEN 'violet' THEN 'grape' WHEN 'cyan' THEN 'peacock' ELSE `colour` END WHERE `colour` IS NOT NULL;--> statement-breakpoint
-- Changes still waiting for a provider carry the old names in what they ask and what Move back restores.
UPDATE `commands` SET `payload` = replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`payload`, '"colour":"ink2"', '"colour":"graphite"'), '"colour":"ink3"', '"colour":"graphite"'), '"colour":"cool"', '"colour":"peacock"'), '"colour":"warm"', '"colour":"mango"'), '"colour":"caution"', '"colour":"pumpkin"'), '"colour":"comf"', '"colour":"eucalyptus"'), '"colour":"good"', '"colour":"basil"'), '"colour":"sun"', '"colour":"citron"'), '"colour":"alert"', '"colour":"flamingo"'), '"colour":"violet"', '"colour":"wisteria"'), '"colour":"cyan"', '"colour":"eucalyptus"'), `previous` = replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`previous`, '"colour":"ink2"', '"colour":"graphite"'), '"colour":"ink3"', '"colour":"graphite"'), '"colour":"cool"', '"colour":"peacock"'), '"colour":"warm"', '"colour":"mango"'), '"colour":"caution"', '"colour":"pumpkin"'), '"colour":"comf"', '"colour":"eucalyptus"'), '"colour":"good"', '"colour":"basil"'), '"colour":"sun"', '"colour":"citron"'), '"colour":"alert"', '"colour":"flamingo"'), '"colour":"violet"', '"colour":"wisteria"'), '"colour":"cyan"', '"colour":"eucalyptus"') WHERE `kind` = 'calendar_colour' AND `state` IN ('pending', 'failed');--> statement-breakpoint
UPDATE `commands` SET `payload` = replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`payload`, '"colour":"ink2"', '"colour":"graphite"'), '"colour":"ink3"', '"colour":"graphite"'), '"colour":"cool"', '"colour":"blueberry"'), '"colour":"warm"', '"colour":"tangerine"'), '"colour":"caution"', '"colour":"tangerine"'), '"colour":"comf"', '"colour":"sage"'), '"colour":"good"', '"colour":"basil"'), '"colour":"sun"', '"colour":"banana"'), '"colour":"alert"', '"colour":"tomato"'), '"colour":"violet"', '"colour":"grape"'), '"colour":"cyan"', '"colour":"peacock"'), `previous` = replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`previous`, '"colour":"ink2"', '"colour":"graphite"'), '"colour":"ink3"', '"colour":"graphite"'), '"colour":"cool"', '"colour":"blueberry"'), '"colour":"warm"', '"colour":"tangerine"'), '"colour":"caution"', '"colour":"tangerine"'), '"colour":"comf"', '"colour":"sage"'), '"colour":"good"', '"colour":"basil"'), '"colour":"sun"', '"colour":"banana"'), '"colour":"alert"', '"colour":"tomato"'), '"colour":"violet"', '"colour":"grape"'), '"colour":"cyan"', '"colour":"peacock"') WHERE `target` = 'item' AND `state` IN ('pending', 'failed');
