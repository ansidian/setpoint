-- A calendar's event labels, the colours its events take (domain/colours.ts EventLabels).
ALTER TABLE `calendars` ADD `event_labels` text;--> statement-breakpoint
ALTER TABLE `calendars` ADD `labels_read` integer DEFAULT false NOT NULL;