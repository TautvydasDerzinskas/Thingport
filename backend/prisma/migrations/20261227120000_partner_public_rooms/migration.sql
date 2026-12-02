-- Partners' public rooms, as their hosts list them, joins of them not answered yet, and when a room's history got here.

-- AlterTable
ALTER TABLE "ChatMember" ADD COLUMN "joinAskedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "receivedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "RemoteRoom" (
    "id" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "apId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "memberCount" INTEGER NOT NULL DEFAULT 0,
    "listed" BOOLEAN NOT NULL DEFAULT true,
    "hostUpdatedAt" TIMESTAMP(3) NOT NULL,
    "goneAt" TIMESTAMP(3),

    CONSTRAINT "RemoteRoom_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatMessage_chatId_receivedAt_idx" ON "ChatMessage"("chatId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RemoteRoom_apId_key" ON "RemoteRoom"("apId");

-- CreateIndex
CREATE INDEX "RemoteRoom_peerId_idx" ON "RemoteRoom"("peerId");

-- AddForeignKey
ALTER TABLE "RemoteRoom" ADD CONSTRAINT "RemoteRoom_peerId_fkey" FOREIGN KEY ("peerId") REFERENCES "Peer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
