-- Explore "Nearby": published posts with a picked place, read by a bounding box around the viewer.
CREATE INDEX posts_geo ON posts (lat, lng) WHERE lat IS NOT NULL AND status = 'published';
