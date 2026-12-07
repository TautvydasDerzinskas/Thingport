-- A model's pages on other sites, beside the source it was imported from.

-- CreateTable
CREATE TABLE "PrintSiteLink" (
    "id" TEXT NOT NULL,
    "printId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "addedBy" TEXT NOT NULL DEFAULT 'owner',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrintSiteLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrintSiteLink_printId_provider_externalId_key" ON "PrintSiteLink"("printId", "provider", "externalId");

-- AddForeignKey
ALTER TABLE "PrintSiteLink" ADD CONSTRAINT "PrintSiteLink_printId_fkey" FOREIGN KEY ("printId") REFERENCES "Print"("id") ON DELETE CASCADE ON UPDATE CASCADE;
