-- An author's page on the provider, apart from the links an admin can edit.
ALTER TABLE "Author" ADD COLUMN "profileUrl" TEXT;

-- Imports have always put that page first in an author's links, so it's taken from there. Not for MakerWorld, whose
-- links are the creator's bio's (its page is built from their id), or OwlCad, which keeps no page for a creator: its
-- one link is where the model came from. Links edited on the author's page arrive in the same release as this, so none
-- have been edited yet where it runs.
UPDATE "Author"
SET "profileUrl" = links[1]
WHERE provider NOT IN ('makerworld', 'owlcad')
  AND links[1] LIKE 'http%';
