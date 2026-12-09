// Shared models and the port protocol between the UI (DevTools panel / side panel)
// and the service worker.
import type { HeaderEntry, RequestStage, ResourceType } from './cdp';

export const PORT_NAME = 'mitm-ui';

/**
 * Version of the in-app data notice the user must agree to before MITM handles any traffic
 * (Chrome Web Store disclosure policy). Stored as chrome.storage.local `consent: { version, at }`.
 * Bump it when what MITM does with data changes, so users see and agree to the new notice.
 */
export const CONSENT_VERSION = 1;

/** 'text' = UTF-8 string the user can edit; 'base64' = binary, edited as base64. */
export type BodyEncoding = 'text' | 'base64';

export interface RequestDraft {
  method: string;
  url: string;
  headers: HeaderEntry[];
  body: string;
  bodyEncoding: BodyEncoding;
  /** Set when the body is too large or missing; the original body is then sent unchanged. */
  bodyUnavailable?: string;
}

export interface ResponseDraft {
  status: number;
  statusText: string;
  headers: HeaderEntry[];
  body: string;
  bodyEncoding: BodyEncoding;
  /**
   * Redirects, 1xx/204/304 and HEAD responses have no body to fulfil with.
   * They are forwarded with Fetch.continueResponse (headers/status only).
   */
  bodyless: boolean;
  /** Set when the body could not be read (e.g. too large); the body is then sent unchanged. */
  bodyUnavailable?: string;
}

export interface QueueItem {
  /** CDP Fetch requestId (unique per paused stage). */
  id: string;
  stage: RequestStage;
  resourceType: ResourceType;
  pausedAt: number;
  request: RequestDraft;
  response?: ResponseDraft;
}

export interface QueueSummary {
  id: string;
  stage: RequestStage;
  resourceType: ResourceType;
  pausedAt: number;
  method: string;
  url: string;
  status?: number;
}

/** One row of the Network tab (every request the tab makes, held or not). */
export interface NetSummary {
  id: string;
  method: string;
  url: string;
  type: ResourceType;
  startedAt: number;
  state: 'pending' | 'done' | 'failed';
  status?: number;
  mimeType?: string;
  error?: string;
  /** Bytes on the wire, when known. */
  size?: number;
  /** MITM paused this request at least once. */
  held?: boolean;
}

export interface NetEntry extends NetSummary {
  statusText?: string;
  requestHeaders: HeaderEntry[];
  responseHeaders: HeaderEntry[];
  postData?: string;
}

/** Most recent requests kept in the Network tab. */
export const NET_MAX = 500;

export interface Settings {
  /** Master switch. OFF = Fetch domain disabled, everything flows. */
  intercept: boolean;
  interceptRequests: boolean;
  interceptResponses: boolean;
  /** Substrings, or /regex/flags. Empty include list = everything. */
  include: string[];
  exclude: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  intercept: false,
  interceptRequests: true,
  interceptResponses: false,
  include: [],
  exclude: [String.raw`/\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|css|map|mp4|webm|mp3)(\?|#|$)/i`],
};

/** The state of one tab's MITM session, as seen by a UI on that tab. */
export interface Status {
  /** The tab this UI works on. */
  tabId: number | null;
  /** MITM's debugger is attached to this tab. */
  attached: boolean;
  tabTitle?: string;
  tabUrl?: string;
  /** Last reason this tab was detached (banner Cancel, MITM closed, ...). */
  detachReason?: string;
  /** Attached automatically when a MITM panel opened; detached again when its panels close. */
  auto?: boolean;
}

export type UiToWorker =
  /** tabId = the tab this UI works on (DevTools: inspected tab; side panel: the active tab). */
  | { type: 'hello'; tabId: number | null }
  /** The UI now works on a different tab (side panel follows the active tab). */
  | { type: 'bind'; tabId: number | null }
  /** auto = opened-panel attach: silently skips pages it can't debug. */
  | { type: 'attach'; tabId: number; auto?: boolean }
  | { type: 'detach' }
  | { type: 'setSettings'; settings: Partial<Settings> }
  | { type: 'getItem'; id: string }
  | { type: 'forward'; id: string; request?: RequestDraft; response?: ResponseDraft }
  | { type: 'drop'; id: string }
  | { type: 'forwardAll' }
  | { type: 'dropAll' }
  | { type: 'getNet'; id: string }
  | { type: 'getNetBody'; id: string }
  | { type: 'clearNetwork' }
  /** Enable MITM's side panel for one tab (what a toolbar-icon click does, minus opening it). */
  | { type: 'enablePanel'; tabId: number };

export type WorkerToUi =
  | { type: 'state'; status: Status; settings: Settings; queue: QueueSummary[] }
  | { type: 'item'; item: QueueItem | null; id: string }
  | { type: 'error'; message: string }
  /** reset = replace the whole list; otherwise upsert these entries. */
  | { type: 'net'; reset: boolean; entries: NetSummary[] }
  | { type: 'netItem'; id: string; entry: NetEntry | null }
  | { type: 'netBody'; id: string; body?: string; bodyEncoding?: BodyEncoding; error?: string };
