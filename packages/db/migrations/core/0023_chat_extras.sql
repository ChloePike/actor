-- Asset requests for a video: what was asked for, and the provider's video once it started rendering (a request with
-- a video is polled by character.video and never claimed again)
ALTER TABLE chat_asset_generations ADD COLUMN kind TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'video'));
ALTER TABLE chat_asset_generations ADD COLUMN video_id TEXT;

-- Read receipts, reciprocal like show_online: off = others do not see when I read, and I do not see when they do
ALTER TABLE accounts ADD COLUMN read_receipts INTEGER NOT NULL DEFAULT 1;
