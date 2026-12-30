-- A time an API client proposed. The scheduler never reads this column;
-- only a signed-in session can put a delivery on the clock.
ALTER TABLE `drafts` ADD COLUMN `proposed_at` integer;
