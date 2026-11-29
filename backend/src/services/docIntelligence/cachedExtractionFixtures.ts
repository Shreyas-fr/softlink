/**
 * cachedExtractionFixtures — pre-recorded `logistics-v1` extraction fixtures
 * strictly limited to the 3 OneShip sample PDFs.
 *
 * NEVER used on the default live extraction path. Only consulted when:
 *   1. `ONESHIP_CACHED_EXTRACTION=1` is explicitly set, OR
 *   2. Live DocQA/Ollama fails with a retryable outage error on the final attempt
 *      and `docQaClient.checkHealth()` confirms DocQA/Ollama is unavailable.
 *
 * Unknown filenames ALWAYS return `null` so the worker never invents data.
 */

import path from 'path';
import {
  type DocQaExtractResponse,
  type ExtractedField,
  validateDocQaExtractResponse,
} from './logisticsSchema.js';

export const CACHED_FALLBACK_WARNING =
  'Cached fallback fixture used — Ollama was unavailable or ONESHIP_CACHED_EXTRACTION=1 was set';

interface CachedFixtureDefinition {
  documentType: 'COMMERCIAL_INVOICE' | 'PACKING_LIST';
  fields: Record<string, ExtractedField>;
}

const SAMPLE_PDF_FIXTURES: Record<string, CachedFixtureDefinition> = {
  'commercial_invoice_inv-2026-001.pdf': {
    documentType: 'COMMERCIAL_INVOICE',
    fields: {
      documentNumber: {
        value: 'INV-2026-001',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Invoice Number: INV-2026-001',
      },
      shipmentReference: {
        value: 'SHP-MUM-HAM-001',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Shipment Reference: SHP-MUM-HAM-001',
      },
      exporter: {
        value: 'Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Exporter / Seller: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      },
      consignee: {
        value: 'Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Consignee / Buyer: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      },
      destination: {
        value: 'Hamburg (DEHAM), Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Destination: Hamburg (DEHAM), Germany',
      },
      cargoDescription: {
        value: 'Industrial Precision Brass Valves - Model PV-200',
        confidence: 0.97,
        sourcePage: 1,
        sourceSnippet: 'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      },
      quantity: {
        value: 100,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Total Quantity: 100 units',
      },
      grossWeight: {
        value: 1250,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Gross Weight: 1250 kg',
      },
      netWeight: {
        value: 1100,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Net Weight: 1100 kg',
      },
      currency: {
        value: 'USD',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Currency: USD',
      },
      declaredValue: {
        value: 45000,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Total Declared Value: 45000.00',
      },
      dates: {
        value: '2026-11-29',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Invoice Date: 2026-11-29',
      },
    },
  },
  'packing_list_pkl-2026-001.pdf': {
    documentType: 'PACKING_LIST',
    fields: {
      documentNumber: {
        value: 'PKL-2026-001',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Packing List Number: PKL-2026-001',
      },
      shipmentReference: {
        value: 'SHP-MUM-HAM-001',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Shipment Reference: SHP-MUM-HAM-001',
      },
      exporter: {
        value: 'Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Exporter / Shipper: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      },
      consignee: {
        value: 'Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Consignee: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      },
      destination: {
        value: 'Hamburg (DEHAM), Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Destination: Hamburg (DEHAM), Germany',
      },
      cargoDescription: {
        value: 'Industrial Precision Brass Valves - Model PV-200',
        confidence: 0.97,
        sourcePage: 1,
        sourceSnippet: 'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      },
      quantity: {
        value: 120,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Total Quantity: 120 units',
      },
      grossWeight: {
        value: 1254,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Gross Weight: 1254 kg',
      },
      netWeight: {
        value: 1100,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Net Weight: 1100 kg',
      },
      currency: {
        value: 'USD',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Currency: USD',
      },
      declaredValue: {
        value: null,
        confidence: 0,
        sourcePage: null,
        sourceSnippet: null,
      },
      dates: {
        value: '2026-11-29',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Document Date: 2026-11-29',
      },
    },
  },
  'packing_list_pkl-2026-001_v2_corrected.pdf': {
    documentType: 'PACKING_LIST',
    fields: {
      documentNumber: {
        value: 'PKL-2026-001-REV2',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Packing List Number: PKL-2026-001-REV2',
      },
      shipmentReference: {
        value: 'SHP-MUM-HAM-001',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Shipment Reference: SHP-MUM-HAM-001',
      },
      exporter: {
        value: 'Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Exporter / Shipper: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      },
      consignee: {
        value: 'Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Consignee: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      },
      destination: {
        value: 'Hamburg (DEHAM), Germany',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Destination: Hamburg (DEHAM), Germany',
      },
      cargoDescription: {
        value: 'Industrial Precision Brass Valves - Model PV-200',
        confidence: 0.97,
        sourcePage: 1,
        sourceSnippet: 'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      },
      quantity: {
        value: 100,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Total Quantity: 100 units',
      },
      grossWeight: {
        value: 1252,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Gross Weight: 1252 kg',
      },
      netWeight: {
        value: 1100,
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Net Weight: 1100 kg',
      },
      currency: {
        value: 'USD',
        confidence: 0.99,
        sourcePage: 1,
        sourceSnippet: 'Currency: USD',
      },
      declaredValue: {
        value: null,
        confidence: 0,
        sourcePage: null,
        sourceSnippet: null,
      },
      dates: {
        value: '2026-11-29',
        confidence: 0.98,
        sourcePage: 1,
        sourceSnippet: 'Document Date: 2026-11-29',
      },
    },
  },
};

function cloneFields(fields: Record<string, ExtractedField>): Record<string, ExtractedField> {
  const cloned: Record<string, ExtractedField> = {};
  for (const [key, field] of Object.entries(fields)) {
    cloned[key] = { ...field };
  }
  return cloned;
}

/**
 * Returns a schema-valid `DocQaExtractResponse` for one of the 3 known sample PDFs,
 * or `null` if no matching fixture exists.
 */
export function getCachedExtractionFixture(
  fileName: string,
  documentType: string,
  correlationId: string,
): DocQaExtractResponse | null {
  if (!fileName || typeof fileName !== 'string') {
    return null;
  }

  const normalizedName = path.basename(fileName.trim()).toLowerCase();
  const fixture = SAMPLE_PDF_FIXTURES[normalizedName];
  if (!fixture) {
    return null;
  }

  const normalizedType = typeof documentType === 'string' ? documentType.trim().toUpperCase() : '';
  if (normalizedType && normalizedType !== 'OTHER' && normalizedType !== fixture.documentType) {
    return null;
  }

  const safeCorrelationId =
    typeof correlationId === 'string' && correlationId.trim().length > 0
      ? correlationId.trim()
      : 'cached-fallback';

  return validateDocQaExtractResponse({
    correlationId: safeCorrelationId,
    documentType: fixture.documentType,
    status: 'COMPLETED',
    fields: cloneFields(fixture.fields),
    warnings: [CACHED_FALLBACK_WARNING],
    model: 'cached-fixture:logistics-v1',
    durationMs: 0,
  });
}
