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
let S = { theme: pref('theme') || 'sepia', fs: +pref('fs') || 19, mode: 'slide', font: 'noto', weight: 0, lh: 150, align: 'left', hyphen: false, margins: true, dim: 100 };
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

let shownIds = [];
async function renderLibrary() {
  const [books, folders] = [await all('books'), await all('folders')];
  folders.sort((a, b) => a.name.localeCompare(b.name));
  if (!['all', 'none'].includes(folder) && !folders.some(f => f.id === folder)) folder = 'all';
  coverUrls.forEach(URL.revokeObjectURL); coverUrls = [];
  const inFolder = b => folder === 'all' || (folder === 'none' ? !folders.some(f => f.id === b.folder) : b.folder === folder);
  const shown = books.filter(inFolder).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  shownIds = shown.map(b => b.id);
  const chip = (id, label) => el('button', { className: 'chip' + (folder === id ? ' on' : ''), textContent: label, onclick: () => { folder = id; render(); } });
  const current = folders.find(f => f.id === folder);
  const last = !selected && folder === 'all' && books.filter(b => b.opened && !b.finished).sort((a, b) => b.opened - a.opened)[0];
  $('#home').replaceChildren(
    el('div', { className: 'top' }, el('h1', { textContent: 'Bibliothèque' }), el('button', { className: 'pill', textContent: '+ Importer', onclick: () => $('#file').click() })),
    el('div', { className: 'chips' }, chip('all', 'Tout'), chip('none', 'Non classées'), ...folders.map(f => chip(f.id, '💞 ' + f.name)),
      el('button', { className: 'chip', textContent: '+ Ship', onclick: () => ask('Nouveau dossier (ship)', '', async name => { const id = uid(); await put('folders', { id, name }); folder = id; render(); }) })),
    el('div', { className: 'tools' },
      current ? el('button', { className: 'chip', textContent: '✏️ Gérer ce dossier', onclick: () => folderMenu(current, books) }) : '',
      shown.length && !selected ? el('button', { className: 'chip', textContent: '☑️ Sélectionner', onclick: () => { selected = new Set(); render(); } }) : ''),
    last ? el('div', {}, el('h2', { textContent: 'Reprendre' }), el('div', { className: 'grid' }, bookNode(last))) : '',
    last ? el('h2', { textContent: 'Toutes les histoires' }) : '',
    shown.length ? el('div', { className: 'grid' }, ...shown.map(bookNode))
      : el('p', { className: 'empty', textContent: 'Rien ici pour l’instant ☕ Touche « + Importer » pour ajouter tes EPUB et PDF.' }));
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
  return Math.max(1, Math.floor((x + 2) / (box.clientWidth + 48)) + 1);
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
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) { if (!(R.pdf && R.zoom > 1)) turn(dx < 0 ? 1 : -1); return; }
  if (Math.abs(dx) > 8 || Math.abs(dy) > 8 || e.target.closest('a')) return;
  if (!$('#top').hidden) return bars(false);
  const x = e.clientX / innerWidth;
  if (!scrolling() && x < .3) turn(-1); else if (!scrolling() && x > .7) turn(1); else bars(true);
});
document.addEventListener('keydown', e => { if (e.key === 'ArrowRight') turn(1); if (e.key === 'ArrowLeft') turn(-1); });
content.addEventListener('click', e => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); } });

$('#back').onclick = async () => {
  if (!R) return;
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

$('#toc').onclick = () => {
  if (!R) return;
  const jump = fn => async () => { closeSheet(); bars(false); await fn(); };
  const list = R.pdf ? R.marks.map(m => item(`${m.name} · p. ${m.page + 1}`, jump(() => goPdfPage(m.page))))
    : R.epub.spine.map((_, i) => item(chapterName(i) + (R.counts[i] ? ` · ${R.counts[i]} p.` : ''), jump(() => goChapter(i)), i === R.ch));
  sheet('Chapitres', ...(list.length ? list : [el('p', { textContent: 'Ce PDF n’a pas de sommaire.' })]));
};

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
  const check = key => { const c = el('input', { type: 'checkbox', checked: S[key], ariaLabel: key, onchange: () => change(key, c.checked, true) }); return c; };
  const rows = [
    row('Défilement des pages', select('mode', [['slide', 'Glissement ↔'], ['scroll', 'Défilement ↕']], true)),
    row('Couleur', select('theme', [['sepia', 'Sépia'], ['dark', 'Sombre'], ['light', 'Clair']]))];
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
