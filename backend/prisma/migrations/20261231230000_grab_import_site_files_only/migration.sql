-- A model waiting for Grab only to have its missing site files restored: the visit adds no print profile as a plate.
ALTER TABLE "GrabImport" ADD COLUMN "siteFilesOnly" BOOLEAN NOT NULL DEFAULT false;
