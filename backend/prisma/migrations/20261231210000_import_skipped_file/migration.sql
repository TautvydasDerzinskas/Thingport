-- A site's file an import left out, and why, listed on the finished job.
CREATE TABLE "ImportSkippedFile" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "printId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "size" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportSkippedFile_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ImportSkippedFile_jobId_idx" ON "ImportSkippedFile"("jobId");

ALTER TABLE "ImportSkippedFile" ADD CONSTRAINT "ImportSkippedFile_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
