-- DropIndex
DROP INDEX "outbox_events_publishedAt_createdAt_idx";

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "claimedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "outbox_events_publishedAt_claimedAt_createdAt_idx" ON "outbox_events"("publishedAt", "claimedAt", "createdAt");
