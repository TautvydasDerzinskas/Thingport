-- The import's "Include supporting files" switch, kept on a model waiting for Grab; null leaves it to Grab's own.
ALTER TABLE "GrabImport" ADD COLUMN "includeSupportingFiles" BOOLEAN;
