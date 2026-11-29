import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const SHIPMENT_ID = process.env.SHIPMENT_ID || '1f40d099-8bba-4618-81e0-dcd73d69c590';
const SCREENSHOT_DIR = path.resolve(__dirname, '../../demo_screenshots');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Fallback to cached chromium executable if playwright's exact build isn't downloaded
function resolveExecutablePath() {
  const defaultPath = chromium.executablePath();
  if (fs.existsSync(defaultPath)) return undefined;
  const cacheRoot = path.join(process.env.HOME || '', 'Library/Caches/ms-playwright');
  if (fs.existsSync(cacheRoot)) {
    const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      const candidates = [
        path.join(cacheRoot, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        path.join(cacheRoot, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

async function login(page, email, password) {
  await page.goto(`${FRONTEND_URL}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15000 }),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForLoadState('networkidle');
}

async function run() {
  const execPath = resolveExecutablePath();
  console.log('Launching Chromium headless:', execPath || 'default playwright binary');
  const browser = await chromium.launch({ headless: true, executablePath: execPath });
  const defects = [];

  try {
    // === 1. DEMO EXPORTER ===
    console.log('\n=== [1] Demo Exporter Flow ===');
    const expCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await expCtx.newPage();
    const consoleErrors = [];
    const failedReqs = [];
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('response', (res) => { if (res.status() >= 400 && !res.url().includes('favicon')) failedReqs.push(`${res.status()} ${res.url()}`); });

    await login(page, 'exporter@oneship.demo', 'OneShipDemo123!');
    await page.goto(`${FRONTEND_URL}/shipments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    const shipmentsText = await page.locator('body').innerText();
    console.log('Exporter /shipments contains SHP-MUM-HAM-001:', shipmentsText.includes('SHP-MUM-HAM-001'));
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_exporter_shipments.png'), fullPage: true });

    await page.goto(`${FRONTEND_URL}/shipments/${SHIPMENT_ID}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);

    // Click OneShip Hub tab
    const hubTab = page.getByRole('button', { name: /OneShip Hub/i }).or(page.getByRole('tab', { name: /OneShip Hub/i })).first();
    await hubTab.click();
    await page.waitForTimeout(1000);

    // Documents & AI sub-tab (default)
    const docsText = await page.locator('body').innerText();
    const checks = {
      hasDocumentsHeading: /Documents/i.test(docsText),
      hasInvoiceFile: docsText.includes('INV-2026-001.pdf'),
      hasPackingListV1: docsText.includes('packing_list_PKL-2026-001.pdf'),
      hasPackingListV2: docsText.includes('packing_list_PKL-2026-001_v2_corrected.pdf'),
      hasConfidencePercent: /100%/.test(docsText),
      hasUnverifiedBadge: /Unverified/i.test(docsText),
      noCachedFallbackBadge: !/Cached fallback/i.test(docsText),
      hasUploadNewVersionBtn: /Upload New Version/i.test(docsText) || /Upload/i.test(docsText),
    };
    console.log('Exporter Documents & AI checks:', JSON.stringify(checks, null, 2));
    for (const [k, v] of Object.entries(checks)) { if (!v) defects.push(`Exporter Docs check failed: ${k}`); }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_exporter_documents_ai.png'), fullPage: true });

    // Discrepancies sub-tab
    await page.getByRole('button', { name: /Discrepancies/i }).or(page.getByRole('tab', { name: /Discrepancies/i })).first().click();
    await page.waitForTimeout(800);
    const discText = await page.locator('body').innerText();
    const discChecks = {
      hasQuantityMismatch: /quantity/i.test(discText),
      hasBothValues: discText.includes('100') && discText.includes('120'),
      hasHighSeverity: /HIGH/i.test(discText),
      hasStatusBadge: /CORRECTED|OPEN/i.test(discText),
      hasTaskLink: /Task|Issue/i.test(discText),
    };
    console.log('Exporter Discrepancies checks:', JSON.stringify(discChecks, null, 2));
    for (const [k, v] of Object.entries(discChecks)) { if (!v) defects.push(`Exporter Discrepancies check failed: ${k}`); }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_exporter_discrepancies.png'), fullPage: true });

    // Tasks & Timeline sub-tab
    await page.getByRole('button', { name: /Tasks & Timeline/i }).or(page.getByRole('tab', { name: /Tasks & Timeline/i })).first().click();
    await page.waitForTimeout(800);
    const ttText = await page.locator('body').innerText();
    const ttChecks = {
      hasCorrectionTaskTitle: ttText.includes('[OneShip Discrepancy] quantity mismatch'),
      hasTimelineResolved: ttText.includes('oneship.discrepancy_resolved') || ttText.includes('auto-resolved'),
      hasPartnerAcceptedEvent: ttText.includes('Demo Freight Forwarder accepted invitation') || ttText.includes('oneship.partner_accepted'),
    };
    console.log('Exporter Tasks & Timeline checks:', JSON.stringify(ttChecks, null, 2));
    for (const [k, v] of Object.entries(ttChecks)) { if (!v) defects.push(`Exporter Tasks/Timeline check failed: ${k}`); }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_exporter_tasks_timeline.png'), fullPage: true });

    // Partners sub-tab
    await page.getByRole('button', { name: /Partners/i }).or(page.getByRole('tab', { name: /Partners/i })).first().click();
    await page.waitForTimeout(800);
    const partnerText = await page.locator('body').innerText();
    const partnerChecks = {
      hasForwarderAccepted: partnerText.includes('Demo Freight Forwarder') && /ACCEPTED/i.test(partnerText),
      hasInviteForm: /Invite Partner/i.test(partnerText),
    };
    console.log('Exporter Partners checks:', JSON.stringify(partnerChecks, null, 2));
    for (const [k, v] of Object.entries(partnerChecks)) { if (!v) defects.push(`Exporter Partners check failed: ${k}`); }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_exporter_partners.png'), fullPage: true });

    console.log('Exporter console errors:', consoleErrors);
    console.log('Exporter HTTP >=400:', failedReqs);
    await expCtx.close();

    // === 2. DEMO FREIGHT FORWARDER (ACCEPTED PARTNER) ===
    console.log('\n=== [2] Demo Freight Forwarder Flow ===');
    const fwdCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const fwdPage = await fwdCtx.newPage();
    const fwdErrors = [];
    fwdPage.on('console', (msg) => { if (msg.type() === 'error') fwdErrors.push(msg.text()); });

    await login(fwdPage, 'forwarder@oneship.demo', 'OneShipDemo123!');
    await fwdPage.goto(`${FRONTEND_URL}/shipments`, { waitUntil: 'networkidle' });
    await fwdPage.waitForTimeout(1000);
    const fwdShipListText = await fwdPage.locator('body').innerText();
    console.log('Forwarder /shipments shows OneShip Shared Shipments with SHP-MUM-HAM-001:', fwdShipListText.includes('SHP-MUM-HAM-001'));
    if (!fwdShipListText.includes('SHP-MUM-HAM-001')) defects.push('Forwarder /shipments missing SHP-MUM-HAM-001');
    await fwdPage.screenshot({ path: path.join(SCREENSHOT_DIR, '06_forwarder_shipments_banner.png'), fullPage: true });

    await fwdPage.goto(`${FRONTEND_URL}/shipments/${SHIPMENT_ID}`, { waitUntil: 'networkidle' });
    await fwdPage.waitForTimeout(1000);
    await fwdPage.getByRole('button', { name: /OneShip Hub/i }).or(fwdPage.getByRole('tab', { name: /OneShip Hub/i })).first().click();
    await fwdPage.waitForTimeout(1000);
    const fwdHubText = await fwdPage.locator('body').innerText();
    console.log('Forwarder OneShip Hub shows INV-2026-001:', fwdHubText.includes('INV-2026-001.pdf'));
    if (!fwdHubText.includes('INV-2026-001.pdf')) defects.push('Forwarder OneShip Hub failed to render documents');
    await fwdPage.screenshot({ path: path.join(SCREENSHOT_DIR, '07_forwarder_oneship_hub.png'), fullPage: true });
    console.log('Forwarder console errors:', fwdErrors);
    await fwdCtx.close();

    // === 3. UNAUTHORIZED OUTSIDER ===
    console.log('\n=== [3] Unauthorized Logistics Corp Flow ===');
    const outCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const outPage = await outCtx.newPage();
    await login(outPage, 'outsider@unauthorized.demo', 'OneShipDemo123!');
    await outPage.goto(`${FRONTEND_URL}/shipments`, { waitUntil: 'networkidle' });
    await outPage.waitForTimeout(800);
    const outListText = await outPage.locator('body').innerText();
    const outsiderCannotSeeInList = !outListText.includes('SHP-MUM-HAM-001');
    console.log('Outsider /shipments does NOT show SHP-MUM-HAM-001:', outsiderCannotSeeInList);
    if (!outsiderCannotSeeInList) defects.push('SECURITY: Outsider saw SHP-MUM-HAM-001 in /shipments');

    await outPage.goto(`${FRONTEND_URL}/shipments/${SHIPMENT_ID}`, { waitUntil: 'networkidle' });
    await outPage.waitForTimeout(800);
    const outDetailText = await outPage.locator('body').innerText();
    const outsiderDeniedDetail = !outDetailText.includes('INV-2026-001') && !outDetailText.includes('SHP-MUM-HAM-001');
    console.log('Outsider direct /shipments/:id denied (no shipment/doc data leaked):', outsiderDeniedDetail);
    if (!outsiderDeniedDetail) defects.push('SECURITY: Outsider saw data on direct /shipments/:id');
    await outPage.screenshot({ path: path.join(SCREENSHOT_DIR, '08_outsider_denied.png'), fullPage: true });
    await outCtx.close();

    console.log('\n=== SUMMARY ===');
    console.log('Screenshots saved to:', SCREENSHOT_DIR);
    console.log('Defects found:', defects.length, defects);
    if (defects.length > 0) process.exit(1);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
