-- Staff curation of topics: recommended ones lead the public trending list; official ones carry a mark on their page.
ALTER TABLE topics ADD COLUMN recommended_at INTEGER;
ALTER TABLE topics ADD COLUMN official INTEGER NOT NULL DEFAULT 0;
CREATE INDEX topics_recommended ON topics (recommended_at DESC, tag DESC) WHERE recommended_at IS NOT NULL;
CREATE INDEX topics_official ON topics (tag) WHERE official = 1;
