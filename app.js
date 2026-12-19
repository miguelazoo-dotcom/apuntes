'use strict';
/* Apuntes — notas en markdown, guardado local inmediato y sincronización con un repo privado de GitHub. */

const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* ====================== fechas y rutas ====================== */
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dateOf = (p) => { const m = p.match(/^notas\/\d{4}\/(\d{4}-\d{2}-\d{2})\//); return m ? m[1] : null; };
const timeOf = (p) => { const m = p.match(/\/(\d{2})(\d{2})[^/]*\.md$/); return m ? m[1] + ':' + m[2] : ''; };
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
function dayLabel(s) {
  const d = parseYmd(s);
  const base = cap(DIAS[d.getDay()]) + ' ' + d.getDate() + ' ' + MESES[d.getMonth()];
  return s === ymd(new Date()) ? base + ' · hoy' : base;
}
function fullDayLabel(s) {
  const d = parseYmd(s);
  return cap(DIAS[d.getDay()]) + ' ' + d.getDate() + ' de ' + MESES_L[d.getMonth()] + ' de ' + d.getFullYear();
}
function weekLabel(mondayStr) {
  const mon = parseYmd(mondayStr);
  const thisMon = mondayOf(new Date());
  if (ymd(mon) === ymd(thisMon)) return 'Esta semana';
  const prev = new Date(thisMon); prev.setDate(prev.getDate() - 7);
  if (ymd(mon) === ymd(prev)) return 'Semana pasada';
  const sun = new Date(mon); sun.setDate(sun.getDate() + 6);
  const a = mon.getDate() + (mon.getMonth() !== sun.getMonth() ? ' ' + MESES[mon.getMonth()] : '');
  return 'Semana del ' + a + ' al ' + sun.getDate() + ' ' + MESES[sun.getMonth()];
}

/* ====================== base de datos local (IndexedDB) ====================== */
const DB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('apuntes', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('notes', { keyPath: 'path' });
      r.result.createObjectStore('blobs', { keyPath: 'path' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (s, k) => run(s, 'readonly', (o) => o.get(k)),
    all: (s) => run(s, 'readonly', (o) => o.getAll()),
    put: (s, v) => run(s, 'readwrite', (o) => o.put(v)),
    del: (s, k) => run(s, 'readwrite', (o) => o.delete(k)),
  };
})();

/* ====================== estado ====================== */
const notes = new Map();        // path -> {path, md, sha, baseMd, dirty, deleted, draft, updated}
let current = null;             // path de la nota abierta
let view = 'note';              // 'note' | 'tasks'
let taskScope = 'week';
const activeTags = new Set();    // etiquetas usadas como filtro
let loadingEditor = false;
const objectUrls = new Map();   // ruta de imagen -> blob: url

const store = {
  get cfg() { try { return JSON.parse(localStorage.getItem('apuntes.cfg') || 'null'); } catch { return null; } },
  set cfg(v) { v ? localStorage.setItem('apuntes.cfg', JSON.stringify(v)) : localStorage.removeItem('apuntes.cfg'); },
  get weeks() { try { return JSON.parse(localStorage.getItem('apuntes.weeks') || '{}'); } catch { return {}; } },
  set weeks(v) { localStorage.setItem('apuntes.weeks', JSON.stringify(v)); },
};

/* ====================== markdown <-> editor ====================== */
marked.setOptions({ gfm: true, breaks: true });
const td = new TurndownService({
  headingStyle: 'atx', bulletListMarker: '-', emDelimiter: '*', strongDelimiter: '**',
  codeBlockStyle: 'fenced', br: '\\',
});
td.addRule('img', {
  filter: 'img',
  replacement: (c, n) => {
    const s = n.getAttribute('data-src') || n.getAttribute('src') || '';
    return s.startsWith('blob:') || !s ? '' : '![](' + s + ')';
  },
});
td.addRule('listItem', {
  filter: 'li',
  replacement: (content, node, options) => {
    content = content.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, '\n  ');
    let prefix = options.bulletListMarker + ' ';
    const parent = node.parentNode;
    if (parent.nodeName === 'OL') {
      const start = parent.getAttribute('start');
      const idx = Array.prototype.indexOf.call(parent.children, node);
      prefix = (start ? Number(start) + idx : idx + 1) + '. ';
    }
    return prefix + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
  },
});
td.addRule('checkbox', {
  filter: (n) => n.nodeName === 'INPUT' && n.getAttribute('type') === 'checkbox',
  replacement: (c, n) => (n.hasAttribute('checked') ? '[x] ' : '[ ] '),
});
td.addRule('emptyBlock', {
  filter: (n) => (n.nodeName === 'P' || n.nodeName === 'DIV') && n.childNodes.length === 1 && n.firstChild.nodeName === 'BR',
  replacement: () => '\n\n',
});

function htmlToMd(html) {
  let md = td.turndown(html).replace(/\u00a0/g, ' ');
  md = md.replace(/^(\s*(?:[-*]|\d+\.) )\[( |x)\]\s+/gm, '$1[$2] ').replace(/\\\n(\n|$)/g, '\n$1').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return md ? md + '\n' : '';
}

function sanitize(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form').forEach((n) => n.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase();
      if (a.name.startsWith('on') || ((a.name === 'href' || a.name === 'src') && v.startsWith('javascript:'))) el.removeAttribute(a.name);
    }
  });
  return doc.body.innerHTML;
}

const ed = $('#editor');

function refreshEmptyFlag() {
  const empty = !ed.textContent.trim() && !ed.querySelector('img,li,hr,table');
  ed.classList.toggle('is-empty', empty);
}

function mdToEditor(md, notePath) {
  md = bodyOf(md);
  loadingEditor = true;
  touched = false;
  const html = md.trim() ? sanitize(marked.parse(md)) : '<p><br></p>';
  ed.innerHTML = html;
  ed.querySelectorAll('input[type=checkbox]').forEach((i) => i.removeAttribute('disabled'));
  ed.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (/^(https?:|data:|blob:)/i.test(src)) return;
    img.setAttribute('data-src', src);
    img.removeAttribute('src');
    img.classList.add('loading');
    resolveImage(notePath, src).then((url) => {
      if (url) { img.src = url; img.classList.remove('loading'); }
    });
  });
  refreshEmptyFlag();
  loadingEditor = false;
  highlightTags();
}

/* ====================== imágenes ====================== */
function resolveRel(notePath, rel) {
  return new URL(rel, 'http://x/' + dirOf(notePath) + '/').pathname.slice(1).replace(/%20/g, ' ');
}
async function resolveImage(notePath, rel) {
  let full;
  try { full = resolveRel(notePath, rel); } catch { return null; }
  if (objectUrls.has(full)) return objectUrls.get(full);
  let rec = await DB.get('blobs', full);
  if (!rec && store.cfg) {
    try {
      const c = store.cfg;
      const r = await gh('GET', `/repos/${c.owner}/${c.repo}/contents/${encPath(full)}?ref=${encodeURIComponent(c.branch || 'main')}`, null, 'application/vnd.github.raw');
      if (r.ok) { rec = { path: full, blob: await r.blob(), dirty: false }; await DB.put('blobs', rec); }
    } catch { /* sin conexión: la imagen queda pendiente */ }
  }
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  objectUrls.set(full, url);
  return url;
}

async function shrinkIfBig(file) {
  if (file.size < 1500 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

async function insertImage(file) {
  if (!current) return;
  const blob = await shrinkIfBig(file);
  const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/gif' ? 'gif' : blob.type === 'image/webp' ? 'webp' : 'png';
  const now = new Date();
  const name = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '-' + Math.random().toString(36).slice(2, 6) + '.' + ext;
  const rel = 'img/' + name;
  const full = dirOf(current) + '/' + rel;
  await DB.put('blobs', { path: full, blob, dirty: true });
  const url = URL.createObjectURL(blob);
  objectUrls.set(full, url);
  ed.focus();
  document.execCommand('insertHTML', false, `<img src="${url}" data-src="${rel}"><p><br></p>`);
  onEdit();
}

/* ====================== utilidades de notas ====================== */
// una nota fijada lleva un comentario invisible al inicio del archivo; así la marca viaja con la nota
const PIN = '<!--fijada-->';
const isPinned = (md) => md.startsWith(PIN);
const bodyOf = (md) => (md.startsWith(PIN) ? md.slice(PIN.length).replace(/^\n/, '') : md);
const withPin = (body, pinned) => (pinned ? PIN + '\n' + body : body);

function titleOf(md) {
  for (const line of bodyOf(md).split('\n')) {
    const t = line.replace(/^[#>\-*\d.\s]+/, '').replace(/[*_`\\]/g, '').trim();
    if (!t) continue;
    if (/^!\[\]\(/.test(line.trim())) return 'Imagen';
    return t.length > 70 ? t.slice(0, 70) + '…' : t;
  }
  return '';
}
function newPath() {
  const now = new Date();
  const base = `notas/${now.getFullYear()}/${ymd(now)}/${pad(now.getHours())}${pad(now.getMinutes())}`;
  let p = base + '.md', i = 2;
  while (notes.has(p)) p = `${base}-${i++}.md`;
  return p;
}
function toast(msg, ms = 4500) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), ms);
}
async function persist(n) {
  if (n.draft) return;
  const { path, md, sha, baseMd, dirty, deleted, updated, created } = n;
  await DB.put('notes', { path, md, sha, baseMd, dirty, deleted, updated, created });
}

/* ====================== edición ====================== */
let editTimer = 0, touched = false;
function onEdit() {
  if (loadingEditor || !current) return;
  touched = true;
  refreshEmptyFlag();
  scheduleHighlight();
  clearTimeout(editTimer);
  editTimer = setTimeout(flushEdit, 350);
}
async function flushEdit() {
  clearTimeout(editTimer); editTimer = 0;
  const n = current && notes.get(current);
  if (!n || loadingEditor || !touched) return;
  const md = withPin(htmlToMd(ed.innerHTML), isPinned(n.md));
  if (md === n.md) { touched = false; return; }
  touched = false;
  n.md = md; n.updated = Date.now();
  if (n.draft) { if (!md.trim()) return; n.draft = false; n.created = n.created || Date.now(); }
  n.dirty = true;
  await persist(n);
  renderTree();
  scheduleSync();
}

/* ====================== navegación ====================== */
async function openNote(path) {
  await flushEdit();
  discardEmptyDraft(path);
  const n = notes.get(path);
  if (!n) return;
  current = path;
  view = 'note';
  document.body.classList.remove('view-tasks');
  localStorage.setItem('apuntes.last', path);
  mdToEditor(n.md, path);
  const d = dateOf(path);
  $('#meta-label').textContent = (d ? fullDayLabel(d) : '') + (timeOf(path) ? ' · ' + timeOf(path) : '');
  document.body.classList.remove('menu-open');
  renderTree();
  if (!matchMedia('(max-width: 760px)').matches) ed.focus();
}
function discardEmptyDraft(except) {
  for (const [p, n] of [...notes]) {
    if (p === except) continue;
    if (n.draft || (!n.md.trim() && !n.sha && !n.deleted)) {
      notes.delete(p);
      if (!n.draft) DB.del('notes', p);
    }
  }
}
async function newNote() {
  await flushEdit();
  // si ya hay una nota vacía abierta, se reutiliza
  const cur = current && notes.get(current);
  if (cur && !cur.md.trim() && !cur.deleted) { await openNote(current); ed.focus(); return; }
  const path = newPath();
  notes.set(path, { path, md: '', sha: null, baseMd: null, dirty: false, draft: true, created: Date.now(), updated: Date.now() });
  await openNote(path);
  ed.focus();
}
async function deleteCurrent() {
  const n = current && notes.get(current);
  if (!n) return;
  if (n.md.trim() && !confirm('¿Eliminar esta nota?')) return;
  clearTimeout(editTimer);
  if (n.draft || !n.sha) {
    notes.delete(n.path);
    await DB.del('notes', n.path);
  } else {
    n.deleted = true; n.dirty = true; n.md = '';
    await persist(n);
    scheduleSync(500);
  }
  current = null;
  const next = latestNote();
  if (next) await openNote(next.path); else await newNote();
}
const sortKey = (p) => p.replace(/\.md$/, '');
function latestNote() {
  return [...notes.values()].filter((n) => !n.deleted && !n.draft).sort((a, b) => (sortKey(a.path) < sortKey(b.path) ? 1 : -1))[0];
}


/* ====================== etiquetas ====================== */
const tagKey = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const TAG_SRC = '(^|[\\s(])#(\\p{L}[\\p{L}\\p{N}_-]+)';
function tagsOf(md) {
  const out = new Map();
  const clean = md.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  for (const m of clean.matchAll(new RegExp(TAG_SRC, 'gu'))) {
    const label = m[2].toLowerCase().replace(/[-_]+$/, '');
    if (label.length > 1) out.set(tagKey(label), label);
  }
  return out;
}
function highlightTags() {
  if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
  const ranges = [];
  const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = w.nextNode())) {
    for (const m of node.nodeValue.matchAll(new RegExp(TAG_SRC, 'gu'))) {
      const start = m.index + m[1].length;
      const r = new Range();
      r.setStart(node, start); r.setEnd(node, start + 1 + m[2].length);
      ranges.push(r);
    }
  }
  CSS.highlights.set('tag', new Highlight(...ranges));
}
let hlTimer;
const scheduleHighlight = () => { clearTimeout(hlTimer); hlTimer = setTimeout(highlightTags, 120); };
function drawTags(all) {
  const box = $('#tags');
  const count = new Map(), label = new Map();
  for (const n of all) for (const [k, l] of tagsOf(n.md)) { count.set(k, (count.get(k) || 0) + 1); if (!label.has(k)) label.set(k, l); }
  for (const k of [...activeTags]) if (!count.has(k)) activeTags.delete(k);
  box.textContent = '';
  box.hidden = count.size === 0;
  if (!count.size) return;
  const keys = [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || label.get(a).localeCompare(label.get(b), 'es'));
  for (const k of keys) {
    const b = document.createElement('button');
    b.className = 'tag-chip' + (activeTags.has(k) ? ' active' : '');
    b.title = count.get(k) + (count.get(k) === 1 ? ' nota' : ' notas');
    b.innerHTML = '<span class="l"></span><span class="c"></span>';
    b.querySelector('.l').textContent = '#' + label.get(k);
    b.querySelector('.c').textContent = count.get(k);
    b.onclick = () => { activeTags.has(k) ? activeTags.delete(k) : activeTags.add(k); renderTree(); if (view === 'tasks') drawTasks(); };
    box.append(b);
  }
  if (activeTags.size) {
    const x = document.createElement('button');
    x.className = 'tag-chip clear';
    x.textContent = '✕ Quitar filtro';
    x.onclick = () => { activeTags.clear(); renderTree(); if (view === 'tasks') drawTasks(); };
    box.append(x);
  }
}
const matchesTags = (md) => {
  if (!activeTags.size) return true;
  const t = tagsOf(md);
  return [...activeTags].every((k) => t.has(k));
};

/* ====================== barra lateral ====================== */
function renderTree() {
  if (renderTree.raf) return;
  renderTree.raf = requestAnimationFrame(() => { renderTree.raf = 0; drawTree(); });
}
function drawTree() {
  updateTaskBadge();
  updatePinButton();
  const q = $('#search').value.trim().toLowerCase();
  let list = [...notes.values()].filter((n) => !n.deleted && dateOf(n.path));
  drawTags(list);
  if (activeTags.size) list = list.filter((n) => matchesTags(n.md));
  if (q) list = list.filter((n) => n.md.toLowerCase().includes(q));
  const tree = $('#tree');
  tree.textContent = '';
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'empty-tree';
    e.textContent = (q || activeTags.size) ? 'Sin resultados.' : 'Aún no hay notas.';
    tree.append(e);
    return;
  }
  const pinned = list.filter((n) => isPinned(n.md)).sort((a, b) => (titleOf(a.md) || '').localeCompare(titleOf(b.md) || '', 'es'));
  if (pinned.length) {
    const pb = document.createElement('div');
    pb.className = 'pinned';
    const ph = document.createElement('div');
    ph.className = 'pin-h';
    ph.textContent = '📌 Fijadas';
    pb.append(ph);
    for (const n of pinned) {
      const it = document.createElement('button');
      it.className = 'note-item' + (n.path === current && view === 'note' ? ' active' : '') + (n.dirty ? ' pending' : '');
      const d = parseYmd(dateOf(n.path));
      const t = document.createElement('span'); t.className = 't'; t.textContent = d.getDate() + ' ' + MESES[d.getMonth()];
      const nm = document.createElement('span'); nm.className = 'n'; nm.textContent = titleOf(n.md) || 'Nota';
      it.append(t, nm);
      it.onclick = () => openNote(n.path);
      pb.append(it);
    }
    tree.append(pb);
  }
  const weeks = new Map();
  for (const n of list) {
    const d = dateOf(n.path);
    const wk = ymd(mondayOf(parseYmd(d)));
    if (!weeks.has(wk)) weeks.set(wk, new Map());
    const days = weeks.get(wk);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(n);
  }
  const thisMon = mondayOf(new Date());
  const prevMon = new Date(thisMon); prevMon.setDate(prevMon.getDate() - 7);
  const saved = store.weeks;
  const curWeek = current && dateOf(current) ? ymd(mondayOf(parseYmd(dateOf(current)))) : null;

  for (const wk of [...weeks.keys()].sort().reverse()) {
    const days = weeks.get(wk);
    const total = [...days.values()].reduce((a, v) => a + v.length, 0);
    const defOpen = wk === ymd(thisMon) || wk === ymd(prevMon);
    const open = (q || activeTags.size) ? true : (wk === curWeek ? saved[wk] !== false : (wk in saved ? saved[wk] : defOpen));
    const w = document.createElement('div');
    w.className = 'week' + (open ? ' open' : '');
    const h = document.createElement('button');
    h.className = 'week-h';
    h.innerHTML = '<span class="chev">›</span><span class="lbl"></span><span class="count"></span>';
    h.querySelector('.lbl').textContent = weekLabel(wk);
    h.querySelector('.count').textContent = total;
    h.onclick = () => {
      const s = store.weeks; s[wk] = !w.classList.contains('open'); store.weeks = s;
      w.classList.toggle('open');
    };
    const b = document.createElement('div');
    b.className = 'week-b';
    for (const d of [...days.keys()].sort().reverse()) {
      const dh = document.createElement('div');
      dh.className = 'day-h' + (d === ymd(new Date()) ? ' today' : '');
      dh.textContent = dayLabel(d);
      b.append(dh);
      for (const n of days.get(d).sort((x, y) => (sortKey(x.path) < sortKey(y.path) ? 1 : -1))) {
        const it = document.createElement('button');
        it.className = 'note-item' + (n.path === current && view === 'note' ? ' active' : '') + (n.dirty ? ' pending' : '');
        const t = document.createElement('span'); t.className = 't'; t.textContent = timeOf(n.path);
        const nm = document.createElement('span');
        const ti = titleOf(n.md);
        nm.className = 'n' + (ti ? '' : ' empty');
        nm.textContent = ti || 'Nota nueva';
        it.append(t, nm);
        it.onclick = () => openNote(n.path);
        b.append(it);
      }
    }
    w.append(h, b);
    tree.append(w);
  }
}


/* ====================== pendientes ====================== */
function parseTasks() {
  const out = [];
  for (const n of notes.values()) {
    if (n.deleted || n.draft || !dateOf(n.path)) continue;
    n.md.split('\n').forEach((ln, i) => {
      const m = ln.match(/^\s*(?:[-*]|\d+\.)\s+\[( |x|X)\]\s*(.*)$/);
      if (m) out.push({ path: n.path, line: i, done: m[1] !== ' ', text: m[2] });
    });
  }
  return out;
}
const cleanTask = (t) => t.replace(/!\[[^\]]*\]\([^)]*\)/g, '[imagen]').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`\\]/g, '').trim() || '(sin texto)';
const inThisWeek = (path) => ymd(mondayOf(parseYmd(dateOf(path)))) === ymd(mondayOf(new Date()));
function updateTaskBadge() {
  const open = parseTasks().filter((t) => !t.done).length;
  $('#tasks-count').textContent = open || '';
  $('#btn-tasks').classList.toggle('active', view === 'tasks');
}
async function showTasks() {
  await flushEdit();
  view = 'tasks';
  document.body.classList.add('view-tasks');
  document.body.classList.remove('menu-open');
  $('#meta-label').textContent = 'Pendientes';
  drawTasks();
  renderTree();
}
function drawTasks() {
  const open = parseTasks().filter((t) => !t.done && matchesTags(notes.get(t.path).md));
  const week = open.filter((t) => inThisWeek(t.path));
  $('#cnt-week').textContent = week.length;
  $('#cnt-all').textContent = open.length;
  document.querySelectorAll('#tasks-scope .chip').forEach((c) => c.classList.toggle('active', c.dataset.scope === taskScope));
  const list = taskScope === 'week' ? week : open;
  const box = $('#tasks-list');
  box.textContent = '';
  if (activeTags.size) {
    const hint = document.createElement('div');
    hint.className = 't-hint';
    hint.textContent = 'Filtrado por etiqueta: ' + [...activeTags].map((k) => '#' + k).join(', ') + ' (se quita en la barra lateral).';
    box.append(hint);
  }
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 't-empty';
    e.textContent = taskScope === 'week'
      ? (open.length ? 'No quedan pendientes esta semana. Hay ' + open.length + ' de semanas anteriores en «Todas las semanas».' : 'No tienes casillas pendientes. Crea una con el botón «Tarea» o escribiendo [] y espacio.')
      : 'No tienes casillas pendientes.';
    box.append(e);
    return;
  }
  const byDay = new Map();
  for (const t of list) {
    const d = dateOf(t.path);
    if (!byDay.has(d)) byDay.set(d, new Map());
    const nm = byDay.get(d);
    if (!nm.has(t.path)) nm.set(t.path, []);
    nm.get(t.path).push(t);
  }
  for (const d of [...byDay.keys()].sort().reverse()) {
    const dh = document.createElement('div');
    dh.className = 't-day' + (d === ymd(new Date()) ? ' today' : '');
    dh.textContent = dayLabel(d);
    box.append(dh);
    const paths = [...byDay.get(d).keys()].sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : -1));
    for (const p of paths) {
      const n = notes.get(p);
      const nh = document.createElement('div');
      nh.className = 't-note';
      const a = document.createElement('a');
      a.textContent = timeOf(p) + ' · ' + (titleOf(n.md) || 'Nota');
      a.onclick = () => openNote(p);
      nh.append(a);
      box.append(nh);
      for (const t of byDay.get(d).get(p).sort((x, y) => x.line - y.line)) {
        const row = document.createElement('div');
        row.className = 't-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        const tx = document.createElement('span');
        tx.className = 'tx';
        tx.textContent = cleanTask(t.text);
        tx.onclick = () => openNote(p);
        cb.onchange = async () => {
          const ok = await setTaskDone(p, t.line, cb.checked);
          if (!ok) { cb.checked = !cb.checked; toast('Esa nota cambió; abre la lista de nuevo.'); drawTasks(); return; }
          row.classList.toggle('done', cb.checked);
        };
        row.append(cb, tx);
        box.append(row);
      }
    }
  }
}
async function setTaskDone(path, line, done) {
  await flushEdit();
  const n = notes.get(path);
  if (!n) return false;
  const lines = n.md.split('\n');
  if (!/^\s*(?:[-*]|\d+\.)\s+\[( |x|X)\]/.test(lines[line] || '')) return false;
  lines[line] = lines[line].replace(/\[( |x|X)\]/, done ? '[x]' : '[ ]');
  n.md = lines.join('\n');
  n.updated = Date.now(); n.dirty = true;
  await persist(n);
  if (current === path) mdToEditor(n.md, path);
  updateTaskBadge();
  const week = parseTasks().filter((t) => !t.done);
  $('#cnt-week').textContent = week.filter((t) => inThisWeek(t.path)).length;
  $('#cnt-all').textContent = week.length;
  renderTree();
  scheduleSync();
  return true;
}
$('#btn-tasks').onclick = showTasks;
$('#tasks-scope').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  taskScope = c.dataset.scope;
  drawTasks();
});

/* ====================== GitHub ====================== */
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
async function gh(method, url, body, accept) {
  const c = store.cfg;
  return fetch('https://api.github.com' + url, {
    method, cache: 'no-store',
    headers: Object.assign({
      Authorization: 'Bearer ' + c.token,
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
}
function fail(r, what) {
  const e = new Error(what + ' (' + r.status + ')');
  e.status = r.status;
  return e;
}
const b64utf8 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const fromB64utf8 = (b) => {
  const bin = atob(b.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};
const blobToB64 = (blob) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(',')[1]);
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(blob);
});

async function pull() {
  const c = store.cfg;
  const r = await gh('GET', `/repos/${c.owner}/${c.repo}/git/trees/${encodeURIComponent(c.branch)}?recursive=1`);
  let entries = [];
  if (r.status === 409 || r.status === 404) entries = [];             // repo vacío
  else if (!r.ok) throw fail(r, 'No pude leer el repositorio');
  else entries = (await r.json()).tree || [];

  const remote = new Map();
  for (const e of entries) {
    if (e.type === 'blob' && e.path.startsWith('notas/') && e.path.endsWith('.md')) remote.set(e.path, e.sha);
  }
  const toFetch = [];
  for (const [path, sha] of remote) {
    const l = notes.get(path);
    if (!l || (!l.dirty && l.sha !== sha)) toFetch.push([path, sha]);
  }
  // notas borradas en otro equipo
  for (const [path, l] of [...notes]) {
    if (remote.has(path) || l.draft) continue;
    if (l.sha && !l.dirty) { notes.delete(path); await DB.del('notes', path); }
    else if (l.sha && l.dirty) { l.sha = null; await persist(l); }
  }
  let i = 0;
  const worker = async () => {
    while (i < toFetch.length) {
      const [path, sha] = toFetch[i++];
      const br = await gh('GET', `/repos/${c.owner}/${c.repo}/git/blobs/${sha}`);
      if (!br.ok) throw fail(br, 'No pude descargar una nota');
      const md = fromB64utf8((await br.json()).content);
      const l = notes.get(path);
      if (l && (l.dirty || (path === current && (editTimer || touched)))) continue;   // se editó mientras tanto: gana lo local
      const rec = { path, md, sha, baseMd: md, dirty: false, deleted: false, updated: Date.now(), created: l ? l.created : Date.now() };
      notes.set(path, rec);
      await persist(rec);
      if (current === path) mdToEditor(md, path);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (current && !notes.has(current)) {
    current = null;
    const l = latestNote();
    if (l) await openNote(l.path); else await newNote();
  }
}

async function remoteFile(path) {
  const c = store.cfg;
  const r = await gh('GET', `/repos/${c.owner}/${c.repo}/contents/${encPath(path)}?ref=${encodeURIComponent(c.branch)}`);
  if (r.status === 404) return null;
  if (!r.ok) throw fail(r, 'No pude leer una nota del repositorio');
  const j = await r.json();
  let md;
  if (j.content) md = fromB64utf8(j.content);
  else {
    const br = await gh('GET', `/repos/${c.owner}/${c.repo}/git/blobs/${j.sha}`);
    md = fromB64utf8((await br.json()).content);
  }
  return { sha: j.sha, md };
}

async function pushImages() {
  const c = store.cfg;
  const all = await DB.all('blobs');
  for (const b of all.filter((x) => x.dirty)) {
    const r = await gh('PUT', `/repos/${c.owner}/${c.repo}/contents/${encPath(b.path)}`, {
      message: 'imagen ' + b.path.split('/').pop(), content: await blobToB64(b.blob), branch: c.branch,
    });
    if (r.ok || r.status === 422) { b.dirty = false; await DB.put('blobs', b); }   // 422: ya existía
    else throw fail(r, 'No pude subir una imagen');
  }
}

async function pushNote(n, depth = 0) {
  const c = store.cfg;
  const url = `/repos/${c.owner}/${c.repo}/contents/${encPath(n.path)}`;
  const label = n.path.replace(/^notas\/\d{4}\//, '').replace(/\.md$/, '');
  if (n.deleted) {
    if (!n.sha) { notes.delete(n.path); await DB.del('notes', n.path); return; }
    const r = await gh('DELETE', url, { message: 'borrar ' + label, sha: n.sha, branch: c.branch });
    if (r.ok || r.status === 404) { notes.delete(n.path); await DB.del('notes', n.path); return; }
    if ((r.status === 409 || r.status === 422) && depth < 2) {
      const rf = await remoteFile(n.path);
      if (!rf) { notes.delete(n.path); await DB.del('notes', n.path); return; }
      n.sha = rf.sha; return pushNote(n, depth + 1);
    }
    throw fail(r, 'No pude borrar una nota');
  }
  const sent = n.md;
  const body = { message: 'nota ' + label, content: b64utf8(sent), branch: c.branch };
  if (n.sha) body.sha = n.sha;
  const r = await gh('PUT', url, body);
  if (r.ok) {
    const j = await r.json();
    n.sha = j.content.sha;
    if (n.md === sent) { n.dirty = false; n.baseMd = sent; }
    await persist(n);
    return;
  }
  if ((r.status === 409 || r.status === 422) && depth < 2) {
    const rf = await remoteFile(n.path);
    if (!rf) { n.sha = null; return pushNote(n, depth + 1); }
    if (rf.md === n.md) { n.sha = rf.sha; n.dirty = false; n.baseMd = rf.md; await persist(n); return; }
    if (rf.md !== n.baseMd) {
      // cambió en otro equipo y también aquí: se conservan las dos versiones
      let k = 1, cp;
      do { cp = n.path.replace(/\.md$/, `-conflicto${k > 1 ? '-' + k : ''}.md`); k++; } while (notes.has(cp));
      const rec = { path: cp, md: rf.md, sha: null, baseMd: null, dirty: true, updated: Date.now(), created: Date.now() };
      notes.set(cp, rec); await persist(rec);
      toast('Esta nota se había cambiado en otro equipo. Guardé las dos versiones; la otra quedó como «conflicto».', 9000);
    }
    n.sha = rf.sha; await persist(n);
    return pushNote(n, depth + 1);
  }
  throw fail(r, 'No pude guardar una nota');
}

async function push() {
  await pushImages();
  const dirty = [...notes.values()].filter((n) => n.dirty && !n.draft).sort((a, b) => a.updated - b.updated);
  for (const n of dirty) await pushNote(n);
}

/* ====================== sincronización ====================== */
let syncTimer, syncing = false, again = false, lastState = 'local', lastError = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function hasPending() {
  return [...notes.values()].some((n) => n.dirty && !n.draft);
}
function setStatus(state) {
  if (state) lastState = state;
  const el = $('#status'), tx = $('#status-text');
  let s = lastState, text = '';
  if (!store.cfg) { s = 'local'; text = 'Guardado solo en este equipo'; }
  else if (s === 'syncing') text = 'Sincronizando…';
  else if (s === 'offline') text = 'Sin conexión · guardado aquí';
  else if (s === 'error') text = lastError || 'Error de sincronización';
  else if (hasPending() || editTimer) { s = 'pending'; text = 'Guardado aquí · pendiente de subir'; }
  else { s = 'ok'; text = 'Todo guardado en GitHub'; }
  el.className = 'status ' + s;
  tx.textContent = text;
  el.title = text;
}
function scheduleSync(ms = 3000) {
  if (!store.cfg) { setStatus(); return; }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, ms);
  setStatus();
}
async function sync() {
  if (!store.cfg) { setStatus(); return; }
  if (syncing) { again = true; return; }
  syncing = true;
  setStatus('syncing');
  try {
    await flushEdit();
    await pull();
    await push();
    lastError = '';
    setStatus('ok');
    renderTree();
  } catch (e) {
    if (e instanceof TypeError || !navigator.onLine) { setStatus('offline'); clearTimeout(syncTimer); syncTimer = setTimeout(sync, 30000); }
    else if (e.status === 401) { lastError = 'El token no es válido o venció. Revisa Ajustes.'; setStatus('error'); }
    else if (e.status === 403 || e.status === 404) { lastError = 'Sin permiso para el repositorio. Revisa Ajustes.'; setStatus('error'); }
    else { lastError = 'Error al sincronizar: ' + e.message; setStatus('error'); clearTimeout(syncTimer); syncTimer = setTimeout(sync, 60000); }
  } finally {
    syncing = false;
    renderTree();
    if (view === 'tasks') drawTasks();
    if (again) { again = false; scheduleSync(800); }
  }
}


/* ====================== fijar ====================== */
function updatePinButton() {
  const n = current && notes.get(current);
  const b = $('#btn-pin');
  const on = !!(n && isPinned(n.md));
  b.textContent = on ? '📌 Fijada' : 'Fijar';
  b.title = on ? 'Quitar de las fijadas' : 'Fijar esta nota arriba de la barra lateral';
  b.classList.toggle('btn-pin-on', on);
}
async function togglePin() {
  await flushEdit();
  const n = current && notes.get(current);
  if (!n) return;
  if (!bodyOf(n.md).trim()) { toast('Escribe algo en la nota antes de fijarla.', 2500); return; }
  const pin = !isPinned(n.md);
  n.md = withPin(bodyOf(n.md), pin);
  n.updated = Date.now(); n.dirty = true;
  await persist(n);
  renderTree();
  scheduleSync();
  toast(pin ? 'Nota fijada arriba de la barra lateral.' : 'Nota quitada de las fijadas.', 2000);
}
$('#btn-pin').onclick = togglePin;

/* ====================== exportar ====================== */
function weekRangeLong(monStr) {
  const mon = parseYmd(monStr), sun = new Date(mon);
  sun.setDate(sun.getDate() + 6);
  const a = mon.getMonth() === sun.getMonth() ? String(mon.getDate()) : mon.getDate() + ' de ' + MESES_L[mon.getMonth()];
  return 'Semana del ' + a + ' al ' + sun.getDate() + ' de ' + MESES_L[sun.getMonth()] + ' de ' + sun.getFullYear();
}
function demoteHeadings(md) {
  let fenced = false;
  return md.split('\n').map((ln) => {
    if (/^\s*```/.test(ln)) fenced = !fenced;
    return !fenced && /^#{1,6}\s/.test(ln) ? '###' + ln : ln;
  }).map((ln) => ln.replace(/^#{7,}\s/, '###### ')).join('\n');
}
function exportableNotes(weekKey) {
  return [...notes.values()]
    .filter((n) => !n.deleted && !n.draft && bodyOf(n.md).trim() && dateOf(n.path))
    .filter((n) => weekKey === 'all' || ymd(mondayOf(parseYmd(dateOf(n.path)))) === weekKey)
    .sort((a, b) => (sortKey(a.path) < sortKey(b.path) ? -1 : 1));
}
function buildExport(weekKey) {
  const list = exportableNotes(weekKey);
  const tagCount = new Map(), tagLabel = new Map();
  let open = 0, done = 0;
  for (const n of list) {
    for (const [k, l] of tagsOf(n.md)) { tagCount.set(k, (tagCount.get(k) || 0) + 1); tagLabel.set(k, l); }
    for (const ln of n.md.split('\n')) {
      const m = ln.match(/^\s*(?:[-*]|\d+\.)\s+\[( |x|X)\]/);
      if (m) m[1] === ' ' ? open++ : done++;
    }
  }
  const tags = [...tagCount.keys()].sort((a, b) => tagCount.get(b) - tagCount.get(a)).map((k) => '#' + tagLabel.get(k) + ' (' + tagCount.get(k) + ')');
  const out = [];
  out.push('# Apuntes — ' + (weekKey === 'all' ? 'todas las notas' : weekRangeLong(weekKey)));
  out.push('');
  out.push('- Notas: ' + list.length);
  out.push('- Etiquetas: ' + (tags.join(', ') || 'ninguna'));
  out.push('- Casillas: ' + open + ' pendientes, ' + done + ' hechas');
  out.push('');
  let lastDay = null;
  for (const n of list) {
    const d = dateOf(n.path);
    if (d !== lastDay) { out.push('## ' + fullDayLabel(d)); out.push(''); lastDay = d; }
    out.push('### ' + timeOf(n.path) + ' · ' + (titleOf(n.md) || 'Sin título'));
    out.push('');
    let body = bodyOf(n.md).replace(/!\[[^\]]*\]\(([^)]*)\)/g, (m, u) => '[imagen: ' + u.split('/').pop() + ']');
    const lines = body.split('\n');
    const first = lines.findIndex((l) => l.trim());
    if (first >= 0 && /^#{1,6}\s/.test(lines[first])) lines.splice(first, 1);   // el título ya está arriba
    body = demoteHeadings(lines.join('\n')).trim();
    if (body) { out.push(body); out.push(''); }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function exportFileName(weekKey) { return weekKey === 'all' ? 'apuntes-todas-las-notas.md' : 'apuntes-semana-' + weekKey + '.md'; }
async function openExport() {
  await flushEdit();
  const weeks = new Set();
  for (const n of notes.values()) if (!n.deleted && !n.draft && bodyOf(n.md).trim() && dateOf(n.path)) weeks.add(ymd(mondayOf(parseYmd(dateOf(n.path)))));
  const sel = $('#exp-week');
  sel.textContent = '';
  const thisMon = ymd(mondayOf(new Date()));
  const keys = [...weeks].sort().reverse();
  if (!keys.includes(thisMon)) keys.unshift(thisMon);
  for (const k of keys) {
    const o = document.createElement('option');
    o.value = k;
    const cnt = exportableNotes(k).length;
    o.textContent = (k === thisMon ? 'Esta semana — ' : '') + weekRangeLong(k).replace('Semana del ', '') + ' (' + cnt + (cnt === 1 ? ' nota)' : ' notas)');
    sel.append(o);
  }
  const all = document.createElement('option');
  all.value = 'all'; all.textContent = 'Todas las notas (' + exportableNotes('all').length + ')';
  sel.append(all);
  $('#exp-msg').textContent = ''; $('#exp-msg').className = 'msg';
  $('#dlg-export').showModal();
}
function expMsg(t, cls) { const m = $('#exp-msg'); m.textContent = t; m.className = 'msg ' + (cls || ''); }
$('#btn-export').onclick = openExport;
$('#exp-close').onclick = () => $('#dlg-export').close();
$('#exp-dl').onclick = () => {
  const key = $('#exp-week').value;
  if (!exportableNotes(key).length) { expMsg('Esa semana no tiene notas.', 'err'); return; }
  const blob = new Blob([buildExport(key)], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = exportFileName(key);
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  expMsg('Descargado: ' + exportFileName(key), 'ok');
};
$('#exp-copy').onclick = async () => {
  const key = $('#exp-week').value;
  if (!exportableNotes(key).length) { expMsg('Esa semana no tiene notas.', 'err'); return; }
  try { await navigator.clipboard.writeText(buildExport(key)); expMsg('Texto copiado. Pégalo en un chat con Ctrl+V.', 'ok'); }
  catch { expMsg('No pude copiar. Usa «Descargar».', 'err'); }
};

/* ====================== ajustes ====================== */
const dlg = $('#dlg');
function openSettings() {
  const c = store.cfg || {};
  $('#cfg-owner').value = c.owner || '';
  $('#cfg-repo').value = c.repo || '';
  $('#cfg-token').value = c.token || '';
  $('#cfg-msg').textContent = ''; $('#cfg-msg').className = 'msg';
  $('#cfg-disconnect').style.display = store.cfg ? '' : 'none';
  dlg.showModal();
}
function cfgMsg(t, cls) { const m = $('#cfg-msg'); m.textContent = t; m.className = 'msg ' + (cls || ''); }
async function saveSettings() {
  const owner = $('#cfg-owner').value.trim(), repo = $('#cfg-repo').value.trim(), token = $('#cfg-token').value.trim();
  if (!owner || !repo || !token) { cfgMsg('Completa los tres campos.', 'err'); return; }
  cfgMsg('Probando la conexión…');
  const prev = store.cfg;
  store.cfg = { owner, repo, token, branch: 'main' };
  try {
    const r = await gh('GET', `/repos/${owner}/${repo}`);
    if (r.status === 401) throw new Error('El token no es válido.');
    if (r.status === 404) throw new Error('No encuentro ese repositorio con ese token. Revisa el usuario, el nombre y que el token tenga acceso a él.');
    if (!r.ok) throw new Error('GitHub respondió con un error (' + r.status + ').');
    const j = await r.json();
    if (j.permissions && !j.permissions.push) throw new Error('El token solo puede leer. Necesita permiso «Contents: Read and write».');
    if (!j.private) cfgMsg('Ojo: este repositorio es PÚBLICO; cualquiera podría leer tus notas.', 'err');
    store.cfg = { owner, repo, token, branch: j.default_branch || 'main' };
    if (j.private) cfgMsg('Conectado.', 'ok');
    await sleep(j.private ? 500 : 2500);
    dlg.close();
    toast('Conectado a GitHub. Sincronizando…');
    sync();
  } catch (e) {
    store.cfg = prev;
    cfgMsg(e.message || 'No pude conectar.', 'err');
  }
}
$('#cfg-save').onclick = saveSettings;
$('#dlg-form').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveSettings(); } });
$('#cfg-cancel').onclick = () => dlg.close();
$('#cfg-disconnect').onclick = () => {
  if (!confirm('¿Desconectar GitHub en este equipo? Las notas guardadas aquí se conservan.')) return;
  store.cfg = null; dlg.close(); setStatus(); toast('Desconectado. Las notas siguen guardadas en este equipo.');
};
$('#cfg-local').onclick = (e) => { e.preventDefault(); localStorage.setItem('apuntes.localonly', '1'); dlg.close(); setStatus(); };
$('#btn-settings').onclick = openSettings;

/* ====================== editor: atajos y pegado ====================== */
function blockOf(node) {
  while (node && node !== ed) {
    if (node.nodeType === 1 && /^(P|H[1-6]|LI|BLOCKQUOTE|DIV|PRE)$/.test(node.nodeName)) return node;
    node = node.parentNode;
  }
  return null;
}
const isTaskLi = (li) => li && li.nodeName === 'LI' && li.firstElementChild && li.firstElementChild.matches('input[type=checkbox]');
function addCheckbox(li) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  const sp = document.createTextNode('\u00a0');
  li.textContent = '';
  li.append(box, sp);
  const r = document.createRange(); r.setStart(sp, 1); r.collapse(true);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}
function insertTask() {
  ed.focus();
  const sel = getSelection();
  let li = sel.rangeCount ? blockOf(sel.anchorNode) : null;
  if (!li || li.nodeName !== 'LI') {
    document.execCommand('insertUnorderedList');
    li = blockOf(getSelection().anchorNode);
  }
  if (li && li.nodeName === 'LI' && !isTaskLi(li)) {
    const txt = li.textContent;
    addCheckbox(li);
    if (txt) { li.lastChild.textContent = '\u00a0' + txt; const r = document.createRange(); r.setStart(li.lastChild, li.lastChild.length); r.collapse(true); const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(r); }
  }
}
function markdownShortcut() {
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const block = blockOf(sel.anchorNode);
  if (!block) return;
  const txt = block.textContent.replace(/\u00a0/g, ' ');
  if (/^\[[ x]?\] $/.test(txt)) {
    if (block.nodeName === 'LI') { if (!isTaskLi(block)) addCheckbox(block); }
    else { block.innerHTML = '<br>'; const r = document.createRange(); r.setStart(block, 0); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); insertTask(); }
    return;
  }
  if (block.nodeName === 'LI') return;
  let m;
  if ((m = txt.match(/^(#{1,3}) $/))) apply(() => document.execCommand('formatBlock', false, 'h' + m[1].length));
  else if (/^[-*] $/.test(txt)) apply(() => document.execCommand('insertUnorderedList'));
  else if (/^1[.)] $/.test(txt)) apply(() => document.execCommand('insertOrderedList'));
  else if (/^> $/.test(txt)) apply(() => document.execCommand('formatBlock', false, 'blockquote'));
  function apply(fn) {
    block.innerHTML = '<br>';
    const r = document.createRange(); r.setStart(block, 0); r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
    fn();
  }
}
ed.addEventListener('input', (e) => {
  if (e.inputType === 'insertText' && e.data === ' ') markdownShortcut();
  else if (e.inputType === 'insertParagraph') {
    // Enter dentro de una tarea: la siguiente línea también es tarea
    const li = blockOf(getSelection().anchorNode);
    if (li && li.nodeName === 'LI' && !isTaskLi(li) && isTaskLi(li.previousElementSibling)) addCheckbox(li);
  }
  onEdit();
});
ed.addEventListener('change', (e) => {
  const b = e.target;
  if (b && b.matches && b.matches('input[type=checkbox]')) {
    if (b.checked) b.setAttribute('checked', ''); else b.removeAttribute('checked');
    onEdit();
  }
});
ed.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
  else if (mod && e.key.toLowerCase() === 'u') e.preventDefault();
  else if (e.key === 'Enter' && !e.shiftKey) {
    // Enter en una tarea vacía: sale de la lista
    const li = blockOf(getSelection().anchorNode);
    if (isTaskLi(li) && !li.textContent.trim()) {
      li.innerHTML = '<br>';
      const r = document.createRange(); r.setStart(li, 0); r.collapse(true);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    }
  }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const li = blockOf(getSelection().anchorNode);
    if (li && li.nodeName === 'LI') document.execCommand(e.shiftKey ? 'outdent' : 'indent');
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
});
ed.addEventListener('paste', async (e) => {
  const cd = e.clipboardData;
  const text = cd.getData('text/plain');
  const files = [...(cd.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile());
  e.preventDefault();
  if (text && text.trim()) {
    const t = text.trim();
    if (/^https?:\/\/\S+$/.test(t)) document.execCommand('insertHTML', false, `<a href="${t.replace(/"/g, '&quot;')}">${t.replace(/</g, '&lt;')}</a>&nbsp;`);
    else document.execCommand('insertText', false, text.replace(/\r\n/g, '\n'));
  } else for (const f of files) await insertImage(f);
});
ed.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
ed.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  for (const f of files) await insertImage(f);
});
ed.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a');
  if (a && (e.ctrlKey || e.metaKey)) { window.open(a.href, '_blank', 'noopener'); e.preventDefault(); }
});

$('#toolbar').addEventListener('mousedown', (e) => e.preventDefault());
$('#toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cmd]');
  if (!b) return;
  ed.focus();
  const c = b.dataset.cmd;
  const x = (cmd, v) => document.execCommand(cmd, false, v);
  if (c === 'bold' || c === 'italic') x(c);
  else if (c === 'h1') x('formatBlock', 'h1');
  else if (c === 'h2') x('formatBlock', 'h2');
  else if (c === 'p') x('formatBlock', 'p');
  else if (c === 'ul') x('insertUnorderedList');
  else if (c === 'ol') x('insertOrderedList');
  else if (c === 'quote') x('formatBlock', 'blockquote');
  else if (c === 'task') insertTask();
  onEdit();
});

async function saveNow() {
  await flushEdit();
  if (store.cfg) { clearTimeout(syncTimer); sync(); toast('Guardando…', 1500); }
  else toast('Guardado en este equipo.', 1500);
}

/* ====================== eventos generales ====================== */
$('#btn-new').onclick = newNote;
$('#btn-save').onclick = saveNow;
$('#btn-delete').onclick = deleteCurrent;
$('#btn-menu').onclick = () => document.body.classList.toggle('menu-open');
$('#search').addEventListener('input', renderTree);
window.addEventListener('online', () => sync());
window.addEventListener('offline', () => setStatus('offline'));
window.addEventListener('focus', () => { if (store.cfg && !syncing) scheduleSync(300); });
document.addEventListener('visibilitychange', () => { if (document.hidden) flushEdit(); });
window.addEventListener('beforeunload', (e) => {
  flushEdit();
  if (store.cfg && hasPending()) { e.preventDefault(); e.returnValue = ''; }
});
setInterval(() => { if (store.cfg && !document.hidden && !syncing) sync(); }, 120000);

/* ====================== inicio ====================== */
(async function init() {
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { /* nada */ }
  document.execCommand('defaultParagraphSeparator', false, 'p');
  for (const r of await DB.all('notes')) notes.set(r.path, r);
  const last = localStorage.getItem('apuntes.last');
  if (last && notes.has(last) && !notes.get(last).deleted) await openNote(last);
  else {
    const l = latestNote();
    if (l) await openNote(l.path); else await newNote();
  }
  setStatus(store.cfg ? 'ok' : 'local');
  if (store.cfg) sync();
  else if (!localStorage.getItem('apuntes.localonly')) openSettings();
})();
