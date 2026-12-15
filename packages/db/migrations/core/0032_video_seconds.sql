-- Length of a generated video in seconds (POST /ai/videos `seconds`); null = config creation.video.seconds.
ALTER TABLE ai_generations ADD COLUMN seconds INTEGER;
