/* ---------- Photo Editor ----------
   Card photo -> corners found (carddetect.js) -> straightened cut-out -> Court Vision background + shadow + card name -> PNG.
   Editing runs on the device. Save stores the PNG, the original photo and the crop settings in Drive (Code.gs), one edited photo per card. */
const $p = id => document.getElementById(id);
const escP = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Layout, measured from the approved Court Vision post (2000 x 2000) */
const OUT = 2000;
const CARD = { cx: 1000, cy: 1009, h: 1245, maxW: 1500 };                       // midway between the logo and the name
const SHADOW = { dx: .0325, dy: .0338, blur: .0276, color: 'rgba(0,0,0,.47)' }; // as a share of the card height
const NAME = { y: 1837, size: 40, maxW: 1760, font: '"CV Poppins", Poppins, sans-serif' };

let photo = null;             // the photo's pixels (ImageData)
let photoCv = null;           // the same photo as a canvas, for the crop view
let quad = null;              // crop corners on the photo: top left, top right, bottom right, bottom left of the card
let cardCv = null;            // the straightened cut-out, square corners
let sprite = null;            // cut-out card with rounded corners and its shadow
let round = { v: 0, auto: true };   // corner radius as a share of the card's short side
let edit = null;              // what is being edited: { id, isNew, cardId, cardName, newSource }
let pos = { x: CARD.cx, y: CARD.cy, s: 1 };
const out = $p('phOut'), ctx = out.getContext('2d'), crop = $p('phCrop'), cctx = crop.getContext('2d');

function toast(m) {
  const t = $p('phToast'); t.textContent = m; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3600);
}
const loadImg = (src, cors) => new Promise((res, rej) => { const i = new Image(); if (cors) i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('image')); i.src = src; });
let bg = null;
const assets = Promise.all([loadImg('images/photo-bg.png').then(i => { bg = i; }), document.fonts.load('40px "CV Poppins"', 'Card')]);
assets.catch(() => toast('The background did not load. Check your connection and reload.'));

/* ---------- Finished image ---------- */
function draw() {
  if (!bg) return;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bg, 0, 0, OUT, OUT);
  if (sprite) { const k = pos.s * sprite.k; ctx.drawImage(sprite.cv, pos.x - sprite.ax * k, pos.y - sprite.ay * k, sprite.cv.width * k, sprite.cv.height * k); }
  const name = $p('phName').value.trim();
  if (!name) return;
  ctx.save();
  ctx.font = NAME.size + 'px ' + NAME.font;
  const w = ctx.measureText(name).width;
  if (w > NAME.maxW) ctx.font = Math.floor(NAME.size * NAME.maxW / w) + 'px ' + NAME.font;   // very long names shrink to one line
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowOffsetX = 2; ctx.shadowOffsetY = 2; ctx.shadowBlur = 4;
  ctx.fillText(name, OUT / 2, NAME.y);
  ctx.restore();
}
let queued = false;
const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; draw(); }); };

// cut the card out along the crop lines and straighten it
function cutOut(keep) {   // keep = leave the corner rounding as it is
  const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), q = quad;
  const w0 = (D(q[0], q[1]) + D(q[3], q[2])) / 2, h0 = (D(q[0], q[3]) + D(q[1], q[2])) / 2;
  const fit = Math.min(CARD.h / h0, CARD.maxW / w0), f = Math.min(fit * 1.3, Math.max(fit, 1));   // keep detail for the largest card size
  const w = Math.max(2, Math.round(w0 * f)), h = Math.max(2, Math.round(h0 * f));
  cardCv = document.createElement('canvas'); cardCv.width = w; cardCv.height = h; cardCv.k = fit / f;
  cardCv.getContext('2d').putImageData(new ImageData(CVCard.warp(photo, q, w, h), w, h), 0, 0);
  if (round.auto && !keep) setRound(Math.max(SOFT, CVCard.radius(photo, q)), true); else setRound(round.v, round.auto);
}
const SOFT = .015;   // square-cornered cards and sleeves still get a slightly softened corner
// round the corners (smooth, anti-aliased) and put the shadow behind the result
function dress() {
  const w = cardCv.width, h = cardCv.height, r = Math.min(w, h) * round.v, side = Math.max(w, h), pad = Math.ceil(side * .1);
  const cut = document.createElement('canvas'), m = cut.getContext('2d'); cut.width = w; cut.height = h;
  m.beginPath(); m.moveTo(r, 0); m.arcTo(w, 0, w, h, r); m.arcTo(w, h, 0, h, r); m.arcTo(0, h, 0, 0, r); m.arcTo(0, 0, w, 0, r); m.closePath(); m.fill();
  m.globalCompositeOperation = 'source-in'; m.drawImage(cardCv, 0, 0);
  const cv = document.createElement('canvas'), c = cv.getContext('2d');
  cv.width = w + 2 * pad; cv.height = h + 2 * pad;
  c.shadowColor = SHADOW.color; c.shadowOffsetX = side * SHADOW.dx; c.shadowOffsetY = side * SHADOW.dy; c.shadowBlur = side * SHADOW.blur;
  c.drawImage(cut, pad, pad);
  sprite = { cv, k: cardCv.k, ax: pad + w / 2, ay: pad + h / 2, w, h };
}
function setRound(v, auto) {
  round = { v: Math.min(.15, Math.max(0, v)), auto: !!auto };
  $p('phRound').value = round.v * 100; $p('phRoundV').textContent = (auto ? 'Auto, ' : '') + (Math.round(round.v * 1000) / 10) + '%'; $p('phRoundAuto').hidden = !!auto;
  dress();
}
function setSize(s) {
  pos.s = Math.min(1.3, Math.max(.4, s));
  $p('phSize').value = Math.round(pos.s * 100); $p('phSizeV').textContent = Math.round(pos.s * 100) + '%';
}
function move(x, y) { pos.x = Math.min(OUT, Math.max(0, x)); pos.y = Math.min(OUT, Math.max(0, y)); }   // the middle of the card always stays on the image

/* ---------- Photo in ---------- */
async function usePhoto(src, cors, saved) {   // saved = settings of an earlier edit, to carry on from
  const im = await loadImg(src, cors), k = Math.min(1, 3000 / Math.max(im.naturalWidth, im.naturalHeight));   // phones run out of memory above this
  const cv = document.createElement('canvas'); cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k);
  const c = cv.getContext('2d', { willReadFrequently: true }); c.imageSmoothingQuality = 'high'; c.drawImage(im, 0, 0, cv.width, cv.height);
  const data = c.getImageData(0, 0, cv.width, cv.height);   // throws when the browser may not read this image
  photoCv = cv; photo = data;
  await assets;
  pos.x = CARD.cx; pos.y = CARD.cy; setSize(1); round = { v: 0, auto: true };
  let sure = true;
  if (saved && Array.isArray(saved.q) && saved.q.length === 4) {
    quad = saved.q.map(p => [p[0] * photo.width, p[1] * photo.height]);
    if (saved.round >= 0) round = { v: Number(saved.round), auto: !!saved.auto };
    move(Number(saved.x) || CARD.cx, Number(saved.y) || CARD.cy); setSize(Number(saved.s) || 1);
  } else { const r = CVCard.detect(photo); quad = r.quad; sure = r.sure; }
  setStart(false); cutOut(!!(saved && round.v)); draw(); showCrop(false); paintLink();
  if (!sure) showCrop(true, true);
}
function setStart(on) { $p('phStart').hidden = !on; $p('phWork').hidden = on; paintGallery(); scrollTo(0, 0); }
const busy = on => { ['phUpload', 'phPick'].forEach(i => $p(i).disabled = on); $p('phUpload').textContent = on ? 'Working\u2026' : 'Upload photo'; };
async function useFile(f) {
  if (!f) return;
  const url = URL.createObjectURL(f); busy(true); begin(edit && edit.waiting ? edit.cardId : '', edit && edit.waiting ? edit.cardName : '');
  try { await usePhoto(url); } catch (e) { console.warn(e); toast('Could not open that photo. Try a JPG or PNG.'); }
  URL.revokeObjectURL(url); busy(false);
}
$p('phUpload').onclick = () => { edit = null; $p('phName').value = ''; $p('phFile').click(); };
$p('phFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; useFile(f); };
const st = $p('phStart');
st.addEventListener('dragover', e => { e.preventDefault(); st.classList.add('over'); });
st.addEventListener('dragleave', () => st.classList.remove('over'));
st.addEventListener('drop', e => { e.preventDefault(); st.classList.remove('over'); useFile(e.dataTransfer.files[0]); });

/* ---------- On hand cards: fills the name and uses the photo saved in Portfolio ---------- */
let cards = null, picking = 'start';   // picking: 'start' a new edit from a card, or 'link' the open photo to a card
function renderCards() {
  const q = $p('phFind').value.trim().toLowerCase(), list = (cards || []).filter(c => !q || String(c.name).toLowerCase().includes(q));
  $p('phList').innerHTML = !cards ? '<p class="stub-note">Loading\u2026</p>' : list.length
    ? list.map(c => `<button type="button" class="ph-card" data-id="${escP(c.id)}">${c.photo ? `<img src="${escP(c.photo)}" alt="" loading="lazy">` : '<i></i>'}<span>${escP(c.name)}${editedOf(c.id) ? ' <small>(edited)</small>' : c.photo ? '' : ' <small>(no photo)</small>'}</span></button>`).join('')
    : '<p class="stub-note">No cards found.</p>';
}
const api = (a, extra) => CONFIG.portfolio.endpoint + '?action=' + a + (extra || '') + '&secret=' + encodeURIComponent(CONFIG.portfolio.secret);
const closeSheet = () => { $p('phSheet').hidden = true; };
$p('phPick').onclick = () => openPicker('start');
async function openPicker(mode) {
  picking = mode;
  $p('phSheet').hidden = false; $p('phFind').value = ''; renderCards();
  try { const d = await jsonp(api('onhandCards')); if (!d.ok) throw new Error(d.error); cards = d.cards || []; renderCards(); }
  catch (e) { console.warn(e); if (!cards) $p('phList').innerHTML = '<p class="stub-note">Could not load your cards. Close this and try again, or upload a photo.</p>'; }
}
$p('phFind').addEventListener('input', renderCards);
$p('phClose').onclick = closeSheet;
$p('phSheet').addEventListener('click', e => { if (e.target.id === 'phSheet') closeSheet(); });
$p('phList').addEventListener('click', async e => {
  const b = e.target.closest('.ph-card'); if (!b) return;
  const c = cards.find(x => String(x.id) === b.dataset.id); if (!c) return;
  closeSheet(); $p('phName').value = c.name;
  if (picking === 'link') { edit.cardId = String(c.id); edit.cardName = c.name; paintLink(); return redraw(); }
  begin(String(c.id), c.name);
  if (!c.photo) { edit.waiting = true; toast('This card has no saved photo. Choose one to upload.'); return $p('phFile').click(); }
  busy(true);
  const m = /drive\.google\.com/.test(c.photo) && c.photo.match(/[-\w]{25,}/);
  try {
    try { await usePhoto(m ? DRIVE_IMG + m[0] + '=w2400' : c.photo, true); }
    catch (_) { const d = await jsonp(api('cardImage', '&cardId=' + encodeURIComponent(c.id)), 60000); if (!d.ok) throw new Error(d.error); await usePhoto(d.data); }
  } catch (err) { console.warn(err); edit.waiting = true; toast('Could not open the saved photo. Choose it from your device instead.'); }
  busy(false);
});

/* ---------- Move and resize on the finished image ---------- */
const ptr = new Map(); let hold = null;
const outAt = e => { const r = out.getBoundingClientRect(); return [(e.clientX - r.left) * OUT / r.width, (e.clientY - r.top) * OUT / r.height]; };
const grab = () => {   // restart from the fingers that are down now
  const p = [...ptr.values()];
  hold = !p.length ? null : { x: pos.x, y: pos.y, s: pos.s, mx: p.reduce((t, a) => t + a[0], 0) / p.length, my: p.reduce((t, a) => t + a[1], 0) / p.length, d: p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0 };
};
out.addEventListener('pointerdown', e => { if (!sprite) return; out.setPointerCapture(e.pointerId); ptr.set(e.pointerId, outAt(e)); grab(); });
out.addEventListener('pointermove', e => {
  if (!ptr.has(e.pointerId) || !hold) return;
  ptr.set(e.pointerId, outAt(e));
  const p = [...ptr.values()], mx = p.reduce((t, a) => t + a[0], 0) / p.length, my = p.reduce((t, a) => t + a[1], 0) / p.length;
  if (p.length > 1 && hold.d) setSize(hold.s * Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) / hold.d);
  move(hold.x + mx - hold.mx, hold.y + my - hold.my); redraw();
});
['pointerup', 'pointercancel'].forEach(t => out.addEventListener(t, e => { ptr.delete(e.pointerId); grab(); }));
out.addEventListener('keydown', e => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d) return;
  e.preventDefault(); const n = e.shiftKey ? 40 : 8; move(pos.x + d[0] * n, pos.y + d[1] * n); redraw();
});
$p('phSize').addEventListener('input', e => { setSize(e.target.value / 100); redraw(); });
$p('phName').addEventListener('input', redraw);
$p('phCenter').onclick = () => { move(CARD.cx, CARD.cy); redraw(); };
$p('phTurn').onclick = () => { quad = [quad[3], quad[0], quad[1], quad[2]]; cutOut(); redraw(); };   // a quarter turn clockwise
function closeEditor() { photo = photoCv = quad = cardCv = sprite = edit = null; $p('phName').value = ''; setStart(true); }
$p('phNew').onclick = () => { if (confirm('Go back without saving this photo?')) closeEditor(); };
$p('phRound').addEventListener('input', e => { setRound(e.target.value / 100, false); redraw(); });
$p('phRoundAuto').onclick = () => { setRound(Math.max(SOFT, CVCard.radius(photo, quad)), true); redraw(); };
const toPng = async () => { await assets; draw(); const b = await new Promise(r => out.toBlob(r, 'image/png')); if (!b) throw new Error('no image'); return b; };
const fileName = n => (String(n || '').trim().replace(/[\\/:*?"<>|]+/g, '-') || 'court-vision-card') + '.png';
function saveFile(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$p('phSave').onclick = async () => {
  const b = $p('phSave'); b.disabled = true;
  try { saveFile(await toPng(), fileName($p('phName').value)); } catch (e) { console.warn(e); toast('Could not make the image. Try again.'); }
  b.disabled = false;
};

/* ---------- Saved edited cards ---------- */
const DRIVE_IMG = 'https://lh3.googleusercontent.com/d/';
const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), x => x.toString(16).padStart(2, '0')).join('');
const blobs = new Map();       // rev -> finished PNG already on this device
let saved = cacheGet('edited') || [];
const editedOf = cardId => saved.find(i => i.cardId && i.cardId === String(cardId));
const begin = (cardId, cardName) => { edit = { id: 'ep_' + rand(), isNew: true, cardId: cardId || '', cardName: cardName || '', newSource: true }; };
const needsDeploy = e => /unknown action/.test(e && e.message) ? 'Deploy the updated Code.gs first.' : (e && e.message) || 'Something went wrong.';

function paintLink() {
  if (!edit) return;
  const on = !!edit.cardId;
  $p('phLinkTxt').textContent = on ? edit.cardName : 'Not linked. It is saved as its own card.';
  $p('phLink').textContent = on ? 'Change' : 'Link to a card'; $p('phUnlink').hidden = !on;
  const rep = !edit.isNew || (on && editedOf(edit.cardId));
  $p('phReplaces').hidden = !rep; $p('phKeep').textContent = rep ? 'Save and replace' : 'Save';
}
$p('phLink').onclick = () => openPicker('link');
$p('phUnlink').onclick = () => { edit.cardId = edit.cardName = ''; paintLink(); };

const thumbs = new Map();
const thumbOf = i => { if (blobs.has(i.rev)) { if (!thumbs.has(i.rev)) thumbs.set(i.rev, URL.createObjectURL(blobs.get(i.rev))); return thumbs.get(i.rev); } return 'https://drive.google.com/thumbnail?id=' + i.photo + '&sz=w600'; };
function paintGallery() {
  const on = $p('phWork').hidden, n = saved.length;
  $p('phStart').classList.toggle('has', n > 0);
  $p('phSaved').hidden = !on || !n; $p('phCount').textContent = n || '';
  if (!on) $p('phGalState').hidden = true;
  $p('phGal').innerHTML = saved.map(i => `<button type="button" class="ph-item" data-id="${escP(i.id)}"><img src="${escP(thumbOf(i))}" alt="" loading="lazy"><b>${escP(i.name)}</b>${i.cardId ? '' : '<small>Not linked to a card</small>'}</button>`).join('');
}
async function loadSaved() {
  const say = m => { $p('phGalState').textContent = m; $p('phGalState').hidden = !m || !$p('phWork').hidden; };
  if (!saved.length) say('Loading edited cards\u2026');
  try {
    const d = await jsonp(api('editedPhotos')); if (!d.ok) throw new Error(d.error || 'Something went wrong.');
    saved = d.items || []; cacheSet('edited', saved); say(''); paintGallery(); paintLink();
    return true;
  } catch (e) { console.warn(e); say('Could not load the edited cards. ' + needsDeploy(e)); return false; }
}
const dataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });

$p('phKeep').onclick = async () => {
  const name = $p('phName').value.trim().replace(/\s+/g, ' '), b = $p('phKeep');
  if (!name) { toast('Enter the card name first.'); return $p('phName').focus(); }
  const all = [...$p('phEdit').querySelectorAll('button,input')].filter(x => !x.disabled), label = b.textContent, rev = rand(), id = edit.id;
  all.forEach(x => x.disabled = true); b.textContent = 'Saving\u2026'; out.style.pointerEvents = 'none';
  try {
    const png = await toPng(), n5 = v => Math.round(v * 1e5) / 1e5;
    let source = '';
    if (edit.newSource) {   // the untouched photo, so this edit can be reopened later
      const k = Math.min(1, 2400 / Math.max(photoCv.width, photoCv.height)), c = document.createElement('canvas'); c.width = Math.round(photoCv.width * k); c.height = Math.round(photoCv.height * k);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(photoCv, 0, 0, c.width, c.height); source = c.toDataURL('image/jpeg', .9);
    }
    const settings = JSON.stringify({ q: quad.map(p => [n5(p[0] / photo.width), n5(p[1] / photo.height)]), round: n5(round.v), auto: round.auto, x: Math.round(pos.x), y: Math.round(pos.y), s: pos.s });
    const body = JSON.stringify({ action: 'saveEdited', secret: CONFIG.portfolio.secret, id, cardId: edit.cardId, name, photo: await dataUrl(png), source, settings, by: (window.CVAuth && CVAuth.user()) || '', rev });
    let d = null;
    try { d = await (await fetch(CONFIG.portfolio.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body })).json(); } catch (e) { console.warn('No readable answer, checking the list instead', e); }
    if (d && !d.ok) throw new Error(d.error || 'Something went wrong.');
    blobs.set(rev, png);
    const listed = await loadSaved();
    if (!d && !(listed && saved.some(i => i.rev === rev))) { blobs.delete(rev); throw new Error('Check your connection, then tap Save again.'); }   // only call it saved when the server has it
    closeEditor(); toast('Saved.');
  } catch (e) { console.warn(e); toast('Not saved. ' + needsDeploy(e)); }
  all.forEach(x => x.disabled = false); b.textContent = label; out.style.pointerEvents = ''; paintLink();
};

/* one saved card */
let open = null;
const closeView = () => { $p('phView').hidden = true; open = null; };
$p('phGal').addEventListener('click', e => {
  const b = e.target.closest('.ph-item'); if (!b) return;
  open = saved.find(i => i.id === b.dataset.id); if (!open) return;
  $p('phVName').textContent = open.name; $p('phVImg').src = thumbOf(open); $p('phView').hidden = false;
});
$p('phVClose').onclick = closeView;
$p('phView').addEventListener('click', e => { if (e.target.id === 'phView') closeView(); });
const working = async (b, text, fn) => { const t = b.textContent; b.disabled = true; b.textContent = text; try { await fn(); } finally { b.disabled = false; b.textContent = t; } };
$p('phVEdit').onclick = () => working($p('phVEdit'), 'Opening\u2026', async () => {
  const i = open; let st = null; try { st = JSON.parse(i.settings); } catch (_) {}
  edit = { id: i.id, isNew: false, cardId: i.cardId, cardName: i.cardName || i.name, newSource: false }; $p('phName').value = i.name;
  try {
    if (!i.source) throw new Error('no original');
    try { await usePhoto(DRIVE_IMG + i.source + '=w2400', true, st); }
    catch (_) { const d = await jsonp(api('editedImage', '&which=source&id=' + encodeURIComponent(i.id)), 90000); if (!d.ok) throw new Error(d.error); await usePhoto(d.data, false, st); }
    closeView();
  } catch (e) { console.warn(e); edit = null; $p('phName').value = ''; toast('Could not open the original photo. Try again.'); }
});
$p('phVDown').onclick = () => working($p('phVDown'), 'Preparing\u2026', async () => { const i = open; try { saveFile(await pngOf(i), fileName(i.name)); } catch (e) { console.warn(e); toast('Could not get the photo. Try again.'); } });
$p('phVDel').onclick = () => {
  const i = open; if (!confirm(`Delete the edited photo of "${i.name}"?\n\nThe card itself stays in your portfolio.`)) return;
  working($p('phVDel'), 'Deleting\u2026', async () => {
    try { const d = await jsonp(api('deleteEdited', '&id=' + encodeURIComponent(i.id)), 60000); if (!d.ok) throw new Error(d.error); saved = saved.filter(x => x.id !== i.id); cacheSet('edited', saved); closeView(); paintGallery(); toast('Deleted.'); }
    catch (e) { console.warn(e); toast('Could not delete it. ' + needsDeploy(e)); }
  });
};

/* the finished PNG of a saved card, full size */
async function pngOf(i) {
  if (blobs.has(i.rev)) return blobs.get(i.rev);
  let b = null;
  try { const r = await fetch(DRIVE_IMG + i.photo + '=s0'); if (r.ok) b = await r.blob(); } catch (_) {}
  if (!b || b.type !== 'image/png') { const d = await jsonp(api('editedImage', '&id=' + encodeURIComponent(i.id)), 90000); if (!d.ok) throw new Error(d.error); b = await (await fetch(d.data)).blob(); }
  blobs.set(i.rev, b); return b;
}

/* ---------- Download all: one ZIP, or separate files ---------- */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
// PNGs are already compressed, so the ZIP only stores them
async function makeZip(files) {
  const parts = [], dir = [], d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate(); let at = 0;
  const pack = l => { const b = new DataView(new ArrayBuffer(l.reduce((t, x) => t + x[0], 0))); let o = 0; l.forEach(([n, v]) => { n === 2 ? b.setUint16(o, v, true) : b.setUint32(o, v, true); o += n; }); return b.buffer; };
  for (const f of files) {
    const u = new Uint8Array(await f.blob.arrayBuffer()), nm = new TextEncoder().encode(f.name); let c = 0xFFFFFFFF;
    for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8);
    c = (c ^ 0xFFFFFFFF) >>> 0;
    const info = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, date], [4, c], [4, u.length], [4, u.length], [2, nm.length], [2, 0]];
    parts.push(pack([[4, 0x04034b50], ...info]), nm, f.blob);
    dir.push(pack([[4, 0x02014b50], [2, 20], ...info, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), nm);
    at += 30 + nm.length + u.length;
  }
  const size = dir.reduce((t, x) => t + x.byteLength, 0);
  return new Blob([...parts, ...dir, pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])], { type: 'application/zip' });
}
const dlSay = m => { $p('phDlTxt').textContent = m; };
const nCards = n => n + (n === 1 ? ' photo' : ' photos');
let ready = null;   // phones: files waiting for the tap that opens the share sheet
async function collect() {
  const used = {}, list = saved.slice(), files = []; let done = 0, next = 0, failed = 0;
  dlSay(`Getting 0 of ${list.length}\u2026`);
  await Promise.all([0, 1, 2].map(async () => {
    while (next < list.length) { const n = next++; try { files[n] = { name: '', blob: await pngOf(list[n]) }; } catch (e) { console.warn(e); failed++; } dlSay(`Getting ${++done} of ${list.length}\u2026`); }
  }));
  list.forEach((i, n) => { if (!files[n]) return; const base = fileName(i.name).slice(0, -4), k = base.toLowerCase(); used[k] = (used[k] || 0) + 1; files[n].name = base + (used[k] > 1 ? ' (' + used[k] + ')' : '') + '.png'; });
  return { files: files.filter(Boolean), failed };
}
const missed = f => f ? ` ${nCards(f)} could not be loaded, so try again for those.` : '';
async function runAll(fn) {
  const bs = [$p('phZip'), $p('phEach')]; bs.forEach(b => b.disabled = true);
  try { const r = await collect(); if (!r.files.length) dlSay('None of the photos could be loaded. Check your connection and try again.'); else await fn(r); } catch (e) { console.warn(e); dlSay('That did not work. Try again.'); }
  bs.forEach(b => b.disabled = false);
}
$p('phAll').onclick = () => { ready = null; $p('phEach').textContent = 'Separate PNG files'; dlSay(nCards(saved.length)); $p('phDl').hidden = false; };
const closeDl = () => { $p('phDl').hidden = true; ready = null; };
$p('phDlClose').onclick = closeDl;
$p('phDl').addEventListener('click', e => { if (e.target.id === 'phDl') closeDl(); });
$p('phZip').onclick = () => runAll(async r => { const d = new Date(), p = n => String(n).padStart(2, '0'); saveFile(await makeZip(r.files), `Court Vision cards ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.zip`); dlSay(`${nCards(r.files.length)} in the ZIP.${missed(r.failed)}`); });
$p('phEach').onclick = () => {
  if (ready) { const f = ready; return navigator.share({ files: f }).then(closeDl).catch(() => {}); }
  runAll(async r => {
    const fs = r.files.map(f => new File([f.blob], f.name, { type: 'image/png' }));
    if (matchMedia('(pointer:coarse)').matches && navigator.canShare && navigator.canShare({ files: fs })) { ready = fs; $p('phEach').textContent = 'Save ' + nCards(fs.length); dlSay('Ready. Tap Save to choose where they go.' + missed(r.failed)); return; }
    for (const f of r.files) { saveFile(f.blob, f.name); await new Promise(x => setTimeout(x, 500)); }
    dlSay(`${nCards(r.files.length)} downloaded. If only one arrived, allow multiple downloads in your browser and try again.${missed(r.failed)}`);
  });
};

/* ---------- Adjust crop: drag a corner, or a side line to move that whole side ---------- */
let draft = null, view = 1, drag = null;
function showCrop(on, failed) {
  $p('phEdit').hidden = on; $p('phFix').hidden = !on; out.hidden = on; crop.hidden = !on; drag = null;
  if (!on) return;
  draft = quad.map(p => p.slice());
  $p('phFixTip').textContent = (failed ? 'The card edges were not clear in this photo. ' : '') + 'Drag a corner, or drag a line to move that whole side, until the lines sit on the edges of the card.';
  sizeCrop();
}
function sizeCrop() {   // the photo fits the column and the screen, with a margin so corners at the very edge can still be grabbed
  if (crop.hidden || !photoCv) return;
  const W = crop.parentNode.clientWidth, H = Math.max(320, innerHeight * .7), dpr = Math.min(2, devicePixelRatio || 1);
  view = Math.min((W - 2 * M) / photoCv.width, (H - 2 * M) / photoCv.height);
  const w = photoCv.width * view + 2 * M, h = photoCv.height * view + 2 * M;
  crop.width = Math.round(w * dpr); crop.height = Math.round(h * dpr); crop.style.width = w + 'px'; crop.style.height = h + 'px'; crop.dpr = dpr;
  drawCrop();
}
const M = 16;
const mid = i => { const a = draft[i], b = draft[(i + 1) % 4]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
function drawCrop() {
  const c = cctx, S = p => [p[0] * view + M, p[1] * view + M], path = () => { c.beginPath(); draft.forEach((p, i) => c[i ? 'lineTo' : 'moveTo'](...S(p))); c.closePath(); };
  c.setTransform(crop.dpr, 0, 0, crop.dpr, 0, 0);
  const w = crop.width / crop.dpr, h = crop.height / crop.dpr;
  c.clearRect(0, 0, w, h); c.imageSmoothingQuality = 'high';
  c.drawImage(photoCv, M, M, photoCv.width * view, photoCv.height * view);
  c.save(); path(); c.rect(M, M, w - 2 * M, h - 2 * M); c.fillStyle = 'rgba(0,0,0,.5)'; c.fill('evenodd'); c.restore();
  path(); c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,.45)'; c.stroke(); c.lineWidth = 2; c.strokeStyle = '#fff'; c.stroke();
  c.lineWidth = 2; c.strokeStyle = '#171717'; c.fillStyle = '#fff';
  for (let i = 0; i < 4; i++) {
    const [x, y] = S(mid(i)), a = S(draft[i]), b = S(draft[(i + 1) % 4]);
    c.save(); c.translate(x, y); c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0])); c.beginPath(); c.rect(-13, -4, 26, 8); c.fill(); c.stroke(); c.restore();
  }
  draft.forEach(p => { c.beginPath(); c.arc(...S(p), 9, 0, 7); c.fill(); c.stroke(); });
  if (!drag) return;
  // magnifier, in the top corner away from the finger
  const f = drag.side ? mid(drag.i) : draft[drag.i], R = Math.min(64, w / 5), [fx] = S(f), ox = fx < w / 2 ? w - R - 8 : R + 8, oy = R + 8, z = Math.max(view * 3, .8);
  c.save(); c.beginPath(); c.arc(ox, oy, R, 0, 7); c.fillStyle = '#000'; c.fill(); c.clip();
  c.drawImage(photoCv, ox - f[0] * z, oy - f[1] * z, photoCv.width * z, photoCv.height * z);
  c.beginPath(); draft.forEach((p, i) => c[i ? 'lineTo' : 'moveTo'](ox + (p[0] - f[0]) * z, oy + (p[1] - f[1]) * z)); c.closePath(); c.lineWidth = 1.5; c.strokeStyle = '#fff'; c.stroke();
  c.restore(); c.beginPath(); c.arc(ox, oy, R, 0, 7); c.lineWidth = 3; c.strokeStyle = '#fff'; c.stroke();
}
const cropAt = e => { const r = crop.getBoundingClientRect(); return [(e.clientX - r.left - M) / view, (e.clientY - r.top - M) / view]; };
const okShape = q => q.every((b, i) => { const a = q[(i + 3) % 4], c = q[(i + 1) % 4]; return ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * turn(quad) > 400; });   // corners may not cross over
const turn = q => Math.sign((q[1][0] - q[0][0]) * (q[2][1] - q[1][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[1][0])) || 1;
crop.addEventListener('pointerdown', e => {
  if (drag) return;
  const p = cropAt(e), D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * view;
  const near = draft.map((c, i) => [D(c, p), i]).sort((a, b) => a[0] - b[0])[0];
  if (near[0] < 30) drag = { i: near[1] };
  else {
    const line = [0, 1, 2, 3].map(i => {
      const a = draft[i], b = draft[(i + 1) % 4], L = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1, t = Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L));
      return [D([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], p), i];
    }).sort((a, b) => a[0] - b[0])[0];
    if (line[0] > 26) return;
    drag = { i: line[1], side: true };
  }
  drag.id = e.pointerId; drag.from = p; drag.q = draft.map(c => c.slice()); crop.setPointerCapture(e.pointerId); drawCrop();
});
crop.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const p = cropAt(e), q = drag.q.map(c => c.slice()), i = drag.i, j = (i + 1) % 4;
  let dx = p[0] - drag.from[0], dy = p[1] - drag.from[1];
  if (drag.side) { const L = Math.hypot(q[j][0] - q[i][0], q[j][1] - q[i][1]) || 1, nx = (q[j][1] - q[i][1]) / L, ny = -(q[j][0] - q[i][0]) / L, d = dx * nx + dy * ny; dx = d * nx; dy = d * ny; }   // a side moves straight in or out
  (drag.side ? [i, j] : [i]).forEach(n => { q[n] = [Math.min(photo.width, Math.max(0, q[n][0] + dx)), Math.min(photo.height, Math.max(0, q[n][1] + dy))]; });
  if (okShape(q)) draft = q;
  drawCrop();
});
['pointerup', 'pointercancel'].forEach(t => crop.addEventListener(t, e => { if (drag && e.pointerId === drag.id) { drag = null; drawCrop(); } }));
addEventListener('resize', sizeCrop);
$p('phAdjust').onclick = () => showCrop(true);
$p('phBack').onclick = () => showCrop(false);
$p('phApply').onclick = () => { quad = draft; cutOut(); showCrop(false); draw(); };
$p('phAuto').onclick = () => { draft = CVCard.detect(photo).quad; drawCrop(); };

paintGallery();
loadSaved();
