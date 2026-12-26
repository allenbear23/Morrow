-- Store per-item synced timetable task records on google_classroom_items
-- so admins can inspect exactly which timetable entries were added from each post.

ALTER TABLE google_classroom_items
  ADD COLUMN synced_tasks_json TEXT NOT NULL DEFAULT '[]';
