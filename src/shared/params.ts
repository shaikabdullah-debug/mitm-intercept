// Query-string / form-body parameter helpers for the Params tab. Pure functions.

export interface ParamRow {
  enabled: boolean;
  name: string;
  value: string;
}

/** Decode a query string or x-www-form-urlencoded body ("+" = space, %XX decoded). */
export function parseParams(qs: string): ParamRow[] {
  return [...new URLSearchParams(qs.replace(/^\?/, ''))].map(([name, value]) => ({ enabled: true, name, value }));
}

/** Encode the enabled rows back into a query/form string. Rows without a name are skipped. */
export function encodeParams(rows: ParamRow[]): string {
  return new URLSearchParams(rows.filter((r) => r.enabled && r.name !== '').map((r) => [r.name, r.value])).toString();
}

export function queryOf(url: string): string {
  try { return new URL(url).search; } catch { return ''; }
}

/** Replace the URL's query string with the enabled rows. Throws on an invalid URL. */
export function withQuery(url: string, rows: ParamRow[]): string {
  const u = new URL(url);
  const qs = encodeParams(rows);
  u.search = qs ? `?${qs}` : '';
  return u.href;
}

const sameEnabled = (a: ParamRow[], b: ParamRow[]): boolean => {
  const x = a.filter((r) => r.enabled && r.name !== '');
  return x.length === b.length && x.every((r, i) => r.name === b[i]!.name && r.value === b[i]!.value);
};

/**
 * Re-derive table rows from the current URL query / body text. If the text still matches the
 * enabled rows, the existing rows (including disabled ones and blank new rows) are kept as-is.
 */
export function syncRows(source: string, existing: ParamRow[] | undefined): ParamRow[] {
  const parsed = parseParams(source);
  if (existing && sameEnabled(existing, parsed)) return existing;
  return [...parsed, ...(existing ?? []).filter((r) => !r.enabled)];
}

/** Flatten JSON into dotted paths for a read-only preview: a.b[0].c = value. */
export function flattenJson(value: unknown, prefix = '', out: [string, string][] = [], limit = 500): [string, string][] {
  if (out.length >= limit) return out;
  if (Array.isArray(value)) {
    if (!value.length) out.push([prefix || '(root)', '[]']);
    value.forEach((v, i) => flattenJson(v, `${prefix}[${i}]`, out, limit));
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) out.push([prefix || '(root)', '{}']);
    for (const [k, v] of entries) flattenJson(v, prefix ? `${prefix}.${k}` : k, out, limit);
  } else {
    out.push([prefix || '(root)', JSON.stringify(value)]);
  }
  return out;
}
