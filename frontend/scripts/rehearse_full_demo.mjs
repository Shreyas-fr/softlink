import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPEN_TMS = path.resolve(__dirname, '../..');
const FRONTEND = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const SHIPMENT_ID = '1f40d099-8bba-4618-81e0-dcd73d69c590';
const RUN_LABEL = process.env.RUN_LABEL || 'run';
const SHOT_DIR = path.join(OPEN_TMS, 'demo_screenshots/rehearsal');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const INV_PDF = path.join(OPEN_TMS, 'sample_docs/mismatch/commercial_invoice_INV-2026-001.pdf');
const PKL_V1_PDF = path.join(OPEN_TMS, 'sample_docs/mismatch/packing_list_PKL-2026-001.pdf');
const PKL_V2_PDF = path.join(OPEN_TMS, 'sample_docs/mismatch/packing_list_PKL-2026-001_v2_corrected.pdf');

async function login(page, email) {
  await page.goto(`${FRONTEND}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', 'OneShipDemo123!');
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 }),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForLoadState('networkidle');
}

async function timed(timings, step, fn) {
  const t0 = Date.now();
  const res = await fn();
  const secs = ((Date.now() - t0) / 1000).toFixed(2);
  timings.push({ step, seconds: Number(secs) });
  console.log(`  [timing] ${step}: ${secs}s`);
  return res;
}

async function main() {
  const totalStart = Date.now();
  const timings = [];
  const defects = [];

  await timed(timings, 'Step 0: Reset demo shipment', async () => {
    execSync(
      'DATABASE_URL="postgresql://shreyasdivekar@localhost:5432/oneship_tms" npx tsx src/scripts/seedOneShipDemo.ts --reset-demo-shipment',
      { cwd: path.join(OPEN_TMS, 'backend'), stdio: 'pipe' },
    );
  });

  const browser = await chromium.launch({ headless: true });

  try {
    const expCtx = await browser.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
    const page = await expCtx.newPage();

    await timed(timings, 'Step 1: Exporter login & open OneShip Hub', async () => {
      await login(page, 'exporter@oneship.demo');
      await page.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      await page.getByRole('link', { name: /SHP-MUM-HAM-001/i }).first().click();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: /OneShip Hub/i }).or(page.getByRole('tab', { name: /OneShip Hub/i })).first().click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(SHOT_DIR, '01_exporter_hub_clean.png'), fullPage: true });
    });

    await timed(timings, 'Step 2: Invite Forwarder, Broker, Transporter via UI', async () => {
      await page.getByRole('button', { name: /Partners/i }).or(page.getByRole('tab', { name: /Partners/i })).first().click();
      await page.waitForTimeout(400);
      for (const label of ['Demo Freight Forwarder', 'Demo Customs Broker', 'Demo Transporter']) {
        await page.locator('#oneship-partner-preset').click();
        await page.getByRole('option', { name: new RegExp(label, 'i') }).first().click();
        await page.waitForTimeout(150);
        await page.getByRole('button', { name: /^Invite$/i }).first().click();
        await page.waitForTimeout(700);
      }
      await page.screenshot({ path: path.join(SHOT_DIR, '02_partners_invited.png'), fullPage: true });
    });

    await timed(timings, 'Step 3: All 3 partners accept via UI', async () => {
      for (const email of ['forwarder@oneship.demo', 'broker@oneship.demo', 'transporter@oneship.demo']) {
        const pCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
        const pPage = await pCtx.newPage();
        await login(pPage, email);
        await pPage.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
        await pPage.waitForTimeout(500);
        await pPage.getByRole('button', { name: /Accept Invitation/i }).first().click();
        await pPage.waitForTimeout(700);
        if (email === 'forwarder@oneship.demo') {
          await pPage.screenshot({ path: path.join(SHOT_DIR, '03_forwarder_accepted.png'), fullPage: true });
        }
        await pCtx.close();
      }
    });

    await timed(timings, 'Step 4-5a: Upload Commercial Invoice v1 & live extraction', async () => {
      await page.getByRole('button', { name: /Documents & AI/i }).or(page.getByRole('tab', { name: /Documents & AI/i })).first().click();
      await page.waitForTimeout(400);
      await page.locator('#oneship-doc-type').click();
      await page.getByRole('option', { name: /Commercial Invoice/i }).first().click();
      await page.locator('#oneship-doc-file').setInputFiles(INV_PDF);
      await page.getByRole('button', { name: /Upload & Extract/i }).first().click();
      await page.waitForSelector('text=/Elapsed:/i', { timeout: 15000 });
      await page.waitForTimeout(2000);
      await page.screenshot({ path: path.join(SHOT_DIR, '04_processing_elapsed_timer.png'), fullPage: true });
      await page.waitForFunction(
        () => {
          const t = document.body.innerText;
          return t.includes('INV-2026-001') && t.includes('Job: COMPLETED') && !t.includes('Extracting structured fields');
        },
        null,
        { timeout: 110000 },
      );
    });

    await timed(timings, 'Step 4-6b: Upload Packing List v1 (120u) & live extraction', async () => {
      await page.locator('#oneship-doc-type').click();
      await page.getByRole('option', { name: /Packing List/i }).first().click();
      await page.locator('#oneship-doc-file').setInputFiles(PKL_V1_PDF);
      await page.getByRole('button', { name: /Upload & Extract/i }).first().click();
      await page.waitForSelector('text=/Elapsed:/i', { timeout: 15000 });
      await page.waitForFunction(
        () => {
          const t = document.body.innerText;
          return t.includes('PKL-2026-001') && !t.includes('Extracting structured fields') && !t.includes('Queued for AI extraction');
        },
        null,
        { timeout: 110000 },
      );
      await page.screenshot({ path: path.join(SHOT_DIR, '05_documents_extracted_unverified.png'), fullPage: true });
    });

    await timed(timings, 'Step 7-8: Verify 1 OPEN quantity discrepancy & task in UI', async () => {
      await page.getByRole('button', { name: /Discrepancies/i }).or(page.getByRole('tab', { name: /Discrepancies/i })).first().click();
      await page.waitForTimeout(700);
      const discText = await page.locator('body').innerText();
      if (!(discText.includes('1 discrepancy found') && discText.includes('quantity') && discText.includes('100') && discText.includes('120') && discText.includes('OPEN'))) {
        defects.push('Step 7: Expected 1 OPEN quantity discrepancy (100 vs 120)');
      }
      await page.screenshot({ path: path.join(SHOT_DIR, '06_discrepancy_open.png'), fullPage: true });
      await page.getByRole('button', { name: /Tasks & Timeline/i }).or(page.getByRole('tab', { name: /Tasks & Timeline/i })).first().click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(SHOT_DIR, '07_correction_task_open.png'), fullPage: true });
    });

    await timed(timings, 'Step 9: Upload corrected Packing List v2 (100u) -> CORRECTED', async () => {
      await page.getByRole('button', { name: /Documents & AI/i }).or(page.getByRole('tab', { name: /Documents & AI/i })).first().click();
      await page.waitForTimeout(400);
      const packingCard = page.locator('div', { hasText: /Packing List/i }).filter({ has: page.getByRole('button', { name: /Upload New Version/i }) }).last();
      await packingCard.getByRole('button', { name: /Upload New Version/i }).first().click();
      await page.waitForTimeout(400);
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type="file"]').setInputFiles(PKL_V2_PDF);
      await dialog.getByRole('button', { name: /Upload Version|Upload & Extract|Upload/i }).last().click();
      await page.waitForSelector('text=/Elapsed:/i', { timeout: 15000 });
      await page.waitForFunction(
        () => {
          const t = document.body.innerText;
          return t.includes('PKL-2026-001-REV2') && !t.includes('Extracting structured fields') && !t.includes('Queued for AI extraction');
        },
        null,
        { timeout: 110000 },
      );
      await page.getByRole('button', { name: /Discrepancies/i }).or(page.getByRole('tab', { name: /Discrepancies/i })).first().click();
      await page.waitForTimeout(700);
      const postDisc = await page.locator('body').innerText();
      if (!(postDisc.includes('CORRECTED') && !postDisc.includes('OPEN'))) {
        defects.push('Step 9: Discrepancy did not transition to CORRECTED');
      }
      await page.screenshot({ path: path.join(SHOT_DIR, '08_discrepancy_corrected_v2.png'), fullPage: true });
    });

    await timed(timings, 'Step 10-11: Simulated webhook (201/409) & UI Timeline/Integrations', async () => {
      const out = execSync(`${path.join(OPEN_TMS, 'scripts/simulate_transporter_event.sh')} --duplicate`, { encoding: 'utf8' });
      if (!out.includes('HTTP 201') || !out.includes('HTTP 409')) {
        defects.push('Step 10: Expected HTTP 201 then HTTP 409 from webhook script');
      }
      await page.getByRole('button', { name: /Tasks & Timeline/i }).or(page.getByRole('tab', { name: /Tasks & Timeline/i })).first().click();
      await page.waitForTimeout(700);
      const tl = await page.locator('body').innerText();
      if (!(tl.includes('Simulated transporter system') && tl.includes('ARRIVED_AT_PORT'))) {
        defects.push('Step 11: Timeline missing Simulated transporter system / ARRIVED_AT_PORT');
      }
      await page.screenshot({ path: path.join(SHOT_DIR, '09_webhook_timeline.png'), fullPage: true });
      await page.goto(`${FRONTEND}/oneship/integrations`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(SHOT_DIR, '10_integrations_page.png'), fullPage: true });
    });

    await timed(timings, 'Step 12: Unauthorized Outsider denied in UI', async () => {
      const outCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
      const outPage = await outCtx.newPage();
      await login(outPage, 'outsider@unauthorized.demo');
      await outPage.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
      await outPage.waitForTimeout(600);
      if ((await outPage.locator('body').innerText()).includes('SHP-MUM-HAM-001')) {
        defects.push('Step 12: Outsider saw SHP-MUM-HAM-001');
      }
      await outPage.screenshot({ path: path.join(SHOT_DIR, '11_outsider_denied.png'), fullPage: true });
      await outCtx.close();
    });

    await timed(timings, 'Step 13: Verify docs in UI & Export Verified Packet (JSON)', async () => {
      await page.goto(`${FRONTEND}/shipments/${SHIPMENT_ID}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: /OneShip Hub/i }).or(page.getByRole('tab', { name: /OneShip Hub/i })).first().click();
      await page.waitForTimeout(600);

      // Export BEFORE verifying -> expect fullyVerified: false
      const [dlBefore] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /Export packet \(JSON\)/i }).first().click(),
      ]);
      const prePath = await dlBefore.path();
      const prePacket = JSON.parse(fs.readFileSync(prePath, 'utf8'));
      if (prePacket.fullyVerified !== false) {
        defects.push('Step 13: Expected pre-verify packet fullyVerified === false');
      }

      // Click Verify & Approve on all latest unverified documents (v1 Invoice + v2 Packing List)
      while (await page.getByRole('button', { name: /Verify & Approve/i }).count() > 0) {
        await page.getByRole('button', { name: /Verify & Approve/i }).first().click();
        await page.waitForTimeout(600);
      }

      // Export AFTER verifying -> expect fullyVerified: true
      const [dlAfter] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /Export packet \(JSON\)/i }).first().click(),
      ]);
      const postPath = await dlAfter.path();
      const postPacket = JSON.parse(fs.readFileSync(postPath, 'utf8'));
      console.log('  Post-verify exported packet:', JSON.stringify({
        schemaVersion: postPacket.schemaVersion,
        fullyVerified: postPacket.fullyVerified,
        unverifiedDocumentCount: postPacket.unverifiedDocumentCount,
        openDiscrepancyCount: postPacket.openDiscrepancyCount,
        disclaimer: postPacket.disclaimer,
      }));
      if (postPacket.fullyVerified !== true || postPacket.unverifiedDocumentCount !== 0) {
        defects.push(`Step 13: Expected fullyVerified=true, got ${postPacket.fullyVerified} (unverified=${postPacket.unverifiedDocumentCount})`);
      }
      if (!postPacket.disclaimer?.includes('not an integration with Logi-Sys or Live IMPEX')) {
        defects.push('Step 13: Missing required disclaimer in exported packet');
      }
      await page.screenshot({ path: path.join(SHOT_DIR, '12_verified_and_exported.png'), fullPage: true });
    });

    await expCtx.close();

    const totalSecs = ((Date.now() - totalStart) / 1000).toFixed(2);
    console.log(`\n=== REHEARSAL [${RUN_LABEL}] COMPLETE in ${totalSecs}s ===`);
    console.log('Per-step timings:', JSON.stringify(timings));
    console.log('Defects found:', defects.length, defects);
    if (defects.length > 0) process.exit(1);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
