-- Explore "Characters" tab: public, active Characters by follower count; cursor = (followers, id)
CREATE INDEX accounts_character_rank ON accounts (followers DESC, id DESC) WHERE kind = 'character' AND status = 'active' AND is_private = 0;
