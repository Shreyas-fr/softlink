-- CreateTable
CREATE TABLE "ShipmentDigitalTwinState" (
    "shipmentId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "twinVersion" INTEGER NOT NULL DEFAULT 1,
    "twinSchemaVersion" TEXT NOT NULL DEFAULT 'oneship-twin-v1',
    "stateHashSha256" TEXT NOT NULL,
    "lastEventId" TEXT,
    "lastTriggerType" TEXT,
    "lastSourceUpdatedAt" TIMESTAMP(3),
    "projectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stateJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShipmentDigitalTwinState_pkey" PRIMARY KEY ("shipmentId")
);

-- CreateTable
CREATE TABLE "ShipmentTwinCheckpoint" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "twinVersion" INTEGER NOT NULL,
    "twinSchemaVersion" TEXT NOT NULL DEFAULT 'oneship-twin-v1',
    "triggerEventId" TEXT,
    "triggerEventType" TEXT NOT NULL,
    "provenanceJson" JSONB NOT NULL,
    "stateHashSha256" TEXT NOT NULL,
    "stateJson" JSONB NOT NULL,
    "diffFromPrevJson" JSONB,
    "retentionUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentTwinCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShipmentDigitalTwinState_orgId_projectedAt_idx" ON "ShipmentDigitalTwinState"("orgId", "projectedAt");

-- CreateIndex
CREATE INDEX "ShipmentDigitalTwinState_orgId_lastSourceUpdatedAt_idx" ON "ShipmentDigitalTwinState"("orgId", "lastSourceUpdatedAt");

-- CreateIndex
CREATE INDEX "ShipmentTwinCheckpoint_orgId_shipmentId_twinVersion_idx" ON "ShipmentTwinCheckpoint"("orgId", "shipmentId", "twinVersion");

-- CreateIndex
CREATE INDEX "ShipmentTwinCheckpoint_orgId_createdAt_idx" ON "ShipmentTwinCheckpoint"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentTwinCheckpoint_shipmentId_twinVersion_key" ON "ShipmentTwinCheckpoint"("shipmentId", "twinVersion");

-- AddForeignKey
ALTER TABLE "ShipmentDigitalTwinState" ADD CONSTRAINT "ShipmentDigitalTwinState_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentTwinCheckpoint" ADD CONSTRAINT "ShipmentTwinCheckpoint_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
