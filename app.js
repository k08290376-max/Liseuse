import * as pdfjs from './pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';

const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };

/* ---------- stockage ---------- */
const db = await new Promise((ok, ko) => {
  const r = indexedDB.open('liseuse', 2);
  r.onupgradeneeded = () => { for (const s of ['books', 'files', 'folders', 'days', 'pending']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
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
let S = { theme: pref('theme') || 'sepia', fs: +pref('fs') || 19, mode: 'slide', font: 'noto', weight: 0, lh: 150, align: 'left', hyphen: false, margins: true, dim: 100, wake: true, goal: 20, rate: 1, voice: '' };
const VERSION = 4;
try { Object.assign(S, JSON.parse(pref('settings') || '{}')); } catch {}
const FONTS = { noto: ['Serif classique', '"Noto Serif",Georgia,serif'], newyork: ['New York', 'ui-serif,"New York",serif'], palatino: ['Palatino', 'Palatino,"Palatino Linotype",serif'], charter: ['Charter', 'Charter,Georgia,serif'], system: ['Sans (iPhone)', '-apple-system,system-ui,sans-serif'], avenir: ['Avenir', '"Avenir Next",Avenir,sans-serif'] };
function applyLook() {
  const root = document.documentElement;
  root.dataset.theme = S.theme;
  const vars = { '--fs': S.fs + 'px', '--lh': S.lh / 100, '--align': S.align, '--font': FONTS[S.font][1], '--stroke': S.weight * .12 + 'px', '--margin': (S.margins ? 28 : 10) + 'px' };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  $('#content').classList.toggle('hy', S.hyphen); $('#measure').firstElementChild.classList.toggle('hy', S.hyphen);
  $('#shade').style.opacity = (100 - S.dim) / 130;
  $('#dim').value = S.dim;
  $('meta[name=theme-color]').content = S.theme === 'dark' ? '#1c2427' : '#005c75';
}
const saveSettings = () => pref('settings', JSON.stringify(S));
applyLook();

/* ---------- feuilles (menus) ---------- */
function sheet(title, ...nodes) { $('#sheet').className = ''; $('#panel').replaceChildren(el('h3', { textContent: title }), ...nodes); $('#sheet').hidden = false; }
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

let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 1800); }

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
  return { zip, spine, names, cover, title: tags(opf, 'title')[0]?.textContent.trim(), lang: tags(opf, 'language')[0]?.textContent.trim(), desc: tags(opf, 'description')[0]?.textContent.trim(), subjects: tags(opf, 'subject').map(n => n.textContent.trim()).filter(Boolean), author: tags(opf, 'creator')[0]?.textContent.trim() };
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
      book.key = `${type}:${data.byteLength}`;
      const pend = await get('pending', book.key);
      if (pend) { await applyRecord(book, pend.rec); await del('pending', book.key); }
      await put('files', { id: book.id, data });
      await put('books', book);
    } catch (err) { console.error(err); failed.push(f.name); }
  }
  closeSheet(); await render();
  if (failed.length) sheet('Impossible d’importer', ...failed.map(n => el('p', { textContent: n })));
};

/* ---------- accueil ---------- */
let tab = 'library', folder = 'all', coverUrls = [], selected = null;
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => {
  tab = b.dataset.tab; selected = null; document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b)); render();
});
async function render() { $('#selbar').hidden = true; $('#tabs').hidden = false; tab === 'library' ? await renderLibrary() : await renderStats(); }

function coverImg(b) {
  if (!b.cover) return el('b', { textContent: b.title });
  const u = URL.createObjectURL(b.cover); coverUrls.push(u); return el('img', { src: u, alt: '', loading: 'lazy' });
}
function bookNode(b) {
  const c = el('button', { className: 'cover' + (selected?.has(b.id) ? ' sel' : ''), ariaLabel: b.title }, coverImg(b));
  c.onclick = () => {
    if (selected) { selected.has(b.id) ? selected.delete(b.id) : selected.add(b.id); c.classList.toggle('sel'); selBar(); }
    else b.opened ? openBook(b.id) : preview(b.id);
  };
  return el('div', { className: 'book' }, c,
    el('div', { className: 'name', textContent: b.title }),
    el('div', { className: 'meta' }, el('span', { textContent: b.finished ? 'Terminé ✓' : b.opened ? Math.round(b.percent) + ' %' : 'Nouveau' }),
      selected ? '' : el('button', { textContent: '⋯', ariaLabel: 'Options', onclick: () => bookMenu(b) })));
}

let shownIds = [], query = '', statusFilter = 'all', sortBy = 'recent';
const SORTS = { recent: ['Récentes', (a, b) => (b.opened || b.added) - (a.opened || a.added)], added: ['Dernières ajoutées', (a, b) => b.added - a.added], title: ['Titre A-Z', (a, b) => a.title.localeCompare(b.title)], author: ['Auteur A-Z', (a, b) => (a.author || '').localeCompare(b.author || '')], progress: ['Progression', (a, b) => (b.percent || 0) - (a.percent || 0)] };
const STATES = { all: 'Toutes', new: 'Non lues', reading: 'En cours', done: 'Terminées' };
const stateOf = b => b.finished ? 'done' : b.opened ? 'reading' : 'new';
const markRead = (b, read) => read ? { ...b, finished: true, percent: 100, opened: b.opened || Date.now() } : { ...b, finished: false, percent: 0, opened: 0, pos: undefined };

async function renderLibrary() {
  const [books, folders] = [await all('books'), await all('folders')];
  folders.sort((a, b) => a.name.localeCompare(b.name));
  if (!['all', 'none'].includes(folder) && !folders.some(f => f.id === folder)) folder = 'all';
  const inFolder = b => folder === 'all' || (folder === 'none' ? !folders.some(f => f.id === b.folder) : b.folder === folder);
  const inScope = books.filter(inFolder);
  const chip = (id, label) => el('button', { className: 'chip' + (folder === id ? ' on' : ''), textContent: label, onclick: () => { folder = id; render(); } });
  const current = folders.find(f => f.id === folder);
  const gridBox = el('div');
  const paint = () => {
    coverUrls.forEach(URL.revokeObjectURL); coverUrls = [];
    const q = query.trim().toLowerCase();
    const shown = inScope.filter(b => statusFilter === 'all' || stateOf(b) === statusFilter)
      .filter(b => !q || [b.title, b.author, ...(b.info?.tags || [])].join(' ').toLowerCase().includes(q)).sort(SORTS[sortBy][1]);
    shownIds = shown.map(b => b.id);
    const last = !selected && !q && statusFilter === 'all' && folder === 'all' && books.filter(b => b.opened && !b.finished).sort((a, b) => b.opened - a.opened)[0];
    gridBox.replaceChildren(
      last ? el('div', {}, el('h2', { textContent: 'Reprendre' }), el('div', { className: 'grid' }, bookNode(last))) : '',
      last ? el('h2', { textContent: 'Toutes les histoires' }) : '',
      shown.length ? el('div', { className: 'grid' }, ...shown.map(bookNode))
        : el('p', { className: 'empty', textContent: inScope.length ? 'Aucune histoire ne correspond 🔎' : 'Rien ici pour l’instant ☕ Touche « + Importer » pour ajouter tes EPUB et PDF.' }));
  };
  const search = el('input', { type: 'search', placeholder: 'Rechercher une histoire…', value: query, ariaLabel: 'Rechercher', oninput: () => { query = search.value; paint(); } });
  const pick = (opts, cur, set, label) => { const sel = el('select', { ariaLabel: label, onchange: () => { set(sel.value); paint(); } }, ...Object.entries(opts).map(([v, t]) => el('option', { value: v, textContent: Array.isArray(t) ? t[0] : t }))); sel.value = cur; return sel; };
  $('#home').replaceChildren(
    el('div', { className: 'top' }, el('h1', { textContent: 'Bibliothèque' }), el('button', { className: 'pill', textContent: '+ Importer', onclick: () => $('#file').click() })),
    el('div', { className: 'chips' }, chip('all', 'Tout'), chip('none', 'Non classées'), ...folders.map(f => chip(f.id, '💞 ' + f.name)),
      el('button', { className: 'chip', textContent: '+ Ship', onclick: () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); folder = id; render(); }) })),
    el('div', { className: 'filters' }, search, pick(STATES, statusFilter, v => { statusFilter = v; }, 'Statut'), pick(SORTS, sortBy, v => { sortBy = v; }, 'Tri')),
    el('div', { className: 'tools' },
      current ? el('button', { className: 'chip', textContent: '✏️ Gérer ce dossier', onclick: () => folderMenu(current, books) }) : '',
      inScope.length && !selected ? el('button', { className: 'chip', textContent: '☑️ Sélectionner', onclick: () => { selected = new Set(); render(); } }) : ''),
    gridBox);
  paint();
  if (selected) selBar();
}

/* sélection multiple */
function selBar() {
  const bar = $('#selbar'), n = selected.size;
  const btn = (t, onclick) => el('button', { textContent: t, onclick });
  const done = () => { selected = null; closeSheet(); render(); };
  const chosen = async () => (await all('books')).filter(b => selected.has(b.id));
  const move = async id => { for (const b of await chosen()) await put('books', { ...b, folder: id }); done(); };
  bar.replaceChildren(el('b', { textContent: `${n} sélectionnée${n > 1 ? 's' : ''}` }),
    btn('Tout', () => { const every = shownIds.every(id => selected.has(id)); selected = new Set(every ? [] : shownIds); render(); }),
    btn('Classer dans…', async () => {
      if (!selected.size) return;
      const folders = await all('folders');
      sheet('Classer dans…', item('Aucun dossier', () => move('')), ...folders.map(f => item('💞 ' + f.name, () => move(f.id))),
        item('+ Nouveau ship', () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); move(id); })));
    }),
    btn('Marquer lues', async () => { if (!selected.size) return; for (const b of await chosen()) await put('books', markRead(b, true)); done(); }),
    btn('Supprimer', () => selected.size && sheet(`Supprimer ${selected.size} histoire(s) ?`,
      item('Oui, supprimer', async () => { for (const id of selected) { await del('books', id); await del('files', id); } done(); }),
      item('Annuler', closeSheet))),
    btn('Terminé', done));
  bar.hidden = false; $('#tabs').hidden = true;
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
    item('Aperçu', () => preview(b.id)),
    item('Classer dans…', () => sheet('Classer dans…', item('Aucun dossier', () => move(''), !b.folder),
      ...folders.map(f => item('💞 ' + f.name, () => move(f.id), b.folder === f.id)),
      item('+ Nouveau ship', () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); move(id); })))),
    item(b.finished ? 'Marquer comme non lu (retour au début)' : 'Marquer comme lu', async () => { await put('books', markRead(b, !b.finished)); closeSheet(); render(); }),
    item('Renommer', () => ask('Titre', b.title, async title => { await put('books', { ...b, title }); render(); })),
    item('Supprimer', () => sheet('Supprimer « ' + b.title + ' » ?',
      item('Oui, supprimer', async () => { await del('books', b.id); await del('files', b.id); closeSheet(); render(); }),
      item('Annuler', closeSheet))));
}

/* ---------- aperçu ---------- */
const plain = html => xml((html || '').replace(/<\/(p|div)>|<br\s*\/?>/gi, '$&\n'), 'text/html').body.textContent.replace(/\n\s*\n+/g, '\n\n').trim();
const clip = (t, n) => t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t;
async function readInfo(b) {
  const { data } = await get('files', b.id);
  if (b.type === 'pdf') {
    const task = pdfjs.getDocument({ data: data.slice(0) }), pdf = await task.promise;
    const meta = (await pdf.getMetadata().catch(() => ({}))).info || {};
    let text = '';
    for (let i = 1; i <= Math.min(5, pdf.numPages) && text.length < 700; i++) text += (await (await pdf.getPage(i)).getTextContent()).items.map(x => x.str).join(' ') + ' ';
    const info = { pages: pdf.numPages, summary: meta.Subject || '', tags: (meta.Keywords || '').split(/[,;]/).map(t => t.trim()).filter(Boolean), author: meta.Author || '', excerpt: clip(text.trim(), 700), fields: [] };
    await task.destroy(); return info;
  }
  const ep = await openEpub(data);
  const info = { summary: plain(ep.desc), tags: ep.subjects, author: ep.author || '', lang: ep.lang || '', fields: [], excerpt: '', words: 0, chapters: 0 };
  for (let i = 0; i < ep.spine.length; i++) {
    const doc = xml(await ep.zip.file(ep.spine[i].path)?.async('string') || '', 'text/html');
    const body = doc.body; let preface = false;
    if (i < 3) {
      for (const dt of body.querySelectorAll('dt')) {
        const dd = dt.nextElementSibling, k = dt.textContent.replace(/:\s*$/, '').trim();
        if (dd?.tagName === 'DD' && k && !info.fields.some(f => f[0] === k)) { info.fields.push([k, dd.textContent.replace(/\s+/g, ' ').trim()]); preface = true; }
      }
      const head = [...body.querySelectorAll('p,h2,h3')].find(n => /^(summary|résumé)\s*:?$/i.test(n.textContent.trim()));
      if (head?.nextElementSibling && !info.summary) info.summary = plain(head.nextElementSibling.innerHTML);
    }
    const words = body.textContent.split(/\s+/).filter(Boolean).length;
    info.words += words;
    if (!preface && words > 80) {
      info.chapters++;
      if (!info.excerpt) info.excerpt = clip([...body.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean).join('\n\n') || body.textContent.trim(), 700);
    }
  }
  return info;
}

async function preview(id) {
  const b = await get('books', id);
  sheet('Aperçu…');
  try { if (!b.info) { b.info = await readInfo(b); await put('books', b); } }
  catch (err) { console.error(err); sheet('Oups', el('p', { textContent: 'Aperçu impossible pour ce fichier.' })); return; }
  const i = b.info;
  const facts = [i.author && '✍️ ' + i.author, i.words && `📝 ${i.words.toLocaleString('fr-FR')} mots · environ ${fmt(i.words / 230 * 60)} de lecture`, i.chapters && `📑 ${i.chapters} chapitre${i.chapters > 1 ? 's' : ''}`, i.pages && `📄 ${i.pages} pages`, i.lang && '🌍 ' + i.lang.toUpperCase(), b.opened && `🔖 ${Math.round(b.percent)} % lu`].filter(Boolean);
  const section = (t, v) => v ? [el('h4', { textContent: t }), el('p', { className: 'text', textContent: v })] : [];
  sheet(b.title,
    el('div', { className: 'head' }, el('div', { className: 'cover' }, coverImg(b)), el('div', { className: 'facts' }, ...facts.map(f => el('div', { textContent: f })))),
    R ? '' : el('button', { className: 'pill wide', textContent: b.opened ? 'Reprendre' : 'Lire', onclick: () => { closeSheet(); openBook(b.id); } }),
    ...i.fields.map(([k, v]) => el('p', { className: 'facts' }, el('b', { textContent: k + ' : ' }), v)),
    i.tags.length ? el('div', { className: 'tags' }, ...i.tags.map(t => el('span', { textContent: t }))) : '',
    ...section('Résumé', i.summary), ...section('Début de l’histoire', i.excerpt));
  $('#panel').scrollTop = 0;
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
  const today = by[dayKey(new Date())]?.seconds || 0, goal = S.goal || 20, pct = Math.min(100, today / 60 / goal * 100);
  const fill = el('i'); fill.style.width = pct + '%';
  const goalCard = el('button', { className: 'card goal', onclick: () => ask('Objectif quotidien (en minutes)', String(goal), v => { const n = parseInt(v, 10); if (n > 0 && n < 1000) { S.goal = n; saveSettings(); } renderStats(); }) },
    el('div', { className: 'row' }, el('span', { textContent: pct >= 100 ? 'Objectif du jour atteint 🎉' : 'Objectif du jour (touche pour changer)' }), el('b', { textContent: `${Math.floor(today / 60)} / ${goal} min` })),
    el('div', { className: 'bar' }, fill));
  $('#home').replaceChildren(
    el('h1', { textContent: 'Tes stats' }), goalCard,
    el('div', { className: 'stats' }, tile(fmt(by[dayKey(new Date())]?.seconds || 0), 'aujourd’hui'), tile(streak + ' j', 'de suite 🔥'),
      tile(fmt(sum('seconds')), 'de lecture au total'), tile(sum('pages'), 'pages tournées'),
      tile(books.filter(b => b.finished).length, 'histoires terminées'), tile(books.length, 'dans ta bibliothèque')),
    el('h2', { textContent: '7 derniers jours (minutes)' }),
    el('div', { className: 'card week' }, ...week.map(w => { const bar = el('i'); bar.style.height = (w.s / max * 75) + '%'; return el('div', {}, el('span', { textContent: Math.round(w.s / 60) }), bar, el('span', { textContent: w.label })); })),
    ships.length ? el('h2', { textContent: 'Par ship' }) : '',
    ships.length ? el('div', { className: 'card' }, ...ships.map(s => el('div', { className: 'row' }, el('span', { textContent: `💞 ${s.name} (${s.n})` }), el('b', { textContent: fmt(s.t) })))) : '',
    el('h2', { textContent: 'Sauvegarde' }),
    el('div', { className: 'card' }, el('p', { className: 'small', textContent: 'Un fichier avec tes dossiers, ta progression, tes stats, marque-pages et surlignages. Tes histoires restent dans Fichiers : après une restauration, réimporte-les et tout se remet en place.' }),
      el('div', { className: 'tools2' }, el('button', { className: 'pill', textContent: 'Sauvegarder', onclick: exportBackup }), el('button', { className: 'chip', textContent: 'Restaurer', onclick: () => $('#restore').click() }))),
    el('p', { className: 'small center', textContent: 'Liseuse v' + VERSION }));
}

/* ---------- lecteur ---------- */
let R = null, lastTouch = 0, opening = false;
const view = $('#view'), content = $('#content'), mbox = $('#measure'), mcontent = mbox.firstElementChild, pdfBox = $('#pdf');
const scrolling = () => S.mode === 'scroll';
const bars = show => { $('#top').hidden = $('#bottom').hidden = !show; };

async function openBook(id) {
  if (opening || R) return; opening = true;
  try {
    const book = await get('books', id), file = await get('files', id);
    const r = { book, urls: new Map(), ch: book.pos?.ch || 0, frac: book.pos?.frac || 0, page: 0, count: 1, counts: [], zoom: 1, token: 0, seq: 0, busy: true };
    $('#reader').hidden = false; bars(false); applyLook();
    $('#rtitle').textContent = book.title; $('#rauthor').textContent = book.author; $('#rsection').textContent = '';
    $('#mini').textContent = 'Ouverture…'; $('#totalinfo').textContent = $('#chapinfo').textContent = '';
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
      content.lang = mcontent.lang = r.epub.lang || 'en';
    }
    R = r; R.book.opened = Date.now(); lastTouch = Date.now();
    wake();
    await layout();
  } catch (err) {
    console.error(err); R = null; $('#reader').hidden = true;
    sheet('Oups', el('p', { textContent: 'Impossible d’ouvrir ce fichier.' }));
  } finally { opening = false; }
}

// (re)construit l'affichage selon le mode choisi, sans perdre la position
async function layout() {
  if (!R) return;
  const r = R; r.token++; r.counts = [];
  view.classList.toggle('scroll', scrolling()); view.classList.remove('slide');
  view.scrollTop = 0;
  if (r.pdf) return showPdf();
  if (scrolling()) return showScroll();
  await showChapter(r.ch, r.frac); measureAll();
}

const end = () => el('span', { textContent: '​' });
async function fill(box, c, i) {
  const r = R, nodes = await chapterNodes(r.epub, i, r.urls);
  if (R !== r) return null;
  c.style.width = c.style.columnWidth = box.clientWidth + 'px';
  const marker = end();
  c.replaceChildren(...nodes, marker);
  await Promise.all([...c.querySelectorAll('img')].map(im => im.decode().catch(() => {})));
  const x = marker.getBoundingClientRect().left - c.getBoundingClientRect().left;
  const pages = Math.max(1, Math.floor((x + 2) / (box.clientWidth + 48)) + 1);
  if (c === content) applyHighlights(content, i);
  return pages;
}

async function showChapter(i, frac) {
  const r = R, seq = ++r.seq;
  r.busy = true; view.classList.remove('slide'); view.scrollLeft = 0;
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

// défilement : tous les chapitres à la suite
async function showScroll() {
  const r = R, seq = ++r.seq;
  r.busy = true;
  content.style.transform = 'none'; content.style.width = content.style.columnWidth = '';
  const sections = [];
  for (let i = 0; i < r.epub.spine.length; i++) {
    sections.push(el('section', {}, ...await chapterNodes(r.epub, i, r.urls)));
    if (R !== r || seq !== r.seq) return;
  }
  content.replaceChildren(...sections);
  sections.forEach((sec, i) => applyHighlights(sec, i));
  await Promise.all([...content.querySelectorAll('img')].map(im => im.decode().catch(() => {})));
  if (R !== r || seq !== r.seq) return;
  const s = sections[r.ch];
  view.scrollTop = s.offsetTop + r.frac * s.offsetHeight;
  r.busy = false; r.lastAt = null;
  scrolled();
}

function scrollState() {
  const top = view.scrollTop, h = view.clientHeight, sections = [...content.children];
  let ch = 0; while (ch + 1 < sections.length && sections[ch + 1].offsetTop <= top + 4) ch++;
  const s = sections[ch], bottom = top + h >= view.scrollHeight - 4;
  const total = Math.max(1, Math.ceil(view.scrollHeight / h)), count = Math.max(1, Math.ceil(s.offsetHeight / h));
  return { ch, total, count, frac: Math.max(0, (top - s.offsetTop) / s.offsetHeight), at: bottom ? total : Math.min(total, Math.floor((top + 4) / h) + 1), page: bottom && ch === sections.length - 1 ? count - 1 : Math.min(count - 1, Math.max(0, Math.floor((top - s.offsetTop + 4) / h))) };
}
let saveTimer;
function scrolled() {
  if (!R || R.busy) return;
  lastTouch = Date.now();
  if (R.pdf) {
    const mid = pdfBox.scrollTop + pdfBox.clientHeight / 2;
    const k = [...pdfBox.children].findLastIndex(d => d.offsetTop <= mid);
    const bottom = pdfBox.scrollTop + pdfBox.clientHeight >= pdfBox.scrollHeight - 4;
    R.page = bottom ? R.pdf.numPages - 1 : Math.max(0, k);
  } else {
    const st = scrollState(); R.ch = st.ch; R.frac = st.frac; R.page = st.page; R.count = st.count;
  }
  const at = totals().at;
  if (R.lastAt != null && at > R.lastAt && at - R.lastAt <= 2) bump(0, at - R.lastAt);
  R.lastAt = at;
  status(); clearTimeout(saveTimer); saveTimer = setTimeout(save, 300);
}
view.addEventListener('scroll', () => scrolling() && scrolled(), { passive: true });
pdfBox.addEventListener('scroll', () => scrolling() && scrolled(), { passive: true });

// compte les pages de tous les chapitres en arrière-plan
async function measureAll() {
  const r = R; if (!r || r.pdf || scrolling()) return;
  const token = r.token;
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

const ready = () => R.pdf || scrolling() ? true : R.counts.filter(Boolean).length === R.epub.spine.length;
function totals() {
  if (R.pdf) return { at: R.page + 1, total: R.pdf.numPages };
  if (scrolling()) { const { at, total } = scrollState(); return { at, total }; }
  let at = R.page + 1, total = 0;
  R.epub.spine.forEach((_, i) => { const n = R.counts[i] || 0; total += n; if (i < R.ch) at += n; });
  return { at, total };
}
function chapterName(i) { return R.epub.names[R.epub.spine[i].path] || `Partie ${i + 1}`; }

function status() {
  if (!R) return;
  refreshMark();
  let name, at, count;
  if (R.pdf) {
    const k = R.marks.findLastIndex(m => m.page <= R.page);
    const start = k < 0 ? 0 : R.marks[k].page;
    const stop = R.marks.find(m => m.page > R.page)?.page ?? R.pdf.numPages;
    name = k >= 0 ? R.marks[k].name : R.marks.length ? 'Début' : 'Document';
    at = R.page - start + 1; count = stop - start;
  } else { name = chapterName(R.ch); at = R.page + 1; count = R.count; }
  const left = Math.max(0, count - at);
  const chap = `page ${at}/${count} · ${left ? `il en reste ${left}` : 'dernière page'}`;
  $('#chapinfo').textContent = `Chapitre : ${chap}`;
  const slider = $('#slider');
  if (!ready()) {
    $('#totalinfo').textContent = 'Calcul des pages…'; slider.disabled = true;
    $('#rsection').textContent = `Section : ${name}`; $('#mini').textContent = `${name} · ${chap}`; return;
  }
  const t = totals();
  slider.disabled = false; slider.max = t.total; slider.value = t.at;
  $('#totalinfo').textContent = `${t.at}/${t.total} · ${Math.round(t.at / t.total * 100)} %`;
  $('#rsection').textContent = `Section : ${name} – page ${t.at}/${t.total}`;
  $('#mini').textContent = `${chap}  |  ${t.at}/${t.total}`;
}

let saving = Promise.resolve();
function save() {
  if (!R || R.busy && !R.pdf) return;
  const b = R.book;
  b.pos = R.pdf ? { page: R.page } : { ch: R.ch, frac: R.frac };
  if (ready()) { const t = totals(); b.percent = t.at / t.total * 100; if (t.at === t.total) b.finished = true; }
  const copy = { ...b };
  saving = saving.then(() => put('books', copy)).catch(console.error);
}

/* PDF : une page à la fois (glissement) ou toutes à la suite (défilement) */
async function drawPage(box, n, width) {
  const r = R, page = await r.pdf.getPage(n + 1);
  const scale = width / page.getViewport({ scale: 1 }).width, dpr = Math.min(devicePixelRatio || 1, 2);
  const vp = page.getViewport({ scale: scale * dpr });
  const c = el('canvas', { width: vp.width, height: vp.height });
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  if (R !== r) return;
  box.style.aspectRatio = `${vp.width}/${vp.height}`; box.replaceChildren(c);
}
let observer;
async function showPdf() {
  const r = R, seq = ++r.seq;
  r.busy = true; observer?.disconnect();
  const width = Math.min(pdfBox.clientWidth, 900) * r.zoom;
  const first = (await r.pdf.getPage(1)).getViewport({ scale: 1 });
  if (R !== r || seq !== r.seq) return;
  const holder = () => { const d = el('div', { className: 'pg' }); d.style.width = width + 'px'; d.style.aspectRatio = `${first.width}/${first.height}`; return d; };
  if (!scrolling()) {
    const d = holder();
    await drawPage(d, r.page, width);
    if (R !== r || seq !== r.seq) return;
    pdfBox.replaceChildren(d); pdfBox.scrollTo(0, 0); r.busy = false;
    status(); save(); return;
  }
  const pages = Array.from({ length: r.pdf.numPages }, holder);
  pdfBox.replaceChildren(...pages);
  observer = new IntersectionObserver(entries => entries.forEach(e => {
    const d = e.target;
    if (!e.isIntersecting) { d.replaceChildren(); delete d.dataset.on; }
    else if (!d.dataset.on) { d.dataset.on = 1; drawPage(d, pages.indexOf(d), width).catch(console.error); }
  }), { root: pdfBox, rootMargin: '150% 0px' });
  pages.forEach(p => observer.observe(p));
  pdfBox.scrollTop = pages[r.page].offsetTop; r.busy = false; r.lastAt = null;
  scrolled();
}

async function turn(dir) {
  if (!R || R.busy || scrolling()) return;
  lastTouch = Date.now();
  if (R.pdf) {
    const n = R.page + dir; if (n < 0 || n >= R.pdf.numPages) return;
    R.page = n; await showPdf();
  } else if (R.page + dir >= 0 && R.page + dir < R.count) { view.classList.add('slide'); R.page += dir; place(); }
  else if (R.ch + dir >= 0 && R.ch + dir < R.epub.spine.length) await showChapter(R.ch + dir, dir > 0 ? 0 : .9999);
  else return;
  if (dir > 0) bump(0, 1);
}

async function goTo(n) {
  if (scrolling()) { const box = R.pdf ? pdfBox : view; box.scrollTop = R.pdf ? box.children[n - 1].offsetTop : (n - 1) * view.clientHeight; return scrolled(); }
  if (R.pdf) { R.page = n - 1; return showPdf(); }
  let i = 0; while (i < R.counts.length - 1 && n > R.counts[i]) n -= R.counts[i++];
  await showChapter(i, (n - .5) / R.counts[i]);
}
async function goChapter(i) {
  if (!scrolling()) return showChapter(i, 0);
  view.scrollTop = content.children[i].offsetTop; scrolled();
}
async function goPdfPage(p) {
  if (!scrolling()) { R.page = p; return showPdf(); }
  pdfBox.scrollTop = pdfBox.children[p].offsetTop; scrolled();
}
$('#slider').oninput = e => { if (R) $('#totalinfo').textContent = `Aller à ${e.target.value}/${e.target.max}`; };
$('#slider').onchange = e => R && goTo(+e.target.value);

let start = null;
$('#stage').addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY }; });
$('#stage').addEventListener('pointercancel', () => { start = null; });
$('#stage').addEventListener('pointerup', e => {
  if (!start || !R) return;
  const dx = e.clientX - start.x, dy = e.clientY - start.y; start = null;
  lastTouch = Date.now();
  if (hasSel()) return;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) { if (!(R.pdf && R.zoom > 1)) turn(dx < 0 ? 1 : -1); return; }
  if (Math.abs(dx) > 8 || Math.abs(dy) > 8 || e.target.closest('a')) return;
  const hl = e.target.closest?.('mark.hl'); if (hl) return editNote(hl.dataset.id);
  if (!$('#top').hidden) return bars(false);
  const x = e.clientX / innerWidth;
  if (!scrolling() && x < .3) turn(-1); else if (!scrolling() && x > .7) turn(1); else bars(true);
});
document.addEventListener('keydown', e => { if (e.key === 'ArrowRight') turn(1); if (e.key === 'ArrowLeft') turn(-1); });
content.addEventListener('click', e => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); } });

$('#back').onclick = async () => {
  if (!R) return;
  stopTts(); unwake(); clearSel();
  clearTimeout(saveTimer); save();
  const r = R; R = null; observer?.disconnect();
  r.urls.forEach(URL.revokeObjectURL); r.task?.destroy();
  content.replaceChildren(); mcontent.replaceChildren(); pdfBox.replaceChildren();
  $('#reader').hidden = true;
  await saving; render();
};
$('#full').onclick = () => bars(false);
$('#about').onclick = () => R && preview(R.book.id);
$('#dim').oninput = e => { S.dim = +e.target.value; applyLook(); saveSettings(); };

/* recherche dans l'histoire */
function textNodes(root) { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), out = []; while (w.nextNode()) out.push(w.currentNode); return out; }
function occurrences(root, q) {
  const hits = [];
  for (const node of textNodes(root)) { const low = node.data.toLowerCase(); for (let k = low.indexOf(q); k >= 0; k = low.indexOf(q, k + q.length)) hits.push({ node, k }); }
  return hits;
}
async function search(q) {
  const r = R; q = q.toLowerCase(); sheet('Recherche…');
  const results = [];
  if (r.pdf) {
    for (let p = 0; p < r.pdf.numPages && results.length < 100; p++) {
      const t = (await (await r.pdf.getPage(p + 1)).getTextContent()).items.map(x => x.str).join(' '), k = t.toLowerCase().indexOf(q);
      if (k >= 0) results.push(item(`p. ${p + 1} · …${t.slice(Math.max(0, k - 30), k + 60)}…`, () => { closeSheet(); bars(false); goPdfPage(p); }));
    }
  } else {
    for (let i = 0; i < r.epub.spine.length && results.length < 100; i++) {
      const box = el('div', {}, ...await chapterNodes(r.epub, i, r.urls));
      occurrences(box, q).slice(0, 100 - results.length).forEach(({ node, k }, n) =>
        results.push(item(`${chapterName(i)} · …${node.data.slice(Math.max(0, k - 30), k + 60)}…`, () => jumpTo(i, q, n))));
    }
  }
  if (R === r) sheet(`${results.length} résultat(s)`, ...results);
}
async function jumpTo(i, q, n) {
  closeSheet(); bars(false);
  await goChapter(i);
  const root = scrolling() ? content.children[i] : content, hit = occurrences(root, q)[n];
  if (!hit) return;
  const range = document.createRange(); range.setStart(hit.node, hit.k); range.setEnd(hit.node, hit.k + q.length);
  const rect = range.getBoundingClientRect();
  if (scrolling()) { view.scrollTop += rect.top - view.getBoundingClientRect().top - 40; scrolled(); }
  else { R.page = Math.min(R.count - 1, Math.max(0, Math.floor((rect.left - content.getBoundingClientRect().left) / (view.clientWidth + 48)))); place(); }
}
$('#find').onclick = () => R && ask('Rechercher dans l’histoire', '', search);

/* réglages */
let layoutTimer;
const relayout = () => { clearTimeout(layoutTimer); layoutTimer = setTimeout(layout, 200); };
function options() {
  if (!R) return;
  bars(false);
  const change = (key, value, reflow) => { S[key] = value; applyLook(); saveSettings(); if (reflow) relayout(); };
  const row = (label, ...ctrl) => el('div', { className: 'set' }, el('label', { textContent: label }), el('span', {}, ...ctrl));
  const wide = (label, ctrl) => el('div', { className: 'set' }, el('label', { textContent: label }), ctrl);
  const select = (key, opts, reflow) => { const s = el('select', { ariaLabel: key, onchange: () => change(key, s.value, reflow) }, ...opts.map(([v, t]) => el('option', { value: v, textContent: t }))); s.value = S[key]; return s; };
  const stepper = (key, step, min, max, show) => {
    const out = el('output', { textContent: show(S[key]) });
    const b = d => el('button', { textContent: d < 0 ? '−' : '+', ariaLabel: key + d, onclick: () => { change(key, Math.min(max, Math.max(min, S[key] + d * step)), true); out.textContent = show(S[key]); } });
    return [b(-1), out, b(1)];
  };
  const check = (key, reflow = true) => { const c = el('input', { type: 'checkbox', checked: S[key], ariaLabel: key, onchange: () => { change(key, c.checked, reflow); if (key === 'wake') c.checked ? wake() : unwake(); } }); return c; };
  const rows = [
    row('Défilement des pages', select('mode', [['slide', 'Glissement ↔'], ['scroll', 'Défilement ↕']], true)),
    row('Couleur', select('theme', [['sepia', 'Sépia'], ['dark', 'Sombre'], ['light', 'Clair']])),
    row('Écran toujours allumé', check('wake', false))];
  if (R.pdf) {
    const zoom = d => el('button', { textContent: d < 0 ? '−' : '+', onclick: () => { R.zoom = Math.min(3, Math.max(1, R.zoom + d * .25)); relayout(); } });
    rows.push(row('Zoom', zoom(-1), ' ', zoom(1)));
  } else {
    const weight = el('input', { type: 'range', min: 0, max: 4, value: S.weight, ariaLabel: 'Épaisseur', oninput: () => change('weight', +weight.value, true) });
    rows.push(row('Police', select('font', Object.entries(FONTS).map(([k, v]) => [k, v[0]]), true)),
      row('Taille', ...stepper('fs', 1, 12, 34, v => v)),
      wide('Épaisseur', weight),
      row('Interligne', ...stepper('lh', 10, 100, 220, v => v + '%')),
      row('Alignement', select('align', [['left', 'Gauche'], ['justify', 'Justifié']], true)),
      row('Traits d’union', check('hyphen')),
      row('Marges', check('margins')));
  }
  sheet('Réglages de lecture', ...rows);
  $('#sheet').className = 'dark-panel';
}
$('#opts').onclick = options;

let resizeTimer, lastSize = `${innerWidth}x${innerHeight}`;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { const s = `${innerWidth}x${innerHeight}`; if (s !== lastSize) { lastSize = s; layout(); } }, 250); });

/* ---------- écran allumé ---------- */
let wakeLock = null;
async function wake() {
  try {
    if (!R || !S.wake || document.hidden || !navigator.wakeLock || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}
const unwake = () => { wakeLock?.release().catch(() => {}); wakeLock = null; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

/* ---------- marque-pages, surlignages, notes ---------- */
const COLORS = { y: '#ffd60a', p: '#ff6fae', b: '#4fb3ff', g: '#58cc7a' };
const notesOf = () => (R.book.notes ||= []);
let pendingSel = null, selTimer;
function persist() { if (!R) return; const copy = { ...R.book }; saving = saving.then(() => put('books', copy)).catch(console.error); }
const hasSel = () => { const sel = getSelection(); return !!sel && !sel.isCollapsed && !!sel.anchorNode && content.contains(sel.anchorNode) && sel.toString().trim() !== ''; };
function clearSel() { getSelection()?.removeAllRanges(); $('#hlbar').hidden = true; pendingSel = null; }

const hereMark = n => n.type === 'bm' && (R.pdf ? n.page === R.page : n.ch === R.ch && Math.abs(n.frac - R.frac) <= .5 / Math.max(1, R.count));
function refreshMark() {
  const on = notesOf().some(hereMark);
  $('#ribbon').classList.toggle('on', on); $('#mark').classList.toggle('on', on);
}
$('#mark').onclick = () => {
  if (!R) return;
  const list = notesOf(), hit = list.find(hereMark);
  if (hit) R.book.notes = list.filter(n => n !== hit);
  else {
    const t = ready() ? totals() : null;
    list.push({ id: uid(), type: 'bm', ch: R.pdf ? 0 : R.ch, frac: R.frac, page: R.pdf ? R.page : undefined, label: R.pdf ? `Page ${R.page + 1}` : chapterName(R.ch), pct: t ? Math.round(t.at / t.total * 100) : null, t: Date.now() });
  }
  toast(hit ? 'Marque-page retiré' : 'Marque-page ajouté 🔖'); refreshMark(); persist();
};

function wrapRange(root, start, end, attrs) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), jobs = [];
  let pos = 0;
  while (w.nextNode()) {
    const n = w.currentNode, len = n.data.length, a = Math.max(start, pos), b = Math.min(end, pos + len);
    if (a < b) jobs.push([n, a - pos, b - pos]);
    pos += len; if (pos >= end) break;
  }
  for (const [n, a, b] of jobs) {
    let mid = n; if (a > 0) mid = n.splitText(a);
    if (b - a < mid.data.length) mid.splitText(b - a);
    const m = document.createElement('mark'); m.className = 'hl'; Object.assign(m.dataset, attrs);
    mid.replaceWith(m); m.append(mid);
  }
}
function applyHighlights(root, ch) {
  if (!R) return;
  for (const n of notesOf()) if (n.type === 'hl' && n.ch === ch) wrapRange(root, n.start, n.end, { id: n.id, c: n.color, n: n.note ? '1' : '' });
}

document.addEventListener('selectionchange', () => { clearTimeout(selTimer); selTimer = setTimeout(readSel, 180); });
function readSel() {
  if (!R || R.pdf || !hasSel()) { $('#hlbar').hidden = true; pendingSel = null; return; }
  const range = getSelection().getRangeAt(0);
  const from = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const sec = scrolling() ? from.closest('#content > section') : content;
  if (!sec) return;
  const lead = document.createRange(); lead.selectNodeContents(sec); lead.setEnd(range.startContainer, range.startOffset);
  const start = lead.toString().length;
  let end = sec.textContent.length;
  if (sec.contains(range.endContainer)) { const tail = document.createRange(); tail.selectNodeContents(sec); tail.setEnd(range.endContainer, range.endOffset); end = tail.toString().length; }
  if (end - start < 2) return;
  const rect = range.getClientRects()[0] || range.getBoundingClientRect();
  let frac;
  if (scrolling()) frac = Math.min(.999, Math.max(0, (rect.top - sec.getBoundingClientRect().top) / Math.max(1, sec.offsetHeight)));
  else { const pg = Math.min(R.count - 1, Math.max(0, Math.floor((rect.left - content.getBoundingClientRect().left) / (view.clientWidth + 48)))); frac = (pg + .5) / R.count; }
  pendingSel = { sec, ch: scrolling() ? [...content.children].indexOf(sec) : R.ch, start, end, frac, text: sec.textContent.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 400) };
  $('#hlbar').hidden = false;
}
function addHighlight(color, thenNote) {
  const p = pendingSel; if (!p || !R) return;
  const n = { id: uid(), type: 'hl', ch: p.ch, frac: p.frac, start: p.start, end: p.end, text: p.text, color, note: '', t: Date.now() };
  notesOf().push(n);
  clearSel();
  wrapRange(p.sec, n.start, n.end, { id: n.id, c: color, n: '' });
  persist(); toast('Surligné ✨');
  if (thenNote) editNote(n.id);
}
function removeHighlight(n) {
  R.book.notes = notesOf().filter(x => x !== n);
  for (const m of document.querySelectorAll(`mark.hl[data-id="${n.id}"]`)) { const par = m.parentNode; m.replaceWith(...m.childNodes); par.normalize(); }
  persist(); toast('Surlignage supprimé');
}
function editNote(id) {
  const n = notesOf().find(x => x.id === id); if (!n) return;
  const area = el('textarea', { placeholder: 'Ta note…', value: n.note || '', rows: 4 });
  const dots = el('div', { className: 'dots' });
  for (const [k, v] of Object.entries(COLORS)) {
    const d = el('button', { className: 'dot' + (n.color === k ? ' on' : ''), ariaLabel: k });
    d.style.background = v;
    d.onclick = () => { n.color = k; dots.querySelectorAll('.dot').forEach(x => x.classList.toggle('on', x === d)); };
    dots.append(d);
  }
  const apply = () => { n.note = area.value.trim(); document.querySelectorAll(`mark.hl[data-id="${n.id}"]`).forEach(m => { m.dataset.c = n.color; m.dataset.n = n.note ? '1' : ''; }); persist(); };
  sheet('Surlignage', el('p', { className: 'text', textContent: '« ' + n.text + ' »' }), dots, area,
    el('button', { className: 'pill wide', textContent: 'Enregistrer', onclick: () => { apply(); closeSheet(); } }),
    el('button', { className: 'item', textContent: 'Copier le texte', onclick: () => { navigator.clipboard?.writeText(n.text).then(() => toast('Copié')).catch(() => {}); } }),
    el('button', { className: 'item danger', textContent: 'Supprimer ce surlignage', onclick: () => { removeHighlight(n); closeSheet(); } }));
}
document.querySelectorAll('#hlbar [data-c]').forEach(b => { b.style.background = COLORS[b.dataset.c]; b.onclick = () => addHighlight(b.dataset.c); });
$('#hlnote').onclick = () => addHighlight('y', true);
$('#hlcopy').onclick = () => { const t = pendingSel?.text || ''; navigator.clipboard?.writeText(t).catch(() => {}); clearSel(); toast('Copié'); };
$('#hlclose').onclick = clearSel;
$('#hlbar').addEventListener('pointerdown', e => e.preventDefault());

async function goFrac(ch, frac) {
  if (!scrolling()) return showChapter(ch, frac);
  const sec = content.children[ch]; view.scrollTop = sec.offsetTop + frac * sec.offsetHeight; scrolled();
}
function revealMark(id) {
  const m = document.querySelector(`mark.hl[data-id="${id}"]`); if (!m) return;
  const rect = m.getClientRects()[0] || m.getBoundingClientRect();
  if (scrolling()) { view.scrollTop += rect.top - view.getBoundingClientRect().top - 60; scrolled(); }
  else { R.page = Math.min(R.count - 1, Math.max(0, Math.floor((rect.left - content.getBoundingClientRect().left) / (view.clientWidth + 48)))); place(); }
}
async function goNote(n) {
  if (R.pdf) return goPdfPage(n.page);
  await goFrac(n.ch, n.frac);
  if (n.type === 'hl') revealMark(n.id);
}

/* sommaire : chapitres, marque-pages, surlignages */
$('#toc').onclick = () => {
  if (!R) return;
  let tabSel = 'chap';
  const tabsRow = el('div', { className: 'chips seg' }), box = el('div');
  const go = fn => async () => { closeSheet(); bars(false); await fn(); };
  const draw = () => {
    tabsRow.replaceChildren(...[['chap', 'Chapitres'], ['bm', '🔖 Marque-pages'], ['hl', '🖍 Surlignages']].map(([k, t]) => el('button', { className: 'chip' + (tabSel === k ? ' on' : ''), textContent: t, onclick: () => { tabSel = k; draw(); } })));
    let rows;
    if (tabSel === 'chap') rows = R.pdf ? R.marks.map(m => item(`${m.name} · p. ${m.page + 1}`, go(() => goPdfPage(m.page))))
      : R.epub.spine.map((_, i) => item(chapterName(i) + (R.counts[i] ? ` · ${R.counts[i]} p.` : ''), go(() => goChapter(i)), i === R.ch));
    else {
      const list = notesOf().filter(n => n.type === tabSel).sort((a, b) => (a.ch - b.ch) || ((a.frac || 0) - (b.frac || 0)) || ((a.page || 0) - (b.page || 0)));
      rows = list.map(n => el('div', { className: 'nrow' },
        n.type === 'bm' ? el('button', { className: 'item', textContent: `${n.label}${n.pct != null ? ' · ' + n.pct + ' %' : ''}`, onclick: go(() => goNote(n)) })
          : el('button', { className: 'item', onclick: go(() => goNote(n)) }, el('span', { textContent: '« ' + clip(n.text, 110) + ' »' }), n.note ? el('small', { textContent: '✏️ ' + n.note }) : null),
        el('button', { className: 'x', ariaLabel: n.type === 'bm' ? 'Supprimer' : 'Modifier', textContent: n.type === 'bm' ? '✕' : '✎',
          onclick: () => { if (n.type === 'hl') editNote(n.id); else { R.book.notes = notesOf().filter(x => x !== n); persist(); refreshMark(); draw(); } } })));
      if (R.pdf && tabSel === 'hl') rows = [el('p', { className: 'text', textContent: 'Le surlignage marche pour les EPUB. Pour un PDF, utilise les marque-pages.' })];
    }
    box.replaceChildren(...(rows.length ? rows : [el('p', { className: 'text', textContent: tabSel === 'chap' ? 'Ce PDF n’a pas de sommaire.' : 'Rien ici pour le moment.' })]));
  };
  sheet('Sommaire', tabsRow, box); draw();
};

/* ---------- lecture à voix haute ---------- */
const synth = window.speechSynthesis;
const tts = { gen: 0, on: false, paused: false };
const voicesFor = lang => (synth?.getVoices() || []).filter(v => v.lang.toLowerCase().startsWith((lang || 'en').slice(0, 2).toLowerCase()));
const pickVoice = lang => { const vs = voicesFor(lang); return vs.find(v => v.voiceURI === S.voice) || vs.find(v => v.default) || vs[0] || null; };
const chunks = text => {
  const out = []; let cur = '';
  for (const part of text.replace(/\s+/g, ' ').trim().match(/[^.!?…]+[.!?…]*["'”»)]*\s*/g) || []) { if (cur && (cur + part).length > 220) { out.push(cur); cur = ''; } cur += part; }
  if (cur.trim()) out.push(cur);
  return out;
};
const say = (text, lang) => new Promise(ok => {
  const u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = S.rate;
  const v = pickVoice(lang); if (v) u.voice = v;
  u.onend = u.onerror = () => ok(); synth.speak(u);
});
function ttsUI() { $('#ttsbar').hidden = !tts.on; $('#ttsplay').textContent = tts.paused ? '▶' : '⏸'; }
function stopTts() { tts.gen++; tts.on = false; tts.paused = false; synth?.cancel(); ttsUI(); }
$('#ttsplay').onclick = () => { if (tts.paused) { synth.resume(); tts.paused = false; } else { synth.pause(); tts.paused = true; } ttsUI(); };
$('#ttsstop').onclick = stopTts;

function firstVisible(blocks) {
  const vr = view.getBoundingClientRect(), cr = content.getBoundingClientRect(), w = view.clientWidth + 48;
  const i = blocks.findIndex(b => { const rs = b.getClientRects(); if (!rs.length) return false; const r = rs[rs.length - 1]; return scrolling() ? r.bottom > vr.top + 8 : Math.floor((r.left - cr.left + 2) / w) >= R.page; });
  return Math.max(0, i);
}
function syncTo(b) {
  const rs = b.getClientRects(); if (!rs.length) return;
  if (scrolling()) { const vr = view.getBoundingClientRect(); if (rs[0].top < vr.top || rs[0].top > vr.bottom - 80) view.scrollTop += rs[0].top - vr.top - 30; }
  else {
    const pg = Math.max(0, Math.min(R.count - 1, Math.floor((rs[0].left - content.getBoundingClientRect().left + 2) / (view.clientWidth + 48))));
    if (pg !== R.page) { view.classList.add('slide'); R.page = pg; place(); }
  }
}
async function readAloud() {
  if (!R || !synth) return toast('Lecture vocale indisponible');
  stopTts(); clearSel();
  const gen = ++tts.gen, r = R; tts.on = true; ttsUI(); bars(false);
  const alive = () => tts.gen === gen && R === r;
  const lang = r.epub?.lang || 'en';
  try {
    if (r.pdf) {
      for (let p = r.page; p < r.pdf.numPages && alive(); p++) {
        if (p !== R.page) await goPdfPage(p);
        const text = (await (await r.pdf.getPage(p + 1)).getTextContent()).items.map(x => x.str).join(' ');
        for (const c of chunks(text)) { if (!alive()) break; lastTouch = Date.now(); await say(c, lang); }
      }
    } else {
      let ch = r.ch, first = true;
      while (alive() && ch < r.epub.spine.length) {
        if (ch !== R.ch) await goFrac(ch, 0);
        if (!alive()) break;
        const root = scrolling() ? content.children[ch] : content;
        let blocks = [...root.querySelectorAll('p,h1,h2,h3,h4,li,blockquote')].filter(b => !b.querySelector('p,li') && b.textContent.trim());
        if (!blocks.length && root.textContent.trim()) blocks = [root];
        if (first) blocks = blocks.slice(firstVisible(blocks));
        first = false;
        for (const b of blocks) {
          if (!alive()) break;
          syncTo(b); lastTouch = Date.now();
          for (const c of chunks(b.textContent)) { if (!alive()) break; await say(c, lang); }
        }
        ch++;
      }
    }
  } catch (err) { console.error(err); }
  finally { if (tts.gen === gen) { tts.on = false; ttsUI(); } }
}
$('#tts').onclick = () => {
  if (!R) return;
  if (!synth) return toast('Lecture vocale indisponible');
  bars(false);
  const lang = R.epub?.lang || 'en', vs = voicesFor(lang);
  const sel = el('select', { ariaLabel: 'Voix', onchange: () => { S.voice = sel.value; saveSettings(); } }, el('option', { value: '', textContent: 'Voix par défaut' }), ...vs.map(v => el('option', { value: v.voiceURI, textContent: v.name })));
  sel.value = S.voice;
  const rate = el('input', { type: 'range', min: .6, max: 1.6, step: .1, value: S.rate, ariaLabel: 'Vitesse', oninput: () => { S.rate = +rate.value; saveSettings(); } });
  sheet('Lecture à voix haute',
    el('div', { className: 'set' }, el('label', { textContent: 'Voix' }), sel),
    el('div', { className: 'set' }, el('label', { textContent: 'Vitesse' }), rate),
    el('button', { className: 'pill wide', textContent: '▶ Lire à partir d’ici', onclick: () => { closeSheet(); readAloud(); } }));
  $('#sheet').className = 'dark-panel';
};

/* ---------- sauvegarde ---------- */
async function ensureKey(b) {
  if (!b.key) { const f = await get('files', b.id); if (!f) return null; b.key = `${b.type}:${f.data.byteLength}`; await put('books', b); }
  return b.key;
}
async function applyRecord(book, rec) {
  if ((rec.opened || 0) >= (book.opened || 0)) { book.pos = rec.pos; book.percent = rec.percent || 0; book.finished = !!rec.finished; book.opened = rec.opened || 0; }
  book.time = Math.max(book.time || 0, rec.time || 0);
  const mine = new Map((book.notes || []).map(n => [n.id, n]));
  for (const n of rec.notes || []) if (!mine.has(n.id)) mine.set(n.id, n);
  book.notes = [...mine.values()];
  if (rec.folder) {
    let f = (await all('folders')).find(x => x.name === rec.folder);
    if (!f) { f = { id: uid(), name: rec.folder }; await put('folders', f); }
    book.folder = f.id;
  }
  return book;
}
async function makeBackup() {
  const [books, folders, days] = [await all('books'), await all('folders'), await all('days')];
  const name = Object.fromEntries(folders.map(f => [f.id, f.name]));
  const out = { app: 'liseuse', format: 1, date: new Date().toISOString(), folders: folders.map(f => f.name), days, settings: S, books: [] };
  for (const b of books) out.books.push({ key: await ensureKey(b), title: b.title, author: b.author || '', folder: name[b.folder] || '', pos: b.pos, percent: b.percent || 0, finished: !!b.finished, time: b.time || 0, opened: b.opened || 0, notes: b.notes || [] });
  return out;
}
async function exportBackup() {
  sheet('Préparation de la sauvegarde…');
  try {
    const data = await makeBackup();
    const file = new File([JSON.stringify(data)], `Liseuse-sauvegarde-${dayKey(new Date())}.json`, { type: 'application/json' });
    const done = () => { closeSheet(); toast('Sauvegarde enregistrée ✓'); };
    sheet('Sauvegarde prête ✓', el('p', { className: 'text', textContent: `${data.books.length} histoires, ${data.folders.length} dossiers. Enregistre le fichier dans Fichiers (iCloud Drive).` }),
      el('button', { className: 'pill wide', textContent: 'Enregistrer le fichier', onclick: async () => {
        try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return done(); } } catch (e) { if (e.name === 'AbortError') return; }
        const a = el('a', { href: URL.createObjectURL(file), download: file.name }); document.body.append(a); a.click(); a.remove(); done();
      } }));
  } catch (err) { console.error(err); sheet('Oups', el('p', { textContent: 'Sauvegarde impossible.' })); }
}
$('#restore').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  sheet('Restauration…');
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'liseuse' || !Array.isArray(data.books)) throw new Error('format');
    for (const name of data.folders || []) if (!(await all('folders')).some(x => x.name === name)) await put('folders', { id: uid(), name });
    for (const d of data.days || []) { const mine = await get('days', d.id); await put('days', { id: d.id, seconds: Math.max(mine?.seconds || 0, d.seconds || 0), pages: Math.max(mine?.pages || 0, d.pages || 0) }); }
    const byKey = new Map();
    for (const b of await all('books')) byKey.set(await ensureKey(b), b);
    let found = 0, waiting = 0;
    for (const rec of data.books) {
      if (!rec.key) continue;
      const b = byKey.get(rec.key);
      if (b) { await put('books', await applyRecord(b, rec)); found++; } else { await put('pending', { id: rec.key, rec }); waiting++; }
    }
    if (data.settings) { Object.assign(S, data.settings); saveSettings(); applyLook(); }
    await render();
    sheet('Restauration terminée ✓', el('p', { className: 'text', textContent: `${found} histoire(s) retrouvée(s).${waiting ? ` ${waiting} en attente : elles se mettront à jour toutes seules quand tu réimporteras ces fichiers.` : ''}` }));
  } catch (err) { console.error(err); sheet('Oups', el('p', { textContent: 'Ce fichier n’est pas une sauvegarde Liseuse.' })); }
};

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
