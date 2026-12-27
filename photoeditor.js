/* ---------- Photo Editor ----------
   Card photo -> corners found (carddetect.js) -> straightened cut-out -> Court Vision background + shadow + card name -> PNG.
   Everything runs on the device; the photo is not uploaded anywhere. */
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
let sprite = null;            // cut-out card with its shadow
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

// cut the card out along the crop lines, straighten it and put its shadow behind it
function cutOut() {
  const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), q = quad;
  const w0 = (D(q[0], q[1]) + D(q[3], q[2])) / 2, h0 = (D(q[0], q[3]) + D(q[1], q[2])) / 2;
  const fit = Math.min(CARD.h / h0, CARD.maxW / w0), f = Math.min(fit * 1.3, Math.max(fit, 1));   // keep detail for the largest card size
  const w = Math.max(2, Math.round(w0 * f)), h = Math.max(2, Math.round(h0 * f));
  const card = document.createElement('canvas'); card.width = w; card.height = h;
  card.getContext('2d').putImageData(new ImageData(CVCard.warp(photo, q, w, h), w, h), 0, 0);
  const side = Math.max(w, h), pad = Math.ceil(side * .1), cv = document.createElement('canvas'), c = cv.getContext('2d');
  cv.width = w + 2 * pad; cv.height = h + 2 * pad;
  c.shadowColor = SHADOW.color; c.shadowOffsetX = side * SHADOW.dx; c.shadowOffsetY = side * SHADOW.dy; c.shadowBlur = side * SHADOW.blur;
  c.drawImage(card, pad, pad);
  sprite = { cv, k: fit / f, ax: pad + w / 2, ay: pad + h / 2, w, h };
}
function setSize(s) {
  pos.s = Math.min(1.3, Math.max(.4, s));
  $p('phSize').value = Math.round(pos.s * 100); $p('phSizeV').textContent = Math.round(pos.s * 100) + '%';
}
function move(x, y) { pos.x = Math.min(OUT, Math.max(0, x)); pos.y = Math.min(OUT, Math.max(0, y)); }   // the middle of the card always stays on the image

/* ---------- Photo in ---------- */
async function usePhoto(src, cors) {
  const im = await loadImg(src, cors), k = Math.min(1, 3000 / Math.max(im.naturalWidth, im.naturalHeight));   // phones run out of memory above this
  const cv = document.createElement('canvas'); cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k);
  const c = cv.getContext('2d', { willReadFrequently: true }); c.imageSmoothingQuality = 'high'; c.drawImage(im, 0, 0, cv.width, cv.height);
  const data = c.getImageData(0, 0, cv.width, cv.height);   // throws when the browser may not read this image
  photoCv = cv; photo = data;
  await assets;
  const r = CVCard.detect(photo);
  quad = r.quad; pos.x = CARD.cx; pos.y = CARD.cy; setSize(1);
  $p('phStart').hidden = true; $p('phWork').hidden = false;
  cutOut(); draw(); showCrop(false);
  if (!r.sure) showCrop(true, true);
}
const busy = on => { ['phUpload', 'phPick'].forEach(i => $p(i).disabled = on); $p('phUpload').textContent = on ? 'Working\u2026' : 'Upload photo'; };
async function useFile(f) {
  if (!f) return;
  const url = URL.createObjectURL(f); busy(true);
  try { await usePhoto(url); } catch (e) { console.warn(e); toast('Could not open that photo. Try a JPG or PNG.'); }
  URL.revokeObjectURL(url); busy(false);
}
$p('phUpload').onclick = () => $p('phFile').click();
$p('phFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; useFile(f); };
const st = $p('phStart');
st.addEventListener('dragover', e => { e.preventDefault(); st.classList.add('over'); });
st.addEventListener('dragleave', () => st.classList.remove('over'));
st.addEventListener('drop', e => { e.preventDefault(); st.classList.remove('over'); useFile(e.dataTransfer.files[0]); });

/* ---------- On hand cards: fills the name and uses the photo saved in Portfolio ---------- */
let cards = null;
function renderCards() {
  const q = $p('phFind').value.trim().toLowerCase(), list = (cards || []).filter(c => !q || String(c.name).toLowerCase().includes(q));
  $p('phList').innerHTML = !cards ? '<p class="stub-note">Loading\u2026</p>' : list.length
    ? list.map(c => `<button type="button" class="ph-card" data-id="${escP(c.id)}">${c.photo ? `<img src="${escP(c.photo)}" alt="" loading="lazy">` : '<i></i>'}<span>${escP(c.name)}${c.photo ? '' : ' <small>(no photo)</small>'}</span></button>`).join('')
    : '<p class="stub-note">No cards found.</p>';
}
const api = (a, extra) => CONFIG.portfolio.endpoint + '?action=' + a + (extra || '') + '&secret=' + encodeURIComponent(CONFIG.portfolio.secret);
const closeSheet = () => { $p('phSheet').hidden = true; };
$p('phPick').onclick = async () => {
  $p('phSheet').hidden = false; $p('phFind').value = ''; renderCards();
  try { const d = await jsonp(api('onhandCards')); if (!d.ok) throw new Error(d.error); cards = d.cards || []; renderCards(); }
  catch (e) { console.warn(e); if (!cards) $p('phList').innerHTML = '<p class="stub-note">Could not load your cards. Close this and try again, or upload a photo.</p>'; }
};
$p('phFind').addEventListener('input', renderCards);
$p('phClose').onclick = closeSheet;
$p('phSheet').addEventListener('click', e => { if (e.target.id === 'phSheet') closeSheet(); });
$p('phList').addEventListener('click', async e => {
  const b = e.target.closest('.ph-card'); if (!b) return;
  const c = cards.find(x => String(x.id) === b.dataset.id); if (!c) return;
  closeSheet(); $p('phName').value = c.name;
  if (!c.photo) return toast('This card has no saved photo. Upload one, the name is already filled in.');
  busy(true);
  const m = /drive\.google\.com/.test(c.photo) && c.photo.match(/[-\w]{25,}/);
  try {
    try { await usePhoto(m ? 'https://lh3.googleusercontent.com/d/' + m[0] + '=w2400' : c.photo, true); }
    catch (_) { const d = await jsonp(api('cardImage', '&cardId=' + encodeURIComponent(c.id)), 60000); if (!d.ok) throw new Error(d.error); await usePhoto(d.data); }
  } catch (err) { console.warn(err); toast('Could not open the saved photo. Upload it instead, the name is already filled in.'); }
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
$p('phNew').onclick = () => { photo = photoCv = quad = sprite = null; $p('phName').value = ''; $p('phWork').hidden = true; $p('phStart').hidden = false; };
$p('phSave').onclick = async () => {
  const b = $p('phSave'); b.disabled = true;
  try {
    await assets; draw();
    const blob = await new Promise(r => out.toBlob(r, 'image/png')); if (!blob) throw new Error('no image');
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = ($p('phName').value.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'court-vision-card') + '.png';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) { console.warn(e); toast('Could not save the image. Try again.'); }
  b.disabled = false;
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
