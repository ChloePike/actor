-- AI creation tools, second part (domain/creation): videos and Character looks join the pictures in ai_generations.
--   kind 'video': one video; frame_key is the scanned picture it starts from (source_key, or a generated one) and
--     provider_job the provider's video id while the job polls it. Points: creation.video_points.
--   kind 'look': candidate reference pictures of character_id, paid by its owner (character.generation_points.image).
-- source_key: one of the requester's own scanned pictures, a reference for image-to-image or the video's first frame.
ALTER TABLE ai_generations ADD COLUMN kind TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'video', 'look'));
ALTER TABLE ai_generations ADD COLUMN source_key TEXT;
ALTER TABLE ai_generations ADD COLUMN frame_key TEXT;
ALTER TABLE ai_generations ADD COLUMN provider_job TEXT;
