import net from 'node:net';

export const EICAR_TEST_SIGNATURE =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const PDF_ACTIVE_CONTENT_RULES: ReadonlyArray<{ pattern: RegExp; threat: string }> = [
  { pattern: /\/JavaScript\b/i, threat: 'PDF.ActiveContent.JavaScript' },
  { pattern: /\/JS\b/, threat: 'PDF.ActiveContent.JS' },
  { pattern: /\/Launch\b/, threat: 'PDF.ActiveContent.Launch' },
  { pattern: /\/OpenAction\b/, threat: 'PDF.ActiveContent.OpenAction' },
  { pattern: /\/AA\b/, threat: 'PDF.ActiveContent.AutoAction' },
  { pattern: /\/EmbeddedFile\b/, threat: 'PDF.ActiveContent.EmbeddedFile' },
];

const DOUBLE_EXTENSION_SPOOF_REGEX =
  /\.(pdf|png|jpe?g|txt|docx?|xlsx?|zip)\.(exe|bat|cmd|sh|js|vbs|ps1|scr|pif|msi|com|hta|jar|dll)$/i;

export interface DocumentScanResult {
  clean: boolean;
  scanner: string;
  threats: string[];
}

function scanWithClamAv(
  buffer: Buffer,
  host: string,
  port: number,
  timeoutMs: number = 5_000,
): Promise<{ threats: string[]; scanned: boolean }> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const chunks: Buffer[] = [];
    let settled = false;

    const finish = (result: { threats: string[]; scanned: boolean }) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('timeout', () => {
      finish({ threats: [], scanned: false });
    });

    socket.on('error', () => {
      finish({ threats: [], scanned: false });
    });

    socket.on('connect', () => {
      socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
      const chunkSize = 64 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        const slice = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(slice.length, 0);
        socket.write(lenBuf);
        socket.write(slice);
      }
      const endBuf = Buffer.alloc(4, 0);
      socket.write(endBuf);
    });

    socket.on('data', (data) => {
      chunks.push(data);
    });

    socket.on('end', () => {
      const response = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
      if (/FOUND$/i.test(response)) {
        const match = response.match(/stream:\s*(.+?)\s+FOUND$/i);
        const signature = match ? match[1].trim() : 'ClamAV.ThreatDetected';
        finish({ threats: [`ClamAV:${signature}`], scanned: true });
        return;
      }
      if (/\bOK$/i.test(response)) {
        finish({ threats: [], scanned: true });
        return;
      }
      // Empty or malformed ClamAV response (e.g. abrupt socket close / daemon crash) -> treat as unscanned (fail-closed)
      finish({ threats: [], scanned: false });
    });
  });
}

/**
 * Scans an uploaded document buffer and filename for malware signatures,
 * dangerous PDF active content, filename spoofing, and optional ClamAV daemon.
 */
export async function scanDocumentBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string,
): Promise<DocumentScanResult> {
  const threats: string[] = [];
  const normalizedMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const rawName = fileName || '';

  // 1. EICAR standard antivirus test signature
  const eicarBuf = Buffer.from(EICAR_TEST_SIGNATURE, 'ascii');
  if (buffer.includes(eicarBuf)) {
    threats.push('EICAR-Standard-Antivirus-Test-File');
  }

  // 2. PDF active-content heuristics
  const isPdf =
    normalizedMime === 'application/pdf' ||
    rawName.toLowerCase().endsWith('.pdf') ||
    (buffer.length >= 4 &&
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46);

  if (isPdf) {
    const latin1Content = buffer.toString('latin1');
    for (const rule of PDF_ACTIVE_CONTENT_RULES) {
      if (rule.pattern.test(latin1Content)) {
        threats.push(rule.threat);
      }
    }
  }

  // 3. Suspicious null-byte filename / double-extension spoofing
  if (rawName.includes('\0') || /%00/i.test(rawName)) {
    threats.push('Filename.NullByteInjection');
  }

  const trimmedName = rawName.trim();
  if (DOUBLE_EXTENSION_SPOOF_REGEX.test(trimmedName)) {
    threats.push('Filename.DoubleExtensionSpoofing');
  }

  // 4. Optional ClamAV TCP zINSTREAM hook (fail-closed by default when CLAMAV_HOST is explicitly set)
  let scanner = 'builtin-heuristic';
  const clamHost = process.env.CLAMAV_HOST?.trim();
  const clamPortRaw = process.env.CLAMAV_PORT?.trim();
  const clamFailClosed = process.env.CLAMAV_FAIL_CLOSED !== '0';
  if (clamHost) {
    const clamPort = clamPortRaw && Number.isFinite(Number(clamPortRaw)) ? Number(clamPortRaw) : 3310;
    const clamResult = await scanWithClamAv(buffer, clamHost, clamPort);
    if (clamResult.scanned) {
      scanner = 'clamav+builtin-heuristic';
      threats.push(...clamResult.threats);
    } else if (clamFailClosed) {
      scanner = 'clamav';
      threats.push('ClamAV.ScannerUnavailable');
    }
  }

  const uniqueThreats = Array.from(new Set(threats));
  return {
    clean: uniqueThreats.length === 0,
    scanner,
    threats: uniqueThreats,
  };
}
