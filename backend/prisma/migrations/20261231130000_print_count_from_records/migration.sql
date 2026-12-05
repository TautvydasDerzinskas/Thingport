-- The printer a record names from the printer catalogue, and the colour of its filament.
ALTER TABLE "PrintRecord" ADD COLUMN "printerId" TEXT;
ALTER TABLE "PrintRecord" ADD COLUMN "filamentColor" TEXT;

-- The count used to include downloads and slicer opens. A model counted that way keeps being printed, as one record
-- dated by its last download or slicer open. The last uses are worked out once, as Activity has no index by model.
WITH last_use AS (
  SELECT a."printId", a."userId", max(a."createdAt") AS "at"
  FROM "Activity" a
  WHERE a."printId" IS NOT NULL AND a."kind" IN ('download', 'slicer')
  GROUP BY a."printId", a."userId"
)
INSERT INTO "PrintRecord" ("id", "printId", "printedOn", "quantity")
SELECT
  'c' || substr(md5(random()::text || p."id"), 1, 24),
  p."id",
  COALESCE(l."at", p."createdAt")::date,
  1
FROM "Print" p
LEFT JOIN last_use l ON l."printId" = p."id" AND l."userId" = p."userId"
WHERE p."printCount" > 0 AND NOT EXISTS (SELECT 1 FROM "PrintRecord" r WHERE r."printId" = p."id");

-- From now on the count is the copies its records hold, and nothing else.
UPDATE "Print" p
SET "printCount" = COALESCE((SELECT sum(r."quantity") FROM "PrintRecord" r WHERE r."printId" = p."id"), 0)
WHERE p."printCount" <> COALESCE((SELECT sum(r."quantity") FROM "PrintRecord" r WHERE r."printId" = p."id"), 0);
