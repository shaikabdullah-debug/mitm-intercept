// Collapsible JSON tree. Every object/array node has an expander (<details>), children
// render lazily on first expand, and (optionally) primitive values are editable in place.
// All keys and values are inserted as text, never HTML.

type Key = string | number;
const CHILD_LIMIT = 1000; // children rendered per node before a "… N more" note
const EXPAND_ALL_LIMIT = 5000; // nodes opened by "Expand all"

export interface JsonTree {
  el: HTMLElement;
  expandAll(): void;
  collapseAll(): void;
}

export interface JsonTreeOptions {
  /** Called after an inline edit, with the mutated root value. */
  onEdit?: (root: unknown) => void;
  /** Paths ("$", "$.a", "$.a[0]") that start expanded; updated as the user toggles. */
  expanded?: Set<string>;
  /** Nodes shallower than this start expanded when `expanded` has no entry yet. */
  openDepth?: number;
}

const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] => v !== null && typeof v === 'object';

function pathOf(parent: string, key: Key): string {
  if (typeof key === 'number') return `${parent}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

function text(tag: string, cls: string, t: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = t;
  return e;
}

function valueClass(v: unknown): string {
  if (v === null) return 'jt-null';
  return `jt-${typeof v}`; // jt-string | jt-number | jt-boolean
}

function preview(v: Record<string, unknown> | unknown[]): string {
  if (Array.isArray(v)) return `Array(${v.length})`;
  const n = Object.keys(v).length;
  return `{${n} ${n === 1 ? 'key' : 'keys'}}`;
}

export function jsonTree(root: unknown, opts: JsonTreeOptions = {}): JsonTree {
  const expanded = opts.expanded ?? new Set<string>();
  const openDepth = opts.openDepth ?? 2;
  const tree = document.createElement('div');
  tree.className = 'jt';
  tree.setAttribute('role', 'tree');
  tree.setAttribute('aria-label', 'JSON tree');

  const keyLabel = (key: Key | null): HTMLElement[] => {
    if (key === null) return [];
    return [text('span', typeof key === 'number' ? 'jt-index' : 'jt-key', String(key)), text('span', 'jt-colon', ': ')];
  };

  function primitive(parent: unknown, key: Key | null, v: unknown, path: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'jt-row jt-leaf';
    row.setAttribute('role', 'treeitem');
    row.title = path;
    row.append(...keyLabel(key));
    const shown = JSON.stringify(v);
    if (!opts.onEdit || key === null) {
      row.append(text('span', `jt-val ${valueClass(v)}`, shown));
      return row;
    }
    const btn = text('button', `jt-val ${valueClass(v)}`, shown) as HTMLButtonElement;
    btn.type = 'button';
    btn.title = `Edit ${path}`;
    btn.addEventListener('click', () => {
      const input = document.createElement('input');
      input.className = 'jt-input';
      input.value = JSON.stringify((parent as Record<Key, unknown>)[key]);
      input.spellcheck = false;
      input.setAttribute('aria-label', `Value of ${path}`);
      input.title = 'Enter a JSON value. Text that is not valid JSON is saved as a string.';
      let done = false;
      const finish = (commit: boolean): void => {
        if (done) return;
        done = true;
        if (commit) {
          let next: unknown;
          try { next = JSON.parse(input.value); } catch { next = input.value; }
          (parent as Record<Key, unknown>)[key] = next;
          if (isContainer(next)) {
            // A primitive became an object/array: re-render this node as a branch.
            row.replaceWith(node(parent, key, next, path, 99));
            opts.onEdit!(root);
            return;
          }
          btn.textContent = JSON.stringify(next);
          btn.className = `jt-val ${valueClass(next)}`;
          opts.onEdit!(root);
        }
        input.replaceWith(btn);
        btn.focus();
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keep F/D shortcuts out of the field
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      btn.replaceWith(input);
      input.focus();
      input.select();
    });
    row.append(btn);
    return row;
  }

  function node(parent: unknown, key: Key | null, v: unknown, path: string, depth: number): HTMLElement {
    if (!isContainer(v)) return primitive(parent, key, v, path);
    const det = document.createElement('details');
    det.className = 'jt-node';
    det.setAttribute('role', 'treeitem');
    det.dataset.path = path;
    const sum = document.createElement('summary');
    sum.title = path;
    sum.append(...keyLabel(key), text('span', 'jt-preview', preview(v)));
    const kids = document.createElement('div');
    kids.className = 'jt-children';
    kids.setAttribute('role', 'group');
    det.append(sum, kids);
    let rendered = false;
    const render = (): void => {
      if (rendered) return;
      rendered = true;
      const entries: [Key, unknown][] = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
      for (const [k, child] of entries.slice(0, CHILD_LIMIT)) kids.append(node(v, k, child, pathOf(path, k), depth + 1));
      if (entries.length > CHILD_LIMIT) kids.append(text('div', 'jt-more', `… ${entries.length - CHILD_LIMIT} more not shown`));
      if (!entries.length) kids.append(text('div', 'jt-more', Array.isArray(v) ? 'Empty array' : 'Empty object'));
    };
    const open = expanded.has(path) || (!expanded.has(`!${path}`) && depth < openDepth);
    if (open) { render(); det.open = true; }
    det.addEventListener('toggle', () => {
      if (det.open) { render(); expanded.add(path); expanded.delete(`!${path}`); }
      else { expanded.delete(path); expanded.add(`!${path}`); }
    });
    (det as HTMLDetailsElement & { _render?: () => void })._render = render;
    return det;
  }

  tree.append(node(null, null, root, '$', 0));

  return {
    el: tree,
    expandAll() {
      let budget = EXPAND_ALL_LIMIT;
      const walk = (d: HTMLDetailsElement): void => {
        if (budget-- <= 0) return;
        (d as HTMLDetailsElement & { _render?: () => void })._render?.();
        d.open = true;
        for (const c of d.querySelectorAll<HTMLDetailsElement>(':scope > .jt-children > details')) walk(c);
      };
      const top = tree.querySelector<HTMLDetailsElement>(':scope > details');
      if (top) walk(top);
    },
    collapseAll() {
      for (const d of tree.querySelectorAll<HTMLDetailsElement>('details')) d.open = false;
      const top = tree.querySelector<HTMLDetailsElement>(':scope > details');
      if (top) top.open = true; // keep the root visible
    },
  };
}

/** Parse a body as JSON for the tree; undefined if it isn't JSON. */
export function parseJsonBody(body: string): unknown {
  if (!/^\s*[[{]/.test(body)) return undefined;
  try { return JSON.parse(body); } catch { return undefined; }
}
