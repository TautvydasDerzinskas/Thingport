-- Raised by every write to an author, as part of it: of two copies of an author, the page keeps the one with the
-- higher, in whatever order they come. Unlike updatedAt, which is stamped as a write is prepared, it follows the order
-- writes commit in, and two writes never share one.
-- AlterTable
ALTER TABLE "Author" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;
