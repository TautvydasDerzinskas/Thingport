-- The name a keyed plate upload first saved its plate as, so a retry answers with it after a rename. Older receipts
-- have none and answer with the plate's name now.
ALTER TABLE "PlateUploadAttempt" ADD COLUMN "filename" TEXT;
