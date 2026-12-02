-- A full Todoist sync once, so tasks with no date, which syncs left out before, arrive; an
-- incremental poll returns a task only when it changes. Its completed-list and activity cursors stay.
DELETE FROM `sync_cursors` WHERE `scope` = '' AND `source_id` IN (SELECT `id` FROM `sources` WHERE `provider` = 'todoist');
