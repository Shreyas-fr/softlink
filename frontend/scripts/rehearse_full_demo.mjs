import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPEN_TMS = path.resolve(__dirname, '../..');
const FRONTEND = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const SHIPMENT_ID = '1f40d099-8bba-4618-81e0-dcd73d69c590';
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

async function main() {
  const workarounds = [];
  const defects = [];

  console.log('=== STEP 0: Reset ONLY SHP-MUM-HAM-001 ===');
  execSync(
    'DATABASE_URL="postgresql://shreyasdivekar@localhost:5432/oneship_tms" npx tsx src/scripts/seedOneShipDemo.ts --reset-demo-shipment',
    { cwd: path.join(OPEN_TMS, 'backend'), stdio: 'pipe' },
  );
  console.log('Reset complete.');

  const browser = await chromium.launch({ headless: true });

  try {
    // === STEP 1 & 2: EXPORTER LOGIN + INVITE ALL 3 PARTNERS IN UI ===
    console.log('\n=== STEPS 1-2: Exporter opens SHP-MUM-HAM-001 & invites 3 partners via UI ===');
    const expCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await expCtx.newPage();
    await login(page, 'exporter@oneship.demo');
    await page.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    await page.getByRole('link', { name: /SHP-MUM-HAM-001/i }).first().click();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: /OneShip Hub/i }).or(page.getByRole('tab', { name: /OneShip Hub/i })).first().click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOT_DIR, '01_exporter_hub_clean.png'), fullPage: true });

    // Switch to Partners tab and invite all 3 via shadcn Select dropdown presets
    await page.getByRole('button', { name: /Partners/i }).or(page.getByRole('tab', { name: /Partners/i })).first().click();
    await page.waitForTimeout(600);

    for (const label of ['Demo Freight Forwarder', 'Demo Customs Broker', 'Demo Transporter']) {
      await page.locator('#oneship-partner-preset').click();
      await page.getByRole('option', { name: new RegExp(label, 'i') }).first().click();
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: /^Invite$/i }).first().click();
      await page.waitForTimeout(900);
      console.log(`  Invited ${label} via UI`);
    }
    const partnerTabText = await page.locator('body').innerText();
    console.log('  All 3 partners shown as INVITED:',
      partnerTabText.includes('Demo Freight Forwarder') &&
      partnerTabText.includes('Demo Customs Broker') &&
      partnerTabText.includes('Demo Transporter'));
    await page.screenshot({ path: path.join(SHOT_DIR, '02_partners_invited.png'), fullPage: true });

    // === STEP 3: EACH PARTNER LOGS IN & CLICKS ACCEPT IN UI ===
    console.log('\n=== STEP 3: Partners accept invitations via UI ===');
    for (const email of ['forwarder@oneship.demo', 'broker@oneship.demo', 'transporter@oneship.demo']) {
      const pCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
      const pPage = await pCtx.newPage();
      await login(pPage, email);
      await pPage.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
      await pPage.waitForTimeout(800);
      const acceptBtn = pPage.getByRole('button', { name: /Accept Invitation/i }).first();
      await acceptBtn.click();
      await pPage.waitForTimeout(1000);
      if (email === 'forwarder@oneship.demo') {
        await pPage.screenshot({ path: path.join(SHOT_DIR, '03_forwarder_accepted.png'), fullPage: true });
      }
      console.log(`  ${email} accepted via UI`);
      await pCtx.close();
    }

    // === STEPS 4-6: EXPORTER UPLOADS INVOICE + PACKING LIST v1 THROUGH UI ===
    console.log('\n=== STEPS 4-6: Exporter uploads Invoice & Packing List v1 via UI ===');
    await page.getByRole('button', { name: /Documents & AI/i }).or(page.getByRole('tab', { name: /Documents & AI/i })).first().click();
    await page.waitForTimeout(600);

    // Upload Commercial Invoice via shadcn Select + file input
    await page.locator('#oneship-doc-type').click();
    await page.getByRole('option', { name: /Commercial Invoice/i }).first().click();
    await page.locator('#oneship-doc-file').setInputFiles(INV_PDF);
    await page.getByRole('button', { name: /Upload & Extract/i }).first().click();

    // Verify live processing banner with elapsed timer appears!
    await page.waitForSelector('text=/Elapsed:/i', { timeout: 15000 });
    await page.waitForTimeout(3000); // let timer tick a few seconds
    const procText = await page.locator('body').innerText();
    const elapsedMatch = procText.match(/Elapsed:\s*\d+s/i);
    console.log('  Live processing banner verified in UI:', elapsedMatch ? elapsedMatch[0] : 'MISSING');
    if (!elapsedMatch) defects.push('Live elapsed-time banner not visible during extraction');
    await page.screenshot({ path: path.join(SHOT_DIR, '04_processing_elapsed_timer.png'), fullPage: true });

    // Wait for Invoice job to complete in UI
    await page.waitForFunction(
      () => {
        const t = document.body.innerText;
        return t.includes('INV-2026-001') && t.includes('Job: COMPLETED') && !t.includes('Extracting structured fields');
      },
      null,
      { timeout: 110000 },
    );
    console.log('  Invoice v1 extraction COMPLETED in UI!');

    // Upload Packing List v1 (120 units)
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
    console.log('  Packing List v1 (120u) extraction COMPLETED in UI!');
    await page.screenshot({ path: path.join(SHOT_DIR, '05_documents_extracted_unverified.png'), fullPage: true });

    // === STEPS 7-8: VERIFY EXACTLY 1 OPEN DISCREPANCY & TASK IN UI ===
    console.log('\n=== STEPS 7-8: Verify Open Discrepancy & Task in UI ===');
    await page.getByRole('button', { name: /Discrepancies/i }).or(page.getByRole('tab', { name: /Discrepancies/i })).first().click();
    await page.waitForTimeout(1000);
    const discText = await page.locator('body').innerText();
    const discOk = discText.includes('1 discrepancy found') && discText.includes('quantity') && discText.includes('100') && discText.includes('120') && discText.includes('OPEN');
    console.log('  UI Discrepancy check (1 OPEN quantity 100 vs 120):', discOk);
    if (!discOk) defects.push('Expected 1 OPEN quantity discrepancy (100 vs 120) in UI');
    await page.screenshot({ path: path.join(SHOT_DIR, '06_discrepancy_open.png'), fullPage: true });

    await page.getByRole('button', { name: /Tasks & Timeline/i }).or(page.getByRole('tab', { name: /Tasks & Timeline/i })).first().click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOT_DIR, '07_correction_task_open.png'), fullPage: true });

    // === STEP 9: UPLOAD CORRECTED PACKING LIST v2 THROUGH UI MODAL ===
    console.log('\n=== STEP 9: Upload Corrected Packing List v2 (100u) via UI ===');
    await page.getByRole('button', { name: /Documents & AI/i }).or(page.getByRole('tab', { name: /Documents & AI/i })).first().click();
    await page.waitForTimeout(600);

    // Click "Upload New Version" on the Packing List card
    const packingCard = page.locator('div', { hasText: /Packing List/i }).filter({ has: page.getByRole('button', { name: /Upload New Version/i }) }).last();
    await packingCard.getByRole('button', { name: /Upload New Version/i }).first().click();
    await page.waitForTimeout(500);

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
    console.log('  Packing List v2 (100u) extraction COMPLETED in UI!');

    // Verify Discrepancy is now CORRECTED in UI
    await page.getByRole('button', { name: /Discrepancies/i }).or(page.getByRole('tab', { name: /Discrepancies/i })).first().click();
    await page.waitForTimeout(1000);
    const postDiscText = await page.locator('body').innerText();
    const correctedOk = postDiscText.includes('CORRECTED') && !postDiscText.includes('OPEN');
    console.log('  UI Discrepancy auto-corrected (CORRECTED):', correctedOk);
    if (!correctedOk) defects.push('Discrepancy did not transition to CORRECTED in UI');
    await page.screenshot({ path: path.join(SHOT_DIR, '08_discrepancy_corrected_v2.png'), fullPage: true });

    // === STEP 10 & 11: FIRE WEBHOOK SCRIPT & VERIFY TIMELINE + INTEGRATIONS PAGE IN UI ===
    console.log('\n=== STEPS 10-11: Fire webhook script & verify UI Timeline + Integrations ===');
    const webhookOut = execSync(`${path.join(OPEN_TMS, 'scripts/simulate_transporter_event.sh')} --duplicate`, { encoding: 'utf8' });
    console.log(webhookOut.trim());

    await page.getByRole('button', { name: /Tasks & Timeline/i }).or(page.getByRole('tab', { name: /Tasks & Timeline/i })).first().click();
    await page.waitForTimeout(1000);
    const tlText = await page.locator('body').innerText();
    const webhookUiOk = tlText.includes('Simulated transporter system') && tlText.includes('ARRIVED_AT_PORT');
    console.log('  UI Timeline shows Simulated transporter system + ARRIVED_AT_PORT:', webhookUiOk);
    if (!webhookUiOk) defects.push('Webhook event not visible on UI Timeline');
    await page.screenshot({ path: path.join(SHOT_DIR, '09_webhook_timeline.png'), fullPage: true });

    await page.goto(`${FRONTEND}/oneship/integrations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOT_DIR, '10_integrations_page.png'), fullPage: true });
    await expCtx.close();

    // === STEP 12: OUTSIDER DENIED IN UI ===
    console.log('\n=== STEP 12: Unauthorized Outsider denied in UI ===');
    const outCtx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const outPage = await outCtx.newPage();
    await login(outPage, 'outsider@unauthorized.demo');
    await outPage.goto(`${FRONTEND}/shipments`, { waitUntil: 'networkidle' });
    await outPage.waitForTimeout(800);
    const outOk = !(await outPage.locator('body').innerText()).includes('SHP-MUM-HAM-001');
    console.log('  Outsider sees zero shipments:', outOk);
    if (!outOk) defects.push('Outsider saw SHP-MUM-HAM-001');
    await outPage.screenshot({ path: path.join(SHOT_DIR, '11_outsider_denied.png'), fullPage: true });
    await outCtx.close();

    console.log('\n=== REHEARSAL SUMMARY ===');
    console.log('Screenshots:', SHOT_DIR);
    console.log('Workarounds needed:', workarounds.length);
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
