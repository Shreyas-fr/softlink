-- CreateTable
CREATE TABLE "ShipmentPartner" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "partnerOrgId" TEXT NOT NULL,
    "partnerRole" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "invitedBy" TEXT,
    "invitedEmail" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShipmentPartner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentExternalReference" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refValue" TEXT NOT NULL,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentExternalReference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentVersion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "documentGroupId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isLatest" BOOLEAN NOT NULL DEFAULT true,
    "uploadedByOrgId" TEXT NOT NULL,
    "uploadedBy" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'UNVERIFIED',
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentProcessingJob" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "documentVersionId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL DEFAULT 'logistics-v1',
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentProcessingJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentExtractionResult" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "documentVersionId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "model" TEXT,
    "durationMs" INTEGER,
    "isCachedFallback" BOOLEAN NOT NULL DEFAULT false,
    "verificationStatus" TEXT NOT NULL DEFAULT 'UNVERIFIED',
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentExtractionResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentDiscrepancy" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "documentIds" TEXT[],
    "fieldName" TEXT NOT NULL,
    "discrepancyType" TEXT NOT NULL,
    "valueA" TEXT,
    "valueB" TEXT,
    "valueShipment" TEXT,
    "severity" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "recommendedAction" TEXT,
    "reviewStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "correctionTaskId" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentDiscrepancy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "source" TEXT NOT NULL,
    "externalShipmentId" TEXT,
    "shipmentId" TEXT,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "normalizedPayload" JSONB,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "errorMessage" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShipmentPartner_orgId_idx" ON "ShipmentPartner"("orgId");

-- CreateIndex
CREATE INDEX "ShipmentPartner_partnerOrgId_idx" ON "ShipmentPartner"("partnerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentPartner_shipmentId_partnerOrgId_key" ON "ShipmentPartner"("shipmentId", "partnerOrgId");

-- CreateIndex
CREATE INDEX "ShipmentExternalReference_shipmentId_idx" ON "ShipmentExternalReference"("shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentExternalReference_orgId_refType_refValue_key" ON "ShipmentExternalReference"("orgId", "refType", "refValue");

-- CreateIndex
CREATE INDEX "DocumentVersion_orgId_shipmentId_idx" ON "DocumentVersion"("orgId", "shipmentId");

-- CreateIndex
CREATE INDEX "DocumentVersion_documentGroupId_idx" ON "DocumentVersion"("documentGroupId");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_orgId_shipmentId_idx" ON "DocumentProcessingJob"("orgId", "shipmentId");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_documentVersionId_idx" ON "DocumentProcessingJob"("documentVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentProcessingJob_orgId_idempotencyKey_key" ON "DocumentProcessingJob"("orgId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentExtractionResult_jobId_key" ON "DocumentExtractionResult"("jobId");

-- CreateIndex
CREATE INDEX "DocumentExtractionResult_orgId_shipmentId_idx" ON "DocumentExtractionResult"("orgId", "shipmentId");

-- CreateIndex
CREATE INDEX "DocumentExtractionResult_documentVersionId_idx" ON "DocumentExtractionResult"("documentVersionId");

-- CreateIndex
CREATE INDEX "DocumentDiscrepancy_orgId_shipmentId_idx" ON "DocumentDiscrepancy"("orgId", "shipmentId");

-- CreateIndex
CREATE INDEX "IntegrationEvent_orgId_shipmentId_idx" ON "IntegrationEvent"("orgId", "shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationEvent_orgId_idempotencyKey_key" ON "IntegrationEvent"("orgId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "ShipmentPartner" ADD CONSTRAINT "ShipmentPartner_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentExternalReference" ADD CONSTRAINT "ShipmentExternalReference_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVersion" ADD CONSTRAINT "DocumentVersion_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVersion" ADD CONSTRAINT "DocumentVersion_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "Attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_documentVersionId_fkey" FOREIGN KEY ("documentVersionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentExtractionResult" ADD CONSTRAINT "DocumentExtractionResult_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentExtractionResult" ADD CONSTRAINT "DocumentExtractionResult_documentVersionId_fkey" FOREIGN KEY ("documentVersionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentExtractionResult" ADD CONSTRAINT "DocumentExtractionResult_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "DocumentProcessingJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentDiscrepancy" ADD CONSTRAINT "DocumentDiscrepancy_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
