import { createHash } from 'crypto';
import { z } from 'zod';

export const LOGISTICS_SCHEMA_VERSION = 'logistics-v1' as const;

export const ONESHIP_DOCUMENT_TYPES = [
  'COMMERCIAL_INVOICE',
  'PACKING_LIST',
  'BILL_OF_LADING',
  'CUSTOMS_DECLARATION',
  'OTHER',
] as const;

export type OneShipDocumentType = (typeof ONESHIP_DOCUMENT_TYPES)[number];

/**
 * Deterministic idempotency key for a document extraction job.
 * Re-running extraction on the same (shipmentId, documentVersionId, version, schemaVersion)
 * always produces the exact same SHA-256 hex digest.
 */
export function computeDocumentIdempotencyKey(
  shipmentId: string,
  documentVersionId: string,
  version: number,
  schemaVersion: string = LOGISTICS_SCHEMA_VERSION,
): string {
  return createHash('sha256')
    .update(`${shipmentId}:${documentVersionId}:${version}:${schemaVersion}`)
    .digest('hex');
}

export const ExtractedFieldSchema = z.object({
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.unknown()),
    z.record(z.string(), z.unknown()),
    z.null(),
  ]),
  confidence: z.number().min(0).max(1),
  sourcePage: z.number().int().positive().nullable().optional(),
  sourceSnippet: z.string().max(2000).nullable().optional(),
});

export type ExtractedField = z.infer<typeof ExtractedFieldSchema>;

export const DocQaExtractStatusSchema = z.enum(['COMPLETED', 'NEEDS_REVIEW', 'FAILED']);
export type DocQaExtractStatus = z.infer<typeof DocQaExtractStatusSchema>;

export const DocQaExtractResponseSchema = z.object({
  correlationId: z.string().min(1),
  documentType: z.string().min(1),
  status: DocQaExtractStatusSchema,
  fields: z.record(z.string(), ExtractedFieldSchema),
  warnings: z.array(z.string()).default([]),
  model: z.string().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});

export type DocQaExtractResponse = z.infer<typeof DocQaExtractResponseSchema>;

export function validateDocQaExtractResponse(raw: unknown): DocQaExtractResponse {
  return DocQaExtractResponseSchema.parse(raw);
}
