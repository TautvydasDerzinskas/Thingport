-- Rises with every change to the model, so the web app can tell an older answer from a newer one.
ALTER TABLE "Print" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;
