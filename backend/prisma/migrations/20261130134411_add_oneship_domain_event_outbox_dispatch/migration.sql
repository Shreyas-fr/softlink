-- AlterTable
ALTER TABLE "DomainEventLog" ADD COLUMN     "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dispatchClaimedAt" TIMESTAMP(3),
ADD COLUMN     "dispatchedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "DomainEventLog_dispatchedAt_createdAt_idx" ON "DomainEventLog"("dispatchedAt", "createdAt");
