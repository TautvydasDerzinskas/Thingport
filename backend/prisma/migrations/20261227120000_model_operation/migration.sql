-- The journal of operations on a model's files (src/modelFiles/journal.ts).

-- CreateEnum
CREATE TYPE "ModelOperationStatus" AS ENUM ('RUNNING', 'COMMITTED', 'ABORTED');

-- CreateTable
CREATE TABLE "ModelOperation" (
    "id" TEXT NOT NULL,
    "printId" TEXT,
    "userId" TEXT,
    "kind" TEXT NOT NULL,
    "status" "ModelOperationStatus" NOT NULL DEFAULT 'RUNNING',
    "bootId" TEXT NOT NULL,
    "clientKey" TEXT,
    "entries" JSONB NOT NULL DEFAULT '[]',
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "ModelOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ModelOperation_clientKey_key" ON "ModelOperation"("clientKey");

-- CreateIndex
CREATE INDEX "ModelOperation_status_bootId_idx" ON "ModelOperation"("status", "bootId");

-- CreateIndex
CREATE INDEX "ModelOperation_settledAt_idx" ON "ModelOperation"("settledAt");
