-- Additive PostgreSQL immutability trigger for ShipmentTwinCheckpoint (Phase 5 Stage 1 F-4).
-- Prevents UPDATE and DELETE operations on append-only historical checkpoints.
-- Note: Open TMS uses soft-delete (Shipment.deletedAt); hard-deleting a parent Shipment
-- that has checkpoints will also be blocked by this trigger via ON DELETE CASCADE.

CREATE OR REPLACE FUNCTION prevent_shipment_twin_checkpoint_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ShipmentTwinCheckpoint is append-only and immutable (% is not permitted)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shipment_twin_checkpoint_immutable ON "ShipmentTwinCheckpoint";

CREATE TRIGGER trg_shipment_twin_checkpoint_immutable
BEFORE UPDATE OR DELETE ON "ShipmentTwinCheckpoint"
FOR EACH ROW
EXECUTE FUNCTION prevent_shipment_twin_checkpoint_mutation();
