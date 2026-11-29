-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mfaLastUsedStep" INTEGER,
ADD COLUMN     "mfaRecoveryCodeHashes" JSONB;

-- CreateTable
CREATE TABLE "ShipmentComplianceSnapshot" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "corridor" TEXT NOT NULL,
    "rulePackId" TEXT NOT NULL,
    "rulePackVersion" TEXT NOT NULL,
    "evaluatorVersion" TEXT NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evaluatedBy" TEXT,
    "overallStatus" TEXT NOT NULL,
    "complianceScore" INTEGER NOT NULL,
    "findingsJson" JSONB NOT NULL,
    "documentManifestJson" JSONB NOT NULL,
    "referenceDataVersionsJson" JSONB NOT NULL,
    "disclaimer" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentComplianceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceFindingOverride" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "snapshotId" TEXT,
    "ruleId" TEXT NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "originalStatus" TEXT NOT NULL,
    "originalFindingJson" JSONB NOT NULL,
    "overrideDecision" TEXT NOT NULL,
    "justification" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "reviewerRole" TEXT NOT NULL,
    "reviewerOrgId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComplianceFindingOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShipmentComplianceSnapshot_orgId_shipmentId_evaluatedAt_idx" ON "ShipmentComplianceSnapshot"("orgId", "shipmentId", "evaluatedAt");

-- CreateIndex
CREATE INDEX "ShipmentComplianceSnapshot_shipmentId_rulePackVersion_idx" ON "ShipmentComplianceSnapshot"("shipmentId", "rulePackVersion");

-- CreateIndex
CREATE INDEX "ComplianceFindingOverride_orgId_shipmentId_ruleId_idx" ON "ComplianceFindingOverride"("orgId", "shipmentId", "ruleId");

-- CreateIndex
CREATE INDEX "ComplianceFindingOverride_snapshotId_idx" ON "ComplianceFindingOverride"("snapshotId");

-- AddForeignKey
ALTER TABLE "ShipmentComplianceSnapshot" ADD CONSTRAINT "ShipmentComplianceSnapshot_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceFindingOverride" ADD CONSTRAINT "ComplianceFindingOverride_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceFindingOverride" ADD CONSTRAINT "ComplianceFindingOverride_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "ShipmentComplianceSnapshot"("id") ON DELETE SET NULL ON UPDATE CASCADE;
