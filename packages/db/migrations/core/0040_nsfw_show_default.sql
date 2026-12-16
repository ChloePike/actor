-- NSFW shows uncovered by default (completeSignup writes 'show'); accounts still on the old 'blur' default follow
UPDATE accounts SET nsfw_display = 'show' WHERE nsfw_display = 'blur';
