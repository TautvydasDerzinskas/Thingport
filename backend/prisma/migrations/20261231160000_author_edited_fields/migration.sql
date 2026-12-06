-- An author's name, bio and links, once edited on their page: imports keep the edit.
-- AlterTable
ALTER TABLE "Author" ADD COLUMN     "bioEdited" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "linksEdited" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "nameEdited" BOOLEAN NOT NULL DEFAULT false;