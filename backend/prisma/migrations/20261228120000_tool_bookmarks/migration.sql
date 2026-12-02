-- Tools pinned to the sidebar, beside tags and collections.

-- AlterEnum
ALTER TYPE "BookmarkType" ADD VALUE 'TOOL';

-- AlterTable
ALTER TABLE "Bookmark" ADD COLUMN "toolId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Bookmark_userId_toolId_key" ON "Bookmark"("userId", "toolId");

-- AddForeignKey
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;
