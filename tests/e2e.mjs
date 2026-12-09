// End-to-end check of the built MITM extension (dist/) in Playwright's Chromium.
// Usage: npm run build && npm run test:e2e [-- <screenshot dir>]
// Needs Chromium for playwright-core (npx playwright-core install chromium) or CHROMIUM_PATH.
// Branded Google Chrome no longer accepts --load-extension, so it can't be used here.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = fileURLToPath(new URL('../dist', import.meta.url));
const SHOTS = process.argv[2];
const exe = process.env.CHROMIUM_PATH || chromium.executablePath();

// Start the test server unless one is already listening.
let server = null;
if (!(await fetch('http://localhost:3000/').then(() => true, () => false))) {
  server = spawn(process.execPath, [fileURLToPath(new URL('../test-server/server.mjs', import.meta.url))], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !(await fetch('http://localhost:3000/').then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
}
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'mitm-')), {
  executablePath: exe, headless: false,
  args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1100, height: 720 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;

const page = ctx.pages()[0] ?? await ctx.newPage();
await page.goto('http://localhost:3000/');
// Each MITM UI works on one tab only. Pin this UI to the test page (no auto-attach with ?tab=).
// Playwright can reach the worker a moment before Chrome binds the extension APIs into it.
for (let i = 0; i < 50 && !(await sw.evaluate(() => typeof chrome.tabs === 'object').catch(() => false)); i++) await new Promise((r) => setTimeout(r, 100));
const pageTabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:3000/*' }))[0].id);
let ui = await ctx.newPage();
await ui.goto(`chrome-extension://${extId}/sidepanel.html?tab=${pageTabId}&noauto=1`);
await ui.waitForFunction(() => document.querySelector('#targetText').textContent === 'Not attached');

const rows = () => ui.locator('#list .row');
const waitRow = async (stage, text) => {
  const r = ui.locator(`#list .row.${stage}`, { hasText: text }).first();
  await r.waitFor({ timeout: 5000 });
  await r.click();
  await ui.waitForSelector('#editorHead:not([hidden])');
  return r;
};
const tab = (v) => ui.click(`#tabs button[data-view="${v}"]`);
const forward = () => ui.click('#forwardBtn');
// JSON bodies open as a tree at the response stage; switch to the text editor when a step edits text.
const textMode = async () => { const b = ui.locator('.seg-btn[data-mode="text"]'); if (await b.count()) await b.click(); };
const pageClick = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
const text = (sel) => page.locator(sel).textContent();
const waitText = (sel, re, timeout = 6000) => page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s)?.textContent ?? ''), [sel, re.source], { timeout }).then(() => true, () => false);

try {
  // 0) Data notice: shown before MITM handles any traffic; the worker enforces it.
  await ui.locator('#consent').waitFor({ state: 'visible', timeout: 4000 });
  check('data notice is shown before anything is attached', await ui.locator('#consent').isVisible()
    && /cookies and authorization tokens/.test(await ui.locator('#consentBody').textContent()));
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/00-consent.png` });
  const refused = await ui.evaluate((id) => new Promise((res) => {
    const p = chrome.runtime.connect({ name: 'mitm-ui' });
    p.onMessage.addListener((m) => { if (m.type === 'error') { res(m.message); p.disconnect(); } });
    p.postMessage({ type: 'hello', tabId: id });
    p.postMessage({ type: 'attach', tabId: id });
    setTimeout(() => res('no error'), 1500);
  }), pageTabId);
  check('the worker refuses to attach before agreement', /data notice/.test(refused), refused);
  await ui.click('#consentLater');
  check('"Not now" closes the notice and stays detached', await ui.locator('#consent').isHidden()
    && (await ui.locator('#targetText').textContent()) === 'Not attached');
  await ui.click('#attachBtn');
  check('Attach without agreement shows the notice again', await ui.locator('#consent').isVisible());
  await ui.click('#consentAgree');
  await ui.locator('#consent').waitFor({ state: 'hidden' });
  const consent = await ui.evaluate(() => chrome.storage.local.get('consent'));
  check('agreement is stored (version 1)', consent.consent?.version === 1, JSON.stringify(consent.consent));

  // Attach + gate
  await ui.click('#attachBtn');
  await ui.waitForFunction(() => document.querySelector('#targetText').textContent.startsWith('Attached to'));
  check('attach to test tab', true, await ui.locator('#targetText').textContent());
  await ui.click('#gate');
  await ui.waitForSelector('#gate[aria-checked="true"]');
  check('gate turns on', true);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/01-empty-holding.png` });

  // 1) fetch POST: edit JSON body + header
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  await tab('headers');
  const xTest = ui.locator('.kv input[aria-label^="Header"]').filter({ hasNot: ui.locator('xx') });
  const n = await xTest.count();
  for (let i = 0; i < n; i++) {
    if ((await xTest.nth(i).inputValue()).toLowerCase() === 'x-test') await ui.locator('.kv input[aria-label^="Value"]').nth(i).fill('edited-by-mitm');
  }
  await tab('body');
  await ui.locator('.pane textarea.code').fill('{"name":"mallory","amount":9999,"extra":"ünïcode"}');
  await ui.click('text=Pretty JSON');
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/02-request-body.png` });
  await forward();
  let ok = await waitText('#fetchOut', /mallory/);
  const echo = JSON.parse(await text('#fetchOut'));
  check('fetch POST body edited', ok && echo.received.amount === 9999 && echo.received.extra === 'ünïcode', JSON.stringify(echo.received));
  check('fetch POST header edited', echo.headers['x-test'] === 'edited-by-mitm', `x-test=${echo.headers['x-test']}`);
  check('content-length recomputed', Number(echo.headers['content-length']) === new TextEncoder().encode(JSON.stringify({ name: 'mallory', amount: 9999, extra: 'ünïcode' }, null, 2)).length, `content-length=${echo.headers['content-length']}`);

  // 2) Raw tab edit
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  await tab('raw');
  const raw = await ui.locator('.pane textarea.code').inputValue();
  await ui.locator('.pane textarea.code').fill(raw.replace(/\n\n[\s\S]*$/, '\n\n{"raw":"edit"}').replace('/api/echo', '/api/echo?via=raw'));
  await forward();
  ok = await waitText('#fetchOut', /"raw"/);
  const echo2 = JSON.parse(await text('#fetchOut'));
  check('Raw tab edits body and URL', ok && echo2.received.raw === 'edit' && echo2.url === '/api/echo?via=raw', `${echo2.url} ${JSON.stringify(echo2.received)}`);

  // 3) Drop
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  await ui.click('#dropBtn');
  check('drop → page sees network error', await waitText('#fetchOut', /Network error/), await text('#fetchOut'));

  // 3b) Params tab: edit a query param, add one, URL <-> table sync
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile');
  const tabLabels = await ui.locator('#tabs button').allTextContents();
  check('request tabs are Raw, Params, Headers, Body', tabLabels.join(',') === 'Raw,Params,Headers,Body', tabLabels.join(','));
  check('stage badge says Request', (await ui.locator('#stageBadge').textContent()) === 'Request');
  await tab('params');
  const q = ui.locator('table[aria-label="Query params"]');
  await q.locator('input[aria-label="Value 1"]').fill('edited value');
  await ui.click('text=Add param');
  await q.locator('input[aria-label="Param 2"]').fill('extra');
  await q.locator('input[aria-label="Value 2"]').fill('a&b=c');
  const urlField = ui.locator('.pane input[aria-label="URL"]');
  const builtUrl = await urlField.inputValue();
  check('table rebuilds URL with encoding', builtUrl.endsWith('/api/profile?via=edited+value&extra=a%26b%3Dc'), builtUrl);
  await urlField.fill(builtUrl + '&sync=1');
  const synced = await q.locator('input[aria-label="Param 3"]').inputValue().catch(() => '');
  check('editing URL updates the table', synced === 'sync', synced);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/02b-params.png` });
  await forward();
  const qOk = await waitText('#xhrOut', /"via":"edited value"/);
  const qOut = await text('#xhrOut');
  check('server receives edited query params', qOk && /"extra":"a&b=c"/.test(qOut) && /"sync":"1"/.test(qOut), qOut.replace(/\s+/g, ' ').slice(0, 120));

  // 3c) Scope chips: add, duplicate, invalid regex, persist, remove
  await ui.click('#scopeBtn');
  const inc = ui.locator('.scope-col[data-list="include"]');
  const exc = ui.locator('.scope-col[data-list="exclude"]');
  await inc.locator('input[type="text"]').fill('localhost:3000');
  await inc.locator('input[type="text"]').press('Enter');
  await inc.locator('.chip', { hasText: 'localhost:3000' }).waitFor({ timeout: 3000 });
  await inc.locator('input[type="text"]').fill('localhost:3000');
  await inc.locator('input[type="text"]').press('Enter');
  await ui.waitForTimeout(300);
  check('include chip added via Enter, duplicate ignored', (await inc.locator('.chip').count()) === 1);
  await exc.locator('input[type="text"]').fill('(unclosed');
  await exc.locator('input.re').check();
  await exc.locator('button[type="submit"]').click();
  const reErr = await exc.locator('.field-error').textContent();
  const excBefore = await exc.locator('.chip').count();
  check('invalid regex shows inline error, not added', /Invalid regular expression/.test(reErr) && !(await exc.locator('.chip', { hasText: 'unclosed' }).count()), reErr);
  await exc.locator('input[type="text"]').fill(String.raw`\/api\/profile`);
  await exc.locator('button[type="submit"]').click();
  await exc.locator('.chip', { hasText: '/api' }).waitFor({ timeout: 3000 });
  check('regex exclude chip added', (await exc.locator('.chip').count()) === excBefore + 1);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/02c-scope.png` });
  const before3 = await rows().count();
  await pageClick('#xhrGet');
  const notHeld = await waitText('#xhrOut', /^200/);
  check('excluded URL applies immediately (not held)', notHeld && (await rows().count()) === before3);
  const { tabSettings: ts1 } = await sw.evaluate(() => chrome.storage.local.get('tabSettings'));
  const mine = ts1[pageTabId];
  check('scope persisted in storage.local for this tab', mine.include.includes('localhost:3000') && mine.exclude.includes(String.raw`/\/api\/profile/`), JSON.stringify(mine.exclude));
  await ui.reload();
  await ui.waitForSelector('#gate[aria-checked="true"]');
  await ui.click('#scopeBtn');
  check('scope chips survive UI reload', (await inc.locator('.chip', { hasText: 'localhost:3000' }).count()) === 1 && (await exc.locator('.chip', { hasText: '/api' }).count()) === 1);
  await exc.locator('.chip', { hasText: '/api' }).locator('.chip-rm').click();
  await inc.locator('.chip', { hasText: 'localhost:3000' }).locator('.chip-rm').click();
  await ui.waitForTimeout(300);
  check('chips removed', !(await exc.locator('.chip', { hasText: '/api' }).count()) && !(await inc.locator('.chip').count()));
  await ui.click('#scopeBtn');
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile');
  check('removed exclude: URL held again', true);
  await forward();
  await waitText('#xhrOut', /^200/);

  // 3d) Add to scope from a queue row (right-click menu and the ⋯ button)
  await pageClick('#xhrGet');
  const xRow = await waitRow('Request', '/api/profile');
  await xRow.click({ button: 'right' });
  await ui.locator('.menu').waitFor();
  const menuText = (await ui.locator('.menu').textContent()).replace(/\s+/g, ' ');
  check('row menu offers host/path include and exclude', /Only intercept this host.*localhost:3000.*Only intercept this path.*Never intercept this host.*Never intercept this path.*localhost:3000\/api\/profile/.test(menuText), menuText.slice(0, 160));
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/02d-row-menu.png` });
  await ui.locator('.menu-item', { hasText: 'Never intercept this path' }).click();
  check('excluding the held item\'s path sends it on', await waitText('#xhrOut', /^200/));
  const pathChip = ui.locator('.scope-col[data-list="exclude"] .chip', { hasText: 'profile' });
  check('exclude rule added from row', (await pathChip.count()) === 1, await pathChip.textContent().catch(() => ''));
  await page.evaluate(() => { document.querySelector('#xhrOut').textContent = ''; });
  const before3d = await rows().count();
  await pageClick('#xhrGet');
  check('later requests to that path are not held', (await waitText('#xhrOut', /^200/)) && (await rows().count()) === before3d);
  // Other paths are still held; use the ⋯ button with the keyboard to add an include rule.
  await pageClick('#fetchPost');
  const eRow = await waitRow('Request', '/api/echo');
  await eRow.locator('.row-more').focus();
  await ui.keyboard.press('Enter');
  await ui.locator('.menu').waitFor();
  await ui.keyboard.press('Escape');
  check('Esc closes the row menu', await ui.locator('.menu').isHidden());
  await eRow.locator('.row-more').click();
  await ui.locator('.menu-item', { hasText: 'Only intercept this host' }).click();
  await ui.waitForTimeout(300);
  check('include rule added from row; item still held (in scope)', (await ui.locator('.scope-col[data-list="include"] .chip', { hasText: 'localhost:3000' }).count()) === 1 && (await rows().count()) >= 1);
  await eRow.locator('.row-more').click();
  await ui.locator('.menu-item', { hasText: 'Only intercept this host' }).click();
  check('adding the same rule again is reported, not duplicated', /already in Only intercept/.test(await ui.locator('#notice').textContent()) && (await ui.locator('.scope-col[data-list="include"] .chip').count()) === 1);
  await forward();
  await waitText('#fetchOut', /alice/);
  await ui.click('#scopeBtn');
  await pathChip.locator('.chip-rm').click();
  await ui.locator('.scope-col[data-list="include"] .chip .chip-rm').click();
  await ui.waitForTimeout(300);
  await ui.click('#scopeBtn');

  // 4) Response interception on XHR, using keyboard F
  await ui.check('#respToggle');
  await ui.waitForTimeout(200);
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile');
  await ui.locator('#list').focus();
  await ui.keyboard.press('f');
  await waitRow('Response', '/api/profile');
  const respTabs = await ui.locator('#tabs button').allTextContents();
  check('response tabs are Raw, Headers, Response', respTabs.join(',') === 'Raw,Headers,Response', respTabs.join(','));
  check('stage badge says Response', (await ui.locator('#stageBadge').textContent()) === 'Response');
  const topRaw = ui.locator('#topBody textarea.code');
  check('held response shows its request on top (read-only)', await ui.locator('#topPane').isVisible()
    && (await topRaw.inputValue()).startsWith('GET /api/profile?via=xhr') && await topRaw.evaluate((t) => t.readOnly));
  await tab('body');
  // JSON tree: default view for JSON responses, with an expander on every object/array node.
  await ui.locator('.jt').waitFor({ timeout: 3000 });
  check('JSON response opens as a tree', (await ui.locator('.seg-btn[data-mode="tree"]').getAttribute('aria-pressed')) === 'true');
  const queryNode = ui.locator('details[data-path="$.query"]');
  check('nested object node has an expander, open by default', (await queryNode.count()) === 1 && (await queryNode.getAttribute('open')) !== null);
  await queryNode.locator(':scope > summary').click();
  check('clicking the expander collapses the node', (await queryNode.getAttribute('open')) === null);
  await ui.click('text=Expand all');
  check('Expand all opens every node', (await queryNode.getAttribute('open')) !== null);
  await ui.click('text=Collapse all');
  check('Collapse all keeps only the root open', (await queryNode.getAttribute('open')) === null && (await ui.locator('details[data-path="$"]').getAttribute('open')) !== null);
  // Edit a value in the tree.
  await ui.locator('.jt-row', { hasText: 'role' }).locator('button.jt-val').click();
  await ui.locator('.jt-input').fill('"admin"');
  await ui.locator('.jt-input').press('Enter');
  check('tree edit updates the value in place', (await ui.locator('.jt-row', { hasText: 'role' }).locator('.jt-val').textContent()) === '"admin"');
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/03-response-tree.png` });
  await forward();
  check('XHR response body edited in the tree', await waitText('#xhrOut', /"role":"admin"/), (await text('#xhrOut')).slice(0, 80));

  // 5) Response status/header edit via Headers tab
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile'); await forward();
  await waitRow('Response', '/api/profile');
  await tab('headers');
  await ui.fill('input[aria-label="Status code"]', '418');
  await tab('body');
  await textMode();
  const b2 = await ui.locator('.pane textarea.code').inputValue();
  await ui.locator('.pane textarea.code').fill(b2.replace('alice', 'teapot'));
  await forward();
  check('response status changed to 418', await waitText('#xhrOut', /^418[\s\S]*teapot/), (await text('#xhrOut')).slice(0, 40));

  // 6) gzip response edited (content-encoding stripped)
  await pageClick('#gzip');
  await waitRow('Request', '/api/gzip'); await forward();
  await waitRow('Response', '/api/gzip');
  await tab('body');
  await textMode();
  const gz = await ui.locator('.pane textarea.code').inputValue();
  check('gzip body shown decoded', gz.includes('"compressed":true'), gz);
  await ui.locator('.pane textarea.code').fill('{"compressed":"edited"}');
  await forward();
  check('gzip response edited and parsed by page', await waitText('#edgeOut', /"edited"/), (await text('#edgeOut')).replace(/\s+/g, ' '));

  // 7) Redirect: 302 continued, then follow-up request/response
  await pageClick('#redirect');
  await waitRow('Request', '/api/redirect'); await forward();
  await waitRow('Response', '/api/redirect');
  await tab('body');
  const note = await ui.locator('.pane .note').textContent().catch(() => '');
  check('302 marked bodyless', /no body/.test(note ?? ''), note);
  await forward();
  await waitRow('Request', 'from=redirect'); await forward();
  await waitRow('Response', 'from=redirect'); await forward();
  check('redirect followed to 200', await waitText('#edgeOut', /^200 .*from=redirect/), (await text('#edgeOut')).split('\n')[0]);

  // 8) 204
  await pageClick('#noContent');
  await waitRow('Request', '/api/nocontent'); await forward();
  await waitRow('Response', '/api/nocontent'); await forward();
  check('204 continued', await waitText('#edgeOut', /status 204/), await text('#edgeOut'));

  // 9) Binary shown as base64, forwarded intact
  await pageClick('#binary');
  await waitRow('Request', '/api/binary'); await forward();
  await waitRow('Response', '/api/binary');
  await tab('body');
  const enc = await ui.locator('.bodybar .enc').textContent();
  check('binary shown as base64', /base64/.test(enc), enc);
  await forward();
  check('binary forwarded intact', await waitText('#edgeOut', /bytes, starts 137,80,78,71/), await text('#edgeOut'));

  // 10) Out-of-scope image never pauses
  const before = await rows().count();
  await pageClick('#image');
  const loaded = await page.waitForFunction(() => document.querySelector('#img').complete && document.querySelector('#img').naturalWidth > 0, null, { timeout: 4000 }).then(() => true, () => false);
  check('out-of-scope image not held', loaded && (await rows().count()) === before);

  // 10b) Network tab: every request, held or not, with add-to-scope
  await ui.click('#ltNetwork');
  const net = ui.locator('#netList .net-row');
  await ui.waitForFunction(() => /icon\.png/.test(document.querySelector('#netList').textContent), null, { timeout: 3000 }).catch(() => {});
  const netText = await ui.locator('#netList').textContent();
  check('Network tab lists requests that were not held (image)', /icon\.png/.test(netText) && /\/api\/echo/.test(netText), `${await net.count()} rows`);
  check('held requests are marked', (await ui.locator('#netList .net-row .tag.held').count()) > 0);
  await ui.fill('#netFilter', 'profile');
  const shown = await ui.locator('#netList .net-row:not([hidden])').allTextContents();
  check('filter narrows the list', shown.length > 0 && shown.every((t) => /profile/.test(t)), `${shown.length} shown`);
  const okRow = ui.locator('#netList .net-row:not([hidden])', { hasText: '200' }).last();
  await okRow.click();
  await ui.locator('#stageBadge', { hasText: 'Network' }).waitFor();
  await ui.locator('.jt').waitFor({ timeout: 4000 });
  const treeText = await ui.locator('.jt').textContent();
  check('network response opens as a JSON tree', /user/.test(treeText) && /role/.test(treeText), treeText.slice(0, 60));
  check('network tree values are read-only', (await ui.locator('.jt button.jt-val').count()) === 0);
  await textMode();
  check('Text view is read-only', await ui.locator('.pane textarea.code').evaluate((t) => t.readOnly));
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/03b-network.png` });
  // Request on top, response below, with a draggable divider between them.
  check('network view: request pane on top with General + request headers', await ui.locator('#topPane').isVisible()
    && (await ui.locator('#topPane table[aria-label="General"]').textContent()).includes('Request URL')
    && (await ui.locator('#topPane table[aria-label="Request headers"] tr').count()) > 1);
  check('network view: response pane below', await ui.locator('#mainPane .bodybar').isVisible() && (await ui.locator('#mainTitle').textContent()) === 'Response');
  const topBox = await ui.locator('#topPane').boundingBox();
  const mainBox = await ui.locator('#mainPane').boundingBox();
  check('request pane sits above the response pane', topBox.y + topBox.height <= mainBox.y + 1);
  const hs = await ui.locator('#hsplit').boundingBox();
  await ui.mouse.move(hs.x + hs.width / 2, hs.y + 3);
  await ui.mouse.down();
  await ui.mouse.move(hs.x + hs.width / 2, hs.y + 123, { steps: 6 });
  await ui.mouse.up();
  const topBox2 = await ui.locator('#topPane').boundingBox();
  check('dragging the divider resizes request/response panes', topBox2.height > topBox.height + 80, `${Math.round(topBox.height)} -> ${Math.round(topBox2.height)}px`);
  await ui.locator('#hsplit').focus();
  await ui.keyboard.press('ArrowUp');
  const topBox3 = await ui.locator('#topPane').boundingBox();
  check('arrow keys on the divider resize too', topBox3.height < topBox2.height);
  const savedFrac = await ui.evaluate((id) => chrome.storage.local.get(`ui:${id}`), pageTabId);
  check('divider position is remembered (for this tab)', typeof savedFrac[`ui:${pageTabId}`]?.topFrac === 'number', JSON.stringify(savedFrac));
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/03c-network-split.png` });
  await tab('headers');
  check('response Headers tab shows response headers', (await ui.locator('#pane table[aria-label="Response headers"] tr').count()) > 1);
  // List/editor divider: drag sideways in the wide layout...
  const qw1 = (await ui.locator('.queue').boundingBox()).width;
  const hb = await ui.locator('#handle').boundingBox();
  await ui.mouse.move(hb.x + 2, hb.y + hb.height / 2);
  await ui.mouse.down();
  await ui.mouse.move(hb.x + 82, hb.y + hb.height / 2, { steps: 6 });
  await ui.mouse.up();
  const qw2 = (await ui.locator('.queue').boundingBox()).width;
  check('list/editor divider drags sideways (wide)', qw2 > qw1 + 60, `${Math.round(qw1)} -> ${Math.round(qw2)}px`);
  // ...and up/down in the narrow, stacked side-panel layout.
  await ui.setViewportSize({ width: 420, height: 760 });
  await ui.waitForTimeout(150);
  const qh1 = (await ui.locator('.queue').boundingBox()).height;
  const hb2 = await ui.locator('#handle').boundingBox();
  check('stacked layout shows a horizontal divider', hb2.width > hb2.height && (await ui.locator('#handle').getAttribute('aria-orientation')) === 'horizontal');
  await ui.mouse.move(hb2.x + hb2.width / 2, hb2.y + 3);
  await ui.mouse.down();
  await ui.mouse.move(hb2.x + hb2.width / 2, hb2.y + 103, { steps: 6 });
  await ui.mouse.up();
  const qh2 = (await ui.locator('.queue').boundingBox()).height;
  check('list/editor divider drags up/down (side panel)', qh2 > qh1 + 70, `${Math.round(qh1)} -> ${Math.round(qh2)}px`);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/03d-narrow-split.png` });
  await ui.setViewportSize({ width: 1100, height: 720 });
  await ui.waitForTimeout(150);
  // Add to scope from the network list (right-click), and see the scope dot react.
  check('profile rows start in scope', (await ui.locator('#netList .net-row:not([hidden]) .scope-dot.out').count()) === 0);
  await okRow.click({ button: 'right' });
  await ui.locator('.menu-item', { hasText: 'Never intercept this path' }).click();
  await ui.waitForFunction(() => document.querySelectorAll('#netList .net-row:not([hidden]) .scope-dot.out').length > 0);
  const outDots = await ui.locator('#netList .net-row:not([hidden]) .scope-dot.out').count();
  check('adding from the Network tab marks matching rows out of scope', outDots === (await ui.locator('#netList .net-row:not([hidden])').count()), `${outDots} out of scope`);
  await ui.fill('#netFilter', '');
  await ui.check('#netInScope');
  const scopedTexts = await ui.locator('#netList .net-row:not([hidden])').allTextContents();
  check('In scope filter hides out-of-scope rows', scopedTexts.length > 0 && !scopedTexts.some((t) => /\/api\/profile/.test(t)), `${scopedTexts.length} in scope`);
  await ui.uncheck('#netInScope');
  // The action bar button opens the same menu for the selected request.
  await ui.click('#netScopeBtn');
  check('Add to scope button opens the menu', await ui.locator('.menu').isVisible());
  await ui.keyboard.press('Escape');
  // Clean up the rule, then check Clear and the auto-switch to Intercepted.
  await ui.click('#scopeBtn');
  await ui.locator('.scope-col[data-list="exclude"] .chip', { hasText: 'profile' }).locator('.chip-rm').click();
  await ui.click('#scopeBtn');
  await ui.click('#netClear');
  await ui.waitForFunction(() => document.querySelectorAll('#netList .net-row').length === 0);
  check('Clear empties the Network list', true);
  await pageClick('#fetchPost');
  await ui.waitForFunction(() => document.querySelector('#ltIntercepted').getAttribute('aria-selected') === 'true', null, { timeout: 5000 }).then(
    () => check('a held request switches to the Intercepted list', true), () => check('a held request switches to the Intercepted list', false));
  const logged = await ui.waitForFunction(() => /\/api\/echo/.test(document.querySelector('#netList').textContent), null, { timeout: 3000 }).then(() => true, () => false);
  check('the held request is logged in Network too', logged);
  await waitRow('Request', '/api/echo'); await forward();
  await waitRow('Response', '/api/echo'); await forward();
  await waitText('#fetchOut', /alice/);

  // 11) Form submit edited as fields; then forward the document response
  await ui.uncheck('#respToggle');
  await ui.waitForTimeout(200);
  await page.evaluate(() => document.querySelector('form button').click());
  await waitRow('Request', '/form');
  await tab('params');
  const bodyParams = ui.locator('table[aria-label="Body params"]');
  await bodyParams.locator('input[aria-label="Value 1"]').fill('bob & co');
  await ui.click('text=Add body param');
  await bodyParams.locator('input[aria-label="Field 3"]').fill('role');
  await bodyParams.locator('input[aria-label="Value 3"]').fill('admin=yes');
  await bodyParams.locator('input[aria-label="Include comment"]').uncheck();
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/04-form-params.png` });
  await tab('body');
  const formBody = await ui.locator('.pane textarea.code').inputValue();
  check('body params sync into Body tab (encoded)', formBody === 'username=bob+%26+co&role=admin%3Dyes', formBody);
  await forward();
  await page.waitForURL('**/form', { timeout: 5000 });
  const formOut = await page.locator('#received').textContent();
  check('form-urlencoded body param edited via Params', /bob & co/.test(formOut) && /roleadmin=yes/.test(formOut) && !/comment/.test(formOut), formOut);

  // 12) Forward all / Drop all with multiple queued
  // Navigation, page.js etc. all pause too: release them until the page is wired up.
  const nav = page.goto('http://localhost:3000/').catch(() => {});
  await waitRow('Request', 'localhost:3000');
  check('document navigation pauses', true);
  for (let i = 0; i < 60; i++) {
    // evaluate() waits for a JS context, which doesn't exist while the document is held: race a timeout.
    const ready = await Promise.race([
      page.evaluate(() => typeof document.querySelector('#fetchPost')?.onclick === 'function').catch(() => false),
      new Promise((r) => setTimeout(() => r(false), 300)),
    ]);
    if (ready) break;
    if (await rows().count()) await ui.click('#forwardAll', { timeout: 1000 }).catch(() => {});
    await ui.waitForTimeout(150);
  }
  await nav;
  await pageClick('#fetchPost'); await pageClick('#xhrGet');
  await ui.waitForFunction(() => document.querySelectorAll('#list .row').length >= 2);
  check('multiple paused items queued', (await rows().count()) >= 2, `${await rows().count()} queued`);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/05-queue.png` });
  await ui.click('#forwardAll');
  check('forward all releases queue', (await waitText('#fetchOut', /alice/)) && (await waitText('#xhrOut', /viewer/)));
  await pageClick('#fetchPost'); await pageClick('#xhrGet');
  await ui.waitForFunction(() => document.querySelectorAll('#list .row').length >= 2);
  await ui.click('#dropAll');
  check('drop all fails queued', (await waitText('#fetchOut', /Network error/)) && (await waitText('#xhrOut', /Network error/)));

  // 13) Gate OFF releases held items, page doesn't hang
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  await ui.click('#gate');
  check('gate off releases held request', await waitText('#fetchOut', /alice/));
  await pageClick('#xhrGet');
  check('gate off: traffic flows', await waitText('#xhrOut', /200/));

  // 13b) Regression M1: an edit CDP rejects keeps the item queued instead of stranding it
  await ui.click('#gate'); await ui.waitForSelector('#gate[aria-checked="true"]');
  await page.evaluate(() => { document.querySelector('#json').value = '[base64] not really base64'; });
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  await tab('raw');
  const r3 = await ui.locator('.pane textarea.code').inputValue();
  check('text body starting with [base64] stays text', r3.includes('[base64] not really base64'));
  await tab('headers');
  await ui.fill('input[aria-label="Method"]', 'BAD METHOD');
  await forward();
  await ui.waitForTimeout(500);
  const stillThere = await ui.locator('#list .row', { hasText: '/api/echo' }).count();
  const err = await ui.locator('#notice').textContent();
  check('rejected forward keeps item queued with an error', stillThere === 1 && /Not sent/.test(err), err);
  await ui.fill('input[aria-label="Method"]', 'POST');
  const names = ui.locator('.kv input[aria-label^="Header"]');
  for (let i = 0; i < await names.count(); i++) {
    if ((await names.nth(i).inputValue()).toLowerCase() === 'content-type') await ui.locator('.kv input[aria-label^="Value"]').nth(i).fill('text/plain');
  }
  await forward();
  const e3 = await waitText('#fetchOut', /not really base64/);
  check('marker body forwarded as text after fix', e3, (await text('#fetchOut')).replace(/\s+/g, ' ').slice(0, 90));
  await page.evaluate(() => { document.querySelector('#json').value = '{"name":"alice","amount":10}'; });
  await ui.click('#gate'); await ui.waitForSelector('#gate[aria-checked="false"]');

  // 13c) Every tab is independent: its own session, settings and look
  const p3 = await ctx.newPage();
  await p3.goto('http://localhost:3000/?other-tab');
  const p3Id = await ui.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:3000/?other-tab' }))[0].id);
  const ui2 = await ctx.newPage();
  await ui2.goto(`chrome-extension://${extId}/sidepanel.html?tab=${p3Id}&noauto=1`);
  await ui2.waitForFunction(() => document.querySelector('#targetText').textContent === 'Not attached', null, { timeout: 4000 });
  check('a new tab starts from fresh defaults (Intercept off, default scope)', (await ui2.locator('#gate').getAttribute('aria-checked')) === 'false'
    && (await ui2.locator('#scopeCount').textContent()) === '1');
  await ui2.click('#attachBtn');
  await ui2.waitForFunction(() => /^Attached to/.test(document.querySelector('#targetText').textContent), null, { timeout: 5000 });
  check('two tabs attached at the same time', /^Attached to/.test(await ui.locator('#targetText').textContent()));
  // Scope is per tab.
  await ui.click('#scopeBtn');
  await ui.locator('.scope-col[data-list="exclude"] input[type="text"]').fill('only-in-page-tab');
  await ui.locator('.scope-col[data-list="exclude"] input[type="text"]').press('Enter');
  await ui.locator('.scope-col[data-list="exclude"] .chip', { hasText: 'only-in-page-tab' }).waitFor({ timeout: 3000 });
  await ui.click('#scopeBtn');
  await ui2.waitForTimeout(300);
  check("a scope rule added in one tab doesn't appear in another", (await ui2.locator('.scope-col .chip', { hasText: 'only-in-page-tab' }).count()) === 0);
  const { tabSettings: ts2 } = await ui.evaluate(() => chrome.storage.local.get('tabSettings'));
  check('scope saved per tab', ts2[pageTabId].exclude.includes('only-in-page-tab') && !(ts2[p3Id]?.exclude ?? []).includes('only-in-page-tab'));
  // Intercept is per tab.
  await ui.click('#gate');
  await ui.waitForSelector('#gate[aria-checked="true"]');
  await ui.waitForTimeout(200);
  check("Intercept on in one tab doesn't turn it on in another", (await ui2.locator('#gate').getAttribute('aria-checked')) === 'false');
  const badge = (tabId) => ui.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId);
  check('badge per tab', (await badge(pageTabId)) === 'on' && (await badge(p3Id)) === '', `${await badge(pageTabId)} / "${await badge(p3Id)}"`);
  const p3Status = await Promise.race([p3.evaluate(() => fetch('/api/profile?from=p3').then((r) => r.status)), new Promise((r) => setTimeout(() => r('held'), 4000))]);
  check("the other tab's requests flow (its Intercept is off)", p3Status === 200, String(p3Status));
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile');
  check("a held request shows only in its own tab's queue", (await ui2.locator('#list .row').count()) === 0);
  const own2 = await ui2.waitForFunction(() => /from=p3/.test(document.querySelector('#netList').textContent), null, { timeout: 4000 }).then(() => true, () => false);
  check('each Network list shows only its own tab', own2 && !/via=xhr/.test(await ui2.locator('#netList').textContent()) && !/from=p3/.test(await ui.locator('#netList').textContent()));
  await forward();
  await waitText('#xhrOut', /^200/);
  await ui2.click('#gate');
  await ui2.waitForSelector('#gate[aria-checked="true"]');
  await ui2.waitForTimeout(200);
  check('turning Intercept on in the other tab badges that tab', (await badge(p3Id)) === 'on');
  await ui2.click('#gate');
  // Look is per tab.
  await ui.click('#themeBtn'); // system -> light
  await ui2.click('#themeBtn'); await ui2.click('#themeBtn'); // system -> light -> dark
  const themes = [await ui.evaluate(() => document.documentElement.dataset.theme), await ui2.evaluate(() => document.documentElement.dataset.theme)];
  const prefs = await ui.evaluate((ids) => chrome.storage.local.get(ids.map((i) => `ui:${i}`)), [pageTabId, p3Id]);
  check('theme is per tab', themes[0] === 'light' && themes[1] === 'dark' && prefs[`ui:${pageTabId}`].theme === 'light' && prefs[`ui:${p3Id}`].theme === 'dark', JSON.stringify(themes));
  await ui.click('#themeBtn'); await ui.click('#themeBtn'); // back to system
  // A UI can only attach its own tab, and detaching one tab leaves the other alone.
  const attachErr = await ui2.evaluate(([mine, other]) => new Promise((res) => {
    const p = chrome.runtime.connect({ name: 'mitm-ui' });
    p.onMessage.addListener((m) => { if (m.type === 'error') { res(m.message); p.disconnect(); } });
    p.postMessage({ type: 'hello', tabId: mine });
    p.postMessage({ type: 'attach', tabId: other });
    setTimeout(() => res('no error'), 1500);
  }), [p3Id, pageTabId]);
  check('a panel cannot attach a different tab', /only attach to the tab this panel belongs to/.test(attachErr), attachErr);
  await ui2.click('#attachBtn'); // Detach
  await ui2.waitForFunction(() => document.querySelector('#targetText').textContent === 'Not attached', null, { timeout: 4000 });
  check('detaching one tab leaves the other attached', /^Attached to/.test(await ui.locator('#targetText').textContent()));
  // Closing a tab forgets its settings and look.
  await ui2.close();
  await p3.close();
  await ui.waitForTimeout(600);
  const after = await ui.evaluate((id) => chrome.storage.local.get(['tabSettings', `ui:${id}`]), p3Id);
  check("closing a tab forgets that tab's settings and look", !(String(p3Id) in after.tabSettings) && !after[`ui:${p3Id}`]);
  // Clean up this tab's extra rule and switch Intercept back off.
  await ui.click('#scopeBtn');
  await ui.locator('.scope-col[data-list="exclude"] .chip', { hasText: 'only-in-page-tab' }).locator('.chip-rm').click();
  await ui.click('#scopeBtn');
  await ui.click('#gate');
  await ui.waitForSelector('#gate[aria-checked="false"]');

  // 14) Service-worker restart while attached: state restored
  await ui.click('#gate');
  await ui.waitForSelector('#gate[aria-checked="true"]');
  await pageClick('#fetchPost');
  await waitRow('Request', '/api/echo');
  const cdp = await ctx.newCDPSession(ui);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const swTarget = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extId));
  // Stop the worker via the ServiceWorker domain on the extension origin.
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await ui.waitForTimeout(1500);
  check('worker stopped', !!swTarget);
  await ui.waitForFunction(() => document.querySelectorAll('#list .row').length >= 1, null, { timeout: 5000 }).catch(() => {});
  const afterRestart = await rows().count();
  check('queue survives worker restart', afterRestart >= 1, `${afterRestart} queued after restart`);
  await waitRow('Request', '/api/echo');
  await forward();
  check('forward works after restart', await waitText('#fetchOut', /alice/), (await text('#fetchOut')).slice(0, 60));

  // 14b) L2: closing every MITM UI releases held items after a grace period
  await pageClick('#xhrGet');
  await waitRow('Request', '/api/profile');
  const uiUrl = ui.url();
  await ui.close();
  check('held item released when UI closes', await waitText('#xhrOut', /^200/), (await text('#xhrOut')).slice(0, 20));
  ui = await ctx.newPage();
  await ui.goto(uiUrl);
  await ui.waitForSelector('#gate[aria-checked="true"]');

  // 15) Tab closed → detached status
  await page.close();
  await ui.waitForFunction(() => /tab was closed/.test(document.querySelector('#notice').textContent), null, { timeout: 5000 }).then(
    () => check('tab close → detached notice', true), () => check('tab close → detached notice', false));

  if (SHOTS) {
    await ui.emulateMedia({ colorScheme: 'dark' });
    await ui.screenshot({ path: `${SHOTS}/06-dark-detached.png` });
  }

  // 16) Opening MITM records straight away, with Intercept on or off; closing it ends the auto session.
  await ui.close(); // no MITM UI open now
  const p2 = await ctx.newPage();
  await p2.goto('http://localhost:3000/');
  const extUrl = `chrome-extension://${extId}/sidepanel.html`;
  // Open the UI in its own window so the test page stays the active tab of the normal window,
  // as it is when the real side panel opens next to it.
  // Pages can't open chrome-extension:// URLs, so a helper extension page does it: it makes the
  // test page the active tab again, then opens the MITM window, like Chrome's side panel would.
  // (Step 14 restarted the worker, so the Playwright worker handle is stale.)
  const helper = await ctx.newPage();
  await helper.goto(extUrl);
  const [pop] = await Promise.all([
    ctx.waitForEvent('page'),
    helper.evaluate(async (u) => {
      // Chrome loads the real side panel for a tab as sidepanel.html?tab=<id>.
      const [t] = await chrome.tabs.query({ url: 'http://localhost:3000/*' });
      await chrome.windows.create({ url: `${u}?tab=${t.id}`, type: 'popup', width: 1000, height: 700 });
    }, extUrl),
  ]);
  await pop.waitForLoadState();
  const autoOk = await pop.waitForFunction(() => /^Attached to/.test(document.querySelector('#targetText').textContent), null, { timeout: 5000 }).then(() => true, () => false);
  check('opening MITM attaches automatically (no Attach click)', autoOk, await pop.locator('#targetText').textContent());
  check('Network tab says Recording', (await pop.locator('#netRec').textContent()) === 'Recording');
  await helper.close(); // leave the popup as the only MITM UI
  check("this tab starts with its own fresh settings (Intercept off)", (await pop.locator('#gate').getAttribute('aria-checked')) === 'false');
  if ((await pop.locator('#gate').getAttribute('aria-checked')) === 'true') await pop.click('#gate');
  await pop.waitForSelector('#gate[aria-checked="false"]');
  const p2click = (sel) => p2.evaluate((x) => document.querySelector(x).click(), sel);
  const netHas = (re) => pop.waitForFunction((r) => new RegExp(r).test(document.querySelector('#netList').textContent), re.source, { timeout: 4000 }).then(() => true, () => false);
  await p2click('#gzip');
  check('records with Intercept OFF', await netHas(/\/api\/gzip/));
  await pop.click('#gate');
  await pop.waitForSelector('#gate[aria-checked="true"]');
  await p2click('#binary');
  await pop.waitForFunction(() => document.querySelectorAll('#list .row').length > 0, null, { timeout: 4000 });
  check('records with Intercept ON (request held)', await netHas(/\/api\/binary/));
  await pop.click('#forwardAll');
  await pop.waitForFunction(() => document.querySelectorAll('#list .row').length > 0, null, { timeout: 4000 }).catch(() => {});
  await pop.click('#forwardAll').catch(() => {});
  await pop.click('#gate');
  await pop.waitForSelector('#gate[aria-checked="false"]');
  await p2click('#redirect');
  check('records again after turning Intercept OFF (redirect + target)', await netHas(/from=redirect/));
  await pop.click('#ltNetwork');
  const netRows2 = await pop.locator('#netList .net-row').count();
  check('Intercept on/off never clears the list', netRows2 >= 4, `${netRows2} rows`);
  // The side panel belongs to the tab it was opened for: switching tabs doesn't move it.
  const p4 = await ctx.newPage();
  await p4.goto('http://localhost:3000/?fourth');
  await p4.bringToFront();
  const p2Id = await pop.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:3000/' }))[0].id);
  const p4Id = await pop.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:3000/?fourth' }))[0].id);
  await pop.evaluate((id) => chrome.tabs.update(id, { active: true }), p4Id);
  await p4.evaluate(() => fetch('/api/profile?from=fourth'));
  await pop.waitForTimeout(600);
  check('side panel stays bound to its own tab when another tab is active', /^Attached to/.test(await pop.locator('#targetText').textContent())
    && (await pop.locator('#netList .net-row').count()) >= 4 && !/fourth/.test(await pop.locator('#netList').textContent()));
  // Panel availability is per tab: none globally, one for the tab it was opened on.
  const opts = await pop.evaluate(async ([a, b]) => {
    const port = chrome.runtime.connect({ name: 'mitm-ui' });
    port.postMessage({ type: 'hello', tabId: a });
    port.postMessage({ type: 'enablePanel', tabId: a }); // what clicking the toolbar icon on tab a does
    await new Promise((r) => setTimeout(r, 400));
    port.disconnect();
    return { global: await chrome.sidePanel.getOptions({}), a: await chrome.sidePanel.getOptions({ tabId: a }), b: await chrome.sidePanel.getOptions({ tabId: b }) };
  }, [p2Id, p4Id]);
  check('no global side panel (other tabs show nothing)', opts.global.enabled === false, JSON.stringify(opts.global));
  check('the clicked tab gets its own panel bound to it', opts.a.enabled === true && opts.a.path.endsWith(`sidepanel.html?tab=${p2Id}`), JSON.stringify(opts.a));
  check('another tab has no MITM panel', opts.b.enabled === false, JSON.stringify(opts.b));
  const manifest = await pop.evaluate(() => chrome.runtime.getManifest());
  check('manifest declares no window-wide side panel', !manifest.side_panel);
  await p4.close();
  if (SHOTS) await pop.screenshot({ path: `${SHOTS}/07-auto-recording.png` });
  await pop.close();
  await p2.waitForTimeout(3800); // grace period before an automatic session ends
  const probe = await ctx.newPage();
  await probe.goto(extUrl); // its own auto-attach is skipped: the active tab is itself
  // getTargets() can't tell (Playwright is itself attached to every page), so read MITM's own session state.
  const st = await probe.evaluate((id) => new Promise((res) => {
    const p = chrome.runtime.connect({ name: 'mitm-ui' });
    p.onMessage.addListener((m) => { if (m.type === 'state') { res(m.status); p.disconnect(); } });
    p.postMessage({ type: 'hello', tabId: id });
  }), p2Id);
  await probe.close();
  check('closing MITM ends the automatic session (debugger detached)', st.attached === false && /stopped debugging/.test(st.detachReason), JSON.stringify(st));
} catch (e) {
  check('unexpected error', false, e.message.split('\n')[0]);
  if (SHOTS) await ui.screenshot({ path: `${SHOTS}/error.png` }).catch(() => {});
} finally {
  await ctx.close();
  server?.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}
