import {
  computeDocumentIdempotencyKey,
  LOGISTICS_SCHEMA_VERSION,
  validateDocQaExtractResponse,
} from '../../services/docIntelligence/logisticsSchema';
import { DocQaClient, DocQaError } from '../../services/docIntelligence/DocQaClient';
import {
  CACHED_FALLBACK_WARNING,
  getCachedExtractionFixture,
} from '../../services/docIntelligence/cachedExtractionFixtures';
import { createDocumentProcessingWorker } from '../../workers/documentProcessingWorker';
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

  describe('cachedExtractionFixtures', () => {
    it('returns schema-valid fixtures for the 3 known sample PDFs and null for unknown filenames', () => {
      const invoice = getCachedExtractionFixture(
        'commercial_invoice_INV-2026-001.pdf',
        'COMMERCIAL_INVOICE',
        'corr-inv-1',
      );
      expect(invoice).not.toBeNull();
      expect(invoice!.documentType).toBe('COMMERCIAL_INVOICE');
      expect(invoice!.status).toBe('COMPLETED');
      expect(invoice!.correlationId).toBe('corr-inv-1');
      expect(invoice!.fields.documentNumber.value).toBe('INV-2026-001');
      expect(invoice!.fields.shipmentReference.value).toBe('SHP-MUM-HAM-001');
      expect(invoice!.fields.quantity.value).toBe(100);
      expect(invoice!.fields.grossWeight.value).toBe(1250);
      expect(invoice!.fields.netWeight.value).toBe(1100);
      expect(invoice!.fields.declaredValue.value).toBe(45000);
      expect(invoice!.fields.currency.value).toBe('USD');
      expect(invoice!.warnings).toContain(CACHED_FALLBACK_WARNING);

      const pkl1 = getCachedExtractionFixture(
        'packing_list_PKL-2026-001.pdf',
        'PACKING_LIST',
        'corr-pkl-1',
      );
      expect(pkl1).not.toBeNull();
      expect(pkl1!.fields.documentNumber.value).toBe('PKL-2026-001');
      expect(pkl1!.fields.quantity.value).toBe(120);
      expect(pkl1!.fields.grossWeight.value).toBe(1254);
      expect(pkl1!.fields.netWeight.value).toBe(1100);
      expect(pkl1!.fields.declaredValue.value).toBeNull();

      const pkl2 = getCachedExtractionFixture(
        'packing_list_PKL-2026-001_v2_corrected.pdf',
        'PACKING_LIST',
        'corr-pkl-2',
      );
      expect(pkl2).not.toBeNull();
      expect(pkl2!.fields.documentNumber.value).toBe('PKL-2026-001-REV2');
      expect(pkl2!.fields.quantity.value).toBe(100);
      expect(pkl2!.fields.grossWeight.value).toBe(1252);
      expect(pkl2!.fields.netWeight.value).toBe(1100);
      expect(pkl2!.fields.declaredValue.value).toBeNull();

      expect(getCachedExtractionFixture('random_invoice.pdf', 'COMMERCIAL_INVOICE', 'corr-x')).toBeNull();
      expect(getCachedExtractionFixture('commercial_invoice_INV-2026-001.pdf', 'BILL_OF_LADING', 'corr-y')).toBeNull();
    });
  });

  describe('documentProcessingWorker cached extraction fallback', () => {
    const originalCachedEnv = process.env.ONESHIP_CACHED_EXTRACTION;

    afterEach(() => {
      if (originalCachedEnv === undefined) {
        delete process.env.ONESHIP_CACHED_EXTRACTION;
      } else {
        process.env.ONESHIP_CACHED_EXTRACTION = originalCachedEnv;
      }
      jest.restoreAllMocks();
    });

    function buildWorkerMocks(overrides: {
      fileName?: string;
      documentType?: string;
      attempts?: number;
      maxAttempts?: number;
    } = {}) {
      const jobRecord = {
        id: 'job-1',
        orgId: 'org-1',
        shipmentId: 'ship-1',
        documentVersionId: 'docv-1',
        status: 'QUEUED',
        attempts: overrides.attempts ?? 0,
        maxAttempts: overrides.maxAttempts ?? 3,
        correlationId: 'corr-worker-1',
        idempotencyKey: 'idem-1',
        schemaVersion: LOGISTICS_SCHEMA_VERSION,
        documentVersion: {
          id: 'docv-1',
          version: 1,
          documentType: overrides.documentType ?? 'COMMERCIAL_INVOICE',
          uploadedBy: 'user-1',
          uploadedByOrgId: 'org-1',
          attachment: {
            id: 'att-1',
            fileName: overrides.fileName ?? 'commercial_invoice_INV-2026-001.pdf',
            mimeType: 'application/pdf',
            storageKey: 'uploads/sample.pdf',
          },
        },
      };

      const extractionCreate = jest.fn().mockResolvedValue({ id: 'ext-1' });
      const extractionUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const jobUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const shipmentEventCreate = jest.fn().mockResolvedValue({ id: 'evt-1' });

      const tx = {
        documentExtractionResult: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: extractionCreate,
          updateMany: extractionUpdateMany,
        },
        documentProcessingJob: {
          updateMany: jobUpdateMany,
        },
        shipmentEvent: {
          create: shipmentEventCreate,
        },
      };

      const prisma = {
        documentProcessingJob: {
          findFirst: jest.fn().mockResolvedValue(jobRecord),
          updateMany: jobUpdateMany,
        },
        shipment: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx)),
      } as any;

      const storageProvider = {
        retrieve: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4 sample')),
      } as any;

      const extractDocument = jest.fn();
      const checkHealth = jest.fn();
      const docQaClient = {
        extractDocument,
        checkHealth,
      } as unknown as DocQaClient;

      return {
        prisma,
        storageProvider,
        docQaClient,
        extractDocument,
        checkHealth,
        extractionCreate,
        jobUpdateMany,
        shipmentEventCreate,
      };
    }

    it('default path calls live DocQaClient and persists isCachedFallback: false', async () => {
      delete process.env.ONESHIP_CACHED_EXTRACTION;
      const mocks = buildWorkerMocks();
      mocks.extractDocument.mockResolvedValue({
        correlationId: 'corr-worker-1',
        documentType: 'COMMERCIAL_INVOICE',
        status: 'COMPLETED',
        fields: {
          documentNumber: { value: 'INV-2026-001', confidence: 0.95, sourcePage: 1, sourceSnippet: 'INV-2026-001' },
        },
        warnings: [],
        model: 'llama3.1:8b',
        durationMs: 1200,
      });

      const worker = createDocumentProcessingWorker(mocks.prisma, mocks.storageProvider, mocks.docQaClient);
      await worker({
        id: 'msg-1',
        type: 'document.process',
        payload: { jobId: 'job-1', orgId: 'org-1', shipmentId: 'ship-1', documentVersionId: 'docv-1' },
        metadata: { timestamp: new Date().toISOString() },
      });

      expect(mocks.extractDocument).toHaveBeenCalledTimes(1);
      expect(mocks.checkHealth).not.toHaveBeenCalled();
      expect(mocks.extractionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isCachedFallback: false,
            verificationStatus: 'UNVERIFIED',
          }),
        }),
      );
    });

    it('ONESHIP_CACHED_EXTRACTION=1 uses sample fixture with isCachedFallback: true without calling live DocQA', async () => {
      process.env.ONESHIP_CACHED_EXTRACTION = '1';
      const mocks = buildWorkerMocks({
        fileName: 'packing_list_PKL-2026-001.pdf',
        documentType: 'PACKING_LIST',
      });

      const worker = createDocumentProcessingWorker(mocks.prisma, mocks.storageProvider, mocks.docQaClient);
      await worker({
        id: 'msg-2',
        type: 'document.process',
        payload: { jobId: 'job-1', orgId: 'org-1', shipmentId: 'ship-1', documentVersionId: 'docv-1' },
        metadata: { timestamp: new Date().toISOString() },
      });

      expect(mocks.extractDocument).not.toHaveBeenCalled();
      expect(mocks.checkHealth).not.toHaveBeenCalled();
      expect(mocks.extractionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            documentType: 'PACKING_LIST',
            isCachedFallback: true,
            verificationStatus: 'UNVERIFIED',
          }),
        }),
      );
      expect(mocks.jobUpdateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'COMPLETED' }),
        }),
      );
    });

    it('falls back to sample fixture with isCachedFallback: true when live DocQA/Ollama is down on final attempt', async () => {
      delete process.env.ONESHIP_CACHED_EXTRACTION;
      const mocks = buildWorkerMocks({
        fileName: 'commercial_invoice_INV-2026-001.pdf',
        documentType: 'COMMERCIAL_INVOICE',
        attempts: 2,
        maxAttempts: 3,
      });

      mocks.extractDocument.mockRejectedValue(
        new DocQaError('DOCQA_UNREACHABLE', 'DocQA service unreachable: ECONNREFUSED', true),
      );
      mocks.checkHealth.mockResolvedValue({ ok: false, status: 0 });

      const worker = createDocumentProcessingWorker(mocks.prisma, mocks.storageProvider, mocks.docQaClient);
      await worker({
        id: 'msg-3',
        type: 'document.process',
        payload: { jobId: 'job-1', orgId: 'org-1', shipmentId: 'ship-1', documentVersionId: 'docv-1' },
        metadata: { timestamp: new Date().toISOString() },
      });

      expect(mocks.extractDocument).toHaveBeenCalledTimes(1);
      expect(mocks.checkHealth).toHaveBeenCalledTimes(1);
      expect(mocks.extractionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            documentType: 'COMMERCIAL_INVOICE',
            isCachedFallback: true,
            verificationStatus: 'UNVERIFIED',
          }),
        }),
      );
      expect(mocks.jobUpdateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'COMPLETED' }),
        }),
      );
    });

    it('does NOT invent a fixture for an unknown filename when Ollama is down and marks job FAILED', async () => {
      delete process.env.ONESHIP_CACHED_EXTRACTION;
      const mocks = buildWorkerMocks({
        fileName: 'custom_unknown_invoice_999.pdf',
        documentType: 'COMMERCIAL_INVOICE',
        attempts: 2,
        maxAttempts: 3,
      });

      mocks.extractDocument.mockRejectedValue(
        new DocQaError('DOCQA_TIMEOUT', 'DocQA extraction timed out', true),
      );
      mocks.checkHealth.mockResolvedValue({ ok: false, status: 503 });

      const worker = createDocumentProcessingWorker(mocks.prisma, mocks.storageProvider, mocks.docQaClient);
      await worker({
        id: 'msg-4',
        type: 'document.process',
        payload: { jobId: 'job-1', orgId: 'org-1', shipmentId: 'ship-1', documentVersionId: 'docv-1' },
        metadata: { timestamp: new Date().toISOString() },
      });

      expect(mocks.extractDocument).toHaveBeenCalledTimes(1);
      expect(mocks.checkHealth).toHaveBeenCalledTimes(1);
      expect(mocks.extractionCreate).not.toHaveBeenCalled();
      expect(mocks.jobUpdateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'FAILED',
            errorCode: 'DOCQA_TIMEOUT',
          }),
        }),
      );
    });
  });
});
