// MITM service worker: one independent session per tab, each with its own chrome.debugger
// attachment, settings (scope, Intercept, stage toggles), held queue and Network log.
//
// Flow per tab: Fetch.enable(patterns) -> Fetch.requestPaused -> either auto-continue
// (out of scope / interception off) or queue for that tab's UI -> forward/drop ->
// Fetch.continueRequest | fulfillRequest | continueResponse | failRequest.
import type {
  CdpCommands, LoadingFailedEvent, LoadingFinishedEvent, RequestPattern, RequestPausedEvent,
  RequestWillBeSentEvent, ResponseReceivedEvent,
} from '../shared/cdp';
import {
  base64ToBytes, bodyByteLength, bodyFromBytes, bodyToBase64, getHeader,
  headersFromObject, makeScope, requestProblem, responseProblem, withoutHeaders,
} from '../shared/codec';
import {
  CONSENT_VERSION, DEFAULT_SETTINGS, NET_MAX, PORT_NAME,
  type NetEntry, type NetSummary, type QueueItem, type QueueSummary, type RequestDraft, type ResponseDraft,
  type Settings, type Status, type UiToWorker, type WorkerToUi,
} from '../shared/messages';

const PROTOCOL_VERSION = '1.3';
/** Bodies above this are not shown/edited (they are sent unchanged); keeps the UI and storage bounded. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Grace period before a tab with no open MITM panel releases what it holds (or detaches). */
const ORPHAN_RELEASE_MS = 3000;
const tooBig = `Body is larger than ${MAX_BODY_BYTES / 1024 / 1024} MB`;

interface NetRecord extends NetEntry { netId: string }

/** Everything MITM knows about one tab. Nothing here is shared between tabs. */
interface Session {
  tabId: number;
  attached: boolean;
  auto: boolean;
  tabTitle?: string;
  tabUrl?: string;
  detachReason?: string;
  settings: Settings;
  inScope: (url: string) => boolean;
  queue: Map<string, QueueItem>;
  net: Map<string, NetRecord>; // entry id -> record (insertion order = age)
  netByRequest: Map<string, string>; // CDP requestId -> current entry id
  netDirty: Set<string>;
  netTimer?: ReturnType<typeof setTimeout>;
  orphanTimer?: ReturnType<typeof setTimeout>;
}

const sessions = new Map<number, Session>();
/** Saved per-tab settings (chrome.storage.local `tabSettings`). */
let tabSettings: Record<string, Settings> = {};
const ports = new Set<chrome.runtime.Port>();
const portTab = new Map<chrome.runtime.Port, number | null>();
let netSeq = 0;
/** The user agreed to MITM's data notice; nothing is attached (so no traffic handled) before that. */
let consented = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.consent) consented = (changes.consent.newValue as { version?: number } | undefined)?.version === CONSENT_VERSION;
});

function sessionFor(tabId: number): Session {
  let s = sessions.get(tabId);
  if (!s) {
    // A tab MITM hasn't seen before starts from fresh defaults: nothing carries over.
    const settings = { ...DEFAULT_SETTINGS, ...tabSettings[tabId] };
    s = {
      tabId, attached: false, auto: false, settings, inScope: makeScope(settings.include, settings.exclude),
      queue: new Map(), net: new Map(), netByRequest: new Map(), netDirty: new Set(),
    };
    sessions.set(tabId, s);
  }
  return s;
}

// ---------- CDP plumbing ----------

function send<M extends keyof CdpCommands>(
  tabId: number, method: M, params: CdpCommands[M][0],
): Promise<CdpCommands[M][1]> {
  return chrome.debugger.sendCommand({ tabId }, method, params) as Promise<CdpCommands[M][1]>;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Fetch.enable can be called again to replace the patterns; Fetch.disable stops all pausing. */
async function applyFetchPatterns(s: Session): Promise<void> {
  if (!s.attached) return;
  const patterns: RequestPattern[] = [];
  if (s.settings.intercept && s.settings.interceptRequests) patterns.push({ urlPattern: '*', requestStage: 'Request' });
  if (s.settings.intercept && s.settings.interceptResponses) patterns.push({ urlPattern: '*', requestStage: 'Response' });
  if (patterns.length) await send(s.tabId, 'Fetch.enable', { patterns });
  else await send(s.tabId, 'Fetch.disable', {});
}

// ---------- persistence ----------

/** Minimal record kept when full items don't fit: enough to release the request after a restart. */
interface HeldRef { id: string; stage: QueueItem['stage'] }
interface SavedSession {
  tabId: number; auto: boolean; tabTitle?: string; tabUrl?: string; queue: QueueItem[]; held: HeldRef[];
}

/** Attached sessions go to storage.session so a worker restart can pick them up again. */
async function persist(): Promise<void> {
  const attached = [...sessions.values()].filter((s) => s.attached);
  const full: SavedSession[] = attached.map((s) => ({
    tabId: s.tabId, auto: s.auto, tabTitle: s.tabTitle, tabUrl: s.tabUrl, queue: [...s.queue.values()], held: [],
  }));
  try {
    await chrome.storage.session.set({ sessions: full });
  } catch {
    // storage.session is capped (~10 MB): keep only what's needed to release held requests.
    const slim = full.map((f) => ({ ...f, queue: [], held: f.queue.map((i) => ({ id: i.id, stage: i.stage })) }));
    await chrome.storage.session.set({ sessions: slim }).catch(() => undefined);
  }
}

async function saveSettings(s: Session): Promise<void> {
  tabSettings[s.tabId] = s.settings;
  await chrome.storage.local.set({ tabSettings });
}

/** Forget a closed tab entirely: its session, settings and UI preferences. */
async function forgetTab(tabId: number): Promise<void> {
  const s = sessions.get(tabId);
  if (s) { clearTimeout(s.netTimer); clearTimeout(s.orphanTimer); }
  sessions.delete(tabId);
  delete tabSettings[tabId];
  await chrome.storage.local.set({ tabSettings });
  await chrome.storage.local.remove(`ui:${tabId}`);
  await persist();
}

const sameOrigin = (a?: string, b?: string): boolean => {
  try { return !!a && !!b && new URL(a).origin === new URL(b).origin; } catch { return false; }
};

async function restore(): Promise<void> {
  // Tab ids don't survive a browser restart: keep settings only for tabs that still exist.
  const local = await chrome.storage.local.get(['tabSettings', 'settings', 'consent']);
  consented = (local.consent as { version?: number } | undefined)?.version === CONSENT_VERSION;
  const live = new Set((await chrome.tabs.query({})).map((t) => String(t.id)));
  tabSettings = Object.fromEntries(Object.entries((local.tabSettings ?? {}) as Record<string, Settings>).filter(([id]) => live.has(id)));
  const stale = Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('ui:') && !live.has(k.slice(3)));
  if (local.settings !== undefined) stale.push('settings'); // pre-0.5 global settings
  if (stale.length) await chrome.storage.local.remove(stale);
  await chrome.storage.local.set({ tabSettings });

  const saved = ((await chrome.storage.session.get('sessions')).sessions ?? []) as SavedSession[];
  for (const sv of saved) {
    const s = sessionFor(sv.tabId);
    Object.assign(s, { attached: true, auto: sv.auto, tabTitle: sv.tabTitle, tabUrl: sv.tabUrl });
    try {
      // If this succeeds we are still attached (the worker restarted but Chrome kept the
      // debugger session), so the paused requestIds in the saved queue are still valid.
      await applyFetchPatterns(s);
      for (const item of sv.queue) s.queue.set(item.id, item);
      // Items we could not save in full can't be shown again: let them through.
      for (const h of sv.held) await passThrough(s.tabId, h.id, h.stage === 'Response').catch(() => undefined);
    } catch {
      // Session lost (Chrome resumes paused requests on detach). Re-attach only if the tab
      // still shows the same site the user chose; never follow it somewhere else.
      s.attached = false;
      const tab = await chrome.tabs.get(sv.tabId).catch(() => null);
      if (!tab || !sameOrigin(tab.url, sv.tabUrl)) {
        s.detachReason = 'MITM restarted and the tab has moved on. Attach again to keep intercepting.';
        continue;
      }
      await attach(s, sv.auto).catch((e) => { s.detachReason = `Could not re-attach after restart: ${errMsg(e)}`; });
    }
  }
}

// A failed restore must not stop the worker from handling events: fall back to defaults.
const ready = restore()
  .catch((e) => console.warn('MITM: restore failed', errMsg(e)))
  .then(() => { for (const s of sessions.values()) updateBadge(s); return persist(); });

// ---------- UI broadcast (only to the tab's own UIs) ----------

function summary(i: QueueItem): QueueSummary {
  return {
    id: i.id, stage: i.stage, resourceType: i.resourceType, pausedAt: i.pausedAt,
    method: i.request.method, url: i.request.url, status: i.response?.status,
  };
}

function post(port: chrome.runtime.Port, msg: WorkerToUi): void {
  try { port.postMessage(msg); } catch { ports.delete(port); }
}

const portsOf = (tabId: number): chrome.runtime.Port[] => [...ports].filter((p) => portTab.get(p) === tabId);

function statusOf(s: Session | undefined, tabId: number | null): Status {
  if (!s) return { tabId, attached: false };
  return { tabId: s.tabId, attached: s.attached, auto: s.auto, tabTitle: s.tabTitle, tabUrl: s.tabUrl, detachReason: s.detachReason };
}

function stateMsg(p: chrome.runtime.Port): WorkerToUi {
  const tabId = portTab.get(p) ?? null;
  const s = tabId === null ? undefined : sessionFor(tabId);
  return {
    type: 'state', status: statusOf(s, tabId), settings: s?.settings ?? DEFAULT_SETTINGS,
    queue: s ? [...s.queue.values()].map(summary) : [],
  };
}

function broadcast(s: Session): void {
  for (const p of portsOf(s.tabId)) post(p, stateMsg(p));
  updateBadge(s);
}

/** The toolbar badge of this tab: "on" while intercepting, or the held count. */
function updateBadge(s: Session): void {
  const ignore = (): undefined => undefined; // the tab may be gone
  const text = !s.attached ? '' : s.queue.size ? String(s.queue.size) : s.settings.intercept ? 'on' : '';
  void chrome.action.setBadgeBackgroundColor({ tabId: s.tabId, color: '#1F9D55' }).catch(ignore);
  void chrome.action.setBadgeText({ tabId: s.tabId, text }).catch(ignore);
}

async function changed(s: Session): Promise<void> {
  broadcast(s);
  await persist();
}

// ---------- attach / detach ----------

async function attach(s: Session, auto = false): Promise<void> {
  if (s.attached) {
    // A manual Attach takes ownership of an automatic session, so closing the panel won't detach it.
    if (!auto && s.auto) { s.auto = false; await changed(s); }
    return;
  }
  // Enforced here, not only in the UI: no debugger, so no traffic handled, without consent.
  // Re-read storage: the UI may send attach just before storage.onChanged reaches us.
  if (!consented) consented = ((await chrome.storage.local.get('consent')).consent as { version?: number } | undefined)?.version === CONSENT_VERSION;
  if (!consented) {
    if (auto) return;
    throw new Error("Read and agree to MITM's data notice first.");
  }
  const tab = await chrome.tabs.get(s.tabId);
  if (!tab.url || !/^(https?|file):/i.test(tab.url)) {
    if (auto) return;
    throw new Error('MITM can only attach to http(s) or file pages. Open the site you want to test in this tab first.');
  }
  try {
    await chrome.debugger.attach({ tabId: s.tabId }, PROTOCOL_VERSION);
  } catch (e) {
    throw new Error(`Could not attach the debugger: ${errMsg(e)}`);
  }
  Object.assign(s, { attached: true, auto, tabTitle: tab.title, tabUrl: tab.url, detachReason: undefined });
  s.queue.clear();
  netReset(s);
  // Passive request log for the Network tab. Independent of Fetch: it never pauses anything.
  await send(s.tabId, 'Network.enable', { maxPostDataSize: 64 * 1024 }).catch(() => undefined);
  await applyFetchPatterns(s);
  await changed(s);
}

async function detach(s: Session, reason = 'Detached.'): Promise<void> {
  if (!s.attached) return;
  await releaseAll(s, () => true);
  s.attached = false;
  s.auto = false;
  s.detachReason = reason;
  s.queue.clear();
  await chrome.debugger.detach({ tabId: s.tabId }).catch(() => undefined);
  await changed(s);
}

function onDetached(s: Session, reason: string): void {
  // Chrome resumes any still-paused requests itself when the session ends.
  s.queue.clear();
  const why: Record<string, string> = {
    canceled_by_user: 'Debugging was cancelled from the browser banner. Attach again to keep intercepting.',
    target_closed: 'The tab was closed.',
  };
  Object.assign(s, { attached: false, auto: false, detachReason: why[reason] ?? `Debugger detached (${reason}).` });
  void changed(s);
}

chrome.debugger.onDetach.addListener((source, reason) => {
  void ready.then(() => {
    const s = source.tabId === undefined ? undefined : sessions.get(source.tabId);
    if (s?.attached) onDetached(s, reason);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void ready.then(async () => {
    // Tell this tab's panels why the session ended, then forget the tab entirely.
    const s = sessions.get(tabId);
    if (s?.attached) onDetached(s, 'target_closed');
    else if (s) { s.detachReason ??= 'The tab was closed.'; broadcast(s); }
    await forgetTab(tabId);
  });
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  const s = sessions.get(tabId);
  if (!s?.attached || !(info.title || info.url)) return;
  s.tabTitle = tab.title;
  s.tabUrl = tab.url;
  void changed(s);
});

// ---------- paused requests ----------

function isResponseStage(ev: RequestPausedEvent): boolean {
  // The CDP docs: a pause is in the response stage iff one of these is present.
  return ev.responseStatusCode !== undefined || ev.responseErrorReason !== undefined;
}

/** Let a paused item through unchanged. */
async function passThrough(tabId: number, requestId: string, responseStage: boolean): Promise<void> {
  if (!responseStage) return void (await send(tabId, 'Fetch.continueRequest', { requestId }));
  try {
    await send(tabId, 'Fetch.continueResponse', { requestId });
  } catch {
    // Older Chrome: continueRequest at the response stage also lets the response through.
    await send(tabId, 'Fetch.continueRequest', { requestId });
  }
}

function requestDraft(ev: RequestPausedEvent): RequestDraft {
  const req = ev.request;
  const headers = headersFromObject(req.headers);
  const ct = getHeader(headers, 'content-type') ?? '';
  let body = { body: '', bodyEncoding: 'text' as const } as Pick<RequestDraft, 'body' | 'bodyEncoding'>;
  if (req.postDataEntries?.length) {
    // postDataEntries carries the exact bytes (postData is a lossy UTF-8 decode).
    const parts = req.postDataEntries.map((e) => (e.bytes ? base64ToBytes(e.bytes) : new Uint8Array()));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.length; }
    if (all.length > MAX_BODY_BYTES) return { method: req.method, url: req.url, headers, ...body, bodyUnavailable: tooBig };
    body = bodyFromBytes(all, ct);
  } else if (req.postData !== undefined) {
    if (req.postData.length > MAX_BODY_BYTES) return { method: req.method, url: req.url, headers, ...body, bodyUnavailable: tooBig };
    body = { body: req.postData, bodyEncoding: 'text' };
  } else if (req.hasPostData) {
    // Chrome omits very large bodies from the event; the original is sent if left alone.
    return { method: req.method, url: req.url, headers, ...body, bodyUnavailable: 'Body was not included in the paused event' };
  }
  return { method: req.method, url: req.url, headers, ...body };
}

function isBodyless(method: string, status: number, headers: ResponseDraft['headers']): boolean {
  const redirect = status >= 300 && status < 400 && !!getHeader(headers, 'location');
  // getResponseBody fails for redirects, and fulfilling 204/304/HEAD with a body is wrong.
  return redirect || status < 200 || status === 204 || status === 205 || status === 304 || method === 'HEAD';
}

async function onPaused(s: Session, ev: RequestPausedEvent): Promise<void> {
  const responseStage = isResponseStage(ev);

  if (ev.responseErrorReason) {
    // Network-level failure at the response stage: nothing to edit, propagate the error.
    await send(s.tabId, 'Fetch.failRequest', { requestId: ev.requestId, errorReason: ev.responseErrorReason });
    return;
  }

  const st = s.settings;
  const hold = st.intercept && (responseStage ? st.interceptResponses : st.interceptRequests) && s.inScope(ev.request.url);
  if (!hold) return passThrough(s.tabId, ev.requestId, responseStage);

  const item: QueueItem = {
    id: ev.requestId,
    stage: responseStage ? 'Response' : 'Request',
    resourceType: ev.resourceType,
    pausedAt: Date.now(),
    request: requestDraft(ev),
  };

  if (responseStage) {
    const statusCode = ev.responseStatusCode ?? 0;
    const headers = ev.responseHeaders ?? [];
    const resp: ResponseDraft = {
      status: statusCode, statusText: ev.responseStatusText ?? '', headers,
      body: '', bodyEncoding: 'text', bodyless: isBodyless(ev.request.method, statusCode, headers),
    };
    if (!resp.bodyless) {
      try {
        // getResponseBody returns the *decoded* body (gzip/br already removed).
        const r = await send(s.tabId, 'Fetch.getResponseBody', { requestId: ev.requestId });
        const approxBytes = r.base64Encoded ? (r.body.length * 3) / 4 : r.body.length;
        if (approxBytes > MAX_BODY_BYTES) throw new Error(tooBig);
        const ct = getHeader(headers, 'content-type') ?? '';
        Object.assign(resp, r.base64Encoded ? bodyFromBytes(base64ToBytes(r.body), ct) : { body: r.body, bodyEncoding: 'text' });
      } catch (e) {
        resp.bodyUnavailable = errMsg(e);
      }
    }
    item.response = resp;
  }

  // Settings may have changed while we awaited the body.
  if (!s.settings.intercept || !s.attached) return passThrough(s.tabId, ev.requestId, responseStage);
  s.queue.set(item.id, item);
  await changed(s);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  if (method.startsWith('Network.')) {
    void ready.then(() => { const s = sessions.get(tabId); if (s?.attached) onNetworkEvent(s, method, params); });
    return;
  }
  if (method !== 'Fetch.requestPaused') return;
  void ready.then(async () => {
    const ev = params as RequestPausedEvent;
    const s = sessions.get(tabId);
    try {
      // A pause from a tab with no live session is let through so the page never hangs.
      if (!s?.attached) return await passThrough(tabId, ev.requestId, isResponseStage(ev));
      markHeld(s, ev.networkId);
      await onPaused(s, ev);
    } catch (e) {
      // Never leave the page hanging because of our own error: let it through unchanged.
      console.warn('MITM: failed to handle a paused request:', errMsg(e));
      await passThrough(tabId, ev.requestId, isResponseStage(ev)).catch(() => undefined);
      if (s?.queue.delete(ev.requestId)) await changed(s);
    }
  });
});

// ---------- Network tab: passive log of every request, per tab ----------

function netSummary(r: NetRecord): NetSummary {
  return {
    id: r.id, method: r.method, url: r.url, type: r.type, startedAt: r.startedAt, state: r.state,
    status: r.status, mimeType: r.mimeType, error: r.error, size: r.size, held: r.held,
  };
}

function netEntry(r: NetRecord): NetEntry {
  const entry: Partial<NetRecord> = { ...r };
  delete entry.netId;
  return entry as NetEntry;
}

/** Batch updates: at most one 'net' message per 200 ms, carrying only changed rows. */
function netTouch(s: Session, id: string): void {
  s.netDirty.add(id);
  s.netTimer ??= setTimeout(() => {
    s.netTimer = undefined;
    const entries = [...s.netDirty].map((i) => s.net.get(i)).filter((r): r is NetRecord => !!r).map(netSummary);
    s.netDirty.clear();
    if (entries.length) for (const p of portsOf(s.tabId)) post(p, { type: 'net', reset: false, entries });
  }, 200);
}

function netReset(s: Session): void {
  s.net.clear();
  s.netByRequest.clear();
  s.netDirty.clear();
  for (const p of portsOf(s.tabId)) post(p, { type: 'net', reset: true, entries: [] });
}

function markHeld(s: Session, networkId?: string): void {
  const id = networkId && s.netByRequest.get(networkId);
  const r = id ? s.net.get(id) : undefined;
  if (r && !r.held) { r.held = true; netTouch(s, r.id); }
}

function onNetworkEvent(s: Session, method: string, params: unknown): void {
  if (method === 'Network.requestWillBeSent') {
    const ev = params as RequestWillBeSentEvent;
    if (!/^https?:/i.test(ev.request.url)) return; // skip data:, blob:, chrome-extension: ...
    // A redirect reuses the requestId: close out the previous hop with its 3xx response.
    const prevId = s.netByRequest.get(ev.requestId);
    const prev = prevId ? s.net.get(prevId) : undefined;
    if (prev && ev.redirectResponse) {
      Object.assign(prev, {
        state: 'done', status: ev.redirectResponse.status, statusText: ev.redirectResponse.statusText,
        mimeType: ev.redirectResponse.mimeType, responseHeaders: headersFromObject(ev.redirectResponse.headers),
      });
      netTouch(s, prev.id);
    }
    const id = `n${++netSeq}`;
    s.net.set(id, {
      id, netId: ev.requestId, method: ev.request.method, url: ev.request.url, type: ev.type ?? 'Other',
      startedAt: Date.now(), state: 'pending', requestHeaders: headersFromObject(ev.request.headers),
      responseHeaders: [], postData: ev.request.postData,
    });
    s.netByRequest.set(ev.requestId, id);
    if (s.net.size > NET_MAX) {
      const oldest = s.net.keys().next().value as string;
      const old = s.net.get(oldest);
      s.net.delete(oldest);
      if (old && s.netByRequest.get(old.netId) === oldest) s.netByRequest.delete(old.netId);
    }
    netTouch(s, id);
    return;
  }
  const requestId = (params as { requestId: string }).requestId;
  const id = s.netByRequest.get(requestId);
  const r = id ? s.net.get(id) : undefined;
  if (!r) return;
  if (method === 'Network.responseReceived') {
    const ev = params as ResponseReceivedEvent;
    Object.assign(r, {
      status: ev.response.status, statusText: ev.response.statusText, mimeType: ev.response.mimeType,
      responseHeaders: headersFromObject(ev.response.headers), type: ev.type ?? r.type,
    });
  } else if (method === 'Network.loadingFinished') {
    r.state = 'done';
    r.size = (params as LoadingFinishedEvent).encodedDataLength;
  } else if (method === 'Network.loadingFailed') {
    const ev = params as LoadingFailedEvent;
    r.state = 'failed';
    r.error = ev.canceled ? 'Cancelled' : ev.blockedReason ? `Blocked (${ev.blockedReason})` : ev.errorText;
  } else {
    return;
  }
  netTouch(s, r.id);
}

async function netBody(s: Session, id: string): Promise<WorkerToUi> {
  const r = s.net.get(id);
  const fail = (error: string): WorkerToUi => ({ type: 'netBody', id, error });
  if (!r || !s.attached) return fail('This request is no longer in the log.');
  if (r.state === 'pending') return fail("The response hasn't finished loading yet.");
  if (r.state === 'failed') return fail(`No response: ${r.error ?? 'the request failed'}.`);
  if (r.status !== undefined && r.status >= 300 && r.status < 400) return fail('Redirects have no response body.');
  try {
    // Like Fetch.getResponseBody, this returns the decoded body (gzip/br removed).
    const b = await send(s.tabId, 'Network.getResponseBody', { requestId: r.netId });
    const approx = b.base64Encoded ? (b.body.length * 3) / 4 : b.body.length;
    if (approx > MAX_BODY_BYTES) return fail(tooBig);
    const out = b.base64Encoded ? bodyFromBytes(base64ToBytes(b.body), r.mimeType ?? '') : { body: b.body, bodyEncoding: 'text' as const };
    return { type: 'netBody', id, ...out };
  } catch (e) {
    return fail(`Chrome no longer has this body (${errMsg(e)}). Reload the page to capture it again.`);
  }
}

// ---------- forward / drop ----------

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

async function forwardRequest(tabId: number, item: QueueItem, d: RequestDraft): Promise<void> {
  const problem = requestProblem(d);
  if (problem) throw new Error(problem);
  const o = item.request;
  const bodyChanged = !o.bodyUnavailable && (d.body !== o.body || d.bodyEncoding !== o.bodyEncoding);
  // Only send what changed: an override of `headers` replaces the full header set.
  const params: CdpCommands['Fetch.continueRequest'][0] = { requestId: item.id };
  if (d.url !== o.url) params.url = d.url;
  if (d.method !== o.method) params.method = d.method;
  if (bodyChanged) params.postData = bodyToBase64(d.body, d.bodyEncoding);
  if (bodyChanged || !same(d.headers, o.headers)) {
    // Chrome derives Content-Length from the upload body; a stale one would break the request.
    params.headers = withoutHeaders(d.headers, 'content-length', 'host');
  }
  await send(tabId, 'Fetch.continueRequest', params);
}

async function forwardResponse(tabId: number, item: QueueItem, d: ResponseDraft): Promise<void> {
  const problem = responseProblem(d);
  if (problem) throw new Error(problem);
  const o = item.response!;
  const headStatusChanged = d.status !== o.status || d.statusText !== o.statusText || !same(d.headers, o.headers);
  const bodyChanged = d.body !== o.body || d.bodyEncoding !== o.bodyEncoding;

  if (o.bodyless || o.bodyUnavailable || !bodyChanged) {
    // Redirects / 204 / 304 / unreadable bodies must not be fulfilled with an empty body.
    if (!headStatusChanged) return passThrough(tabId, item.id, true);
    // continueResponse: if code or headers are overridden, all of them must be given.
    await send(tabId, 'Fetch.continueResponse', {
      requestId: item.id, responseCode: d.status, responseHeaders: d.headers,
      ...(d.statusText ? { responsePhrase: d.statusText } : {}),
    });
    return;
  }

  // We fulfil with the decoded body, so the original Content-Encoding would make the
  // page try to gunzip plain bytes. Drop it and recompute Content-Length.
  const headers = withoutHeaders(d.headers, 'content-encoding', 'content-length', 'transfer-encoding');
  headers.push({ name: 'Content-Length', value: String(bodyByteLength(d.body, d.bodyEncoding)) });
  await send(tabId, 'Fetch.fulfillRequest', {
    requestId: item.id, responseCode: d.status, responseHeaders: headers,
    body: bodyToBase64(d.body, d.bodyEncoding),
    ...(d.statusText ? { responsePhrase: d.statusText } : {}),
  });
}

/** CDP errors meaning the paused request no longer exists (page aborted it, tab navigated). */
const GONE = /Invalid InterceptionId|Invalid state for continueInterceptedRequest|No such request|not found/i;

/**
 * Remove the item from the queue while its command is in flight (so a double click can't
 * resolve the same requestId twice). If the command fails and the request is still paused,
 * put it back so the user can fix the edit or drop it, instead of stranding the page.
 */
async function resolve(s: Session, id: string, run: (item: QueueItem) => Promise<void>): Promise<void> {
  const item = s.queue.get(id);
  if (!item || !s.attached) throw new Error('That request is no longer paused.');
  s.queue.delete(id);
  try {
    await run(item);
  } catch (e) {
    if (!GONE.test(errMsg(e)) && s.attached) s.queue.set(id, item);
    throw new Error(GONE.test(errMsg(e)) ? 'The page already cancelled this request.' : `Not sent: ${errMsg(e)}`);
  } finally {
    await changed(s);
  }
}

function forward(s: Session, id: string, req?: RequestDraft, resp?: ResponseDraft): Promise<void> {
  return resolve(s, id, (item) => item.stage === 'Request'
    ? forwardRequest(s.tabId, item, req ?? item.request)
    : forwardResponse(s.tabId, item, resp ?? item.response!));
}

function drop(s: Session, id: string): Promise<void> {
  return resolve(s, id, async () => { await send(s.tabId, 'Fetch.failRequest', { requestId: id, errorReason: 'BlockedByClient' }); });
}

/** Continue every queued item matching `which` unchanged. Errors (e.g. page cancelled it) are ignored. */
async function releaseAll(s: Session, which: (i: QueueItem) => boolean): Promise<void> {
  const items = [...s.queue.values()].filter(which);
  for (const i of items) s.queue.delete(i.id);
  if (s.attached) {
    await Promise.all(items.map((i) => passThrough(s.tabId, i.id, i.stage === 'Response').catch(() => undefined)));
  }
}

async function dropAll(s: Session): Promise<void> {
  const items = [...s.queue.values()];
  s.queue.clear();
  if (s.attached) {
    await Promise.all(items.map((i) =>
      send(s.tabId, 'Fetch.failRequest', { requestId: i.id, errorReason: 'BlockedByClient' }).catch(() => undefined)));
  }
}

/** Settings belong to one tab: applied to its session only, saved under its tab id. */
async function setSettings(s: Session, patch: Partial<Settings>): Promise<void> {
  s.settings = { ...s.settings, ...patch };
  s.inScope = makeScope(s.settings.include, s.settings.exclude);
  await saveSettings(s);
  // Anything that would no longer be held is released so the page doesn't hang.
  const st = s.settings;
  await releaseAll(s, (i) => !st.intercept
    || (i.stage === 'Request' && !st.interceptRequests)
    || (i.stage === 'Response' && !st.interceptResponses)
    || !s.inScope(i.request.url));
  await applyFetchPatterns(s).catch((e) => {
    for (const p of portsOf(s.tabId)) post(p, { type: 'error', message: `Could not update interception: ${errMsg(e)}` });
  });
  await changed(s);
}

// ---------- UI ports: each UI works on exactly one tab ----------

function sendSnapshot(port: chrome.runtime.Port): void {
  const tabId = portTab.get(port) ?? null;
  const s = tabId === null ? undefined : sessionFor(tabId);
  post(port, stateMsg(port));
  post(port, { type: 'net', reset: true, entries: s ? [...s.net.values()].map(netSummary) : [] });
}

/** The session of this UI's own tab. */
function own(port: chrome.runtime.Port): Session {
  const tabId = portTab.get(port);
  if (tabId === undefined || tabId === null) throw new Error('Open MITM on a tab first.');
  return sessionFor(tabId);
}

async function handle(port: chrome.runtime.Port, msg: UiToWorker): Promise<void> {
  switch (msg.type) {
    case 'hello':
    case 'bind': {
      const prev = portTab.get(port);
      portTab.set(port, msg.tabId);
      sendSnapshot(port);
      if (prev !== undefined && prev !== null && prev !== msg.tabId) scheduleOrphanCheck(prev);
      if (msg.tabId !== null) clearTimeout(sessionFor(msg.tabId).orphanTimer);
      return;
    }
    case 'enablePanel': return enablePanelFor(msg.tabId);
    case 'attach': {
      // A UI may only attach to its own tab.
      if (portTab.get(port) !== msg.tabId) throw new Error('MITM can only attach to the tab this panel belongs to.');
      await attach(own(port), msg.auto === true);
      return sendSnapshot(port);
    }
  }
  const s = own(port);
  switch (msg.type) {
    case 'getNet': {
      const r = s.net.get(msg.id);
      return post(port, { type: 'netItem', id: msg.id, entry: r ? netEntry(r) : null });
    }
    case 'getNetBody': return post(port, await netBody(s, msg.id));
    case 'clearNetwork': return netReset(s);
    case 'detach': return detach(s);
    case 'setSettings': return setSettings(s, msg.settings);
    case 'getItem': return post(port, { type: 'item', id: msg.id, item: s.queue.get(msg.id) ?? null });
    case 'forward': return forward(s, msg.id, msg.request, msg.response);
    case 'drop': return drop(s, msg.id);
    case 'forwardAll': await releaseAll(s, () => true); return changed(s);
    case 'dropAll': await dropAll(s); return changed(s);
  }
}

/**
 * When no MITM panel for this tab is open, after a short grace period (a panel reload
 * reconnects within it): an automatic session ends (no lingering banner); a manual one
 * releases what it holds, since nobody can forward it, and keeps recording.
 */
function scheduleOrphanCheck(tabId: number): void {
  const s = sessions.get(tabId);
  if (!s) return;
  clearTimeout(s.orphanTimer);
  s.orphanTimer = setTimeout(() => {
    void ready.then(async () => {
      if (!s.attached || portsOf(tabId).length) return;
      if (s.auto) return detach(s, 'MITM was closed, so it stopped debugging the tab.');
      if (s.queue.size) { await releaseAll(s, () => true); await changed(s); }
    });
  }, ORPHAN_RELEASE_MS);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  ports.add(port);
  port.onDisconnect.addListener(() => {
    const tabId = portTab.get(port);
    ports.delete(port);
    portTab.delete(port);
    if (tabId !== undefined && tabId !== null) scheduleOrphanCheck(tabId);
  });
  port.onMessage.addListener((msg: UiToWorker) => {
    void ready
      .then(() => handle(port, msg))
      .catch((e) => post(port, { type: 'error', message: errMsg(e) }));
  });
});

// ---------- side panel: one per tab, only where you opened it ----------

/** Enable MITM's side panel for this tab only; the panel page is bound to it via ?tab=. */
function enablePanelFor(tabId: number): Promise<void> {
  return chrome.sidePanel.setOptions({ tabId, path: `sidepanel.html?tab=${tabId}`, enabled: true });
}

function setupPanels(): void {
  // No global panel (it would show on every tab). Earlier versions set openPanelOnActionClick,
  // which Chrome persists, so turn it off explicitly; clicks are handled below instead.
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
  void chrome.sidePanel.setOptions({ enabled: false }).catch(() => undefined);
  void chrome.action.setBadgeText({ text: '' }); // clear any old global badge
}
chrome.runtime.onInstalled.addListener(setupPanels);
chrome.runtime.onStartup.addListener(setupPanels);

chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // Both calls stay synchronous: sidePanel.open() must run inside the click's user gesture.
  void enablePanelFor(tab.id);
  void chrome.sidePanel.open({ tabId: tab.id }).catch((e) => console.warn('MITM: could not open the side panel:', errMsg(e)));
});
