import { scanDocumentBuffer } from '../../services/docIntelligence/DocumentScannerService';
import {
  assessTradeCompliance,
  TRADE_COMPLIANCE_DISCLAIMER,
} from '../../services/docIntelligence/TradeComplianceEngine';

describe('Phase 3B Verification — Malware Scanning (Part B) & Trade Compliance (Part C)', () => {
  describe('Part B — DocumentScannerService & ClamAV failure behavior', () => {
    const originalHost = process.env.CLAMAV_HOST;
    const originalPort = process.env.CLAMAV_PORT;
    const originalFailClosed = process.env.CLAMAV_FAIL_CLOSED;

    afterEach(() => {
      if (originalHost === undefined) delete process.env.CLAMAV_HOST;
      else process.env.CLAMAV_HOST = originalHost;

      if (originalPort === undefined) delete process.env.CLAMAV_PORT;
      else process.env.CLAMAV_PORT = originalPort;

      if (originalFailClosed === undefined) delete process.env.CLAMAV_FAIL_CLOSED;
      else process.env.CLAMAV_FAIL_CLOSED = originalFailClosed;
    });

    it('fails CLOSED by default when CLAMAV_HOST is configured but daemon is unreachable', async () => {
      process.env.CLAMAV_HOST = '127.0.0.1';
      process.env.CLAMAV_PORT = '19'; // Unreachable port
      delete process.env.CLAMAV_FAIL_CLOSED;

      const cleanPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'utf8');
      const result = await scanDocumentBuffer(cleanPdf, 'invoice.pdf', 'application/pdf');

      expect(result.clean).toBe(false);
      expect(result.scanner).toBe('clamav');
      expect(result.threats).toContain('ClamAV.ScannerUnavailable');
    });

    it('falls back to builtin-heuristic only when CLAMAV_FAIL_CLOSED=0 is explicitly set', async () => {
      process.env.CLAMAV_HOST = '127.0.0.1';
      process.env.CLAMAV_PORT = '19';
      process.env.CLAMAV_FAIL_CLOSED = '0';

      const cleanPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'utf8');
      const result = await scanDocumentBuffer(cleanPdf, 'invoice.pdf', 'application/pdf');

      expect(result.clean).toBe(true);
      expect(result.scanner).toBe('builtin-heuristic');
      expect(result.threats).toEqual([]);
    });

    it('detects active-content PDF threats (/JavaScript, /Launch, /OpenAction) and double-extension spoofing', async () => {
      delete process.env.CLAMAV_HOST;

      const maliciousPdf = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> /Launch (cmd.exe) >>\nendobj',
        'latin1',
      );
      const res = await scanDocumentBuffer(maliciousPdf, 'invoice.pdf.exe', 'application/pdf');

      expect(res.clean).toBe(false);
      expect(res.threats).toEqual(
        expect.arrayContaining([
          'PDF.ActiveContent.JavaScript',
          'PDF.ActiveContent.OpenAction',
          'PDF.ActiveContent.Launch',
          'Filename.DoubleExtensionSpoofing',
        ]),
      );
    });
  });

  describe('Part C — TradeComplianceEngine audit checks', () => {
    it('excludes QUARANTINED documents from satisfying mandatory requirements', () => {
      const result = assessTradeCompliance({
        originCountry: 'India',
        destinationCountry: 'Germany',
        documents: [
          {
            id: 'doc-quarantined',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            approvalStatus: 'QUARANTINED',
            fileName: 'malicious_invoice.pdf',
            extractedFields: { currency: 'USD', grossWeight: 500, hsCode: '847130' },
          },
          {
            id: 'doc-pl',
            documentType: 'PACKING_LIST',
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'packing_list.pdf',
            extractedFields: { grossWeight: 500 },
          },
        ],
      });

      expect(result.status).toBe('NON_COMPLIANT');
      expect(result.missingMandatoryDocs).toContain('COMMERCIAL_INVOICE');
      expect(result.disclaimer).toBe(TRADE_COMPLIANCE_DISCLAIMER);
    });

    it('explicitly labels HS code detection as format-only and flags UNVERIFIED AI extractions', () => {
      const result = assessTradeCompliance({
        originCountry: 'IN',
        destinationCountry: 'US',
        documents: [
          {
            id: 'doc-ci',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            approvalStatus: 'UNVERIFIED',
            verificationStatus: 'UNVERIFIED',
            fileName: 'ci.pdf',
            extractedFields: {
              hsCode: '8471.30',
              currency: 'USD',
              grossWeight: 1200,
            },
          },
          {
            id: 'doc-pl',
            documentType: 'PACKING_LIST',
            isLatest: true,
            approvalStatus: 'UNVERIFIED',
            verificationStatus: 'UNVERIFIED',
            fileName: 'pl.pdf',
            extractedFields: { grossWeight: 1200 },
          },
        ],
      });

      expect(result.corridor).toBe('IN->US');
      expect(result.hsCodeDetected).toBe('8471.30');

      const hsCheck = result.checks.find((c) => c.code === 'HS_CODE_PRESENT');
      expect(hsCheck?.passed).toBe(true);
      expect(hsCheck?.detail).toContain('not an official tariff classification');
      expect(hsCheck?.detail).toContain('UNVERIFIED');

      const currencyCheck = result.checks.find((c) => c.code === 'ISO_4217_CURRENCY');
      expect(currencyCheck?.detail).toContain('UNVERIFIED');

      // US corridor must surface ISF 10+2 advisory check
      const isfCheck = result.checks.find((c) => c.code === 'US_ISF_10_PLUS_2');
      expect(isfCheck).toBeDefined();
      expect(isfCheck?.severity).toBe('RECOMMENDED');
      expect(isfCheck?.passed).toBe(false);
    });

    it('handles missing or ambiguous origin/destination countries without crashing', () => {
      const result = assessTradeCompliance({
        originCountry: null,
        destinationCountry: '   ',
        documents: [],
      });

      expect(result.corridor).toBe('UNKNOWN->UNKNOWN');
      expect(result.status).toBe('NON_COMPLIANT');
      expect(result.missingMandatoryDocs).toEqual(['COMMERCIAL_INVOICE', 'PACKING_LIST']);
    });
  });
});
