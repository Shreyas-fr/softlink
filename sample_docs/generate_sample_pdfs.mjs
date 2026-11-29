import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createPdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  let content = 'BT\n/F1 11 Tf\n50 760 Td\n16 TL\n';
  for (let i = 0; i < lines.length; i++) {
    content += i === 0 ? `(${esc(lines[i])}) Tj\n` : `T* (${esc(lines[i])}) Tj\n`;
  }
  content += 'ET\n';

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

const docs = [
  {
    relPath: 'mismatch/commercial_invoice_INV-2026-001.pdf',
    lines: [
      'COMMERCIAL INVOICE',
      'Invoice Number: INV-2026-001',
      'Invoice Date: 2026-11-29',
      'Shipment Reference: SHP-MUM-HAM-001',
      'Exporter / Seller: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      'Consignee / Buyer: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      'Notify Party: EuroClear Customs Brokers GmbH, Hamburg, Germany',
      'Country of Origin: India',
      'Port of Loading: Nhava Sheva (INNSA), Mumbai, India',
      'Destination: Hamburg (DEHAM), Germany',
      'Incoterms: CIF Hamburg',
      'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      'Total Quantity: 100 units',
      'Gross Weight: 1250 kg',
      'Net Weight: 1100 kg',
      'Currency: USD',
      'Total Declared Value: 45000.00',
    ],
  },
  {
    relPath: 'mismatch/packing_list_PKL-2026-001.pdf',
    lines: [
      'PACKING LIST',
      'Packing List Number: PKL-2026-001',
      'Document Date: 2026-11-29',
      'Shipment Reference: SHP-MUM-HAM-001',
      'Exporter / Shipper: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      'Consignee: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      'Notify Party: EuroClear Customs Brokers GmbH, Hamburg, Germany',
      'Country of Origin: India',
      'Port of Loading: Nhava Sheva (INNSA), Mumbai, India',
      'Destination: Hamburg (DEHAM), Germany',
      'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      'Total Quantity: 120 units',
      'Package Count: 12 wooden crates',
      'Gross Weight: 1254 kg',
      'Net Weight: 1100 kg',
      'Currency: USD',
    ],
  },
  {
    relPath: 'mismatch/packing_list_PKL-2026-001_v2_corrected.pdf',
    lines: [
      'PACKING LIST (REVISED v2)',
      'Packing List Number: PKL-2026-001-REV2',
      'Document Date: 2026-11-29',
      'Shipment Reference: SHP-MUM-HAM-001',
      'Exporter / Shipper: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      'Consignee: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      'Notify Party: EuroClear Customs Brokers GmbH, Hamburg, Germany',
      'Country of Origin: India',
      'Port of Loading: Nhava Sheva (INNSA), Mumbai, India',
      'Destination: Hamburg (DEHAM), Germany',
      'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      'Total Quantity: 100 units',
      'Package Count: 10 wooden crates',
      'Gross Weight: 1252 kg',
      'Net Weight: 1100 kg',
      'Currency: USD',
    ],
  },
  {
    relPath: 'clean/commercial_invoice_clean.pdf',
    lines: [
      'COMMERCIAL INVOICE',
      'Invoice Number: INV-2026-002',
      'Invoice Date: 2026-11-29',
      'Shipment Reference: SHP-MUM-HAM-002',
      'Exporter / Seller: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      'Consignee / Buyer: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      'Notify Party: EuroClear Customs Brokers GmbH, Hamburg, Germany',
      'Country of Origin: India',
      'Port of Loading: Nhava Sheva (INNSA), Mumbai, India',
      'Destination: Hamburg (DEHAM), Germany',
      'Incoterms: CIF Hamburg',
      'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      'Total Quantity: 100 units',
      'Gross Weight: 1250 kg',
      'Net Weight: 1100 kg',
      'Currency: USD',
      'Total Declared Value: 45000.00',
    ],
  },
  {
    relPath: 'clean/packing_list_clean.pdf',
    lines: [
      'PACKING LIST',
      'Packing List Number: PKL-2026-002',
      'Document Date: 2026-11-29',
      'Shipment Reference: SHP-MUM-HAM-002',
      'Exporter / Shipper: Mumbai Precision Exports Pvt Ltd, JNPT Nhava Sheva, Mumbai, India',
      'Consignee: Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany',
      'Notify Party: EuroClear Customs Brokers GmbH, Hamburg, Germany',
      'Country of Origin: India',
      'Port of Loading: Nhava Sheva (INNSA), Mumbai, India',
      'Destination: Hamburg (DEHAM), Germany',
      'Cargo Description: Industrial Precision Brass Valves - Model PV-200',
      'Total Quantity: 100 units',
      'Package Count: 10 wooden crates',
      'Gross Weight: 1250 kg',
      'Net Weight: 1100 kg',
      'Currency: USD',
    ],
  },
];

for (const doc of docs) {
  const fullPath = path.join(__dirname, doc.relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const buf = createPdf(doc.lines);
  fs.writeFileSync(fullPath, buf);
  console.log(`Wrote ${doc.relPath} (${buf.length} bytes)`);
}
