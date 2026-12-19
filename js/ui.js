// Small DOM helpers.

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sv == null) continue;
          if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv;
        }
      }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (v === true) el.setAttribute(k, '');
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

// Replace an element's children (skips null/false, flattens arrays).
export function set(el, ...children) { clear(el); append(el, children); return el; }

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

let toastTimer = null;
export function toast(msg, bad = false) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: `toast${bad ? ' bad' : ''}`, role: 'status' }, msg);
  document.body.appendChild(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), bad ? 7000 : 3500);
}

export function errText(e) {
  if (!e) return 'Something went wrong.';
  const m = e.message || e.error_description || e.error || String(e);
  return String(m).replace(/^.*?ERROR:\s*/, '');
}

// Simple modal; resolves with the value passed to close(), or null when dismissed.
export function modal(title, build) {
  return new Promise((resolve) => {
    const dlg = h('dialog');
    let done = false;
    const close = (v) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    dlg.appendChild(h('h2', { style: { marginTop: 0 } }, title));
    dlg.appendChild(build(close));
    dlg.addEventListener('cancel', () => close(null));
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

export function confirmBox(title, text, ok = 'OK', danger = false) {
  return modal(title, (close) => h('div', null,
    typeof text === 'string' ? h('p', null, text) : text,
    h('div', { class: 'btns' },
      h('button', { class: danger ? 'danger' : 'primary', onclick: () => close(true) }, ok),
      h('button', { onclick: () => close(false) }, 'Cancel'))));
}

export function download(filename, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
}

export function busy(btn, fn) {
  return async (...args) => {
    if (btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true;
    try { return await fn(...args); } finally { btn.disabled = false; btn.textContent = old; }
  };
}

export function field(label, input, hint) {
  return h('label', null, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

export function fmtStamp(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ------------------------------------------------------------------ day / night colours

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
export const themeChoice = () => { const t = localStorage.getItem('theme'); return t === 'light' || t === 'dark' ? t : 'system'; };
export const themeNow = () => document.documentElement.dataset.theme || 'light';
export function setTheme(choice) {
  if (choice === 'system') localStorage.removeItem('theme'); else localStorage.setItem('theme', choice);
  applyTheme();
}
export function applyTheme() {
  const c = themeChoice();
  document.documentElement.dataset.theme = c === 'system' ? (darkQuery.matches ? 'dark' : 'light') : c;
  const b = document.getElementById('theme');
  if (b) { b.textContent = themeNow() === 'dark' ? 'Day' : 'Night'; b.title = themeNow() === 'dark' ? 'Use day colours' : 'Use night colours'; }
  document.dispatchEvent(new Event('themechange'));
}
darkQuery.addEventListener('change', () => { if (themeChoice() === 'system') applyTheme(); });
