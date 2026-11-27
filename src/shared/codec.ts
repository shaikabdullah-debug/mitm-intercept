// Encoding helpers, raw-HTTP rendering/parsing and scope matching. Pure functions,
// shared by the service worker and the UI.
import type { HeaderEntry } from './cdp';
import type { BodyEncoding, RequestDraft, ResponseDraft } from './messages';

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const utf8ToBase64 = (s: string): string => bytesToBase64(new TextEncoder().encode(s));

/** Returns the text if the bytes are valid UTF-8, otherwise null. */
export function tryDecodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Decide how a body is presented: editable text when it is valid UTF-8, else base64. */
export function bodyFromBytes(bytes: Uint8Array, contentType = ''): { body: string; bodyEncoding: BodyEncoding } {
  const looksBinary = /^(image|audio|video|font)\/|application\/(octet-stream|pdf|zip|wasm|x-protobuf|protobuf)/i.test(contentType);
  const text = looksBinary ? null : tryDecodeUtf8(bytes);
  return text === null ? { body: bytesToBase64(bytes), bodyEncoding: 'base64' } : { body: text, bodyEncoding: 'text' };
}

export const bodyToBase64 = (body: string, enc: BodyEncoding): string =>
  enc === 'base64' ? body.replace(/\s+/g, '') : utf8ToBase64(body);

export const bodyByteLength = (body: string, enc: BodyEncoding): number =>
  enc === 'base64' ? base64ToBytes(body).length : new TextEncoder().encode(body).length;

export function getHeader(headers: HeaderEntry[], name: string): string | undefined {
  const n = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === n)?.value;
}

export function withoutHeaders(headers: HeaderEntry[], ...names: string[]): HeaderEntry[] {
  const drop = new Set(names.map((n) => n.toLowerCase()));
  return headers.filter((h) => !drop.has(h.name.toLowerCase()));
}

/** CDP request headers come as an object; duplicate values are joined by "\n". */
export function headersFromObject(obj: Record<string, string>): HeaderEntry[] {
  const out: HeaderEntry[] = [];
  for (const [name, value] of Object.entries(obj)) {
    for (const v of String(value).split('\n')) out.push({ name, value: v });
  }
  return out;
}

// ---------- validation (before anything reaches CDP) ----------

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function headerProblem(headers: HeaderEntry[]): string | null {
  for (const h of headers) {
    if (!TOKEN.test(h.name)) return `Invalid header name "${h.name}"`;
    if (/[\r\n\0]/.test(h.value)) return `Header "${h.name}" contains a line break`;
  }
  return null;
}

/** Returns a user-facing reason the draft can't be sent, or null if it is fine. */
export function requestProblem(d: RequestDraft): string | null {
  if (!TOKEN.test(d.method)) return `Invalid method "${d.method}"`;
  try {
    if (!/^https?:$/.test(new URL(d.url).protocol)) return 'URL must be http(s)';
  } catch {
    return `Invalid URL "${d.url}"`;
  }
  return headerProblem(d.headers);
}

export function responseProblem(d: ResponseDraft): string | null {
  if (!Number.isInteger(d.status) || d.status < 100 || d.status > 599) return `Invalid status code "${d.status}"`;
  if (/[\r\n]/.test(d.statusText)) return 'Reason phrase contains a line break';
  return headerProblem(d.headers);
}

// ---------- scope ----------

/** "/pattern/flags" is a regex, anything else is a case-insensitive substring. */
export function compileRule(rule: string): ((url: string) => boolean) | null {
  const r = rule.trim();
  if (!r) return null;
  const m = /^\/(.+)\/([a-z]*)$/.exec(r);
  if (m) {
    try {
      const re = new RegExp(m[1]!, m[2]);
      return (url) => re.test(url);
    } catch {
      return null; // invalid regex: ignored (UI flags it)
    }
  }
  const needle = r.toLowerCase();
  return (url) => url.toLowerCase().includes(needle);
}

export function isValidRule(rule: string): boolean {
  return rule.trim() === '' || compileRule(rule) !== null;
}

export function makeScope(include: string[], exclude: string[]): (url: string) => boolean {
  const inc = include.map(compileRule).filter((f): f is (u: string) => boolean => !!f);
  const exc = exclude.map(compileRule).filter((f): f is (u: string) => boolean => !!f);
  return (url) => (inc.length === 0 || inc.some((f) => f(url))) && !exc.some((f) => f(url));
}

// ---------- raw HTTP ----------

const BINARY_MARK = '[base64] ';

function renderBody(body: string, enc: BodyEncoding): string {
  if (!body) return '';
  return enc === 'base64' ? BINARY_MARK + body : body;
}

function parseHead(lines: string[]): HeaderEntry[] {
  const headers: HeaderEntry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const i = line.indexOf(':');
    // ":authority"-style pseudo headers are not valid here; skip lines without a name.
    if (i <= 0) throw new Error(`Malformed header line: "${line}"`);
    if (!TOKEN.test(line.slice(0, i).trim())) throw new Error(`Invalid header name in "${line}"`);
    headers.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return headers;
}

/**
 * The "[base64] " marker is only honoured when the original body was binary; otherwise a
 * text body that happens to start with it (page-controlled) would be re-read as base64.
 */
function splitMessage(raw: string, baseEnc: BodyEncoding): { head: string[]; body: string; enc: BodyEncoding } {
  const text = raw.replace(/\r\n/g, '\n');
  const sep = text.indexOf('\n\n');
  const headPart = sep === -1 ? text : text.slice(0, sep);
  let body = sep === -1 ? '' : text.slice(sep + 2);
  let enc: BodyEncoding = 'text';
  if (baseEnc === 'base64' && body.startsWith(BINARY_MARK)) {
    enc = 'base64';
    body = body.slice(BINARY_MARK.length).trim();
  }
  return { head: headPart.split('\n'), body, enc };
}

export function renderRawRequest(d: RequestDraft): string {
  const u = new URL(d.url);
  const lines = [`${d.method} ${u.pathname}${u.search} HTTP/1.1`, `Host: ${u.host}`];
  for (const h of d.headers) if (h.name.toLowerCase() !== 'host') lines.push(`${h.name}: ${h.value}`);
  return lines.join('\n') + '\n\n' + (d.bodyUnavailable ? '' : renderBody(d.body, d.bodyEncoding));
}

/** Parses the Raw editor back into a draft. `base` supplies the scheme (and host if no Host header). */
export function parseRawRequest(raw: string, base: RequestDraft): RequestDraft {
  const { head, body, enc } = splitMessage(raw, base.bodyEncoding);
  const first = head.shift() ?? '';
  const m = /^(\S+)\s+(\S+)(?:\s+HTTP\/[\d.]+)?\s*$/.exec(first.trim());
  if (!m) throw new Error('First line must be "METHOD /path HTTP/1.1"');
  const all = parseHead(head);
  const host = getHeader(all, 'host');
  const target = m[2]!;
  const baseUrl = new URL(base.url);
  let url: string;
  if (/^https?:\/\//i.test(target)) url = new URL(target).href;
  else url = new URL(target, `${baseUrl.protocol}//${host ?? baseUrl.host}`).href;
  const keepBody = !!base.bodyUnavailable;
  return {
    ...base, method: m[1]!.toUpperCase(), url, headers: withoutHeaders(all, 'host'),
    body: keepBody ? base.body : body, bodyEncoding: keepBody ? base.bodyEncoding : enc,
  };
}

export function renderRawResponse(d: ResponseDraft): string {
  const lines = [`HTTP/1.1 ${d.status} ${d.statusText}`.trimEnd()];
  for (const h of d.headers) lines.push(`${h.name}: ${h.value}`);
  return lines.join('\n') + '\n\n' + (d.bodyless || d.bodyUnavailable ? '' : renderBody(d.body, d.bodyEncoding));
}

export function parseRawResponse(raw: string, base: ResponseDraft): ResponseDraft {
  const { head, body, enc } = splitMessage(raw, base.bodyEncoding);
  const first = head.shift() ?? '';
  const m = /^HTTP\/[\d.]+\s+(\d{3})\s*(.*)$/.exec(first.trim());
  if (!m) throw new Error('First line must be "HTTP/1.1 <status> <reason>"');
  const keepBody = base.bodyless || !!base.bodyUnavailable;
  return {
    ...base,
    status: Number(m[1]),
    statusText: m[2] ?? '',
    headers: parseHead(head),
    body: keepBody ? base.body : body,
    bodyEncoding: keepBody ? base.bodyEncoding : enc,
  };
}
