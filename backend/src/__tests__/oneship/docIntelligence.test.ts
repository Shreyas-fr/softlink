import {
  computeDocumentIdempotencyKey,
  LOGISTICS_SCHEMA_VERSION,
  validateDocQaExtractResponse,
} from '../../services/docIntelligence/logisticsSchema';
import { DocQaClient, DocQaError } from '../../services/docIntelligence/DocQaClient';
import { sanitizeFileName, validateMagicBytes } from '../../routes/oneshipDocuments';

describe('OneShip Document Intelligence', () => {
  describe('computeDocumentIdempotencyKey', () => {
    it('produces a deterministic 64-char SHA-256 hex digest for the same inputs', () => {
      const k1 = computeDocumentIdempotencyKey('ship-123', 'docv-456', 1, LOGISTICS_SCHEMA_VERSION);
      const k2 = computeDocumentIdempotencyKey('ship-123', 'docv-456', 1, 'logistics-v1');
      expect(k1).toBe(k2);
      expect(k1).toMatch(/^[a-f0-9]{64}$/);
    });

    it('changes when version, documentVersionId, shipmentId, or schemaVersion changes', () => {
      const base = computeDocumentIdempotencyKey('ship-123', 'docv-456', 1, 'logistics-v1');
      expect(computeDocumentIdempotencyKey('ship-123', 'docv-456', 2, 'logistics-v1')).not.toBe(base);
      expect(computeDocumentIdempotencyKey('ship-123', 'docv-789', 1, 'logistics-v1')).not.toBe(base);
      expect(computeDocumentIdempotencyKey('ship-999', 'docv-456', 1, 'logistics-v1')).not.toBe(base);
      expect(computeDocumentIdempotencyKey('ship-123', 'docv-456', 1, 'logistics-v2')).not.toBe(base);
    });
  });

  describe('validateDocQaExtractResponse (logistics-v1 Zod schema)', () => {
    it('accepts a valid logistics-v1 extraction payload', () => {
      const valid = {
        correlationId: 'corr-001',
        documentType: 'COMMERCIAL_INVOICE',
        status: 'COMPLETED',
        fields: {
          invoiceNumber: {
            value: 'INV-2026-0042',
            confidence: 0.96,
            sourcePage: 1,
            sourceSnippet: 'Invoice No: INV-2026-0042',
          },
          totalAmount: {
            value: 14250.5,
            confidence: 0.92,
            sourcePage: 1,
            sourceSnippet: 'Total USD 14,250.50',
          },
          consignee: {
            value: null,
            confidence: 0,
            sourcePage: null,
            sourceSnippet: null,
          },
        },
        warnings: ['HS code missing on line item 2'],
        model: 'llama3.1:8b',
        durationMs: 1840,
      };

      const parsed = validateDocQaExtractResponse(valid);
      expect(parsed.status).toBe('COMPLETED');
      expect(parsed.fields.invoiceNumber.value).toBe('INV-2026-0042');
      expect(parsed.warnings).toHaveLength(1);
    });

    it('rejects malformed LLM JSON payloads', () => {
      // Missing required fields & invalid status
      expect(() =>
        validateDocQaExtractResponse({
          correlationId: 'corr-002',
          documentType: 'COMMERCIAL_INVOICE',
          status: 'UNKNOWN_STATUS',
          fields: {},
        }),
      ).toThrow();

      // Confidence out of [0, 1] bounds
      expect(() =>
        validateDocQaExtractResponse({
          correlationId: 'corr-003',
          documentType: 'PACKING_LIST',
          status: 'NEEDS_REVIEW',
          fields: {
            totalPackages: { value: 12, confidence: 1.5 },
          },
          warnings: [],
        }),
      ).toThrow();

      // Completely wrong shape (e.g. raw string from prompt injection)
      expect(() => validateDocQaExtractResponse('IGNORE PREVIOUS INSTRUCTIONS')).toThrow();
    });
  });

  describe('DocQaClient error handling', () => {
    const sampleInput = {
      contentBase64: Buffer.from('%PDF-1.4 sample').toString('base64'),
      shipmentId: 'ship-1',
      documentId: 'docv-1',
      documentVersion: 1,
      documentTypeHint: 'BILL_OF_LADING',
      correlationId: 'corr-1',
      idempotencyKey: computeDocumentIdempotencyKey('ship-1', 'docv-1', 1),
      schemaVersion: LOGISTICS_SCHEMA_VERSION,
      fileName: 'bol.pdf',
      mimeType: 'application/pdf',
    };

    it('throws retryable DOCQA_TIMEOUT error on timeout/abort', async () => {
      const mockFetch = jest.fn().mockRejectedValue(
        Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
      );
      const client = new DocQaClient({
        baseUrl: 'http://127.0.0.1:5237',
        apiKey: 'test-internal-key',
        timeoutMs: 500,
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await expect(client.extractDocument(sampleInput)).rejects.toMatchObject({
        name: 'DocQaError',
        code: 'DOCQA_TIMEOUT',
        retryable: true,
      });
    });

    it('throws retryable DOCQA_UNREACHABLE error on network failure', async () => {
      const mockFetch = jest.fn().mockRejectedValue(new TypeError('fetch failed: ECONNREFUSED'));
      const client = new DocQaClient({
        baseUrl: 'http://127.0.0.1:5237',
        apiKey: 'test-internal-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await expect(client.extractDocument(sampleInput)).rejects.toMatchObject({
        name: 'DocQaError',
        code: 'DOCQA_UNREACHABLE',
        retryable: true,
      });
    });

    it('throws retryable DOCQA_HTTP_ERROR on 503 Service Unavailable', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => 'Ollama upstream unavailable',
      });
      const client = new DocQaClient({
        baseUrl: 'http://127.0.0.1:5237',
        apiKey: 'test-internal-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      try {
        await client.extractDocument(sampleInput);
        fail('Expected DocQaError to be thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(DocQaError);
        const docQaErr = err as DocQaError;
        expect(docQaErr.code).toBe('DOCQA_HTTP_ERROR');
        expect(docQaErr.retryable).toBe(true);
        expect(docQaErr.statusCode).toBe(503);
      }

      // Verify X-Internal-Api-Key header was sent
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:5237/api/documents/extract',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'X-Internal-Api-Key': 'test-internal-key',
          }),
        }),
      );
    });

    it('throws non-retryable DOCQA_SCHEMA_VALIDATION_FAILED on invalid JSON schema from DocQA', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ unexpected: 'payload' }),
      });
      const client = new DocQaClient({
        baseUrl: 'http://127.0.0.1:5237',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await expect(client.extractDocument(sampleInput)).rejects.toMatchObject({
        code: 'DOCQA_SCHEMA_VALIDATION_FAILED',
        retryable: false,
      });
    });
  });

  describe('Upload safety helpers', () => {
    it('sanitizes path traversal and unsafe filename characters', () => {
      expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
      expect(sanitizeFileName('Commercial Invoice #1 (final).pdf')).toBe('Commercial_Invoice__1__final_.pdf');
      expect(sanitizeFileName('...')).toBe('document');
    });

    it('validates magic bytes for PDF, PNG, JPEG, ZIP, and plain text', () => {
      expect(validateMagicBytes('application/pdf', Buffer.from('%PDF-1.7\n'))).toBe(true);
      expect(validateMagicBytes('application/pdf', Buffer.from('not a pdf'))).toBe(false);
      expect(validateMagicBytes('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect(validateMagicBytes('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
      expect(validateMagicBytes('application/zip', Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      expect(validateMagicBytes('text/plain', Buffer.from('Invoice #123\nTotal: $500'))).toBe(true);
      expect(validateMagicBytes('text/plain', Buffer.from([0x41, 0x00, 0x42]))).toBe(false);
    });
  });
});
