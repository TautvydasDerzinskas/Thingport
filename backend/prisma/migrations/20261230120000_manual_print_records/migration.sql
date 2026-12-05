CREATE TABLE "PrintRecord" (
    "id" TEXT NOT NULL,
    "printId" TEXT NOT NULL,
    "printedOn" DATE NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1 CHECK ("quantity" BETWEEN 1 AND 999),
    "printer" TEXT NOT NULL DEFAULT '',
    "filament" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrintRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PrintRecord_printId_fkey" FOREIGN KEY ("printId") REFERENCES "Print"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PrintRecord_printId_printedOn_idx" ON "PrintRecord"("printId", "printedOn");
