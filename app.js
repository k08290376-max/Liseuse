import * as pdfjs from './pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';

const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };

/* ---------- stockage ---------- */
const db = await new Promise((ok, ko) => {
  const r = indexedDB.open('liseuse', 1);
  r.onupgradeneeded = () => { for (const s of ['books', 'files', 'folders', 'days']) r.result.createObjectStore(s, { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});
const run = (store, mode, fn) => new Promise((ok, ko) => {
  const t = db.transaction(store, mode), req = fn(t.objectStore(store));
  t.oncomplete = () => ok(req.result); t.onerror = t.onabort = () => ko(t.error);
});
const all = s => run(s, 'readonly', o => o.getAll());
const get = (s, id) => run(s, 'readonly', o => o.get(id));
const put = (s, v) => run(s, 'readwrite', o => o.put(v));
const del = (s, id) => run(s, 'readwrite', o => o.delete(id));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
navigator.storage?.persist?.();

const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
let theme = pref('theme') || 'sepia', fontSize = +pref('fs') || 19;
function applyLook() {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty('--fs', fontSize + 'px');
  $('meta[name=theme-color]').content = { sepia: '#f3e9d7', dark: '#141210', light: '#fbfaf8' }[theme];
}
applyLook();

/* ---------- feuilles (menus) ---------- */
function sheet(title, ...nodes) { $('#panel').replaceChildren(el('h3', { textContent: title }), ...nodes); $('#sheet').hidden = false; }
const closeSheet = () => { $('#sheet').hidden = true; };
$('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
const item = (label, onclick, on) => el('button', { className: 'item' + (on ? ' on' : ''), textContent: label, onclick });
function ask(title, value, done) {
  const input = el('input', { type: 'text', value });
  const ok = () => { const v = input.value.trim(); if (v) { closeSheet(); done(v); } };
  input.onkeydown = e => { if (e.key === 'Enter') ok(); };
  sheet(title, input, el('button', { className: 'pill', textContent: 'Valider', onclick: ok }));
  input.focus();
}

/* ---------- EPUB ---------- */
const resolve = (base, href) => decodeURIComponent(new URL(href, 'http://x/' + base).pathname.slice(1));
const xml = (s, type = 'application/xml') => new DOMParser().parseFromString(s, type);
const tags = (d, n) => [...d.getElementsByTagNameNS('*', n)];

async function openEpub(buf) {
  const zip = await JSZip.loadAsync(buf);
  const text = p => zip.file(p)?.async('string');
  const opfPath = tags(xml(await text('META-INF/container.xml')), 'rootfile')[0].getAttribute('full-path');
  const opf = xml(await text(opfPath));
  const man = {};
  for (const i of tags(opf, 'item')) man[i.getAttribute('id')] = { path: resolve(opfPath, i.getAttribute('href')), type: i.getAttribute('media-type'), props: i.getAttribute('properties') || '' };
  const spine = tags(opf, 'itemref').map(r => man[r.getAttribute('idref')]).filter(Boolean);
  const items = Object.values(man);
  const names = {};
  const nav = items.find(i => i.props.includes('nav'));
  const ncx = items.find(i => i.type === 'application/x-dtbncx+xml');
  if (nav) for (const a of tags(xml(await text(nav.path), 'text/html'), 'a')) {
    const h = a.getAttribute('href'); if (h) names[resolve(nav.path, h)] ??= a.textContent.trim();
  }
  if (ncx) for (const p of tags(xml(await text(ncx.path)), 'navPoint')) {
    const src = tags(p, 'content')[0]?.getAttribute('src'); if (src) names[resolve(ncx.path, src)] ??= tags(p, 'text')[0]?.textContent.trim();
  }
  const coverId = tags(opf, 'meta').find(m => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const cover = items.find(i => i.props.includes('cover-image')) || (man[coverId]?.type?.startsWith('image') ? man[coverId] : null);
  return { zip, spine, names, cover, title: tags(opf, 'title')[0]?.textContent.trim(), author: tags(opf, 'creator')[0]?.textContent.trim() };
}

async function chapterNodes(epub, i, urls) {
  const { path } = epub.spine[i];
  const raw = await epub.zip.file(path)?.async('string') ?? '';
  const doc = xml(raw, 'text/html');
  doc.querySelectorAll('script,style,link,meta,iframe,object,embed,form,base').forEach(n => n.remove());
  for (const img of [...doc.querySelectorAll('img,image')]) {
    const src = img.getAttribute('src') || img.getAttribute('xlink:href') || img.getAttribute('href');
    const file = src && epub.zip.file(resolve(path, src));
    if (!file) { img.remove(); continue; }
    const key = file.name;
    if (!urls.has(key)) urls.set(key, URL.createObjectURL(await file.async('blob')));
    const fresh = doc.createElement('img'); fresh.setAttribute('src', urls.get(key));
    (img.tagName.toLowerCase() === 'image' ? img.closest('svg') || img : img).replaceWith(fresh);
  }
  for (const n of doc.body.querySelectorAll('*')) for (const a of [...n.attributes]) {
    if (/^on|^style$|^id$|^class$|^width$|^height$/i.test(a.name) || (a.name === 'href' && !/^https?:/i.test(a.value))) n.removeAttribute(a.name);
  }
  return [...doc.body.childNodes].map(n => document.importNode(n, true));
}

/* ---------- importation ---------- */
$('#file').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  const failed = [];
  for (const [n, f] of files.entries()) {
    sheet(`Importation ${n + 1}/${files.length}…`);
    try {
      const data = await f.arrayBuffer();
      const type = /\.pdf$/i.test(f.name) || f.type === 'application/pdf' ? 'pdf' : 'epub';
      const book = { id: uid(), type, title: f.name.replace(/\.(epub|pdf)$/i, ''), author: '', folder: folder === 'all' ? '' : folder, added: Date.now(), opened: 0, percent: 0, time: 0 };
      if (type === 'epub') {
        const ep = await openEpub(data);
        book.title = ep.title || book.title; book.author = ep.author || '';
        if (ep.cover) { const c = ep.zip.file(ep.cover.path); if (c) book.cover = new Blob([await c.async('arraybuffer')], { type: ep.cover.type }); }
      } else {
        const task = pdfjs.getDocument({ data: data.slice(0) }), pdf = await task.promise;
        const page = await pdf.getPage(1), vp = page.getViewport({ scale: 300 / page.getViewport({ scale: 1 }).width });
        const c = el('canvas', { width: vp.width, height: vp.height });
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        book.cover = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .8));
        await task.destroy();
      }
      await put('files', { id: book.id, data });
      await put('books', book);
    } catch (err) { console.error(err); failed.push(f.name); }
  }
  closeSheet(); await render();
  if (failed.length) sheet('Impossible d’importer', ...failed.map(n => el('p', { textContent: n })));
};

/* ---------- accueil ---------- */
let tab = 'library', folder = 'all', coverUrls = [];
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => {
  tab = b.dataset.tab; document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b)); render();
});

async function render() { tab === 'library' ? await renderLibrary() : await renderStats(); }

function coverNode(b) {
  const c = el('button', { className: 'cover', onclick: () => openBook(b.id), ariaLabel: b.title });
  if (b.cover) { const u = URL.createObjectURL(b.cover); coverUrls.push(u); c.append(el('img', { src: u, alt: '' })); }
  else c.append(el('b', { textContent: b.title }));
  return c;
}
const bookNode = b => el('div', { className: 'book' }, coverNode(b),
  el('div', { className: 'name', textContent: b.title }),
  el('div', { className: 'meta' }, el('span', { textContent: b.finished ? 'Terminé ✓' : b.opened ? Math.round(b.percent) + ' %' : 'Nouveau' }),
    el('button', { textContent: '⋯', ariaLabel: 'Options', onclick: () => bookMenu(b) })));

async function renderLibrary() {
  const [books, folders] = [await all('books'), await all('folders')];
  folders.sort((a, b) => a.name.localeCompare(b.name));
  if (folder && folder !== 'all' && !folders.some(f => f.id === folder)) folder = 'all';
  coverUrls.forEach(URL.revokeObjectURL); coverUrls = [];
  const shown = books.filter(b => folder === 'all' || b.folder === folder).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  const chip = (id, label) => el('button', { className: 'chip' + (folder === id ? ' on' : ''), textContent: label, onclick: () => { folder = id; render(); } });
  const current = folder !== 'all' && folders.find(f => f.id === folder);
  const last = folder === 'all' && books.filter(b => b.opened && !b.finished).sort((a, b) => b.opened - a.opened)[0];
  $('#home').replaceChildren(
    el('div', { className: 'top' }, el('h1', { textContent: 'Bibliothèque' }), el('button', { className: 'pill', textContent: '+ Importer', onclick: () => $('#file').click() })),
    el('div', { className: 'chips' }, chip('all', 'Tout'), ...folders.map(f => chip(f.id, '💞 ' + f.name)),
      el('button', { className: 'chip', textContent: '+ Ship', onclick: () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); folder = id; render(); }) })),
    current ? el('button', { className: 'chip', textContent: '✏️ Gérer ce dossier', onclick: () => folderMenu(current, books) }) : '',
    last ? el('div', {}, el('h2', { textContent: 'Reprendre' }), el('div', { className: 'grid' }, bookNode(last))) : '',
    last ? el('h2', { textContent: 'Toutes les histoires' }) : '',
    shown.length ? el('div', { className: 'grid' }, ...shown.map(bookNode))
      : el('p', { className: 'empty', textContent: 'Rien ici pour l’instant ☕ Touche « + Importer » pour ajouter tes EPUB et PDF.' }));
}

function folderMenu(f, books) {
  sheet(f.name,
    item('Renommer', () => ask('Renommer le dossier', f.name, async name => { await put('folders', { ...f, name }); render(); })),
    item('Supprimer le dossier (les histoires restent)', async () => {
      for (const b of books.filter(b => b.folder === f.id)) await put('books', { ...b, folder: '' });
      await del('folders', f.id); folder = 'all'; closeSheet(); render();
    }));
}

async function bookMenu(b) {
  const folders = await all('folders');
  const move = async id => { await put('books', { ...b, folder: id }); closeSheet(); render(); };
  sheet(b.title,
    item('Classer dans…', () => sheet('Classer dans…', item('Aucun dossier', () => move(''), !b.folder),
      ...folders.map(f => item('💞 ' + f.name, () => move(f.id), b.folder === f.id)),
      item('+ Nouveau ship', () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); move(id); })))),
    item('Renommer', () => ask('Titre', b.title, async title => { await put('books', { ...b, title }); render(); })),
    item('Supprimer', () => sheet('Supprimer « ' + b.title + ' » ?',
      item('Oui, supprimer', async () => { await del('books', b.id); await del('files', b.id); closeSheet(); render(); }),
      item('Annuler', closeSheet))));
}

/* ---------- stats ---------- */
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = n => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const fmt = s => s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + String(Math.floor(s % 3600 / 60)).padStart(2, '0');
async function renderStats() {
  const [books, folders, days] = [await all('books'), await all('folders'), await all('days')];
  const by = Object.fromEntries(days.map(d => [d.id, d]));
  const active = k => by[k] && (by[k].pages > 0 || by[k].seconds >= 60);
  let streak = 0; for (let i = active(dayKey(new Date())) ? 0 : 1; active(dayKey(ago(i))); i++) streak++;
  const week = [6, 5, 4, 3, 2, 1, 0].map(i => ({ label: 'DLMMJVS'[ago(i).getDay()], s: by[dayKey(ago(i))]?.seconds || 0 }));
  const max = Math.max(60, ...week.map(w => w.s));
  const tile = (v, l) => el('div', { className: 'card' }, el('b', { textContent: v }), el('span', { textContent: l }));
  const sum = k => days.reduce((n, d) => n + (d[k] || 0), 0);
  const ships = folders.map(f => ({ name: f.name, t: books.filter(b => b.folder === f.id).reduce((n, b) => n + (b.time || 0), 0), n: books.filter(b => b.folder === f.id).length })).sort((a, b) => b.t - a.t);
  $('#home').replaceChildren(
    el('h1', { textContent: 'Tes stats' }),
    el('div', { className: 'stats' }, tile(fmt(by[dayKey(new Date())]?.seconds || 0), 'aujourd’hui'), tile(streak + ' j', 'de suite 🔥'),
      tile(fmt(sum('seconds')), 'de lecture au total'), tile(sum('pages'), 'pages tournées'),
      tile(books.filter(b => b.finished).length, 'histoires terminées'), tile(books.length, 'dans ta bibliothèque')),
    el('h2', { textContent: '7 derniers jours (minutes)' }),
    el('div', { className: 'card week' }, ...week.map(w => { const bar = el('i'); bar.style.height = (w.s / max * 75) + '%'; return el('div', {}, el('span', { textContent: Math.round(w.s / 60) }), bar, el('span', { textContent: w.label })); })),
    ships.length ? el('h2', { textContent: 'Par ship' }) : '',
    ships.length ? el('div', { className: 'card' }, ...ships.map(s => el('div', { className: 'row' }, el('span', { textContent: `💞 ${s.name} (${s.n})` }), el('b', { textContent: fmt(s.t) })))) : '');
}

/* ---------- lecteur ---------- */
let R = null, lastTouch = 0, opening = false;
const view = $('#view'), content = $('#content'), mbox = $('#measure'), mcontent = mbox.firstElementChild, pdfBox = $('#pdf');

async function openBook(id) {
  if (opening || R) return; opening = true;
  try {
    const book = await get('books', id), file = await get('files', id);
    const r = { book, urls: new Map(), ch: book.pos?.ch || 0, frac: book.pos?.frac || 0, page: 0, count: 1, counts: [], zoom: 1, token: 0 };
    $('#reader').hidden = false; $('#rtitle').textContent = book.title;
    $('#chapinfo').textContent = 'Ouverture…'; $('#totalinfo').textContent = '';
    content.replaceChildren(); pdfBox.replaceChildren();
    const isPdf = book.type === 'pdf';
    view.hidden = isPdf; mbox.hidden = isPdf; pdfBox.hidden = !isPdf;
    if (isPdf) {
      r.task = pdfjs.getDocument({ data: file.data.slice(0) }); r.pdf = await r.task.promise;
      r.page = Math.min(book.pos?.page || 0, r.pdf.numPages - 1);
      r.marks = [];
      for (const o of await r.pdf.getOutline() || []) try {
        const dest = typeof o.dest === 'string' ? await r.pdf.getDestination(o.dest) : o.dest;
        r.marks.push({ name: o.title, page: await r.pdf.getPageIndex(dest[0]) });
      } catch {}
      r.marks.sort((a, b) => a.page - b.page);
    } else {
      r.epub = await openEpub(file.data);
      r.ch = Math.min(r.ch, r.epub.spine.length - 1);
    }
    R = r; R.book.opened = Date.now(); lastTouch = Date.now();
    if (isPdf) await showPdf(); else { await showChapter(r.ch, r.frac); measureAll(); }
  } catch (err) {
    console.error(err); R = null; $('#reader').hidden = true;
    sheet('Oups', el('p', { textContent: 'Impossible d’ouvrir ce fichier.' }));
  } finally { opening = false; }
}

const columns = (c, w) => { c.style.columnWidth = w + 'px'; c.style.width = w + 'px'; };
async function fill(box, c, i) {
  const r = R, nodes = await chapterNodes(r.epub, i, r.urls);
  if (R !== r) return null;
  columns(c, box.clientWidth);
  const end = el('span', { textContent: '​' });
  c.replaceChildren(...nodes, end);
  await Promise.all([...c.querySelectorAll('img')].map(im => im.decode().catch(() => {})));
  const x = end.getBoundingClientRect().left - c.getBoundingClientRect().left;
  return Math.max(1, Math.floor((x + 2) / (box.clientWidth + 48)) + 1);
}

async function showChapter(i, frac) {
  const r = R, seq = r.seq = (r.seq || 0) + 1;
  r.busy = true;
  content.style.transform = 'none';
  const count = await fill(view, content, i);
  if (R !== r || seq !== r.seq) return;
  r.ch = i; r.count = r.counts[i] = count;
  r.page = Math.min(count - 1, Math.max(0, Math.floor(frac * count)));
  r.busy = false;
  place();
}

function place() {
  content.style.transform = `translateX(${-R.page * (view.clientWidth + 48)}px)`;
  R.frac = (R.page + .5) / R.count;
  status(); save();
}

// compte les pages de tous les chapitres en arrière-plan
async function measureAll() {
  const r = R, token = ++r.token;
  for (let i = 0; i < r.epub.spine.length; i++) {
    if (r.counts[i]) continue;
    await new Promise(ok => setTimeout(ok, 0));
    if (R !== r || token !== r.token) return;
    const n = await fill(mbox, mcontent, i);
    if (R !== r || token !== r.token) return;
    r.counts[i] = n;
  }
  mcontent.replaceChildren(); status(); save();
}

const ready = () => R.pdf ? true : R.counts.filter(Boolean).length === R.epub.spine.length;
function totals() {
  if (R.pdf) return { at: R.page + 1, total: R.pdf.numPages };
  let at = R.page + 1, total = 0;
  R.epub.spine.forEach((_, i) => { const n = R.counts[i] || 0; total += n; if (i < R.ch) at += n; });
  return { at, total };
}
function chapterName(i) { return R.epub.names[R.epub.spine[i].path] || `Partie ${i + 1}`; }

function status() {
  if (!R) return;
  let name, at, count;
  if (R.pdf) {
    const k = R.marks.findLastIndex(m => m.page <= R.page);
    const start = k < 0 ? 0 : R.marks[k].page;
    const end = R.marks.find(m => m.page > R.page)?.page ?? R.pdf.numPages;
    name = k >= 0 ? R.marks[k].name : R.marks.length ? 'Début' : 'Document';
    at = R.page - start + 1; count = end - start;
  } else { name = chapterName(R.ch); at = R.page + 1; count = R.count; }
  const left = count - at;
  $('#chapinfo').textContent = `${name} · page ${at}/${count} · ${left ? `il en reste ${left}` : 'dernière page'}`;
  const slider = $('#slider');
  if (!ready()) { $('#totalinfo').textContent = 'Calcul du nombre total de pages…'; slider.disabled = true; return; }
  const t = totals();
  slider.disabled = false; slider.max = t.total; slider.value = t.at;
  $('#totalinfo').textContent = `${t.at}/${t.total} pages · ${Math.round(t.at / t.total * 100)} %`;
}

let saving = Promise.resolve();
function save() {
  if (!R) return;
  const b = R.book;
  b.pos = R.pdf ? { page: R.page } : { ch: R.ch, frac: R.frac };
  if (ready()) { const t = totals(); b.percent = t.at / t.total * 100; if (t.at === t.total) b.finished = true; }
  const copy = { ...b };
  saving = saving.then(() => put('books', copy)).catch(console.error);
}

async function showPdf() {
  const r = R, seq = r.seq = (r.seq || 0) + 1;
  const page = await r.pdf.getPage(r.page + 1);
  const width = Math.min(pdfBox.clientWidth, 900) * r.zoom;
  const scale = width / page.getViewport({ scale: 1 }).width, dpr = Math.min(devicePixelRatio || 1, 2);
  const vp = page.getViewport({ scale: scale * dpr });
  const c = el('canvas', { width: vp.width, height: vp.height });
  c.style.width = width + 'px'; c.style.height = vp.height / dpr + 'px';
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  if (R !== r || seq !== r.seq) return;
  pdfBox.replaceChildren(c); pdfBox.scrollTo(0, 0);
  status(); save();
}

async function turn(dir) {
  if (!R || R.busy) return;
  lastTouch = Date.now();
  if (R.pdf) {
    const n = R.page + dir; if (n < 0 || n >= R.pdf.numPages) return;
    R.page = n; await showPdf();
  } else if (R.page + dir >= 0 && R.page + dir < R.count) { R.page += dir; place(); }
  else if (R.ch + dir >= 0 && R.ch + dir < R.epub.spine.length) await showChapter(R.ch + dir, dir > 0 ? 0 : .9999);
  else return;
  if (dir > 0) bump(0, 1);
}

async function goTo(n) {
  if (R.pdf) { R.page = n - 1; return showPdf(); }
  let i = 0; while (i < R.counts.length - 1 && n > R.counts[i]) n -= R.counts[i++];
  await showChapter(i, (n - .5) / R.counts[i]);
}
$('#slider').oninput = e => { if (R) $('#totalinfo').textContent = `Aller à la page ${e.target.value}/${e.target.max}`; };
$('#slider').onchange = e => R && goTo(+e.target.value);

let start = null;
$('#stage').addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY }; });
$('#stage').addEventListener('pointerup', e => {
  if (!start) return;
  const dx = e.clientX - start.x, dy = e.clientY - start.y; start = null;
  lastTouch = Date.now();
  const zoomed = R?.pdf && R.zoom > 1;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) { if (!zoomed) turn(dx < 0 ? 1 : -1); return; }
  if (Math.abs(dx) > 8 || Math.abs(dy) > 8 || e.target.closest('a')) return;
  turn(e.clientX < innerWidth * .3 ? -1 : 1);
});
document.addEventListener('keydown', e => { if (e.key === 'ArrowRight') turn(1); if (e.key === 'ArrowLeft') turn(-1); });
content.addEventListener('click', e => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); } });

$('#back').onclick = async () => {
  if (!R) return;
  save();
  const r = R; R = null;
  r.urls.forEach(URL.revokeObjectURL); r.task?.destroy();
  content.replaceChildren(); mcontent.replaceChildren(); pdfBox.replaceChildren();
  $('#reader').hidden = true;
  await saving; render();
};

$('#toc').onclick = () => {
  if (!R) return;
  const jump = fn => async () => { closeSheet(); await fn(); };
  const list = R.pdf ? R.marks.map(m => item(`${m.name} · p. ${m.page + 1}`, jump(() => { R.page = m.page; return showPdf(); })))
    : R.epub.spine.map((_, i) => item(chapterName(i) + (R.counts[i] ? ` · ${R.counts[i]} p.` : ''), jump(() => showChapter(i, 0)), i === R.ch));
  sheet('Chapitres', ...(list.length ? list : [el('p', { textContent: 'Ce PDF n’a pas de sommaire.' })]));
};

async function relayout() {
  if (!R) return;
  if (R.pdf) return showPdf();
  R.counts = []; R.token++;
  await showChapter(R.ch, R.frac); measureAll();
}
function options() {
  const themes = el('div', { className: 'themes' }, ...[['sepia', 'Sépia'], ['dark', 'Sombre'], ['light', 'Clair']].map(([id, label]) =>
    el('button', { className: theme === id ? 'on' : '', textContent: label, onclick: () => { theme = id; pref('theme', id); applyLook(); options(); } })));
  const size = d => () => {
    if (R.pdf) R.zoom = Math.min(3, Math.max(1, R.zoom + d * .25));
    else { fontSize = Math.min(30, Math.max(14, fontSize + d)); pref('fs', fontSize); applyLook(); }
    relayout();
  };
  sheet('Affichage', themes, el('div', { className: 'themes' },
    el('button', { textContent: R.pdf ? '− Zoom' : 'A −', onclick: size(-1) }), el('button', { textContent: R.pdf ? '+ Zoom' : 'A +', onclick: size(1) })));
}
$('#opts').onclick = () => R && options();

let resizeTimer, lastSize = `${innerWidth}x${innerHeight}`;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { const s = `${innerWidth}x${innerHeight}`; if (s !== lastSize) { lastSize = s; relayout(); } }, 250); });

// temps de lecture : compté tant que la lecture est ouverte, visible et active
async function bump(seconds, pages) {
  const id = dayKey(new Date());
  await run('days', 'readwrite', s => { const q = s.get(id); q.onsuccess = () => { const d = q.result || { id, seconds: 0, pages: 0 }; d.seconds += seconds; d.pages += pages; s.put(d); }; return q; });
}
setInterval(() => {
  if (!R || document.hidden || Date.now() - lastTouch > 180000) return;
  R.book.time = (R.book.time || 0) + 5; bump(5, 0); save();
}, 5000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
render();
