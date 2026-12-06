-- Print requests: entries that open their model to the people they reach, and who lets those people change theirs.

-- AlterTable
ALTER TABLE "ToolSharedData" ADD COLUMN "lends" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ToolHelpers" (
    "toolId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ToolHelpers_pkey" PRIMARY KEY ("toolId","userId")
);

-- CreateIndex
CREATE INDEX "ToolHelpers_userId_idx" ON "ToolHelpers"("userId");

-- AddForeignKey
ALTER TABLE "ToolHelpers" ADD CONSTRAINT "ToolHelpers_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolHelpers" ADD CONSTRAINT "ToolHelpers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
