// A plain <textarea> with a line-number gutter and a syntax-tint layer behind it.
// The textarea stays the source of truth (native undo, selection, IME); its text is
// transparent and the tinted <pre> underneath shows through. Page-controlled content is
// only ever inserted as text nodes.

export type Lang = 'json' | 'http' | 'text';

const TINT_LIMIT = 150_000; // characters; above this we skip tinting to stay responsive
const JSON_TOKEN = /("(?:\\.|[^"\\\n])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;

function span(cls: string, text: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function tintJson(text: string, into: Node): void {
  let last = 0;
  for (const m of text.matchAll(JSON_TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) into.appendChild(document.createTextNode(text.slice(last, i)));
    if (m[1] !== undefined) {
      into.appendChild(span(m[2] ? 't-key' : 't-str', m[1]));
      if (m[2]) into.appendChild(document.createTextNode(m[2]));
    } else if (m[3]) into.appendChild(span('t-lit', m[3]));
    else if (m[4]) into.appendChild(span('t-num', m[4]));
    else into.appendChild(span('t-punc', m[5] ?? m[0]));
    last = i + m[0].length;
  }
  if (last < text.length) into.appendChild(document.createTextNode(text.slice(last)));
}

const looksJson = (s: string): boolean => /^\s*[[{]/.test(s);

function tintHttp(text: string, into: Node): void {
  const sep = text.indexOf('\n\n');
  const head = sep === -1 ? text : text.slice(0, sep);
  head.split('\n').forEach((line, n) => {
    if (n > 0) into.appendChild(document.createTextNode('\n'));
    const c = line.indexOf(':');
    if (n === 0) into.appendChild(span('t-start', line));
    else if (c > 0) {
      into.appendChild(span('t-hname', line.slice(0, c)));
      into.appendChild(document.createTextNode(line.slice(c)));
    } else into.appendChild(document.createTextNode(line));
  });
  if (sep === -1) return;
  into.appendChild(document.createTextNode('\n\n'));
  const body = text.slice(sep + 2);
  if (looksJson(body)) tintJson(body, into);
  else into.appendChild(document.createTextNode(body));
}

export interface CodeEditor {
  el: HTMLElement;
  textarea: HTMLTextAreaElement;
  setValue(v: string): void;
}

export function codeEditor(value: string, opts: { label: string; lang: Lang; readOnly?: boolean; onInput: (v: string) => void }): CodeEditor {
  const el = document.createElement('div');
  el.className = 'code-wrap';
  const gutter = document.createElement('div');
  gutter.className = 'gutter';
  gutter.setAttribute('aria-hidden', 'true');
  const nums = document.createElement('pre');
  gutter.append(nums);
  const stack = document.createElement('div');
  stack.className = 'code-stack';
  const tint = document.createElement('pre');
  tint.className = 'tint';
  tint.setAttribute('aria-hidden', 'true');
  const ta = document.createElement('textarea');
  ta.className = 'code';
  ta.spellcheck = false;
  ta.wrap = 'off';
  ta.setAttribute('aria-label', opts.label);
  ta.readOnly = !!opts.readOnly;
  ta.setAttribute('autocapitalize', 'off');
  ta.setAttribute('autocomplete', 'off');
  stack.append(tint, ta);
  el.append(gutter, stack);

  let lines = 0;
  let frame = 0;
  const paint = (): void => {
    frame = 0;
    const v = ta.value;
    const n = v.split('\n').length;
    if (n !== lines) {
      lines = n;
      nums.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    }
    const lang = opts.lang === 'text' && looksJson(v) ? 'json' : opts.lang;
    const on = lang !== 'text' && v.length <= TINT_LIMIT;
    el.classList.toggle('tinted', on);
    tint.replaceChildren();
    if (on) {
      const frag = document.createDocumentFragment();
      if (lang === 'json') tintJson(v, frag); else tintHttp(v, frag);
      frag.appendChild(document.createTextNode('\n ')); // keeps the last line's height
      tint.append(frag);
    }
    syncScroll();
  };
  const syncScroll = (): void => {
    tint.scrollTop = ta.scrollTop;
    tint.scrollLeft = ta.scrollLeft;
    nums.style.transform = `translateY(${-ta.scrollTop}px)`;
  };
  ta.addEventListener('input', () => {
    opts.onInput(ta.value);
    if (!frame) frame = requestAnimationFrame(paint);
  });
  ta.addEventListener('scroll', syncScroll);
  // Tab inserts two spaces instead of leaving the editor (Esc then Tab still moves focus).
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !ta.readOnly && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && ta.dataset.esc !== '1') {
      e.preventDefault();
      ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    }
    ta.dataset.esc = e.key === 'Escape' ? '1' : '';
  });

  const setValue = (v: string): void => { ta.value = v; paint(); };
  setValue(value);
  return { el, textarea: ta, setValue };
}
