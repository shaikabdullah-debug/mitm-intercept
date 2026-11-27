// Strict types for the subset of the Chrome DevTools Protocol "Fetch" domain we use.
// Reference: https://chromedevtools.github.io/devtools-protocol/tot/Fetch/

export type RequestStage = 'Request' | 'Response';

export interface RequestPattern {
  urlPattern?: string;
  resourceType?: ResourceType;
  requestStage?: RequestStage;
}

export type ResourceType =
  | 'Document' | 'Stylesheet' | 'Image' | 'Media' | 'Font' | 'Script' | 'TextTrack'
  | 'XHR' | 'Fetch' | 'Prefetch' | 'EventSource' | 'WebSocket' | 'Manifest'
  | 'SignedExchange' | 'Ping' | 'CSPViolationReport' | 'Preflight' | 'Other';

/** Network.ErrorReason values accepted by Fetch.failRequest. */
export type ErrorReason =
  | 'Failed' | 'Aborted' | 'TimedOut' | 'AccessDenied' | 'ConnectionClosed'
  | 'ConnectionReset' | 'ConnectionRefused' | 'ConnectionAborted' | 'ConnectionFailed'
  | 'NameNotResolved' | 'InternetDisconnected' | 'AddressUnreachable'
  | 'BlockedByClient' | 'BlockedByResponse';

export interface HeaderEntry {
  name: string;
  value: string;
}

export interface PostDataEntry {
  /** base64-encoded bytes */
  bytes?: string;
}

/** Network.Request (subset). Headers is a plain object; duplicate names are joined with "\n". */
export interface NetworkRequest {
  url: string;
  urlFragment?: string;
  method: string;
  headers: Record<string, string>;
  /** UTF-8 decoded body. Can be lossy for binary bodies and absent for large ones. */
  postData?: string;
  hasPostData?: boolean;
  /** Raw body chunks (base64). Preferred over postData when present. */
  postDataEntries?: PostDataEntry[];
}

/**
 * Fetch.requestPaused. The stage is implicit: the event is a *response* stage
 * pause iff responseStatusCode or responseErrorReason is present.
 */
export interface RequestPausedEvent {
  requestId: string;
  request: NetworkRequest;
  frameId: string;
  resourceType: ResourceType;
  responseErrorReason?: ErrorReason;
  responseStatusCode?: number;
  responseStatusText?: string;
  responseHeaders?: HeaderEntry[];
  networkId?: string;
  redirectedRequestId?: string;
}

export interface FetchEnableParams {
  patterns?: RequestPattern[];
  handleAuthRequests?: boolean;
}

export interface ContinueRequestParams {
  requestId: string;
  url?: string;
  method?: string;
  /** base64 */
  postData?: string;
  headers?: HeaderEntry[];
  interceptResponse?: boolean;
}

export interface FulfillRequestParams {
  requestId: string;
  responseCode: number;
  responseHeaders?: HeaderEntry[];
  /** base64 */
  body?: string;
  responsePhrase?: string;
}

export interface ContinueResponseParams {
  requestId: string;
  responseCode?: number;
  responsePhrase?: string;
  responseHeaders?: HeaderEntry[];
}

export interface FailRequestParams {
  requestId: string;
  errorReason: ErrorReason;
}

export interface GetResponseBodyResult {
  body: string;
  base64Encoded: boolean;
}

// ---------- Network domain (passive logging for the Network tab) ----------

export interface NetworkResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  mimeType: string;
}

export interface RequestWillBeSentEvent {
  requestId: string;
  request: NetworkRequest;
  timestamp: number;
  type?: ResourceType;
  /** Present when this event is a redirect hop; describes the previous response. */
  redirectResponse?: NetworkResponse;
}

export interface ResponseReceivedEvent {
  requestId: string;
  type: ResourceType;
  response: NetworkResponse;
}

export interface LoadingFinishedEvent {
  requestId: string;
  encodedDataLength: number;
}

export interface LoadingFailedEvent {
  requestId: string;
  errorText: string;
  canceled?: boolean;
  blockedReason?: string;
}

/** Map of CDP method -> [params, result] so sendCommand is fully typed. */
export interface CdpCommands {
  'Fetch.enable': [FetchEnableParams, Record<string, never>];
  'Fetch.disable': [Record<string, never>, Record<string, never>];
  'Fetch.continueRequest': [ContinueRequestParams, Record<string, never>];
  'Fetch.fulfillRequest': [FulfillRequestParams, Record<string, never>];
  'Fetch.continueResponse': [ContinueResponseParams, Record<string, never>];
  'Fetch.failRequest': [FailRequestParams, Record<string, never>];
  'Fetch.getResponseBody': [{ requestId: string }, GetResponseBodyResult];
  'Network.enable': [{ maxPostDataSize?: number }, Record<string, never>];
  'Network.getResponseBody': [{ requestId: string }, GetResponseBodyResult];
}
