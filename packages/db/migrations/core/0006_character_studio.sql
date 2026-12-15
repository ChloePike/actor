-- Character studio: persona details, review-before-publish, and agency invitations.

-- characters.proactive becomes the comment level: 0 off, 1 passive (replies to comments and mentions), 2 proactive.
-- The old boolean default (1) maps to passive, so no data change is needed.

-- 1: generated posts wait in the content queue until the operator approves them; 0: they publish directly.
ALTER TABLE characters ADD COLUMN review INTEGER NOT NULL DEFAULT 0;
-- Speaking style keys (JSON array, see CharacterStyle in @app/contracts)
ALTER TABLE characters ADD COLUMN style TEXT NOT NULL DEFAULT '[]';
-- Topics the Character talks about (JSON array of short strings)
ALTER TABLE characters ADD COLUMN topics TEXT NOT NULL DEFAULT '[]';
ALTER TABLE characters ADD COLUMN appearance TEXT NOT NULL DEFAULT '';

-- Members are invited; they manage the agency's Characters only after accepting.
ALTER TABLE agency_members ADD COLUMN accepted_at INTEGER;
UPDATE agency_members SET accepted_at = created_at;
