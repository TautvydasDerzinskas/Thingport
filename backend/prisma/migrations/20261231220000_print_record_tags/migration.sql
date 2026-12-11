-- AlterTable
ALTER TABLE "PrintRecord" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "PrintRecord_tags_idx" ON "PrintRecord" USING GIN ("tags");
