-- Where an import found a supporting file on the model's site (Q8); null for every file before it.
ALTER TABLE "PrintFile" ADD COLUMN "importedFrom" TEXT;
