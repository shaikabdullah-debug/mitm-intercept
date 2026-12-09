// MITM UI, shared by the DevTools panel and the side panel.
// Talks to the service worker over a long-lived port; all page-derived text is
// rendered with textContent / input values, never innerHTML.
import type { HeaderEntry } from '../shared/cdp';
import {
  compileRule, getHeader, makeScope, parseRawRequest, parseRawResponse, renderRawRequest, renderRawResponse,
} from '../shared/codec';
import {
  CONSENT_VERSION, NET_MAX, PORT_NAME, type NetEntry, type NetSummary, type QueueItem, type QueueSummary, type RequestDraft, type ResponseDraft,
  type Settings, type Status, type UiToWorker, type WorkerToUi,
} from '../shared/messages';
import { flattenJson, parseParams, queryOf, syncRows, withQuery, encodeParams, type ParamRow } from '../shared/params';
import { codeEditor, type Lang } from './code';
import { jsonTree, parseJsonBody } from './jsontree';

const STALE_MS = 30_000;
type View = 'raw' | 'params' | 'headers' | 'body';
type NetView = 'response' | 'headers'; // bottom (response) pane
type NetReqView = 'headers' | 'payload'; // top (request) pane
type TopView = 'raw' | 'headers'; // top pane of a held response: the original request
type LeftTab = 'intercepted' | 'network';
type BodyMode = 'tree' | 'text';
type Theme = 'system' | 'light' | 'dark';

const root = document.getElementById('app')!;
const surface = root.dataset.surface === 'panel' ? 'panel' : 'sidepanel';
const inspectedTabId: number | null = surface === 'panel' ? chrome.devtools.inspectedWindow.tabId : null;

// MITM works only on this UI's own tab: the DevTools panel's inspected tab, or the tab the
// side panel was opened for (`sidepanel.html?tab=<id>`). `&noauto=1` skips the automatic
// attach (used by the end-to-end tests, which attach by hand).
const params = new URLSearchParams(location.search);
const pinnedTab = Number(params.get('tab')) || null;
const noAuto = params.get('noauto') === '1';
const myTabId: number | null = surface === 'panel' ? inspectedTabId : pinnedTab;
let myTabUrl = ''; // known in the side panel only
let tabResolved = surface === 'panel';

const ICON = {
  system: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>',
  light: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M3 13l1.4-1.4M11.6 4.4L13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  dark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 10A6 6 0 0 1 6 2.5a6 6 0 1 0 7.5 7.5z" fill="currentColor"/></svg>',
};

root.innerHTML = `
  <header class="toolbar">
    <div class="group">
      <button class="switch" id="gate" role="switch" aria-checked="false">
        <span class="track" aria-hidden="true"><span class="knob"></span></span>
        <span id="gateLabel">Intercept off</span>
      </button>
      <label class="toggle"><input type="checkbox" id="reqToggle"> Requests</label>
      <label class="toggle"><input type="checkbox" id="respToggle"> Responses</label>
    </div>
    <div class="group actions">
      <button class="pending" id="pending" type="button" aria-live="polite" title="Show intercepted items">0 pending</button>
      <button class="btn primary" id="tbForward" title="Forward the selected item (F)">Forward<kbd>F</kbd></button>
      <button class="btn danger" id="tbDrop" title="Drop the selected item (D)">Drop<kbd>D</kbd></button>
      <button class="btn" id="forwardAll" title="Send every paused item unchanged">Forward all</button>
      <button class="btn" id="dropAll" title="Block every paused item">Drop all</button>
    </div>
    <div class="group target" id="target">
      <span class="dot" aria-hidden="true"></span>
      <span class="target-text" id="targetText">Not attached</span>
      <button class="btn" id="attachBtn">Attach</button>
      <button class="btn ghost" id="scopeBtn" aria-expanded="false" aria-controls="scope">Scope <span class="count" id="scopeCount"></span></button>
      <button class="btn ghost icon" id="themeBtn" aria-label="Theme: follow system" title="Theme: follow system"></button>
    </div>
  </header>
  <section class="scope" id="scope" hidden aria-label="Scope">
    <div class="scope-col" data-list="include">
      <h3>Only intercept URLs matching</h3>
      <p class="sub">Leave empty to intercept every URL.</p>
      <ul class="chips" aria-label="Include patterns"></ul>
      <form class="adder">
        <input type="text" spellcheck="false" aria-label="Add include pattern" placeholder="api.example.com or /\\/api\\/v\\d+/">
        <label class="mini"><input type="checkbox" class="re"> Regex</label>
        <button class="btn" type="submit">Add</button>
      </form>
      <p class="field-error" role="alert"></p>
    </div>
    <div class="scope-col" data-list="exclude">
      <h3>Never intercept URLs matching</h3>
      <p class="sub">Checked after the include list.</p>
      <ul class="chips" aria-label="Exclude patterns"></ul>
      <form class="adder">
        <input type="text" spellcheck="false" aria-label="Add exclude pattern" placeholder=".png or /\\.(css|js)$/">
        <label class="mini"><input type="checkbox" class="re"> Regex</label>
        <button class="btn" type="submit">Add</button>
      </form>
      <p class="field-error" role="alert"></p>
    </div>
  </section>
  <div class="notice" id="notice" role="status" aria-live="polite"></div>
  <div class="consent" id="consent" hidden>
    <div class="consent-card" role="dialog" aria-modal="true" aria-labelledby="consentTitle" aria-describedby="consentBody">
      <h2 id="consentTitle">Before MITM starts</h2>
      <div id="consentBody">
        <p>MITM works on the tab you open it for. While it is attached, it reads that tab's network traffic: request URLs, headers (including cookies and authorization tokens) and request and response bodies. It needs these so you can inspect, hold, edit, forward or drop them.</p>
        <p>Everything stays in your browser. MITM sends nothing to any server and has no analytics. It saves only your settings for each tab on this device. The request log lives in memory and is cleared when you close the tab.</p>
        <p>Use MITM only on sites you own or are allowed to test.</p>
      </div>
      <div class="consent-actions">
        <button class="btn primary" id="consentAgree">Agree and start</button>
        <button class="btn" id="consentLater">Not now</button>
        <a class="consent-link" href="https://github.com/shaikabdullah-debug/mitm-intercept/blob/main/PRIVACY.md" target="_blank" rel="noopener noreferrer">Privacy policy</a>
      </div>
    </div>
  </div>
  <main class="split" id="split">
    <aside class="queue" aria-label="Traffic">
      <div class="lefttabs" role="tablist" aria-label="Traffic lists" id="lefttabs">
        <button role="tab" id="ltIntercepted" data-left="intercepted" aria-selected="false" tabindex="-1" aria-controls="interceptedPane">Intercepted <span class="lt-count" id="ltQCount">0</span></button>
        <button role="tab" id="ltNetwork" data-left="network" aria-selected="true" aria-controls="networkPane">Network <span class="lt-count" id="ltNCount">0</span></button>
      </div>
      <div class="leftpane" id="interceptedPane" role="tabpanel" aria-labelledby="ltIntercepted" hidden>
        <ul class="list" id="list" role="listbox" aria-label="Intercepted requests and responses"></ul>
        <div class="empty" id="empty"></div>
      </div>
      <div class="leftpane" id="networkPane" role="tabpanel" aria-labelledby="ltNetwork">
        <div class="netbar">
          <input type="search" id="netFilter" spellcheck="false" placeholder="Filter URLs" aria-label="Filter network requests">
          <label class="mini" title="Show only URLs that MITM would intercept"><input type="checkbox" id="netInScope"> In scope</label>
          <span class="rec" id="netRec" title="MITM records every request while it is attached, whether Intercept is on or off">Not recording</span>
          <button class="btn ghost" id="netClear" title="Clear the network list">Clear</button>
        </div>
        <ul class="list" id="netList" role="listbox" aria-label="All network requests"></ul>
        <div class="empty" id="netEmpty"></div>
      </div>
    </aside>
    <div class="handle" id="handle" role="separator" aria-orientation="vertical" aria-label="Resize queue" tabindex="0"></div>
    <section class="editor" id="editor" aria-label="Editor">
      <div class="placeholder" id="placeholder"></div>
      <div class="editor-head" id="editorHead" hidden>
        <span class="stage" id="stageBadge"></span>
        <span class="method" id="headMethod"></span>
        <span class="title" id="title"></span>
        <span class="age" id="age"></span>
      </div>
      <div class="panes" id="panes">
        <section class="subpane top" id="topPane" aria-label="Request" hidden>
          <div class="subhead"><span class="subtitle">Request</span><div class="tabs" role="tablist" id="topTabs" aria-label="Request views"></div></div>
          <div class="tpane" id="topBody" role="tabpanel"></div>
        </section>
        <div class="hsplit" id="hsplit" role="separator" aria-orientation="horizontal" aria-label="Resize request and response panes" tabindex="0" hidden></div>
        <section class="subpane main" id="mainPane">
          <div class="subhead"><span class="subtitle" id="mainTitle" hidden>Response</span><div class="tabs" role="tablist" id="tabs" hidden></div></div>
          <div class="pane" id="pane" role="tabpanel" hidden></div>
        </section>
      </div>
      <div class="actionbar" id="actionbar" hidden>
        <button class="btn primary" id="forwardBtn">Forward<kbd>F</kbd></button>
        <button class="btn danger" id="dropBtn">Drop<kbd>D</kbd></button>
        <button class="btn" id="netScopeBtn" aria-haspopup="menu" hidden>Add to scope…</button>
        <span class="hint" id="fwdHint"><kbd>⌘/Ctrl</kbd><kbd>Enter</kbd> forwards while typing</span>
        <span class="hint" id="netHint" hidden>Read-only. Right-click any request to add it to scope.</span>
      </div>
    </section>
  </main>`;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const gate = $<HTMLButtonElement>('gate');
const reqToggle = $<HTMLInputElement>('reqToggle');
const respToggle = $<HTMLInputElement>('respToggle');
const listEl = $<HTMLUListElement>('list');
const pane = $<HTMLDivElement>('pane');
const noticeEl = $<HTMLDivElement>('notice');

// ---------- state ----------

let status: Status = { tabId: null, attached: false };
let settings: Settings | null = null;
let queue: QueueSummary[] = [];
let selectedId: string | null = null;
let item: QueueItem | null = null; // full item for selectedId
let view: View = 'raw';
let rawText = ''; // Raw editor text while the Raw view is active

interface Draft { request: RequestDraft; response?: ResponseDraft; query?: ParamRow[]; form?: ParamRow[] }
const drafts = new Map<string, Draft>(); // per-item unsent edits

// Network tab
let leftTab: LeftTab = 'network';
const netRows = new Map<string, NetSummary>(); // id -> row data (insertion order = age)
const netLis = new Map<string, HTMLLIElement>();
let netSel: string | null = null;
let netItem: NetEntry | null = null;
let netView: NetView = 'response';
let netReqView: NetReqView = 'headers';
let topView: TopView = 'raw';
const netBodies = new Map<string, Extract<WorkerToUi, { type: 'netBody' }>>();
let inScope: (url: string) => boolean = () => true;
let scopeKey = '';
// JSON body view state, keyed per item/stage
const bodyModes = new Map<string, BodyMode>();
const treeState = new Map<string, Set<string>>();
const netList = $<HTMLUListElement>('netList');
const netFilter = $<HTMLInputElement>('netFilter');
const netInScope = $<HTMLInputElement>('netInScope');

const clone = <T>(v: T): T => structuredClone(v);
const draft = (): Draft | null => (selectedId ? drafts.get(selectedId) ?? null : null);
const isResponse = (): boolean => item?.stage === 'Response';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------- theme ----------

let theme: Theme = 'system';

function applyTheme(): void {
  const devtoolsDark = surface === 'panel' && chrome.devtools.panels.themeName === 'dark';
  const resolved = theme === 'system' ? (devtoolsDark ? 'dark' : null) : theme;
  if (resolved) document.documentElement.dataset.theme = resolved;
  else delete document.documentElement.dataset.theme;
  const btn = $('themeBtn');
  btn.innerHTML = ICON[theme]; // static SVG only
  const label = { system: 'Theme: follow system', light: 'Theme: light', dark: 'Theme: dark' }[theme];
  btn.setAttribute('aria-label', label);
  btn.title = `${label} (click to change)`;
}

$('themeBtn').addEventListener('click', () => {
  theme = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
  applyTheme();
  savePref({ theme });
});

// ---------- resizable split ----------

const split = $('split');
const handle = $('handle');
let queueWidth = 320;

const narrow = matchMedia('(max-width: 700px)');
let listHeight = 220;
let topFrac = 0.4;

function setQueueWidth(px: number, save = false): void {
  const max = Math.max(220, split.clientWidth * 0.6);
  queueWidth = Math.round(Math.min(max, Math.max(200, px)));
  split.style.setProperty('--queue-w', `${queueWidth}px`);
  if (!narrow.matches) handle.setAttribute('aria-valuenow', String(queueWidth));
  if (save) savePref({ queueWidth });
}

/** Side panel (stacked layout): height of the list above the editor. */
function setListHeight(px: number, save = false): void {
  const max = Math.max(140, split.clientHeight - 160);
  listHeight = Math.round(Math.min(max, Math.max(90, px)));
  split.style.setProperty('--list-h', `${listHeight}px`);
  if (narrow.matches) handle.setAttribute('aria-valuenow', String(listHeight));
  if (save) savePref({ listHeight });
}

/** Share of the editor given to the request pane (top) when request and response are both shown. */
function setTopFrac(f: number, save = false): void {
  topFrac = Math.min(0.85, Math.max(0.12, f));
  $('panes').style.setProperty('--top-frac', String(topFrac));
  $('hsplit').setAttribute('aria-valuenow', String(Math.round(topFrac * 100)));
  if (save) savePref({ topFrac });
}

function syncHandleOrientation(): void {
  handle.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  handle.setAttribute('aria-label', narrow.matches ? 'Resize list height' : 'Resize list width');
  handle.setAttribute('aria-valuenow', String(narrow.matches ? listHeight : queueWidth));
}
narrow.addEventListener('change', syncHandleOrientation);

/** Pointer-drag helper: calls onMove with the pointer position; persists on release. */
function draggable(bar: HTMLElement, onMove: (ev: PointerEvent) => void, onEnd: () => void, clsOf: () => string): void {
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const cls = clsOf();
    root.classList.add(cls);
    const up = (): void => {
      bar.removeEventListener('pointermove', onMove);
      root.classList.remove(cls);
      onEnd();
    };
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('pointerup', up, { once: true });
    bar.addEventListener('pointercancel', up, { once: true });
  });
}

draggable(handle, (ev) => {
  const r = split.getBoundingClientRect();
  if (narrow.matches) setListHeight(ev.clientY - r.top); else setQueueWidth(ev.clientX - r.left);
}, () => (narrow.matches ? setListHeight(listHeight, true) : setQueueWidth(queueWidth, true)),
() => (narrow.matches ? 'resizing-rows' : 'resizing'));

handle.addEventListener('keydown', (e) => {
  if (narrow.matches && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    setListHeight(listHeight + (e.key === 'ArrowDown' ? 24 : -24), true);
  } else if (!narrow.matches && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    setQueueWidth(queueWidth + (e.key === 'ArrowRight' ? 24 : -24), true);
  }
});

const hsplit = $('hsplit');
draggable(hsplit, (ev) => {
  const r = $('panes').getBoundingClientRect();
  setTopFrac((ev.clientY - r.top) / r.height);
}, () => setTopFrac(topFrac, true), () => 'resizing-rows');
hsplit.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    setTopFrac(topFrac + (e.key === 'ArrowDown' ? 0.05 : -0.05), true);
  }
});
hsplit.addEventListener('dblclick', () => setTopFrac(0.4, true)); // reset

// Look and layout are remembered per tab (`ui:<tabId>`); a new tab starts from the defaults.
interface UiPrefs { theme?: Theme; queueWidth?: number; listHeight?: number; topFrac?: number }
const prefKey = myTabId === null ? null : `ui:${myTabId}`;
let prefs: UiPrefs = {};
function savePref(patch: UiPrefs): void {
  prefs = { ...prefs, ...patch };
  if (prefKey) void chrome.storage.local.set({ [prefKey]: prefs });
}

void (prefKey ? chrome.storage.local.get(prefKey) : Promise.resolve({} as Record<string, unknown>)).then((all) => {
  prefs = ((prefKey && all[prefKey]) || {}) as UiPrefs;
  const s = prefs;
  if (s.theme === 'light' || s.theme === 'dark' || s.theme === 'system') theme = s.theme;
  applyTheme();
  setQueueWidth(typeof s.queueWidth === 'number' ? s.queueWidth : 320);
  setListHeight(typeof s.listHeight === 'number' ? s.listHeight : 220);
  setTopFrac(typeof s.topFrac === 'number' ? s.topFrac : 0.4);
  syncHandleOrientation();
});
applyTheme();
setQueueWidth(320);
setListHeight(220);
setTopFrac(0.4);
syncHandleOrientation();

// ---------- port ----------

let port: chrome.runtime.Port | null = null;

function connect(): void {
  port = chrome.runtime.connect({ name: PORT_NAME });
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    // The service worker restarted (or the extension reloaded). Reconnect.
    port = null;
    setTimeout(connect, 500);
  });
  send({ type: 'hello', tabId: myTabId });
  if (selectedId) send({ type: 'getItem', id: selectedId });
}

function send(msg: UiToWorker): void {
  try { port?.postMessage(msg); } catch { /* reconnecting */ }
}

function onMessage(msg: WorkerToUi): void {
  if (msg.type === 'error') return notice(msg.message, true);
  if (msg.type === 'net') return onNet(msg.reset, msg.entries);
  if (msg.type === 'netItem') {
    if (msg.id === netSel) { netItem = msg.entry; if (leftTab === 'network') renderEditor(); }
    return;
  }
  if (msg.type === 'netBody') {
    netBodies.set(msg.id, msg);
    if (msg.id === netSel && leftTab === 'network' && netView === 'response') renderEditor();
    return;
  }
  if (msg.type === 'item') {
    if (msg.id !== selectedId) return;
    item = msg.item;
    if (item && !drafts.has(item.id)) {
      drafts.set(item.id, { request: clone(item.request), response: item.response && clone(item.response) });
    }
    if (isResponse() && view === 'params') view = 'raw';
    renderEditor();
    return;
  }
  status = msg.status;
  settings = msg.settings;
  const wasEmpty = queue.length === 0;
  queue = msg.queue;
  // A held request blocks the page: bring the Intercepted list forward when the first one arrives.
  if (wasEmpty && queue.length && leftTab !== 'intercepted') setLeftTab('intercepted');
  const key = JSON.stringify([settings.include, settings.exclude]);
  if (key !== scopeKey) {
    scopeKey = key;
    inScope = makeScope(settings.include, settings.exclude);
    refreshNetRows();
  }
  for (const id of drafts.keys()) if (!queue.some((q) => q.id === id)) drafts.delete(id);
  renderBar();
  renderScope();
  renderQueue();
  updateNetMeta();
  void maybeAutoAttach();
  if (!selectedId || !queue.some((q) => q.id === selectedId)) select(queue[0]?.id ?? null);
}

// ---------- notices ----------

let noticeTimer = 0;
function notice(text: string, error = false): void {
  noticeEl.textContent = text;
  noticeEl.classList.toggle('error', error);
  clearTimeout(noticeTimer);
  if (text && !error) noticeTimer = window.setTimeout(() => (noticeEl.textContent = ''), 4000);
}

// ---------- toolbar ----------

const attachedHere = (): boolean => status.attached;
const debuggable = (url: string): boolean => /^(https?|file):/i.test(url);

function renderBar(): void {
  if (!settings) return;
  const on = settings.intercept;
  gate.setAttribute('aria-checked', String(on));
  $('gateLabel').textContent = on ? 'Intercept on' : 'Intercept off';
  root.classList.toggle('holding', on && attachedHere());
  reqToggle.checked = settings.interceptRequests;
  respToggle.checked = settings.interceptResponses;

  const target = $('target');
  const text = $('targetText');
  const btn = $<HTMLButtonElement>('attachBtn');
  target.classList.toggle('on', attachedHere());
  const label = status.tabTitle || status.tabUrl || `tab ${status.tabId}`;
  btn.disabled = false;
  if (myTabId === null || (surface === 'sidepanel' && tabResolved && !debuggable(myTabUrl))) {
    text.textContent = 'Open a website in this tab to use MITM';
    btn.textContent = 'Attach to this tab';
    btn.disabled = true;
  } else if (attachedHere()) {
    text.textContent = `Attached to ${label}`;
    btn.textContent = 'Detach';
  } else {
    text.textContent = 'Not attached';
    btn.textContent = 'Attach to this tab';
  }
  text.hidden = false;
  text.title = attachedHere() ? `Debugger attached. ${text.textContent}` : text.textContent ?? '';
  const rec = $('netRec');
  rec.textContent = attachedHere() ? 'Recording' : 'Not recording';
  rec.classList.toggle('on', attachedHere());
  if (!status.attached && status.detachReason) notice(status.detachReason);
}

/**
 * Side panel: Chrome opens it per tab with ?tab=<id> (see enablePanelFor in the worker), so it
 * is bound to that one tab for its whole life, exactly like the DevTools panel.
 */
async function resolveMyTab(): Promise<void> {
  if (surface !== 'sidepanel') return;
  if (pinnedTab) {
    const t = await chrome.tabs.get(pinnedTab).catch(() => null);
    myTabUrl = t?.url ?? '';
  }
  tabResolved = true;
  renderBar();
  void maybeAutoAttach();
}

if (surface === 'sidepanel' && pinnedTab) {
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (id === myTabId && info.url) { myTabUrl = info.url; renderBar(); }
  });
}

// Opening MITM attaches to its own tab, so the Network tab records straight away whether
// Intercept is on or off. Once per UI load. Other tabs are unaffected: each has its own session.
let autoTried = false;
async function maybeAutoAttach(): Promise<void> {
  if (autoTried || !settings || !tabResolved || noAuto || !consented) return;
  autoTried = true;
  if (status.attached || myTabId === null) return;
  if (surface === 'sidepanel' && !debuggable(myTabUrl)) return;
  send({ type: 'attach', tabId: myTabId, auto: true });
}

gate.addEventListener('click', () => settings && send({ type: 'setSettings', settings: { intercept: !settings.intercept } }));
reqToggle.addEventListener('change', () => send({ type: 'setSettings', settings: { interceptRequests: reqToggle.checked } }));
respToggle.addEventListener('change', () => send({ type: 'setSettings', settings: { interceptResponses: respToggle.checked } }));

$('attachBtn').addEventListener('click', () => {
  if (attachedHere()) return send({ type: 'detach' });
  if (!consented) return showConsent();
  if (myTabId === null) return notice('Open a website in this tab first.', true);
  notice('');
  send({ type: 'attach', tabId: myTabId });
});

// ---------- scope ----------

$('scopeBtn').addEventListener('click', () => {
  const s = $('scope');
  s.hidden = !s.hidden;
  $('scopeBtn').setAttribute('aria-expanded', String(!s.hidden));
  if (!s.hidden) s.querySelector('input')?.focus();
});

function regexError(rule: string): string | null {
  const m = /^\/(.+)\/([a-z]*)$/.exec(rule);
  if (!m) return null;
  try { new RegExp(m[1]!, m[2]); return null; } catch (e) { return (e as Error).message; }
}

function renderScope(): void {
  if (!settings) return;
  const total = settings.include.length + settings.exclude.length;
  $('scopeCount').textContent = total ? String(total) : '';
  for (const col of document.querySelectorAll<HTMLElement>('.scope-col')) {
    const key = col.dataset.list as 'include' | 'exclude';
    const ul = col.querySelector('.chips')!;
    const rules = settings[key];
    ul.replaceChildren(...rules.map((rule) => {
      const li = el('li', 'chip');
      const isRe = /^\/.+\/[a-z]*$/.test(rule);
      if (isRe) li.append(el('span', 'chip-kind', 'regex'));
      const code = el('code', '', rule);
      code.title = rule;
      li.append(code);
      const rm = el('button', 'chip-rm', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove ${rule}`);
      rm.addEventListener('click', () => {
        send({ type: 'setSettings', settings: { [key]: settings![key].filter((r) => r !== rule) } });
      });
      li.append(rm);
      return li;
    }));
    if (!rules.length) ul.append(el('li', 'chip-empty', key === 'include' ? 'Every URL' : 'Nothing excluded'));
  }
}

for (const col of document.querySelectorAll<HTMLElement>('.scope-col')) {
  const key = col.dataset.list as 'include' | 'exclude';
  const form = col.querySelector('form')!;
  const input = form.querySelector<HTMLInputElement>('input[type="text"]')!;
  const re = form.querySelector<HTMLInputElement>('input.re')!;
  const err = col.querySelector<HTMLElement>('.field-error')!;
  const showErr = (msg: string): void => {
    err.textContent = msg;
    input.setAttribute('aria-invalid', String(!!msg));
  };
  input.addEventListener('input', () => showErr(''));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!settings) return;
    let rule = input.value.trim();
    if (!rule) return showErr('');
    if (re.checked && !/^\/.+\/[a-z]*$/.test(rule)) rule = `/${rule}/`;
    const bad = regexError(rule);
    if (bad || !compileRule(rule)) return showErr(bad ?? `Not a valid regular expression: ${rule}`);
    if (settings[key].includes(rule)) { showErr(''); input.value = ''; return; } // duplicate: ignore
    send({ type: 'setSettings', settings: { [key]: [...settings[key], rule] } });
    input.value = '';
    showErr('');
  });
}

// ---------- queue ----------

function hostPath(url: string): { host: string; path: string } {
  try {
    const u = new URL(url);
    return { host: u.host, path: u.pathname + u.search };
  } catch {
    return { host: url, path: '' };
  }
}

function fmtAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const methodClass = (m: string): string =>
  ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(m) ? `m-${m.toLowerCase()}` : 'm-other';

function statusClass(code?: number): string {
  if (!code) return '';
  return code >= 500 ? 's5' : code >= 400 ? 's4' : code >= 300 ? 's3' : 's2';
}

function renderQueue(): void {
  const n = queue.length;
  const pending = $('pending');
  pending.textContent = `${n} pending`;
  pending.classList.toggle('has', n > 0);
  $('ltQCount').textContent = String(n);
  $('ltQCount').classList.toggle('has', n > 0);
  for (const id of ['forwardAll', 'dropAll']) $<HTMLButtonElement>(id).disabled = !n;
  for (const id of ['tbForward', 'tbDrop']) $<HTMLButtonElement>(id).disabled = !selectedId;

  listEl.replaceChildren(...queue.map((q) => {
    const li = el('li', `row ${q.stage}`);
    li.id = `row-${q.id}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(q.id === selectedId));
    li.dataset.id = q.id;
    li.dataset.paused = String(q.pausedAt);
    const { host, path } = hostPath(q.url);
    const top = el('div', 'row-top');
    top.append(el('span', `method ${methodClass(q.method)}`, q.method), el('span', 'host', host));
    const tag = el('span', `tag ${q.stage}`, q.stage);
    top.append(tag);
    if (q.status) top.append(el('span', `status-code ${statusClass(q.status)}`, String(q.status)));
    const more = el('button', 'row-more', '⋯');
    more.type = 'button';
    more.setAttribute('aria-label', `Scope options for ${host}${path}`);
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = more.getBoundingClientRect();
      openScopeMenu(q, r.right, r.bottom + 4, more, true);
    });
    top.append(more);
    const p = el('div', 'path', path || '/');
    p.title = q.url;
    const wait = el('div', 'wait');
    li.append(top, p, wait);
    li.addEventListener('click', () => select(q.id));
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      select(q.id);
      openScopeMenu(q, e.clientX, e.clientY, more);
    });
    return li;
  }));

  const empty = $('empty');
  empty.hidden = n > 0;
  empty.replaceChildren();
  if (!n) {
    let head = 'No intercepted requests.';
    let body = 'Turn on Intercept and use the page.';
    if (!attachedHere()) {
      head = 'Not attached.';
      body = 'Attach to this tab to start intercepting.';
    } else if (settings?.intercept) {
      head = 'Waiting for traffic.';
      body = 'Use the page. Anything in scope pauses here.';
    }
    empty.append(el('strong', '', head), el('span', '', body));
  }
  tickAges();
}

// ---------- add to scope from the queue ----------

const menu = el('div', 'menu');
menu.setAttribute('role', 'menu');
menu.hidden = true;
root.append(menu);
let menuReturn: HTMLElement | null = null;

const escRe = (v: string): string => v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Plain host substring, and an anchored regex for exactly this path (any query string). */
function scopeTargets(url: string): { host: string; pathRule: string; pathLabel: string } | null {
  try {
    const u = new URL(url);
    return {
      host: u.host,
      pathRule: `/^https?:\\/\\/${escRe(u.host)}${escRe(u.pathname)}(\\?|#|$)/`,
      pathLabel: u.host + u.pathname,
    };
  } catch {
    return null;
  }
}

function addScopeRule(list: 'include' | 'exclude', rule: string, label: string): void {
  if (!settings) return;
  const name = list === 'include' ? 'Only intercept' : 'Never intercept';
  if (settings[list].includes(rule)) return notice(`${label} is already in ${name}.`);
  send({ type: 'setSettings', settings: { [list]: [...settings[list], rule] } });
  notice(list === 'exclude'
    ? `Added ${label} to Never intercept. Held matching items were sent on.`
    : `Added ${label} to Only intercept. Held items outside it were sent on.`);
}

function closeMenu(restoreFocus = true): void {
  if (menu.hidden) return;
  menu.hidden = true;
  menuReturn?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) menuReturn?.focus();
  menuReturn = null;
}

function openScopeMenu(q: { url: string }, x: number, y: number, returnTo: HTMLElement, alignRight = false, above = false): void {
  const t = scopeTargets(q.url);
  if (!t) return;
  menuReturn = returnTo;
  returnTo.setAttribute('aria-expanded', 'true');
  const item = (label: string, detail: string, list: 'include' | 'exclude', rule: string, shown: string): HTMLButtonElement => {
    const b = el('button', `menu-item ${list}`);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.append(el('span', 'menu-label', label), el('code', 'menu-detail', detail));
    b.title = rule;
    b.addEventListener('click', () => { closeMenu(); addScopeRule(list, rule, shown); });
    return b;
  };
  const sep = el('div', 'menu-sep');
  sep.setAttribute('role', 'separator');
  menu.replaceChildren(
    item('Only intercept this host', t.host, 'include', t.host, t.host),
    item('Only intercept this path', t.pathLabel, 'include', t.pathRule, t.pathLabel),
    sep,
    item('Never intercept this host', t.host, 'exclude', t.host, t.host),
    item('Never intercept this path', t.pathLabel, 'exclude', t.pathRule, t.pathLabel),
  );
  menu.hidden = false;
  // Keep the menu inside the viewport (it opens to the left of / below the anchor point).
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(alignRight ? x - w : x, innerWidth - w - 4))}px`;
  menu.style.top = `${Math.max(4, above ? y - h : y + h > innerHeight - 4 ? y - h - 8 : y)}px`;
  menu.querySelector<HTMLButtonElement>('.menu-item')?.focus();
}

menu.addEventListener('keydown', (e) => {
  const items = [...menu.querySelectorAll<HTMLButtonElement>('.menu-item')];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  } else if (e.key === 'Tab') closeMenu(false);
  e.stopPropagation(); // keep F/D/arrow shortcuts away while the menu is open
});
document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target as Node)) closeMenu(false); }, true);
window.addEventListener('blur', () => closeMenu(false));
listEl.addEventListener('scroll', () => closeMenu(false));

function tickAges(): void {
  const now = Date.now();
  for (const li of listEl.children as HTMLCollectionOf<HTMLElement>) {
    const age = now - Number(li.dataset.paused);
    const stale = age > STALE_MS;
    li.classList.toggle('stale', stale);
    const w = li.querySelector('.wait');
    if (w) w.textContent = stale ? `Waiting ${fmtAge(age)}. The page may give up.` : '';
  }
  const ageEl = $('age');
  if (item && leftTab === 'intercepted') {
    const age = now - item.pausedAt;
    ageEl.textContent = age > STALE_MS ? `Held ${fmtAge(age)}, the page may give up` : `Held ${fmtAge(age)}`;
    ageEl.classList.toggle('stale', age > STALE_MS);
  }
}
setInterval(tickAges, 1000);

function select(id: string | null): void {
  if (id === selectedId && item?.id === id) return;
  if (view === 'raw') commitRaw(false); // keep unsent Raw edits of the item we leave
  selectedId = id;
  item = null;
  for (const li of listEl.children) li.setAttribute('aria-selected', String((li as HTMLElement).dataset.id === id));
  document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'nearest' });
  for (const b of ['tbForward', 'tbDrop']) $<HTMLButtonElement>(b).disabled = !id;
  renderEditor();
  if (id) send({ type: 'getItem', id });
}

// ---------- editor ----------

function tabsFor(): [View, string][] {
  return isResponse()
    ? [['raw', 'Raw'], ['headers', 'Headers'], ['body', 'Response']]
    : [['raw', 'Raw'], ['params', 'Params'], ['headers', 'Headers'], ['body', 'Body']];
}

/** Show or hide the request (top) pane and the divider; title the bottom pane when both show. */
function setSplit(on: boolean): void {
  $('topPane').hidden = !on;
  hsplit.hidden = !on;
  $('mainTitle').hidden = !on;
  $('panes').classList.toggle('split-on', on);
}

function tabButtons(tabs: [string, string][], current: string): HTMLButtonElement[] {
  return tabs.map(([v, label]) => {
    const b = el('button', '', label);
    b.setAttribute('role', 'tab');
    b.dataset.view = v;
    b.setAttribute('aria-selected', String(v === current));
    b.tabIndex = v === current ? 0 : -1;
    return b;
  });
}

function setActionbar(network: boolean): void {
  for (const id of ['forwardBtn', 'dropBtn', 'fwdHint']) $(id).hidden = network;
  for (const id of ['netScopeBtn', 'netHint']) $(id).hidden = !network;
}

function renderEditor(): void {
  if (leftTab === 'network') return renderNetEditor();
  setActionbar(false);
  const ph = $('placeholder');
  const has = !!item && !!draft();
  ph.hidden = has;
  for (const id of ['editorHead', 'tabs', 'pane', 'actionbar', 'panes']) $(id).hidden = !has;
  if (!has) {
    setSplit(false);
    ph.replaceChildren(
      el('strong', '', selectedId ? 'Loading…' : 'Nothing selected'),
      el('span', '', selectedId ? '' : 'Paused requests and responses open here for editing.'),
    );
    return;
  }
  const it = item!;
  const badge = $('stageBadge');
  badge.className = `stage ${it.stage}`;
  badge.textContent = it.stage;
  const m = $('headMethod');
  m.className = `method ${methodClass(it.request.method)}`;
  m.textContent = it.request.method;
  const title = $('title');
  title.textContent = it.stage === 'Response' && it.response ? `${it.response.status} ${it.request.url}` : it.request.url;
  title.title = it.request.url;

  const tabs = $('tabs');
  tabs.replaceChildren(...tabsFor().map(([v, label]) => {
    const b = el('button', '', label);
    b.setAttribute('role', 'tab');
    b.dataset.view = v;
    b.setAttribute('aria-selected', String(v === view));
    b.tabIndex = v === view ? 0 : -1;
    return b;
  }));
  tickAges();
  renderPane();
}

function renderPane(): void {
  const d = draft()!;
  pane.replaceChildren();
  setSplit(isResponse());
  if (isResponse()) renderRequestTop(d);
  if (view === 'raw') renderRaw(d);
  else if (view === 'params') renderParams(d);
  else if (view === 'headers') renderHeaders(d);
  else renderBody(d);
}

/** Held response: the request it answers, read-only, in the top pane. */
function renderRequestTop(d: Draft): void {
  $('topTabs').replaceChildren(...tabButtons([['raw', 'Raw'], ['headers', 'Headers']], topView));
  const body = $('topBody');
  body.replaceChildren();
  if (topView === 'raw') {
    body.append(codeEditor(renderRawRequest(d.request), { label: 'Request (read-only)', lang: 'http', readOnly: true, onInput: () => undefined }).el);
  } else {
    body.append(section('General', roTable([['Request URL', d.request.url], ['Method', d.request.method]], 'Request general')),
      section('Request headers', roTable(d.request.headers.map((h) => [h.name, h.value]), 'Request headers')));
  }
}

$('topTabs').addEventListener('click', (e) => {
  const v = (e.target as HTMLElement).closest('button')?.dataset.view;
  if (!v) return;
  if (leftTab === 'network') { netReqView = v as NetReqView; renderEditor(); }
  else if (v !== topView) { topView = v as TopView; const d = draft(); if (d) renderRequestTop(d); }
});

function renderRaw(d: Draft): void {
  rawText = isResponse() ? renderRawResponse(d.response!) : renderRawRequest(d.request);
  pane.append(codeEditor(rawText, { label: 'Raw HTTP message', lang: 'http', onInput: (v) => (rawText = v) }).el);
}

/** Parse the Raw text back into the draft. Returns false (and shows why) if it is malformed. */
function commitRaw(report = true): boolean {
  const d = draft();
  if (!d || !item || view !== 'raw') return true;
  try {
    if (isResponse()) d.response = parseRawResponse(rawText, d.response!);
    else d.request = parseRawRequest(rawText, d.request);
    return true;
  } catch (e) {
    if (report) notice(`Raw message: ${(e as Error).message}`, true);
    return false;
  }
}

interface TableOpts { names: [string, string]; checkbox?: boolean; onChange: () => void; addLabel: string; label: string }

/** Editable key/value table. Rows are mutated in place; onChange fires after every edit. */
function kvTable<R extends { name: string; value: string; enabled?: boolean }>(rows: R[], make: () => R, o: TableOpts): HTMLElement {
  const wrap = el('div', 'kv-wrap');
  const table = el('table', 'kv');
  table.setAttribute('aria-label', o.label);
  const draw = (): void => {
    table.replaceChildren(...rows.map((r, i) => {
      const tr = el('tr');
      if (o.checkbox) {
        const td = el('td', 'kv-on');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = r.enabled !== false;
        cb.setAttribute('aria-label', `Include ${r.name || `row ${i + 1}`}`);
        cb.addEventListener('change', () => { r.enabled = cb.checked; tr.classList.toggle('off', !cb.checked); o.onChange(); });
        td.append(cb);
        tr.append(td);
        tr.classList.toggle('off', r.enabled === false);
      }
      for (const key of ['name', 'value'] as const) {
        const td = el('td', key === 'name' ? 'kv-k' : 'kv-v');
        const inp = el('input');
        inp.value = r[key];
        inp.spellcheck = false;
        inp.setAttribute('aria-label', `${key === 'name' ? o.names[0] : o.names[1]} ${i + 1}`);
        inp.addEventListener('input', () => { r[key] = inp.value; o.onChange(); });
        td.append(inp);
        tr.append(td);
      }
      const td = el('td', 'kv-x');
      const rm = el('button', 'rm', '×');
      rm.setAttribute('aria-label', `Remove ${r.name || `row ${i + 1}`}`);
      rm.addEventListener('click', () => { rows.splice(i, 1); o.onChange(); draw(); });
      td.append(rm);
      tr.append(td);
      return tr;
    }));
  };
  draw();
  const add = el('button', 'btn add', o.addLabel);
  add.addEventListener('click', () => {
    rows.push(make());
    o.onChange();
    draw();
    (table.querySelector('tr:last-child .kv-k input') as HTMLInputElement | null)?.focus();
  });
  wrap.append(table, add);
  return wrap;
}

function field(value: string, label: string, cls: string, onInput: (v: string, i: HTMLInputElement) => void): HTMLInputElement {
  const i = el('input', cls);
  i.value = value;
  i.spellcheck = false;
  i.setAttribute('aria-label', label);
  i.addEventListener('input', () => onInput(i.value, i));
  return i;
}

const newParam = (): ParamRow => ({ enabled: true, name: '', value: '' });

function renderParams(d: Draft): void {
  const r = d.request;
  d.query = syncRows(queryOf(r.url), d.query);

  // URL field: editing it re-derives the table; editing the table rewrites it.
  const line = el('div', 'line');
  line.append(el('span', `method ${methodClass(r.method)}`, r.method));
  const urlInput = field(r.url, 'URL', 'grow mono', (v, i) => {
    r.url = v.trim();
    i.classList.remove('invalid');
    d.query = syncRows(queryOf(r.url), d.query);
    drawQuery();
  });
  line.append(urlInput);
  pane.append(line);

  const querySec = el('section', 'params');
  querySec.append(el('h4', '', 'Query params'));
  const queryBody = el('div');
  querySec.append(queryBody);
  const drawQuery = (): void => {
    queryBody.replaceChildren(kvTable(d.query!, newParam, {
      names: ['Param', 'Value'], checkbox: true, addLabel: 'Add param', label: 'Query params',
      onChange: () => {
        try {
          r.url = withQuery(r.url, d.query!);
          urlInput.value = r.url;
          urlInput.classList.remove('invalid');
        } catch {
          urlInput.classList.add('invalid');
        }
      },
    }));
  };
  drawQuery();
  pane.append(querySec);

  const ct = getHeader(r.headers, 'content-type') ?? '';
  if (r.bodyUnavailable) {
    pane.append(note(`Body params aren't available (${r.bodyUnavailable}).`));
  } else if (/application\/x-www-form-urlencoded/i.test(ct) && r.bodyEncoding === 'text') {
    d.form = syncRows(r.body, d.form);
    const sec = el('section', 'params');
    sec.append(el('h4', '', 'Body params'));
    sec.append(kvTable(d.form, newParam, {
      names: ['Field', 'Value'], checkbox: true, addLabel: 'Add body param', label: 'Body params',
      onChange: () => { r.body = encodeParams(d.form!); },
    }));
    pane.append(sec);
  } else if (r.bodyEncoding === 'text' && r.body.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(r.body); } catch { parsed = undefined; }
    if (parsed !== undefined) {
      const sec = el('section', 'params');
      sec.append(el('h4', '', 'Body (JSON, read-only)'), el('p', 'sub', 'Edit values in the Body tab.'));
      const t = el('table', 'kv readonly');
      t.setAttribute('aria-label', 'JSON body preview');
      for (const [k, v] of flattenJson(parsed)) {
        const tr = el('tr');
        tr.append(el('td', 'kv-k', k), el('td', 'kv-v', v));
        t.append(tr);
      }
      sec.append(t);
      pane.append(sec);
    }
  }
}

function renderHeaders(d: Draft): void {
  const line = el('div', 'line');
  if (isResponse()) {
    const r = d.response!;
    line.append(
      field(String(r.status), 'Status code', 'short mono', (v) => (r.status = Number(v) || r.status)),
      field(r.statusText, 'Reason phrase', 'grow', (v) => (r.statusText = v)),
    );
  } else {
    const r = d.request;
    line.append(
      field(r.method, 'Method', 'short mono', (v) => (r.method = v.trim().toUpperCase() || r.method)),
      field(r.url, 'URL', 'grow mono', (v) => (r.url = v.trim())),
    );
  }
  const headers = isResponse() ? d.response!.headers : d.request.headers;
  pane.append(line, kvTable<HeaderEntry>(headers, () => ({ name: '', value: '' }), {
    names: ['Header', 'Value'], addLabel: 'Add header', label: 'Headers', onChange: () => undefined,
  }));
}

function renderBody(d: Draft): void {
  const t: RequestDraft | ResponseDraft = isResponse() ? d.response! : d.request;
  const r = d.response;
  if (r?.bodyless) {
    pane.append(note('This response has no body (redirect, 204, 304 or HEAD). Edit the status and headers; it is continued, not replaced.'));
    return;
  }
  if (t.bodyUnavailable) {
    pane.append(note(`The body can't be edited here (${t.bodyUnavailable}). Header edits still apply; the original body is sent unchanged.`));
    return;
  }
  const ct = getHeader(t.headers, 'content-type') ?? '';
  const extra = !isResponse() && /x-www-form-urlencoded/i.test(ct) ? [el('span', 'sub', 'Edit fields in Params')] : [];
  renderBodySection({
    key: `q:${item!.id}:${item!.stage}`, body: t.body, ct, binary: t.bodyEncoding === 'base64',
    label: isResponse() ? 'Response body' : 'Request body',
    defaultMode: isResponse() ? 'tree' : 'text', readOnly: false,
    onChange: (v) => { t.body = v; }, extra,
  });
}

interface BodyCfg {
  key: string;
  body: string;
  ct: string;
  binary: boolean;
  label: string;
  defaultMode: BodyMode;
  readOnly: boolean;
  onChange?: (body: string) => void;
  extra?: HTMLElement[];
  /** Where to render (defaults to the bottom pane). */
  into?: HTMLElement;
}

/** Body bar + either a collapsible JSON tree or a code editor, with a Tree/Text toggle for JSON. */
function renderBodySection(cfg: BodyCfg): void {
  const json = cfg.binary ? undefined : parseJsonBody(cfg.body);
  const mode: BodyMode = json === undefined ? 'text' : bodyModes.get(cfg.key) ?? cfg.defaultMode;
  const bar = el('div', 'bodybar');
  bar.append(el('span', 'enc', cfg.binary ? 'Binary body, shown as base64' : cfg.ct || 'Text'));
  let current = cfg.body;

  if (json !== undefined) {
    const seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Body view');
    for (const [m, label] of [['tree', 'Tree'], ['text', 'Text']] as const) {
      const b = el('button', 'seg-btn', label);
      b.type = 'button';
      b.dataset.mode = m;
      b.setAttribute('aria-pressed', String(m === mode));
      b.addEventListener('click', () => { if (m !== mode) { bodyModes.set(cfg.key, m); renderEditor(); } });
      seg.append(b);
    }
    bar.append(seg);
  }

  if (mode === 'tree') {
    const expanded = treeState.get(cfg.key) ?? new Set<string>();
    treeState.set(cfg.key, expanded);
    const indent = /\n/.test(cfg.body) ? 2 : undefined; // keep the original's pretty/minified style
    const tree = jsonTree(json, {
      expanded,
      onEdit: cfg.readOnly || !cfg.onChange ? undefined : (rootVal) => cfg.onChange!(JSON.stringify(rootVal, null, indent)),
    });
    const ex = el('button', 'btn', 'Expand all');
    ex.addEventListener('click', () => tree.expandAll());
    const co = el('button', 'btn', 'Collapse all');
    co.addEventListener('click', () => tree.collapseAll());
    bar.append(ex, co);
    if (!cfg.readOnly) bar.append(el('span', 'sub', 'Click a value to edit it'));
    bar.append(...(cfg.extra ?? []));
    const wrap = el('div', 'tree-wrap');
    wrap.append(tree.el);
    (cfg.into ?? pane).append(bar, wrap);
    return;
  }

  const lang: Lang = cfg.binary ? 'text' : /json/i.test(cfg.ct) ? 'json' : 'text';
  const editor = codeEditor(cfg.body, {
    label: cfg.label, lang, readOnly: cfg.readOnly,
    onInput: (v) => { current = v; cfg.onChange?.(v); },
  });
  if (!cfg.readOnly && !cfg.binary && (/json/i.test(cfg.ct) || /^\s*[[{]/.test(cfg.body))) {
    for (const [label, indent] of [['Pretty JSON', 2], ['Minify JSON', undefined]] as const) {
      const b = el('button', 'btn', label);
      b.addEventListener('click', () => {
        try {
          current = JSON.stringify(JSON.parse(current), null, indent);
          editor.setValue(current);
          cfg.onChange?.(current);
        } catch {
          notice('The body is not valid JSON.', true);
        }
      });
      bar.append(b);
    }
  }
  bar.append(...(cfg.extra ?? []));
  (cfg.into ?? pane).append(bar, editor.el);
}

function note(text: string): HTMLElement {
  return el('p', 'note', text);
}

$('tabs').addEventListener('click', (e) => {
  const next = (e.target as HTMLElement).closest('button')?.dataset.view;
  if (!next) return;
  if (leftTab === 'network') switchNetView(next as NetView);
  else switchView(next as View);
});
$('tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const views: string[] = leftTab === 'network' ? netTabsFor().map(([v]) => v) : tabsFor().map(([v]) => v);
  const cur = leftTab === 'network' ? netView : view;
  const i = views.indexOf(cur);
  const next = views[(i + (e.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length]!;
  if (leftTab === 'network') switchNetView(next as NetView);
  else switchView(next as View);
  $('tabs').querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus();
});

function switchView(next: View): void {
  if (next === view) return;
  if (!commitRaw()) return; // stay on Raw until it parses
  view = next;
  renderEditor();
}

// ---------- left tabs: Intercepted / Network ----------

function setLeftTab(t: LeftTab): void {
  if (t === leftTab) return;
  if (leftTab === 'intercepted' && view === 'raw') commitRaw(false);
  leftTab = t;
  $('ltIntercepted').setAttribute('aria-selected', String(t === 'intercepted'));
  $('ltNetwork').setAttribute('aria-selected', String(t === 'network'));
  $('ltIntercepted').tabIndex = t === 'intercepted' ? 0 : -1;
  $('ltNetwork').tabIndex = t === 'network' ? 0 : -1;
  $('interceptedPane').hidden = t !== 'intercepted';
  $('networkPane').hidden = t !== 'network';
  closeMenu(false);
  renderEditor();
}

$('lefttabs').addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest('button')?.dataset.left as LeftTab | undefined;
  if (t) setLeftTab(t);
});
$('lefttabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const next: LeftTab = leftTab === 'network' ? 'intercepted' : 'network';
  setLeftTab(next);
  $(next === 'network' ? 'ltNetwork' : 'ltIntercepted').focus();
});
$('pending').addEventListener('click', () => setLeftTab('intercepted'));

// ---------- Network tab ----------

function fmtSize(n?: number): string {
  if (n === undefined) return '';
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function netRow(n: NetSummary): HTMLLIElement {
  const li = el('li', `row net-row ${n.state}`);
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', String(n.id === netSel));
  li.dataset.id = n.id;
  const { host, path } = hostPath(n.url);
  const scoped = inScope(n.url);
  const dot = el('span', `scope-dot ${scoped ? 'in' : 'out'}`);
  dot.title = scoped ? 'In scope: MITM would intercept this URL' : 'Out of scope: MITM lets this URL through';
  dot.setAttribute('aria-label', scoped ? 'In scope' : 'Out of scope');
  const top = el('div', 'row-top');
  top.append(dot, el('span', `method ${methodClass(n.method)}`, n.method), el('span', 'host', host));
  if (n.held) top.append(el('span', 'tag held', 'held'));
  if (n.state === 'failed') top.append(el('span', 'status-code s5', 'failed'));
  else if (n.status) top.append(el('span', `status-code ${statusClass(n.status)}`, String(n.status)));
  else top.append(el('span', 'status-code pending-code', '…'));
  const more = el('button', 'row-more', '⋯');
  more.type = 'button';
  more.setAttribute('aria-label', `Scope options for ${host}${path}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = more.getBoundingClientRect();
    openScopeMenu(n, r.right, r.bottom + 4, more, true);
  });
  top.append(more);
  const bottom = el('div', 'row-bottom');
  const p = el('span', 'path', path || '/');
  p.title = n.url;
  bottom.append(p, el('span', 'meta', n.state === 'failed' ? n.error ?? '' : [n.type, fmtSize(n.size)].filter(Boolean).join('  ')));
  li.append(top, bottom);
  li.addEventListener('click', () => selectNet(n.id));
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    selectNet(n.id);
    openScopeMenu(n, e.clientX, e.clientY, more);
  });
  li.hidden = !netVisible(n);
  return li;
}

function netVisible(n: NetSummary): boolean {
  const q = netFilter.value.trim().toLowerCase();
  if (q && !n.url.toLowerCase().includes(q) && !n.method.toLowerCase().startsWith(q)) return false;
  return !netInScope.checked || inScope(n.url);
}

function onNet(reset: boolean, entries: NetSummary[]): void {
  if (reset) {
    netRows.clear();
    netLis.clear();
    netList.replaceChildren();
    netBodies.clear();
    netSel = null;
    netItem = null;
    if (leftTab === 'network') renderEditor();
  }
  const atBottom = netList.scrollTop + netList.clientHeight >= netList.scrollHeight - 8;
  for (const n of entries) {
    const prev = netRows.get(n.id);
    netRows.set(n.id, n);
    const li = netRow(n);
    const old = netLis.get(n.id);
    if (old) old.replaceWith(li); else netList.append(li);
    netLis.set(n.id, li);
    if (n.id === netSel && prev && (prev.state !== n.state || prev.status !== n.status)) {
      // The selected request progressed: refresh its details (and body, once finished).
      netBodies.delete(n.id);
      send({ type: 'getNet', id: n.id });
      if (netView === 'response' && n.state !== 'pending') send({ type: 'getNetBody', id: n.id });
    }
  }
  while (netRows.size > NET_MAX) {
    const oldest = netRows.keys().next().value as string;
    netRows.delete(oldest);
    netLis.get(oldest)?.remove();
    netLis.delete(oldest);
  }
  if (atBottom) netList.scrollTop = netList.scrollHeight;
  updateNetMeta();
}

function refreshNetRows(): void {
  for (const [id, n] of netRows) {
    const li = netRow(n);
    netLis.get(id)?.replaceWith(li);
    netLis.set(id, li);
  }
  updateNetMeta();
}

function updateNetMeta(): void {
  $('ltNCount').textContent = String(netRows.size);
  const visible = [...netLis.values()].filter((li) => !li.hidden).length;
  const empty = $('netEmpty');
  empty.hidden = visible > 0;
  if (visible) return;
  let head = 'No requests yet.';
  let body = 'Use the page. Every request this tab makes shows up here, whether Intercept is on or off.';
  if (!attachedHere() && !netRows.size) {
    head = 'Not recording.';
    body = 'Attach to a tab to record its requests. Recording runs whether Intercept is on or off.';
  } else if (netRows.size) {
    head = 'No requests match.';
    body = 'Change the filter or untick In scope.';
  }
  empty.replaceChildren(el('strong', '', head), el('span', '', body));
}

netFilter.addEventListener('input', () => {
  for (const [id, li] of netLis) li.hidden = !netVisible(netRows.get(id)!);
  updateNetMeta();
});
netInScope.addEventListener('change', () => netFilter.dispatchEvent(new Event('input')));
$('netClear').addEventListener('click', () => send({ type: 'clearNetwork' }));

function selectNet(id: string): void {
  if (id === netSel) return;
  netSel = id;
  netItem = null;
  for (const [i, li] of netLis) li.setAttribute('aria-selected', String(i === id));
  netLis.get(id)?.scrollIntoView({ block: 'nearest' });
  send({ type: 'getNet', id });
  if (netView === 'response' && !netBodies.has(id)) send({ type: 'getNetBody', id });
  renderEditor();
}

function netTabsFor(): [NetView, string][] {
  return [['response', 'Body'], ['headers', 'Headers']]; // the pane is already titled Response
}

function switchNetView(next: NetView): void {
  if (next === netView) return;
  netView = next;
  if (next === 'response' && netSel && !netBodies.has(netSel)) send({ type: 'getNetBody', id: netSel });
  renderEditor();
}

function roTable(rows: [string, string][], label: string): HTMLElement {
  const t = el('table', 'kv readonly');
  t.setAttribute('aria-label', label);
  for (const [k, v] of rows) {
    const tr = el('tr');
    tr.append(el('td', 'kv-k', k), el('td', 'kv-v', v));
    t.append(tr);
  }
  if (!rows.length) {
    const tr = el('tr');
    const td = el('td', 'kv-v muted', 'None');
    td.colSpan = 2;
    tr.append(td);
    t.append(tr);
  }
  return t;
}

function section(title: string, ...children: HTMLElement[]): HTMLElement {
  const sec = el('section', 'params');
  sec.append(el('h4', '', title), ...children);
  return sec;
}

function renderNetEditor(): void {
  setActionbar(true);
  const ph = $('placeholder');
  const n = netSel ? netRows.get(netSel) : undefined;
  const has = !!n;
  ph.hidden = has;
  for (const id of ['editorHead', 'tabs', 'pane', 'actionbar', 'panes']) $(id).hidden = !has;
  if (!n) {
    setSplit(false);
    ph.replaceChildren(
      el('strong', '', 'Select a request'),
      el('span', '', 'Pick a request on the left to see the request and its response. Right-click it, or use ⋯, to add it to scope.'),
    );
    return;
  }
  setSplit(true);
  const badge = $('stageBadge');
  badge.className = 'stage Network';
  badge.textContent = 'Network';
  const m = $('headMethod');
  m.className = `method ${methodClass(n.method)}`;
  m.textContent = n.method;
  $('title').textContent = `${n.status ?? ''} ${n.url}`.trim();
  $('title').title = n.url;
  const age = $('age');
  age.classList.remove('stale');
  age.textContent = n.state === 'pending' ? 'Pending' : n.state === 'failed' ? 'Failed' : fmtSize(n.size);
  const it = netItem;

  // ---- top: request
  const reqTabs: [NetReqView, string][] = [['headers', 'Headers']];
  if (it?.postData) reqTabs.push(['payload', 'Payload']);
  if (!reqTabs.some(([v]) => v === netReqView)) netReqView = 'headers';
  $('topTabs').replaceChildren(...tabButtons(reqTabs, netReqView));
  const top = $('topBody');
  top.replaceChildren();
  if (!it) top.append(note('Loading…'));
  else if (netReqView === 'headers') {
    const general: [string, string][] = [['Request URL', it.url], ['Method', it.method]];
    if (it.status) general.push(['Status', `${it.status} ${it.statusText ?? ''}`.trim()]);
    general.push(['Type', it.type]);
    if (it.error) general.push(['Error', it.error]);
    general.push(['Scope', inScope(it.url) ? 'In scope (would be intercepted)' : 'Out of scope']);
    if (it.held) general.push(['Intercepted', 'Yes, MITM held this request']);
    top.append(
      section('General', roTable(general, 'General')),
      section('Request headers', roTable(it.requestHeaders.map((h) => [h.name, h.value]), 'Request headers')),
    );
  } else {
    const ct = getHeader(it.requestHeaders, 'content-type') ?? '';
    if (/x-www-form-urlencoded/i.test(ct)) {
      top.append(section('Form data', roTable(parseParams(it.postData!).map((r) => [r.name, r.value]), 'Form data')));
    } else {
      renderBodySection({ key: `n:${it.id}:payload`, body: it.postData!, ct, binary: false, label: 'Request payload', defaultMode: 'tree', readOnly: true, into: top });
    }
  }

  // ---- bottom: response
  $('tabs').replaceChildren(...tabButtons(netTabsFor(), netView));
  pane.replaceChildren();
  if (netView === 'headers') {
    if (!it) { pane.append(note('Loading…')); return; }
    pane.append(section('Response headers', roTable(it.responseHeaders.map((h) => [h.name, h.value]), 'Response headers')));
    return;
  }
  const b = netBodies.get(n.id);
  if (!b) {
    pane.append(note(n.state === 'pending' ? 'Waiting for the response to finish…' : 'Loading the response…'));
    if (n.state !== 'pending') send({ type: 'getNetBody', id: n.id });
    return;
  }
  if (b.error) { pane.append(note(b.error)); return; }
  const ct = it ? getHeader(it.responseHeaders, 'content-type') ?? n.mimeType ?? '' : n.mimeType ?? '';
  renderBodySection({
    key: `n:${n.id}:response`, body: b.body ?? '', ct, binary: b.bodyEncoding === 'base64',
    label: 'Response body', defaultMode: 'tree', readOnly: true,
  });
}

$('netScopeBtn').addEventListener('click', () => {
  const n = netSel ? netRows.get(netSel) : undefined;
  if (!n) return;
  const btn = $('netScopeBtn');
  const r = btn.getBoundingClientRect();
  openScopeMenu(n, r.left, r.top - 4, btn, false, true);
});

// ---------- actions ----------

function forwardSelected(): void {
  if (!item || !selectedId) return;
  if (!commitRaw()) return;
  const d = draft()!;
  send(item.stage === 'Request'
    ? { type: 'forward', id: item.id, request: d.request }
    : { type: 'forward', id: item.id, response: d.response });
}

function dropSelected(): void {
  if (item) send({ type: 'drop', id: item.id });
}

for (const id of ['forwardBtn', 'tbForward']) $(id).addEventListener('click', forwardSelected);
for (const id of ['dropBtn', 'tbDrop']) $(id).addEventListener('click', dropSelected);
$('forwardAll').addEventListener('click', () => send({ type: 'forwardAll' }));
$('dropAll').addEventListener('click', () => send({ type: 'dropAll' }));

document.addEventListener('keydown', (e) => {
  // Cmd/Ctrl+Enter forwards even while typing in an editor.
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); forwardSelected(); return; }
  const t = e.target as HTMLElement;
  if (e.metaKey || e.ctrlKey || e.altKey || t.closest('input, textarea, select, [contenteditable], [role="separator"]')) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { e.preventDefault(); forwardSelected(); }
  else if (k === 'd') { e.preventDefault(); dropSelected(); }
  else if ((k === 'arrowdown' || k === 'arrowup') && !t.closest('[role="tablist"], .jt') && leftTab === 'network') {
    const ids = [...netLis.entries()].filter(([, li]) => !li.hidden).map(([id]) => id);
    const i = ids.indexOf(netSel ?? '');
    const next = ids[Math.max(0, Math.min(ids.length - 1, i + (k === 'arrowdown' ? 1 : -1)))];
    if (next) { e.preventDefault(); selectNet(next); }
  }
  else if ((k === 'arrowdown' || k === 'arrowup') && !t.closest('[role="tablist"], .jt')) {
    const i = queue.findIndex((q) => q.id === selectedId);
    const next = queue[Math.max(0, Math.min(queue.length - 1, i + (k === 'arrowdown' ? 1 : -1)))];
    if (next) { e.preventDefault(); select(next.id); }
  }
});

// ---------- data notice: shown, and agreed to, before MITM handles any traffic ----------

let consented = false;
let consentReturn: HTMLElement | null = null;

function showConsent(): void {
  consentReturn = document.activeElement as HTMLElement | null;
  $('consent').hidden = false;
  $('consentAgree').focus();
}

function hideConsent(): void {
  $('consent').hidden = true;
  consentReturn?.focus();
}

$('consentAgree').addEventListener('click', () => {
  consented = true;
  void chrome.storage.local.set({ consent: { version: CONSENT_VERSION, at: new Date().toISOString() } }).then(() => {
    hideConsent();
    notice('');
    void maybeAutoAttach(); // the worker sees the stored consent before this message arrives
  });
});
$('consentLater').addEventListener('click', () => {
  hideConsent();
  notice("MITM won't attach until you agree to the data notice. Click Attach to read it again.");
});
$('consent').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); $('consentLater').click(); }
  else if (e.key === 'Tab') {
    // Keep focus inside the dialog.
    const items = [...$('consent').querySelectorAll<HTMLElement>('button, a')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length]?.focus();
  }
  e.stopPropagation(); // keep F/D shortcuts away
});

void chrome.storage.local.get('consent').then((c) => {
  consented = (c.consent as { version?: number } | undefined)?.version === CONSENT_VERSION;
  if (consented) void maybeAutoAttach(); else showConsent();
});

connect();
void resolveMyTab();
renderEditor();
