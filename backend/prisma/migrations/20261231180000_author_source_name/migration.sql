-- The name the site gives an author, kept for matching models that know them only by name once their shown name is
-- edited. Until now the stored name was the site's, unless it had been edited.
-- AlterTable
ALTER TABLE "Author" ADD COLUMN     "sourceName" TEXT;

UPDATE "Author" SET "sourceName" = "name" WHERE NOT "nameEdited";
