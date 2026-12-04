-- Automatic memory extraction is being switched on for the first time. Move
-- every chat's floor to now, so nothing said before the privacy notice and the
-- settings switch were available is ever sent for extraction.
UPDATE "threads" SET "memory_extract_after" = now();
