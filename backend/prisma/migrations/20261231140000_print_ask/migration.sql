-- An unprinted model downloaded or opened in a slicer asks on its page whether it got printed.
ALTER TABLE "Print" ADD COLUMN "printAskAt" TIMESTAMP(3);
ALTER TABLE "Print" ADD COLUMN "printAskKind" TEXT;
