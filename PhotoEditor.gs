/**
 * Photo Editor backend. A separate file in the same Apps Script project as Code.gs (it uses Code.gs helpers: ss_, cardsSheet_, findRow_, nowStamp_).
 *
 * Code.gs needs these two lines (already in the Code.gs of this project):
 *   doPost, after "const action = ...":   if (action === 'saveEdited') return json_(saveEdited_(body));
 *   doGet,  after "const action = ...":   const pe = photoEditorGet_(action, e.parameter); if (pe) return jsonpOut_(pe, cb);
 *
 * EditedPhotos tab (A-I, created on first save): ID | CardID | Name | Photo | Source | Settings | Updated | By | Rev
 *   CardID = the card it belongs to (blank = a photo that is not linked to a card). A card has one edited photo: saving again replaces it.
 *   Photo = the finished PNG, Source = the untouched photo, Settings = JSON of the crop and layout, so an edit can be reopened. Rev changes on every save.
 *   Files are kept in the "Edited photos" folder inside the item photos folder. A replaced or deleted photo goes to the Drive trash.
 */
const EDITED_SHEET = 'EditedPhotos';
const EDITED_HEADERS = ['ID', 'CardID', 'Name', 'Photo', 'Source', 'Settings', 'Updated', 'By', 'Rev'];

function photoEditorGet_(action, p) {
  if (action === 'editedPhotos') return getEdited_();
  if (action === 'editedImage') return getEditedImage_(p);
  if (action === 'deleteEdited') return deleteEdited_(p.id);
  if (action === 'cardImage') return getCardImage_(p.cardId);
  return null;
}

function editedSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(EDITED_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(EDITED_SHEET);
    sh.getRange(1, 1, 1, EDITED_HEADERS.length).setValues([EDITED_HEADERS]);
    sh.getRange(1, 1, sh.getMaxRows(), EDITED_HEADERS.length).setNumberFormat('@');
  }
  return sh;
}

// Photos of cards that are on hand now, plus photos that are not linked to a card. A card that is sold or shipped drops off the list by itself.
function getEdited_() {
  const sh = editedSheet_(false);
  if (!sh) return { ok: true, items: [] };
  const onhand = {};
  cardsSheet_().getDataRange().getValues().forEach(r => { if (r[9] === 'onhand') onhand[String(r[0])] = String(r[4]); });
  const rows = sh.getDataRange().getValues(); rows.shift();
  const items = rows.filter(r => r[0] && r[3] && (!r[1] || onhand[String(r[1])] !== undefined)).map(r => ({
    id: String(r[0]), cardId: String(r[1] || ''), cardName: r[1] ? onhand[String(r[1])] : '', name: String(r[2]), photo: editedFileId_(r[3]), source: editedFileId_(r[4]),
    settings: String(r[5] || ''), updated: r[6] instanceof Date ? Utilities.formatDate(r[6], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : String(r[6] || ''), by: String(r[7] || ''), rev: String(r[8] || '')
  }));
  items.sort((a, b) => a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0);
  return { ok: true, items };
}
const editedFileId_ = v => (String(v || '').match(/[-\w]{25,}/) || [''])[0];

// b = { id, cardId, name, photo (data URL), source (data URL, or '' to keep the one already saved), settings, by, rev }
function saveEdited_(b) {
  const id = String(b.id || ''), cardId = String(b.cardId || ''), name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!/^ep_[a-z0-9]{6,20}$/.test(id)) return { ok: false, error: 'bad id' };
  if (!name) return { ok: false, error: 'name cannot be empty' };
  if (cardId && !findRow_(cardsSheet_(), cardId)) return { ok: false, error: 'that card no longer exists' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = editedSheet_(true), rows = sh.getDataRange().getValues();
    let at = 0; const extra = [], trash = [];
    for (let r = 1; r < rows.length; r++) {
      if (String(rows[r][0]) === id) { at = r + 1; if (b.rev && String(rows[r][8]) === String(b.rev)) return { ok: true, id: id, rev: String(b.rev) }; }   // the same save sent twice
      else if (cardId && String(rows[r][1]) === cardId) { extra.push(r + 1); trash.push(rows[r][3], rows[r][4]); }   // this card's previous edited photo
    }
    const old = at ? rows[at - 1] : null;
    // new files first: if anything fails here, the current photo is still in place
    const photo = editedFile_(b.photo, name + '.png');
    if (!photo) return { ok: false, error: 'the photo did not arrive' };
    const source = b.source ? editedFile_(b.source, name + ' (original).jpg') : (old ? String(old[4] || '') : '');
    if (old) { trash.push(old[3]); if (b.source) trash.push(old[4]); }
    const row = [id, cardId, name, photo, source, String(b.settings || '').slice(0, 2000), nowStamp_(), String(b.by || '').trim().toLowerCase().slice(0, 30), String(b.rev || '')];
    const to = at || sh.getLastRow() + 1;
    if (to > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 20);
    sh.getRange(to, 1, 1, row.length).setNumberFormat('@').setValues([row]);
    extra.reverse().forEach(r => sh.deleteRow(r));
    trash.forEach(trashEdited_);
    return { ok: true, id: id, rev: String(b.rev || '') };
  } finally { lock.releaseLock(); }
}

function deleteEdited_(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = editedSheet_(false), f = sh && findRow_(sh, id);
    if (!f) return { ok: true };
    sh.deleteRow(f.idx);
    trashEdited_(f.row[3]); trashEdited_(f.row[4]);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

function editedFile_(dataUrl, name) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.*)$/);
  if (!m) return '';
  const parent = DriveApp.getFolderById(DRIVE_FOLDER_ID), it = parent.getFoldersByName('Edited photos'), folder = it.hasNext() ? it.next() : parent.createFolder('Edited photos');
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name.replace(/[\\/:*?"<>|]+/g, '-')));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}
function trashEdited_(url) { const id = editedFileId_(url); if (id) try { DriveApp.getFileById(id).setTrashed(true); } catch (err) {} }

// A saved image as a data URL, for browsers that may show a Drive image but not read it
function asData_(blob) { return { ok: true, data: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) }; }
function getEditedImage_(p) {
  const sh = editedSheet_(false), f = sh && findRow_(sh, p.id), id = f && editedFileId_(f.row[p.which === 'source' ? 4 : 3]);
  return id ? asData_(DriveApp.getFileById(id).getBlob()) : { ok: false, error: 'photo not found' };
}
function getCardImage_(cardId) {
  const f = findRow_(cardsSheet_(), cardId);
  if (!f || !f.row[7]) return { ok: false, error: 'no photo saved for this card' };
  const url = String(f.row[7]), id = /drive\.google\.com/.test(url) && url.match(/[-\w]{25,}/);
  return asData_(id ? DriveApp.getFileById(id[0]).getBlob() : UrlFetchApp.fetch(url).getBlob());
}
