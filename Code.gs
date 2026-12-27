/**
 * trackello backend — Google Apps Script Web App
 * ------------------------------------------------------
 * Tracks the whole lifecycle of a portfolio item (card):
 *   onhand -> shipping -> shipped -> (shipping recorded ->) sold
 * plus a Finance ledger of billable events and a Receipts archive of every generated receipt image.
 *
 * SHEET TABS
 *   Cards   (A-AD): ID | PurchaseDate | Seller | BoughtBy | ItemName | PurchaseCost | PurchasePayMethod | Photo | PurchaseNotes | Status |
 *                   SoldDate | SoldTo | SoldPrice | ShipType | ShippingMethod | ShippingFee | ShippingDeductedFrom | ShippingScheduledDate |
 *                   ShippedDate | ShippingProofPhoto | ShippingRecorded | PurchaseReceiptURL | SaleReceiptURL | ShipBatchID | ShippingAddress | ShippedTime |  ShippingContact | SaleNotes | LotID | LotName | ShippedBy
 *                   LotID/LotName (AC-AD) group cards bought together as a lot; blank = a normal single card.
 *                   TargetPrice / TargetMax (AF-AG, Commercial app): target sale price; TargetMax is the top of a range (blank/0 = a single price). Created on first use.
 *                   Auction (AH): manual flag "Y" = the card was put up for auction. It is NOT a status: it is a subtype of onhand while the card is onhand,
 *                   it can be set or cleared on a card of ANY status (onhand, pending, shipping, sold, safekeep, traded), and it is kept when the card changes status. Created on first use.
 *                   AuctionStart / AuctionEnd / AuctionLink / AuctionStartBid / AuctionIncrement (AI-AM): the auction's start and end ('yyyy-MM-ddTHH:mm'), its link, starting bid and bid increment (PHP); cleared when the Auction tag is removed.
 *                   Status is one of: onhand, shipping, shipped, safekeep, traded.
 *                   SAFEKEEP = sold and already paid, but we keep the card for the buyer. It keeps its sale details (buyer, price, sale receipt) and has no
 *                   shipping task, so it is not in the Shipping feed. A safekeep card can later get its own shipping task (createShippingTask with safekeep cards).
 *                   PENDING is not a stored status: Portfolio / Commercial show a card as "pending" while it sits on a shipping task that has no sale date and no
 *                   sale receipt yet (customer has not paid). It keeps its cost value until the sale receipt is linked, then becomes shipping/sold (see getPortfolio_).
 *                   A shipping task can exist BEFORE its sale receipt (customer about to pay / pays at shipping): the cards are
 *                   shipping/shipped with a ShipBatchID but no SoldDate and no SaleReceiptURL (see pendingSale_). The sale receipt
 *                   later links to it by that batch ID (body.shippingTaskId).
 *   Finance (A-N):  ID | CardID | Type | Date | Description | Amount | PayMethod | Recorded | RecordedDate | ReceiptURL | Flow | Images | Notes | Time
 *                   Type: purchase, sale, shipping, trade, transfer, manual.  Flow: inflow, outflow, none.
 *   Receipts (A-F): ID | Type | Date | URL | Description | Time      Type: purchase, sale, trade, transfer.
 *   Balance (A-G):  UpdatedAt | Cash | Maribank | Others | Note | Reserves | Skip   (one row per save; the last row is the baseline)
 *   Events:         ID | Date | Title | Time | Notes   (created automatically)
 *   Entities (A-K): ID | Name | Contact | Aliases | Created | Address | Email | Facebook | Payment | Notes | Profile   (sellers, buyers, trade partners; created automatically).
 *                   Profile (K) is a small JSON: gender, nickname, flags, blacklist and the profile photo link. Photos are saved in PROFILE_FOLDER_ID on Drive.
 *                   Payment is pipe-separated. Address is filled from a sale receipt's shipping address when the entity has none.
 *   Organization (A-O): ID | Kind | Title | Role | ParentID | Apps | Body | Created | Notifs | Metric | Target | Start | Deadline | Archived | Channel   (created automatically; Channel = fb | ig | all for the Socials goals (metric followers / views); Archived = '1' for a goal that was archived, it is then hidden from the Goals list and the Home widget)
 *                   Kind: person (Title = name, ParentID = who they report to, Apps = pipe-separated app ids, Notifs = pipe-separated Home alert keys), process, faq.
 *                   Aliases are other spellings (pipe-separated) that resolve to this entity.
 *   Creatives (A-Q): ID | Kind | ReceiptKey | Title | Date | Status | Platforms | Notes | Caption | Edited | Auto | Created | DoneDate | Cards | Previews | Time | Hidden
 *                   Kind: video (a vlog task) or post. Posts are one row per receipt group of cards (ID = pg_<receiptKey>), or a
 *                   hand-made / merged task (ID = pc_<id>, Cards = pipe-separated card IDs that belong to it).
 *                   Status: todo | done | posted (videos); todo | posted (posts; edited is derived from the Edited column).
 *                   Creatives only works with To do / Done. 'posted' is set from the Socials app (Publish) and carries the Facebook link + all-time views in Platforms.fb {on,date,link,views,viewsAt}.
 *                   Videos: Cards = pipe-separated card IDs linked to the vlog (filled automatically from the receipt, editable by hand; '-' = deliberately empty).
 *                   Previews (O) = JSON array of edited-photo preview links (posts).
 *                   Time (P) = planned post time 'HH:mm' (blank = no time set; used by the Socials Planner). Hidden (Q) = '1' when the task is hidden from the Done / Planner lists.
 *   Socials (A-G):  Date | Views | Engagement | Follows | Unfollows | Followers | Reach   (one row per day; filled by syncSocials from the Facebook Page, or by hand)
 *   Socials columns: Date | Views | Engagement | Follows | Unfollows (old, not shown) | Followers (old daily total, only a fallback) | Reach | ProfileVisits.
 *   SocialsMeta key 'followers' = {total} with the time it was saved: the Total followers scorecard.
 *   SocialsIG (A-H) / SocialsMetaIG (A-C): the same two tabs for Instagram (created on first use). Every social action takes platform=fb|ig (default fb).
 *   Skits (A-M):    ID | Title | Link | Platform | Thumb | Notes | Status | VideoID | Created | Done | Updated | EmbedId | By   (Skits app, created automatically; By = who suggested it; Thumb / EmbedId are no longer used by the app)
 *                   Status: todo | edit (moved to a Creatives video task, VideoID) | done. A skit in 'edit' reads as done once that video task is posted, and goes back to todo if the video task is deleted.
 *                   Link = YouTube / Instagram / Facebook / TikTok video (optional: an idea needs no link). Thumb = preview image (TikTok / Instagram / Facebook previews are copied to Drive because their links expire).
 *   SocialsMeta (A-C): Key | Value | Updated   (audience = followers vs non-followers views, traffic = traffic sources, sync = last Facebook sync; all-time panels)
 *                   Facebook sync needs two Script Properties (Project Settings > Script properties): FB_PAGE_ID and FB_PAGE_TOKEN (a Page access token with read_insights + pages_read_engagement).
 *                   Platforms is JSON {fb,ig,yt,tt: {on,date,link}}. Edited = pipe-separated card IDs already edited (posts).
 *   Topics (A-K):   ID | Title | Body | AddedBy | Added | Status | Conclusion | ConcludedBy | Concluded | Comments | Updated   (Topic board, created automatically)
 *                   Status: open | resolved. Comments is a JSON array of {id, by, at, text}; every note, comment and conclusion records who wrote it and when.
 *   Tickets (A-L):  ID | Type | Title | Body | By | Created | Status | Accepted | Done | Version | Note | Updated   (App Dev feature / bug requests, created automatically)
 *                   Type: feature | bug.  Status: pending (new request) | building (accepted by the admin, in the build queue) | done | declined.
 *                   Version = the version it shipped in (optional, set when marked done). Note = reason declined / what was done.
 *   Versions (A-F): ID | Version | Notes | Date | By | Updated   (version history shown from the footer; only the admin can add / edit / delete)
 *   Users (A-C):    Username | Password | UpdatedAt   (created automatically with the five team logins; passwords are stored as plain text so the admin can view them)
 *   EditedPhotos (A-I): ID | CardID | Name | Photo | Source | Settings | Updated | By | Rev   (Photo Editor, created on first save; one edited photo per card)
 *   Optional columns/tabs are created by the script on first use. Interest settings are kept in Script Properties.
 *
 * DEPLOY: Deploy > Manage deployments > edit your Web app > Version: New version > Deploy.
 *
 * POST actions: purchase, sell, trade, transfer, shipPhoto, cardPhoto, financeReceipt, saveFinance
 * GET  actions: setLot, clearLot, setTargets, portfolio, onhandCards, finance, shipping, receipts, syncStatus, record, unrecord, balance, saveBalance, saveInterest,
 *               markShipped, updateShipped, unmarkShipped, revertToOnhand, deleteCard, deleteFinance, renameCard, linkFinanceReceipt,
 *               unlinkFinanceReceipt, clearPhoto, addFinance, receiptImpact, deleteReceipt, updateShipping, events, saveEvent, deleteEvent,
 *               entities, entityCards, entityNames, saveEntity, mergeEntities, deleteEntity, organization, saveOrgItem, archiveOrgItem, deleteOrgItem, creatives, saveCreative, setCreativeCards,
 *               completeCreatives, deleteCreative, addFreePost, mergeVideoTasks, savePostGroup, allCards, setPostViews, socials, syncSocials, saveSocialDay, importSocialMetric, saveSocialPanel, login, changePassword, listUsers, createShippingTask, cancelShipping, setSafekeep, mergeShippingTasks, setAuction, titleCaseCards,
 *               setPostChannels, skits, saveSkit, skitToVideo, deleteSkit, linkPreview,
 *               topicUsers, topics, saveTopic, addTopicComment, resolveTopic, reopenTopic, deleteTopic,
 *               tickets, saveTicket, setTicketStatus, deleteTicket, versions, saveVersion, deleteVersion
 *   Small ID-only mutations are GET + JSONP (Apps Script does not reliably send CORS headers on POST responses).
 */

const SHEET_ID = '1It4a7gEvyxr-gz4SL6gClC84o6mfxjr9Ooho_DxjL9o';
const CARDS_SHEET = 'Cards';
const FINANCE_SHEET = 'Finance';
const RECEIPTS_SHEET = 'Receipts';
const DRIVE_FOLDER_ID = '1CYJ4iiiulbWoxY-4gn809_EFyD_XvC00';       // item/purchase photos
const SHIP_PHOTO_FOLDER_ID = '1vYYjKr46QFs1C66ICvrGZpoMJyeYDfeC';  // proof-of-shipment photos
const RECEIPT_FOLDER_ID = '1YDEr3rLQD5VGKXq6XdoOZnKp5V-Js3E8';     // generated receipt images
const PROFILE_FOLDER_ID = '1OzWDe1-E8qax987mAdTWRLOrvPke9PNn';     // marketing / entity profile photos
const EDITED_FOLDER_ID = '1lWssbYL46KAFQ2DM6_MzWcgntQYgjjlA';      // Photo Editor: finished card photos (their untouched originals go in an Originals subfolder)
const SECRET = 'courtvision_$0819';
const MAX_TASK_IMAGES = 5;

/* ---------- entry points ---------- */

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.secret !== SECRET) return json_({ ok: false, error: 'unauthorized' });
    const action = body.action || 'purchase';
    if (action === 'saveEdited') return json_(saveEdited_(body));   // photo editor
    if (action === 'purchase' || action === 'sell' || action === 'trade' || action === 'transfer') return json_(runOnce_(body, action));
    if (action === 'shipPhoto') return json_(handleShipPhoto_(body));
    if (action === 'cardPhoto') return json_(handleCardPhoto_(body));
    if (action === 'financeReceipt') return json_(handleFinanceReceipt_(body));
    if (action === 'saveFinance') return json_(handleSaveFinance_(body));
    if (action === 'entityPhoto') return json_(handleEntityPhoto_(body));
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function doGet(e) {
  const cb = e.parameter.callback;
  try {
    if ((e.parameter.secret || '') !== SECRET) return jsonpOut_({ ok: false, error: 'unauthorized' }, cb);
    const action = e.parameter.action || 'portfolio';
    const pe = photoEditorGet_(action, e.parameter); if (pe) return jsonpOut_(pe, cb);   // photo editor
    if (action === 'portfolio') return jsonpOut_(getPortfolio_(), cb);
    if (action === 'onhandCards') return jsonpOut_(getOnhandCards_(e.parameter.safekeep === '1'), cb);
    if (action === 'finance') return jsonpOut_(getFinance_(), cb);
    if (action === 'shipping') return jsonpOut_(getShipping_(), cb);
    if (action === 'receipts') return jsonpOut_(getReceipts_(), cb);
    if (action === 'syncStatus') return jsonpOut_(syncStatus_(e.parameter.syncId), cb);
    if (action === 'record') return jsonpOut_(recordFinance_(e.parameter.financeId), cb);
    if (action === 'balance') return jsonpOut_(getBalance_(), cb);
    if (action === 'saveBalance') return jsonpOut_(saveBalance_(e.parameter), cb);
    if (action === 'saveInterest') return jsonpOut_(saveInterest_(e.parameter.json), cb);
    if (action === 'unrecord') return jsonpOut_(unrecordFinance_(e.parameter.financeId), cb);
    if (action === 'markShipped') return jsonpOut_(markShipped_(e.parameter.cardId, e.parameter.date, e.parameter.time, e.parameter.by), cb);
    if (action === 'updateShipped') return jsonpOut_(updateShipped_(e.parameter), cb);
    if (action === 'unmarkShipped') return jsonpOut_(unmarkShipped_(e.parameter.cardId), cb);
    if (action === 'revertToOnhand') return jsonpOut_(revertToOnhand_(e.parameter.cardId), cb);
    if (action === 'deleteCard') return jsonpOut_(deleteCard_(e.parameter.cardId), cb);
    if (action === 'deleteFinance') return jsonpOut_(deleteFinance_(e.parameter.financeId), cb);
    if (action === 'renameCard') return jsonpOut_(renameCard_(e.parameter.cardId, e.parameter.name), cb);
    if (action === 'setLot') return jsonpOut_(setLot_(e.parameter), cb);
    if (action === 'clearLot') return jsonpOut_(clearLot_(e.parameter), cb);
    if (action === 'commercialLog') return jsonpOut_(getCommercialLog_(), cb);
    if (action === 'setTargets') return jsonpOut_(setTargets_(e.parameter), cb);
    if (action === 'offers') return jsonpOut_(getOffers_(), cb);
    if (action === 'saveOffers') return jsonpOut_(saveOffers_(e.parameter), cb);
    if (action === 'linkFinanceReceipt') return jsonpOut_(linkFinanceReceipt_(e.parameter), cb);
    if (action === 'unlinkFinanceReceipt') return jsonpOut_(setTaskReceipt_(e.parameter.financeId, ''), cb);
    if (action === 'clearPhoto') return jsonpOut_(clearPhoto_(e.parameter.cardId, e.parameter.which), cb);
    if (action === 'addFinance') return jsonpOut_(addFinance_(e.parameter), cb);
    if (action === 'receiptImpact') return jsonpOut_(receiptImpact_(e.parameter.receiptId), cb);
    if (action === 'deleteReceipt') return jsonpOut_(deleteReceipt_(e.parameter.receiptId), cb);
    if (action === 'updateShipping') return jsonpOut_(updateShipping_(e.parameter), cb);
    if (action === 'createShippingTask') return jsonpOut_(createShippingTask_(e.parameter), cb);
    if (action === 'cancelShipping') return jsonpOut_(cancelShipping_(e.parameter.cardIds), cb);
    if (action === 'setSafekeep') return jsonpOut_(setSafekeep_(e.parameter.cardIds), cb);
    if (action === 'setAuction') return jsonpOut_(setAuction_(e.parameter), cb);
    if (action === 'titleCaseCards') return jsonpOut_(titleCaseCards_(), cb);
    if (action === 'mergeShippingTasks') return jsonpOut_(mergeShippingTasks_(e.parameter), cb);
    if (action === 'entities') return jsonpOut_(getEntities_(), cb);
    if (action === 'entityNames') return jsonpOut_(getEntityNames_(), cb);
    if (action === 'entityCards') return jsonpOut_(getEntityCards_(e.parameter.entityId), cb);
    if (action === 'organization') return jsonpOut_(getOrg_(), cb);
    if (action === 'saveOrgItem') return jsonpOut_(saveOrgItem_(e.parameter), cb);
    if (action === 'archiveOrgItem') return jsonpOut_(archiveOrgItem_(e.parameter.id, e.parameter.archived), cb);
    if (action === 'deleteOrgItem') return jsonpOut_(deleteOrgItem_(e.parameter.id), cb);
    if (action === 'saveEntity') return jsonpOut_(saveEntity_(e.parameter), cb);
    if (action === 'mergeEntities') return jsonpOut_(mergeEntities_(e.parameter), cb);
    if (action === 'deleteEntity') return jsonpOut_(deleteEntity_(e.parameter.entityId), cb);
    if (action === 'events') return jsonpOut_(getEvents_(), cb);
    if (action === 'saveEvent') return jsonpOut_(saveEvent_(e.parameter), cb);
    if (action === 'deleteEvent') return jsonpOut_(deleteEvent_(e.parameter.eventId), cb);
    if (action === 'creatives') return jsonpOut_(getCreatives_(), cb);
    if (action === 'saveCreative') return jsonpOut_(saveCreative_(e.parameter), cb);
    if (action === 'setCreativeCards') return jsonpOut_(setCreativeCards_(e.parameter), cb);
    if (action === 'completeCreatives') return jsonpOut_(completeCreatives_(e.parameter), cb);
    if (action === 'deleteCreative') return jsonpOut_(deleteCreative_(e.parameter.id), cb);
    if (action === 'addFreePost') return jsonpOut_(addFreePost_(e.parameter), cb);
    if (action === 'mergeVideoTasks') return jsonpOut_(mergeVideoTasks_(e.parameter), cb);
    if (action === 'savePostGroup') return jsonpOut_(savePostGroup_(e.parameter), cb);
    if (action === 'allCards') return jsonpOut_(getAllCards_(), cb);
    if (action === 'plan') return jsonpOut_(getPlan_(), cb);
    if (action === 'saveSlot') return jsonpOut_(saveSlot_(e.parameter), cb);
    if (action === 'deleteSlot') return jsonpOut_(deleteSlot_(e.parameter.id), cb);
    if (action === 'linkSlot') return jsonpOut_(linkSlot_(e.parameter), cb);
    if (action === 'clearSlots') return jsonpOut_(clearSlots_(e.parameter), cb);
    if (action === 'saveTemplate') return jsonpOut_(saveTemplate_(e.parameter), cb);
    if (action === 'deleteTemplate') return jsonpOut_(deleteTemplate_(e.parameter.id), cb);
    if (action === 'applyTemplates') return jsonpOut_(applyTemplates_(e.parameter), cb);
    if (action === 'saveWeekAsTemplate') return jsonpOut_(saveWeekAsTemplate_(e.parameter), cb);
    if (action === 'setPostViews') return jsonpOut_(setPostViews_(e.parameter), cb);
    if (action === 'socials') return jsonpOut_(getSocials_(), cb);
    if (action === 'syncSocials') return jsonpOut_(syncSocials_(e.parameter), cb);
    if (action === 'saveSocialDay') return jsonpOut_(saveSocialDay_(e.parameter), cb);
    if (action === 'importSocialMetric') return jsonpOut_(importSocialMetric_(e.parameter), cb);
    if (action === 'saveSocialPanel') return jsonpOut_(saveSocialPanel_(e.parameter), cb);
    if (action === 'setPostChannels') return jsonpOut_(setPostChannels_(e.parameter), cb);
    if (action === 'skits') return jsonpOut_(getSkits_(), cb);
    if (action === 'saveSkit') return jsonpOut_(saveSkit_(e.parameter), cb);
    if (action === 'skitToVideo') return jsonpOut_(skitToVideo_(e.parameter), cb);
    if (action === 'deleteSkit') return jsonpOut_(deleteSkit_(e.parameter.id), cb);
    if (action === 'linkPreview') return jsonpOut_(linkPreview_(e.parameter), cb);
    if (action === 'topics') return jsonpOut_(getTopics_(), cb);
    if (action === 'topicUsers') return jsonpOut_(getTopicUsers_(), cb);
    if (action === 'saveTopic') return jsonpOut_(saveTopic_(e.parameter), cb);
    if (action === 'addTopicComment') return jsonpOut_(addTopicComment_(e.parameter), cb);
    if (action === 'resolveTopic') return jsonpOut_(resolveTopic_(e.parameter), cb);
    if (action === 'reopenTopic') return jsonpOut_(reopenTopic_(e.parameter), cb);
    if (action === 'deleteTopic') return jsonpOut_(deleteTopic_(e.parameter), cb);
    if (action === 'tickets') return jsonpOut_(getTickets_(), cb);
    if (action === 'saveTicket') return jsonpOut_(saveTicket_(e.parameter), cb);
    if (action === 'setTicketStatus') return jsonpOut_(setTicketStatus_(e.parameter), cb);
    if (action === 'deleteTicket') return jsonpOut_(deleteTicket_(e.parameter), cb);
    if (action === 'versions') return jsonpOut_(getVersions_(), cb);
    if (action === 'saveVersion') return jsonpOut_(saveVersion_(e.parameter), cb);
    if (action === 'deleteVersion') return jsonpOut_(deleteVersion_(e.parameter), cb);
    if (action === 'login') return jsonpOut_(login_(e.parameter), cb);
    if (action === 'changePassword') return jsonpOut_(changePassword_(e.parameter), cb);
    if (action === 'listUsers') return jsonpOut_(listUsers_(e.parameter), cb);
    return jsonpOut_({ ok: false, error: 'unknown action' }, cb);
  } catch (err) {
    return jsonpOut_({ ok: false, error: String(err) }, cb);
  }
}

/* ---------- writes ---------- */

// Receipt syncs (purchase / sell / trade / transfer) carry a syncId made by the app. Handled one at a time, and a
// syncId that already finished is answered from the cache instead of running again, so the app can
// safely re-send a request it never got an answer to without creating duplicates.
function runOnce_(body, action) {
  const handler = action === 'purchase' ? handlePurchase_ : action === 'sell' ? handleSell_ : action === 'transfer' ? handleTransfer_ : handleTrade_;
  const id = body.syncId ? String(body.syncId).slice(0, 60) : '';
  if (!id) return handler(body);
  const lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    const cache = CacheService.getScriptCache();
    const seen = cache.get('sync_' + id);
    if (seen) { const r = JSON.parse(seen); r.duplicate = true; return r; }
    const r = handler(body);
    if (r && r.ok) cache.put('sync_' + id, JSON.stringify(r), 21600);   // remembered for 6 hours
    return r;
  } finally { lock.releaseLock(); }
}
function syncStatus_(id) {
  const v = CacheService.getScriptCache().get('sync_' + String(id || '').slice(0, 60));
  return v ? { ok: true, done: true, result: JSON.parse(v) } : { ok: true, done: false };
}
// An image that fails to upload must not stop the cards and Finance tasks from being created: it is skipped and counted.
function safeSave_(dataUrl, name, folderId) {
  try { return saveImage_(dataUrl, name, folderId); } catch (err) { return ''; }
}

function handlePurchase_(body) {
  const cards = cardsSheet_(), fin = financeSheet_();
  let photosFailed = 0;
  const items = body.items || [];
  if (!items.length) return { ok: true };
  items.forEach(it => { it.name = titleCase_(it.name); });   // new cards are always saved in title case
  const seller = resolveParty_(body.seller);   // saved entity (spelling-safe), created on first use

  let receiptUrl = '', receiptSaved = false;
  if (body.receiptPhoto && body.receiptPhoto.src) {
    receiptUrl = safeSave_(body.receiptPhoto.src, 'purchase-receipt-' + (body.date || todayStr_()) + '-' + newId_('r'), RECEIPT_FOLDER_ID);
    if (receiptUrl) { try { appendReceipt_('purchase', body.date || todayStr_(), receiptUrl, 'Purchase from ' + (seller || '\u2014'), body.time); receiptSaved = true; } catch (err) {} }
  }

  // lots: cards bought together carry the same lotId (Cards cols AC-AD); payments: one receipt paid from several sources
  const lotted = items.some(it => it.lotId && it.portfolio);
  if (lotted) ensureCardsColumns_(cards);
  const pays = cleanPayments_(body.payments);
  const payLabel = pays.length ? pays.map(p => p.method).join(' + ') : (body.pay || '');

  const cardRows = [], finRows = [];
  items.forEach(it => {
    let photoUrl = '';
    if (it.photo && it.photo.src) { photoUrl = it.photo.kind === 'link' ? it.photo.src : safeSave_(it.photo.src, it.name, DRIVE_FOLDER_ID); if (it.photo.kind !== 'link' && !photoUrl) photosFailed++; }
    let cardId = '';
    if (it.portfolio) {
      cardId = newId_('c');
      cardRows.push([cardId, body.date || '', seller, body.people || '', it.name || '', it.cost || 0,
        payLabel, photoUrl, body.notes || '', 'onhand', '', '', '', '', '', '', '', '', '', '', false,
        receiptUrl, '', ''].concat(lotted ? ['', '', '', '', String(it.lotId || ''), String(it.lotName || '').slice(0, 200)] : []));
    }
    // every purchased item bills to Finance, portfolio or not
    finRows.push([newId_('f'), cardId, 'purchase', body.date || '', it.name || '(unnamed item)', it.cost || 0, body.pay || '', false, '', receiptUrl, 'outflow']);
  });
  // shipping paid on a purchase is a real outflow too: its own Finance row under the same receipt, paid from the same source(s)
  // body.shipMethod (Meet-up, LBC, Online Shopping...) goes in the description; body.shipPay = the shipping was paid from a different account than the items (e.g. items by Maribank, shipping in Cash)
  const shipFee = Number(body.ship) || 0, shipPay = String(body.shipPay || '').trim().slice(0, 60), shipHow = String(body.shipMethod || '').trim().slice(0, 40);
  const shipRow = shipFee > 0 ? [newId_('f'), '', 'purchase', body.date || '', 'Shipping' + (shipHow ? ' (' + shipHow + ')' : '') + ': purchase from ' + (seller || '\u2014'), shipFee, shipPay || body.pay || '', false, '', receiptUrl, 'outflow'] : null;
  if (shipRow && !shipPay) finRows.push(shipRow);
  const finOut = splitByPayments_(finRows, pays);   // one Finance row per payment source (a row that straddles two sources is split)
  if (shipRow && shipPay) finOut.push(shipRow);       // its own account: never split across the item payments
  appendRows_(cards, cardRows);
  appendRows_(fin, finOut);
  let creatives = 0;
  if (body.vlog) { try { addVlog_(body, 'Purchase from ' + (seller || '\u2014'), body.date || todayStr_(), receiptUrl); creatives = 1; } catch (err) {} }
  return { ok: true, receipt: receiptSaved, cards: cardRows.length, finance: finOut.length, creatives, photosFailed };
}

function handleSell_(body) {
  const cards = cardsSheet_(), fin = financeSheet_();
  const list = body.items || [];
  if (!list.length) return { ok: true };
  ensureCardsColumns_(cards);
  const contact = String(body.shipContact || '').trim().slice(0, 60);
  const saleNotes = String(body.notes || '').trim().slice(0, 1000);
  const buyer = resolveParty_(body.buyer, contact, String(body.shipAddress || '').trim());   // saved entity (spelling-safe); remembers the contact number and, if it has none yet, the address
  const noShip = body.shipType === 'none';
  const address = String(body.shipAddress || '').trim().slice(0, 500);
  const packaging = Number(body.packaging) || 0;
  const perFee = list.length ? (Number(body.shipFee) || 0) / list.length : 0;
  // A shipping task made before this receipt (customer about to pay / paid at shipping) is linked by its batch ID: its cards keep
  // that batch, and cards that already shipped stay shipped.
  const taskId = String(body.shippingTaskId || '').trim();
  const holdKeep = body.safekeep === true || body.safekeep === 'true';   // paid, but the cards stay with us for the buyer: status safekeep, no shipping task
  // a safekeep sale is still a sale (an inflow in Finance); its Finance rows carry this note (Notes, col M) so it is clear the cards are still with us
  const keepNote = holdKeep ? ['', 'Held for safekeep: paid, the cards stay with us for the buyer'] : [];
  if (holdKeep) ensureFinanceColumns_(fin);
  const data = cards.getDataRange().getValues();
  const linked = !!taskId && data.slice(1).some(r => String(r[23]) === taskId && pendingSale_(r));
  const batchId = linked ? taskId : newId_('b');

  let receiptUrl = '', receiptSaved = false;
  if (body.receiptPhoto && body.receiptPhoto.src) {
    receiptUrl = safeSave_(body.receiptPhoto.src, 'sold-receipt-' + (body.date || todayStr_()) + '-' + newId_('r'), RECEIPT_FOLDER_ID);
    if (receiptUrl) { try { appendReceipt_('sale', body.date || todayStr_(), receiptUrl, 'Sale to ' + (buyer || '\u2014'), body.time); receiptSaved = true; } catch (err) {} }
  }

  const rowOf = {}, finRows = [];
  for (let r = 1; r < data.length; r++) if (data[r][0] !== '') rowOf[String(data[r][0])] = r + 1;
  let moved = 0, shippedCard = '';
  list.forEach(it => {
    const found = rowOf[String(it.cardId)] ? { idx: rowOf[String(it.cardId)] } : null;
    if (!found) return;
    moved++;
    // Every sale — shipped or not — goes into the "shipping" queue so it shows up under To ship.
    const was = data[found.idx - 1], keep = linked && was[9] === 'shipped' && String(was[23]) === taskId;   // already shipped before its receipt: stays shipped
    if (keep && !shippedCard) shippedCard = String(it.cardId);
    const safe = holdKeep && !keep;   // a card that already shipped cannot be held back
    cards.getRange(found.idx, 10, 1, 1).setValue(keep ? 'shipped' : safe ? 'safekeep' : 'shipping'); // Status (col J)
    cards.getRange(found.idx, 11, 1, 8).setValues([[           // SoldDate..ShippingScheduledDate (cols K-R)
      body.date || '', buyer, Number(it.cost) || 0,
      body.shipType || '', body.shipMethod || '', noShip ? 0 : perFee,
      body.shipDeductFrom || '', safe ? '' : (body.shipSched || '')   // a safekeep card has no schedule until it gets its own shipping task
    ]]);
    cards.getRange(found.idx, 23, 1, 1).setValue(receiptUrl); // SaleReceiptURL (col W)
    cards.getRange(found.idx, 24, 1, 2).setValues([[safe ? '' : batchId, address]]); // ShipBatchID (blank for safekeep: not on a task), ShippingAddress (cols X-Y)
    cards.getRange(found.idx, 27, 1, 2).setNumberFormat('@').setValues([[contact, saleNotes]]); // ShippingContact, SaleNotes (cols AA-AB); text format keeps a leading 0
    finRows.push([newId_('f'), it.cardId, 'sale', body.date || '', 'Sale: ' + (it.name || '(unnamed item)'), Number(it.cost) || 0, body.pay || '', false, '', receiptUrl, 'inflow'].concat(keepNote));
  });
  // a task that shipped before its receipt already has its shipping Finance entry (made with PHP 0 and no receipt): fill in fee, source and receipt now
  if (shippedCard) {
    findShippingFinance_(fin, [taskId, shippedCard]).forEach(f => {
      fin.getRange(f.idx, 6, 1, 2).setValues([[noShip ? 0 : (Number(body.shipFee) || 0), body.shipDeductFrom || '']]);   // Amount, PayMethod (F-G)
      fin.getRange(f.idx, 10, 1, 1).setValue(receiptUrl);                                                              // ReceiptURL (J)
    });
  }
  // packaging the buyer paid for is part of "total received": one inflow row for the whole receipt
  if (packaging > 0) {
    finRows.push([newId_('f'), '', 'sale', body.date || '', 'Packaging: sale to ' + (buyer || '\u2014'), packaging, body.pay || '', false, '', receiptUrl, 'inflow'].concat(keepNote));
  }
  // shipping the buyer paid us ("care of buyer") is money received too: one inflow row per receipt
  // body.shipReceivedIn = the shipping money came into a different account than the rest of the sale (e.g. sale in Maribank, shipping in Cash)
  const buyerShipping = body.shipType === 'buyer' ? (Number(body.shipFee) || 0) : 0, shipRecIn = String(body.shipReceivedIn || '').trim().slice(0, 60);
  let shipRecRow = null;
  if (buyerShipping > 0) {
    const row = [newId_('f'), '', 'sale', body.date || '', 'Shipping paid by buyer: sale to ' + (buyer || '\u2014'), buyerShipping, shipRecIn || body.pay || '', false, '', receiptUrl, 'inflow'].concat(keepNote);
    if (shipRecIn) shipRecRow = row; else finRows.push(row);
  }
  const finOut = splitByPayments_(finRows, cleanPayments_(body.payments));   // received in several accounts: one Finance row per account
  if (shipRecRow) finOut.push(shipRecRow);   // its own account: never split across the sale's payments
  appendRows_(fin, finOut);
  let creatives = 0;
  if (body.vlog) { try { addVlog_(body, 'Sale to ' + (buyer || '\u2014'), body.date || todayStr_(), receiptUrl); creatives = 1; } catch (err) {} }
  return { ok: true, receipt: receiptSaved, cards: moved, finance: finOut.length, creatives, linked, safekeep: holdKeep };
}

// Proof of shipment for one card, or (cardIds) for every card of a grouped shipping task.
function handleShipPhoto_(body) {
  const cards = cardsSheet_();
  const ids = splitIds_(Array.isArray(body.cardIds) ? body.cardIds.join(',') : (body.cardIds || body.cardId));
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'card not found' };
  let url = '';
  if (body.photo && body.photo.src) {
    url = body.photo.kind === 'link' ? body.photo.src : saveImage_(body.photo.src, 'shipped-' + todayStr_() + '-' + newId_('s'), SHIP_PHOTO_FOLDER_ID);
  }
  founds.forEach(f => cards.getRange(f.idx, 20, 1, 1).setValue(url)); // ShippingProofPhoto (col T)
  return { ok: true };
}

// A trade moves items in both directions with no sale price on either side. Items given away are marked "traded" on
// Cards; items received optionally become new onhand Cards. Finance gets ONE task with a short title; the item lists go in
// Notes (col M) as "Gave (n)" / "Received (n)".
function handleTrade_(body) {
  const cards = cardsSheet_(), fin = financeSheet_();
  let photosFailed = 0, tradedN = 0, receivedN = 0;
  const tradedItems = body.tradedItems || [];
  const receivedItems = body.receivedItems || [];
  receivedItems.forEach(it => { it.name = titleCase_(it.name); });   // received cards are saved in title case
  if (!tradedItems.length && !receivedItems.length) return { ok: true };

  const tradedTo = resolveParty_(body.tradedTo);
  const partyLabel = tradedTo || body.tradedBy || '\u2014';
  let receiptUrl = '', receiptSaved = false;
  if (body.receiptPhoto && body.receiptPhoto.src) {
    receiptUrl = safeSave_(body.receiptPhoto.src, 'trade-receipt-' + (body.date || todayStr_()) + '-' + newId_('r'), RECEIPT_FOLDER_ID);
    if (receiptUrl) { try { appendReceipt_('trade', body.date || todayStr_(), receiptUrl, 'Trade with ' + partyLabel, body.time); receiptSaved = true; } catch (err) {} }
  }

  tradedItems.forEach(it => {
    const found = findRow_(cards, it.cardId);
    if (!found) return;
    tradedN++;
    cards.getRange(found.idx, 10, 1, 1).setValue('traded'); // Status (col J)
    cards.getRange(found.idx, 11, 1, 3).setValues([[body.date || '', tradedTo, Number(it.cost) || 0]]); // SoldDate/SoldTo/SoldPrice (K-M)
    cards.getRange(found.idx, 23, 1, 1).setValue(receiptUrl); // SaleReceiptURL (col W)
  });

  if (body.receivedPortfolio) {
    receivedItems.forEach(it => {
      let photoUrl = '';
      if (it.photo && it.photo.src) { photoUrl = it.photo.kind === 'link' ? it.photo.src : safeSave_(it.photo.src, it.name, DRIVE_FOLDER_ID); if (it.photo.kind !== 'link' && !photoUrl) photosFailed++; }
      receivedN++;
      cards.appendRow([newId_('c'), body.date || '', tradedTo, body.tradedBy || '', it.name || '', Math.max(0, Number(it.cost) || 0),
        '', photoUrl, body.notes || '', 'onhand', '', '', '', '', '', '', '', '', '', '', false,
        receiptUrl, '', '']);
    });
  }

  const gave = tradedItems.map(i => i.name).filter(Boolean);
  const got = receivedItems.map(i => i.name).filter(Boolean);
  const list = (head, arr) => arr.length ? head + ' (' + arr.length + ')\n' + arr.map(n => '\u2022 ' + n).join('\n') : '';
  const tradeNotes = [list('Gave', gave), list('Received', got)].filter(Boolean).join('\n').slice(0, 2000);
  ensureFinanceColumns_(fin);

  const amt = Number(body.cashAmount) || 0;
  if ((body.cashDirection === 'paid' || body.cashDirection === 'received') && amt > 0) {
    const flow = body.cashDirection === 'received' ? 'inflow' : 'outflow';
    const desc = 'Trade with ' + partyLabel + ' \u2014 cash ' + body.cashDirection;
    fin.appendRow([newId_('f'), '', 'trade', body.date || '', desc, amt, body.cashMethod || '', false, '', receiptUrl, flow, '', tradeNotes]);
  } else {
    // no cash changed hands: still a task to tick off (flow "none" = no money moved)
    fin.appendRow([newId_('f'), '', 'trade', body.date || '', 'Trade with ' + partyLabel + ' \u2014 no cash', 0, '', false, '', receiptUrl, 'none', '', tradeNotes]);
  }

  let creatives = 0;
  if (body.vlog) { try { addVlog_(body, 'Trade with ' + partyLabel, body.date || todayStr_(), receiptUrl); creatives = 1; } catch (err) {} }
  return { ok: true, receipt: receiptSaved, traded: tradedN, received: receivedN, finance: 1, creatives, photosFailed };
}

// A transfer between our own accounts: one Receipts row + two Finance tasks (outflow from source, inflow to destination),
// plus an optional third outflow task for the fee.
function handleTransfer_(body) {
  const fin = financeSheet_();
  const amt = Number(body.amount);
  if (!isFinite(amt) || amt <= 0) return { ok: false, error: 'invalid amount' };
  const from = String(body.from || '').trim().slice(0, 60), to = String(body.to || '').trim().slice(0, 60);
  if (!from || !to || from.toLowerCase() === to.toLowerCase()) return { ok: false, error: 'choose two different accounts' };
  const date = body.date || todayStr_();
  const notes = String(body.notes || '').trim().slice(0, 2000);
  const fee = Number(body.fee) || 0;   // optional, paid from the source account
  if (!isFinite(fee) || fee < 0) return { ok: false, error: 'invalid fee' };

  let receiptUrl = '', receiptSaved = false;
  if (body.receiptPhoto && body.receiptPhoto.src) {
    receiptUrl = safeSave_(body.receiptPhoto.src, 'transfer-receipt-' + date + '-' + newId_('r'), RECEIPT_FOLDER_ID);
    if (receiptUrl) { try { appendReceipt_('transfer', date, receiptUrl, 'Transfer: ' + from + ' \u2192 ' + to, body.time); receiptSaved = true; } catch (err) {} }
  }

  ensureFinanceColumns_(fin);
  const rows = [
    [newId_('f'), '', 'transfer', date, 'Transfer to ' + to, amt, from, false, '', receiptUrl, 'outflow', '', notes],
    [newId_('f'), '', 'transfer', date, 'Transfer from ' + from, amt, to, false, '', receiptUrl, 'inflow', '', notes]
  ];
  // the fee is a real cost taken from the source account: its own outflow task, under the same receipt
  if (fee > 0) rows.push([newId_('f'), '', 'transfer', date, 'Transfer fee: ' + from + ' \u2192 ' + to, fee, from, false, '', receiptUrl, 'outflow', '', '']);
  appendRows_(fin, rows);
  return { ok: true, receipt: receiptSaved, finance: rows.length };
}

// Title case for card names: every word capitalised, the rest lower case. A word that is ALREADY in capitals (SPX, BGS, DONCIC) is left as typed,
// and "psa" / "rc" (any mix of upper and lower case, standing alone) are always made PSA / RC (also PSA10 / PSA-10). Same rules as titlecase.js in the app. Other words to force into capitals when typed in lower case: add them to the list below, e.g. 'BGS'.
const TITLE_KEEP_UPPER = ['PSA', 'RC'];
function titleCase_(s) {
  s = String(s == null ? '' : s).trim();
  let out = '', cap = true;
    const keepCaps = [];   // words that are already in capitals (SPX, PSA, DONCIC) are left exactly as typed
    const capsRe = /[A-Za-z\u00C0-\u024F]{2,}/g; let m;
    while ((m = capsRe.exec(s))) if (m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase()) for (let k = m.index; k < m.index + m[0].length; k++) keepCaps[k] = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (/\s/.test(ch)) { out += ch; cap = true; }
    else if (/[A-Za-z\u00C0-\u024F]/.test(ch)) { out += keepCaps[i] ? ch : cap ? ch.toUpperCase() : ch.toLowerCase(); cap = false; }
    else if (/[0-9]/.test(ch)) { out += ch; cap = false; }
    else { out += ch; if ('-/([{"\u201C\u2018#&+'.indexOf(ch) >= 0) cap = true; }
  }
  TITLE_KEEP_UPPER.forEach(w => { out = out.replace(new RegExp('(^|[^A-Za-z])' + w.charAt(0) + w.slice(1).toLowerCase() + '(?![a-z])', 'g'), '$1' + w); });
  return out;
}
// Fixes the name of EVERY existing card (Cards col E) in one write. Run from the app (Portfolio > Fix titles) or by hand from the editor (fixCardTitles).
// Finance descriptions and old receipt images keep the spelling they were saved with.
function titleCaseCards_() {
  const cards = cardsSheet_(), last = cards.getLastRow();
  if (last < 2) return { ok: true, changed: 0, total: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rng = cards.getRange(2, 5, last - 1, 1), vals = rng.getValues();
    let changed = 0;
    const out = vals.map(r => {
      const v = r[0];
      if (typeof v !== 'string' || !v) return [v];
      const t = titleCase_(v);
      if (t !== v) changed++;
      return [t];
    });
    if (changed) rng.setValues(out);
    return { ok: true, changed: changed, total: vals.filter(r => r[0]).length };
  } finally { lock.releaseLock(); }
}
function fixCardTitles() { Logger.log(JSON.stringify(titleCaseCards_())); }

function renameCard_(cardId, name) {
  if (!cardId) return { ok: false, error: 'missing cardId' };
  name = String(name || '').trim().slice(0, 200);
  if (!name) return { ok: false, error: 'name cannot be empty' };
  const cards = cardsSheet_();
  const found = findRow_(cards, cardId);
  if (!found) return { ok: false, error: 'not found' };
  cards.getRange(found.idx, 5, 1, 1).setValue(name); // ItemName (col E)
  return { ok: true };
}

// Lots: cards that belong together share a LotID (Cards col AC) and LotName (AD). cardIds is a comma list.
function setLot_(p) {
  const ids = splitIds_(p.cardIds), lotId = String(p.lotId || '').trim().slice(0, 60), name = String(p.lotName || '').trim().slice(0, 200);
  if (!ids.length || !lotId) return { ok: false, error: 'missing cardIds or lotId' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  const rowOf = rowIndex_(cards);
  let n = 0;
  ids.forEach(id => { const idx = rowOf[id]; if (!idx) return; cards.getRange(idx, 29, 1, 2).setNumberFormat('@').setValues([[lotId, name]]); n++; });
  return { ok: true, updated: n };
}
function clearLot_(p) {
  const ids = splitIds_(p.cardIds);
  if (!ids.length) return { ok: false, error: 'missing cardIds' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  const rowOf = rowIndex_(cards);
  let n = 0;
  ids.forEach(id => { const idx = rowOf[id]; if (!idx) return; cards.getRange(idx, 29, 1, 2).setValues([['', '']]); n++; });
  return { ok: true, updated: n };
}

// Commercial: target sale price per card. pairs = "cardId:low" or "cardId:low:high", comma separated. An empty low clears the target;
// a high that is not above the low means a single price. Stored in Cards AF (TargetPrice) and AG (TargetMax).
function ensureTargetColumns_(cards) {
  const need = 33;
  if (cards.getMaxColumns() < need) cards.insertColumnsAfter(cards.getMaxColumns(), need - cards.getMaxColumns());
  const h = cards.getRange(1, 32, 1, 2).getValues()[0];
  ['TargetPrice', 'TargetMax'].forEach((name, i) => { if (!h[i]) cards.getRange(1, 32 + i).setValue(name); });
}
function setTargets_(p) {
  const list = String(p.pairs || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length) return { ok: false, error: 'missing pairs' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  ensureTargetColumns_(cards);
  const rowOf = rowIndex_(cards), log = [];
  let n = 0;
  list.forEach(item => {
    const part = item.split(':'), idx = rowOf[part[0]];
    if (!idx) return;
    const old = cards.getRange(idx, 32, 1, 2).getValues()[0], oldLo = Number(old[0]) || 0, oldHi = Number(old[1]) || 0;
    const lo = Math.round((Number(part[1]) || 0) * 100) / 100, hi = Math.round((Number(part[2]) || 0) * 100) / 100;
    cards.getRange(idx, 32, 1, 2).setNumberFormat('0.00').setValues([[lo > 0 ? lo : '', lo > 0 && hi > lo ? hi : '']]);
    const newLo = lo > 0 ? lo : 0, newHi = lo > 0 && hi > lo ? hi : 0;
    if (newLo !== oldLo || newHi !== oldHi) log.push([nowStamp_(), part[0], String(cards.getRange(idx, 5).getValue()), oldLo, oldHi, newLo, newHi, String(p.by || '').trim().toLowerCase().slice(0, 30)]);
    n++;
  });
  try { logTargets_(log); } catch (err) {}   // the price itself is saved even if the history cannot be written
  return { ok: true, updated: n };
}

// Commercial price history: one row per changed target price, in the CommercialLog tab (created on first use)
const COMMERCIAL_LOG_SHEET = 'CommercialLog';
function logTargets_(rows) {
  if (!rows.length) return;
  const ss = ss_();
  let sh = ss.getSheetByName(COMMERCIAL_LOG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(COMMERCIAL_LOG_SHEET);
    sh.getRange(1, 1, 1, 8).setValues([['At', 'CardID', 'Card', 'OldLow', 'OldHigh', 'NewLow', 'NewHigh', 'By']]);
    sh.getRange('A:C').setNumberFormat('@');
  }
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, 8).setValues(rows);
}
// newest change first
function getCommercialLog_() {
  const sh = ss_().getSheetByName(COMMERCIAL_LOG_SHEET);
  if (!sh) return { ok: true, items: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  const items = rows.filter(r => r[0] && r[1]).map(r => ({ at: stampCell_(r[0]), cardId: String(r[1]), name: String(r[2]), oldLo: Number(r[3]) || 0, oldHi: Number(r[4]) || 0, newLo: Number(r[5]) || 0, newHi: Number(r[6]) || 0, by: String(r[7] || '') })).reverse();
  items.sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  return { ok: true, items };
}

// Auction: a manual flag in Cards AH (34). It is a subtype of onhand while the card is onhand, can be switched on/off on a card of any status
// (so sold / safekeep / shipping cards can be marked too), and stays on the card when its status changes (shipping, sold, safekeep, traded, revert to onhand).
// p.cardIds = comma list, p.on = '1' to tag, '0' to untag (untagging also clears the auction details).
// Auction details (AI-AM: AuctionStart, AuctionEnd, AuctionLink, AuctionStartBid, AuctionIncrement) are saved with p.start / p.end / p.link / p.bid / p.step when any of them is sent with on=1; a blank value clears it.
function ensureAuctionColumn_(cards) {
  const need = 39;
  if (cards.getMaxColumns() < need) cards.insertColumnsAfter(cards.getMaxColumns(), need - cards.getMaxColumns());
  if (!cards.getRange(1, 34).getValue()) cards.getRange(1, 34).setValue('Auction');
  const h = cards.getRange(1, 35, 1, 5).getValues()[0];
  ['AuctionStart', 'AuctionEnd', 'AuctionLink', 'AuctionStartBid', 'AuctionIncrement'].forEach((name, i) => { if (!h[i]) cards.getRange(1, 35 + i).setValue(name); });
}
// start / end 'yyyy-MM-ddTHH:mm' (time optional), link http(s) only
function cleanAuctionWhen_(v) { v = String(v || '').trim().replace(' ', 'T'); return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v) ? v : ''; }
function cleanAuctionMoney_(v) { const n = Number(v); return isFinite(n) && n > 0 ? String(Math.round(n * 100) / 100) : ''; }
function cleanAuctionLink_(v) { v = String(v || '').trim().slice(0, 500); return /^https?:\/\//i.test(v) ? v : ''; }
function isAuction_(v) { return /^(y|yes|true|1)$/i.test(String(v == null ? '' : v).trim()); }
function setAuction_(p) {
  const ids = splitIds_(p.cardIds), on = String(p.on) === '1';
  if (!ids.length) return { ok: false, error: 'missing cardIds' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  ensureAuctionColumn_(cards);
  const data = cards.getDataRange().getValues(), rowOf = {};
  for (let i = 1; i < data.length; i++) rowOf[String(data[i][0])] = i;
  let n = 0;
  ids.forEach(id => {
    const i = rowOf[id];
    if (i == null) return;
    cards.getRange(i + 1, 34).setNumberFormat('@').setValue(on ? 'Y' : '');
    if (!on) cards.getRange(i + 1, 35, 1, 5).setNumberFormat('@').setValues([['', '', '', '', '']]);
    else if ('start' in p || 'end' in p || 'link' in p || 'bid' in p || 'step' in p) cards.getRange(i + 1, 35, 1, 5).setNumberFormat('@').setValues([[cleanAuctionWhen_(p.start), cleanAuctionWhen_(p.end), cleanAuctionLink_(p.link), cleanAuctionMoney_(p.bid), cleanAuctionMoney_(p.step)]]);
    n++;
  });
  return { ok: true, updated: n };
}

// Attach / clear the receipt on a standalone task (Finance ReceiptURL, col J). Receipt-derived
// rows are refused so their grouping and the receipt-delete cascade can't be disturbed.
function setTaskReceipt_(financeId, url) {
  if (!financeId) return { ok: false, error: 'missing financeId' };
  const fin = financeSheet_();
  const found = findRow_(fin, financeId);
  if (!found) return { ok: false, error: 'not found' };
  if (String(found.row[2]) !== 'manual') return { ok: false, error: 'only standalone tasks can change receipts' };
  fin.getRange(found.idx, 10, 1, 1).setValue(url || '');
  return { ok: true };
}

function linkFinanceReceipt_(p) {
  let url = '';
  if (p.receiptId) {
    const r = findRow_(receiptsSheet_(), p.receiptId);
    if (!r || !r.row[3]) return { ok: false, error: 'receipt not found' };
    url = String(r.row[3]);
  } else if (/^https?:\/\//i.test(String(p.url || ''))) {
    url = String(p.url);
  } else {
    return { ok: false, error: 'missing receipt' };
  }
  return setTaskReceipt_(p.financeId, url);
}

function handleFinanceReceipt_(body) {
  if (!body.photo || !body.photo.src) return { ok: false, error: 'no photo supplied' };
  const url = body.photo.kind === 'link' ? body.photo.src : saveImage_(body.photo.src, 'task-receipt-' + todayStr_() + '-' + newId_('r'), RECEIPT_FOLDER_ID);
  if (!url) return { ok: false, error: 'could not save photo' };
  return setTaskReceipt_(body.financeId, url);
}

function handleCardPhoto_(body) {
  const cards = cardsSheet_();
  const found = findRow_(cards, body.cardId);
  if (!found) return { ok: false, error: 'card not found' };
  if (!body.photo || !body.photo.src) return { ok: false, error: 'no photo supplied' };
  const url = body.photo.kind === 'link' ? body.photo.src : saveImage_(body.photo.src, found.row[4] || 'item', DRIVE_FOLDER_ID);
  if (!url) return { ok: false, error: 'could not save photo' };
  cards.getRange(found.idx, 8, 1, 1).setValue(url); // Photo (col H)
  return { ok: true };
}

// which = 'card' (item photo, col H) or 'proof' (proof of shipment, col T)
function clearPhoto_(cardId, which) {
  const ids = splitIds_(cardId);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const cards = cardsSheet_();
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'not found' };
  const col = which === 'card' ? 8 : which === 'proof' ? 20 : 0;
  if (!col) return { ok: false, error: 'unknown photo type' };
  founds.forEach(f => cards.getRange(f.idx, col, 1, 1).setValue(''));
  return { ok: true };
}

// Create (standalone) or edit (any) Finance task: title, notes and up to MAX_TASK_IMAGES images.
// Upsert keyed on financeId, so a retried request can never create a duplicate.
function handleSaveFinance_(body) {
  const title = String(body.title || '').trim().slice(0, 300);
  if (!title) return { ok: false, error: 'missing title' };
  const notes = String(body.notes || '').trim().slice(0, 2000);

  // resolve images first (uploads are slow, so this happens before taking the lock)
  const urls = [];
  (Array.isArray(body.images) ? body.images : []).forEach(im => {
    if (urls.length >= MAX_TASK_IMAGES) return;
    const u = resolveTaskImage_(im);
    if (u && urls.indexOf(u) < 0) urls.push(u);
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const fin = financeSheet_();
    ensureFinanceColumns_(fin);
    const found = findRow_(fin, body.financeId);
    if (found) {
      fin.getRange(found.idx, 5, 1, 1).setValue(title);                                        // Description (col E)
      fin.getRange(found.idx, 12, 1, 2).setValues([[urls.length ? JSON.stringify(urls) : '', notes]]); // Images, Notes (L-M)
      // a standalone task's old single receipt is now part of Images; clear it so it isn't shown twice
      if (String(found.row[2]) === 'manual' && found.row[9]) fin.getRange(found.idx, 10, 1, 1).setValue('');
      return { ok: true, id: String(found.row[0]), images: urls.length };
    }
    if (body.isNew !== true) return { ok: false, error: 'not found' };

    const amount = Number(body.amount);
    const flow = body.flow === 'inflow' ? 'inflow' : body.flow === 'none' ? 'none' : 'outflow';
    if (flow !== 'none' && (!isFinite(amount) || amount < 0)) return { ok: false, error: 'invalid amount' };
    const id = /^f_[0-9a-f]{4,16}$/.test(String(body.financeId || '')) ? String(body.financeId) : newId_('f');
    fin.appendRow([id, '', 'manual', String(body.date || todayStr_()), title,
      flow === 'none' ? 0 : amount, flow === 'none' ? '' : String(body.payMethod || ''), false, '', '', flow,
      urls.length ? JSON.stringify(urls) : '', notes]);
    return { ok: true, id, images: urls.length };
  } finally {
    lock.releaseLock();
  }
}

// One image spec from the app -> a stored URL ('' when it can't be used).
function resolveTaskImage_(im) {
  if (!im) return '';
  if (im.kind === 'upload') return saveImage_(im.src, 'task-' + todayStr_() + '-' + newId_('i'), RECEIPT_FOLDER_ID);
  if (im.kind === 'receipt') {
    const r = findRow_(receiptsSheet_(), im.receiptId);
    return r && r.row[3] ? String(r.row[3]) : '';
  }
  const u = String(im.src || '').trim();            // 'keep' (already stored) or 'link' (pasted)
  return /^https?:\/\//i.test(u) ? u : '';
}

// Finance needs columns L (Images), M (Notes) and N (Time). Older sheets don't have them; add on first use.
function ensureFinanceColumns_(fin) {
  const need = 14;
  if (fin.getMaxColumns() < need) fin.insertColumnsAfter(fin.getMaxColumns(), need - fin.getMaxColumns());
  const h = fin.getRange(1, 12, 1, 3).getValues()[0];
  if (!h[0]) fin.getRange(1, 12, 1, 1).setValue('Images');
  if (!h[1]) fin.getRange(1, 13, 1, 1).setValue('Notes');
  if (!h[2]) fin.getRange(1, 14, 1, 1).setValue('Time');
}

function parseImages_(cell) {
  const s = String(cell || '').trim();
  if (!s) return [];
  try { const a = JSON.parse(s); if (Array.isArray(a)) return a.map(String).filter(Boolean); } catch (e) {}
  return s.split(/\s+/).filter(u => /^https?:\/\//i.test(u));
}

// Images of a Finance row: column L, plus (standalone tasks only) the older single receipt in column J.
function taskImages_(row) {
  const list = parseImages_(row[11]);
  if (String(row[2]) === 'manual' && row[9]) {
    const legacy = String(row[9]);
    if (list.map(fileKey_).indexOf(fileKey_(legacy)) < 0) list.unshift(legacy);
  }
  return list.slice(0, MAX_TASK_IMAGES);
}

// ONE-TIME REPAIR (run it by hand from the Apps Script editor: pick repairSafekeepSales > Run, then read View > Logs).
// A safekeep card is sold and paid, so its sale must be an inflow in Finance. This adds the missing "sale" inflow for any safekeep card
// that has none, in the same account the rest of its sale receipt was received in. A card whose account cannot be told is listed in the
// log instead of guessed: add that one with "+ Add task" in Finance. Safe to run again: cards that already have a sale row are skipped.
function repairSafekeepSales() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cRows = cardsSheet_().getDataRange().getValues(); cRows.shift();
    const fin = financeSheet_();
    ensureFinanceColumns_(fin);
    const fRows = fin.getDataRange().getValues(); fRows.shift();
    const hasSale = {}, payOfReceipt = {};
    fRows.forEach(r => {
      if (String(r[2]) !== 'sale') return;
      if (r[1]) hasSale[String(r[1])] = true;
      const k = fileKey_(r[9]);
      if (k && r[6] && !payOfReceipt[k]) payOfReceipt[k] = String(r[6]);
    });
    const rows = [], skipped = [];
    cRows.forEach(c => {
      if (!c[0] || String(c[9]) !== 'safekeep' || hasSale[String(c[0])]) return;
      const price = Number(c[12]) || 0;
      if (price <= 0) return;
      const pay = payOfReceipt[fileKey_(c[22])];
      if (!pay) { skipped.push(String(c[4]) + ' (' + price + ')'); return; }
      rows.push([newId_('f'), c[0], 'sale', fmtDateCell_(c[10]) || todayStr_(), 'Sale: ' + (c[4] || '(unnamed item)'), price, pay, false, '', c[22] || '', 'inflow', '', 'Added by the safekeep repair']);
    });
    appendRows_(fin, rows);
    Logger.log('Added ' + rows.length + ' sale inflow(s). Could not tell the account for: ' + (skipped.join('; ') || 'none'));
    return { ok: true, added: rows.length, skipped };
  } finally { lock.releaseLock(); }
}

// A standalone Finance task: no card, no receipt — nothing else in the sheet is touched.
function addFinance_(p) {
  const description = String(p.description || '').trim().slice(0, 300);
  if (!description) return { ok: false, error: 'missing description' };
  const amount = Number(p.amount);
  if (!isFinite(amount) || amount < 0) return { ok: false, error: 'invalid amount' };
  const flow = p.flow === 'inflow' ? 'inflow' : p.flow === 'none' ? 'none' : 'outflow';
  const id = newId_('f');
  financeSheet_().appendRow([id, '', 'manual', String(p.date || todayStr_()), description, flow === 'none' ? 0 : amount, flow === 'none' ? '' : String(p.payMethod || ''), false, '', '', flow]);
  return { ok: true, id };
}

/* ---------- receipt deletion (cascade) ---------- */

// What deleting a receipt does depends on what kind of receipt it is:
//   purchase  deletes the cards it bought, with their Finance entries
//   trade     deletes the cards it brought in; the cards it took out go back to onhand
//   sale      deletes NO card: every card on it goes back to onhand (sale, shipping-task and shipped details cleared, the batch's
//             shipping-fee Finance entry removed), exactly as if it had never been sold
//   transfer  has no cards
// Everything is matched by Drive file ID (never by blank).
function planReceiptDelete_(receiptId) {
  if (!receiptId) return { error: 'missing receiptId' };
  const rSheet = receiptsSheet_();
  const rFound = findRow_(rSheet, receiptId);
  if (!rFound) return { error: 'not found' };
  const rawUrl = String(rFound.row[3] || '');
  const key = fileKey_(rawUrl), type = String(rFound.row[1] || '');
  const plan = { rSheet, receiptIdx: rFound.idx, rawUrl, key, type, cards: [], revert: [], unlink: [], finance: [], financeReset: [], creatives: [] };
  if (!key) return plan; // no URL on this receipt -> nothing can be linked to it

  const cSheet = cardsSheet_(), fSheet = financeSheet_();
  const cRows = cSheet.getDataRange().getValues();
  const cardIds = {}, batches = {}, unlinkIds = {}, unlinkBatches = {};
  for (let r = 1; r < cRows.length; r++) {
    const row = cRows[r];
    if (!row[0]) continue;
    const inV = fileKey_(row[21]) === key, inW = fileKey_(row[22]) === key;   // V = where it came from, W = where it went
    if (!inV && !inW) continue;
    const c = { idx: r + 1, id: String(row[0]), name: row[4] || '(unnamed)' };
    if (type === 'sale') {
      if (!inW) continue;
      c.full = true;   // full revert: also clears the shipping task fields
      plan.revert.push(c); unlinkIds[c.id] = true;
      if (row[23]) unlinkBatches[String(row[23])] = true;
    } else if (type === 'trade' && inW && !inV) {
      plan.revert.push(c);
    } else if (inV) {
      plan.cards.push(c); cardIds[c.id] = true;
      if (row[23]) batches[String(row[23])] = true;
    }
  }
  // a shipping batch that has no cards left after this delete has no reason to keep its Finance entry
  Object.keys(batches).forEach(b => {
    const remaining = cRows.slice(1).some(row => String(row[23]) === b && !cardIds[String(row[0])]);
    if (remaining) delete batches[b];
  });

  // Creatives (vlog tasks + post groups) tied to this receipt go with it
  const crSheet = creativesSheet_(false);
  if (crSheet) {
    const crRows = crSheet.getDataRange().getValues();
    for (let r = 1; r < crRows.length; r++) {
      const row = crRows[r];
      if (row[0] && row[2] && String(row[2]) === key) plan.creatives.push({ idx: r + 1, id: String(row[0]), title: row[3] || (row[1] === 'post' ? 'Post edits' : 'Vlog task') });
    }
  }

  const fRows = fSheet.getDataRange().getValues();
  for (let r = 1; r < fRows.length; r++) {
    const row = fRows[r];
    if (!row[0]) continue;
    const ref = String(row[1] || ''), byKey = fileKey_(row[9]) === key;
    const entry = { idx: r + 1, id: String(row[0]), description: row[4] || '(no description)' };
    if (type === 'sale') {
      // the sale's own entries go, and so does the shipping-fee entry of the batch that is being undone
      if (String(row[2]) === 'shipping' ? (unlinkIds[ref] || unlinkBatches[ref] || byKey) : byKey) plan.finance.push(entry);
    } else if (byKey || cardIds[ref] || batches[ref]) plan.finance.push(entry);
  }
  return plan;
}

// Delete the given 1-based row numbers: bottom-up so numbers stay valid, contiguous runs in one call.
function deleteRowsBatch_(sheet, idxs) {
  const rows = idxs.slice().sort((a, b) => b - a);
  let i = 0;
  while (i < rows.length) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1] === rows[j] - 1) j++;
    sheet.deleteRows(rows[j], j - i + 1);
    i = j + 1;
  }
}

function receiptImpact_(receiptId) {
  const plan = planReceiptDelete_(receiptId);
  if (plan.error) return { ok: false, error: plan.error };
  const names = list => list.map(c => c.name);
  return { ok: true, type: plan.type, cards: names(plan.cards), reverted: names(plan.revert), unlinked: names(plan.unlink),
    finance: plan.finance.map(f => f.description), creatives: plan.creatives.map(c => c.title) };
}

function deleteReceipt_(receiptId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000); // row numbers are only valid if nothing else writes while we delete
  try {
    const plan = planReceiptDelete_(receiptId);
    if (plan.error) return { ok: false, error: plan.error };
    // in-place edits first: they use row numbers, which the deletes below would shift
    const cards = cardsSheet_();
    ensureCardsColumns_(cards);
    plan.revert.forEach(c => {                                                   // cards given away (trade) or sold (sale) are ours again
      cards.getRange(c.idx, 10, 1, 1).setValue('onhand');                        // Status (col J)
      if (c.full) {                                                              // sale: also clear the shipping task / shipped details
        cards.getRange(c.idx, 11, 1, 11).setValues([['', '', '', '', '', '', '', '', '', '', false]]);   // SoldDate..ShippingRecorded (K-U)
        cards.getRange(c.idx, 23, 1, 6).setValues([['', '', '', '', '', '']]);   // SaleReceiptURL, ShipBatchID, ShippingAddress, ShippedTime, ShippingContact, SaleNotes (W-AB)
        cards.getRange(c.idx, 31, 1, 1).setValue('');                            // ShippedBy (AE)
      } else {
        cards.getRange(c.idx, 11, 1, 3).setValues([['', '', '']]);               // SoldDate, SoldTo, SoldPrice (K-M)
        cards.getRange(c.idx, 23, 1, 1).setValue('');                            // SaleReceiptURL (col W)
      }
    });
    const fin = financeSheet_();
    plan.financeReset.forEach(f => {                                             // a shipped task's fee entry no longer belongs to a receipt
      fin.getRange(f.idx, 6, 1, 2).setValues([[0, '']]);                         // Amount, PayMethod (F-G)
      fin.getRange(f.idx, 10, 1, 1).setValue('');                                // ReceiptURL (J)
    });
    deleteRowsBatch_(fin, plan.finance.map(f => f.idx));
    if (plan.creatives.length) deleteRowsBatch_(creativesSheet_(false), plan.creatives.map(c => c.idx));
    deleteRowsBatch_(cards, plan.cards.map(c => c.idx));
    plan.rSheet.deleteRow(plan.receiptIdx);
    // the image itself goes to the Drive trash (recoverable there); never fail the delete over it
    try {
      const m = plan.rawUrl.match(/[-\w]{25,}/);
      if (m) DriveApp.getFileById(m[0]).setTrashed(true);
    } catch (err) {}
    return { ok: true, deletedCards: plan.cards.length, revertedCards: plan.revert.length, unlinkedCards: plan.unlink.length, deletedFinance: plan.finance.length, deletedCreatives: plan.creatives.length };
  } finally {
    lock.releaseLock();
  }
}

// financeId may hold several comma-separated IDs (the app's "Record selected" button): every ID is
// validated first, then all are marked in one pass, so a bad ID changes nothing.
function recordFinance_(financeId) {
  const ids = splitIds_(financeId);
  if (!ids.length) return { ok: false, error: 'missing financeId' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const fin = financeSheet_();
    const founds = ids.map(id => findRow_(fin, id));
    if (founds.some(f => !f)) return { ok: false, error: 'not found' };
    const today = todayStr_();
    founds.forEach(found => {
      fin.getRange(found.idx, 8, 1, 2).setValues([[true, today]]); // Recorded, RecordedDate
      setShippingRecordedFlag_(found.row[1], found.row[2], true);
    });
    return { ok: true, recorded: founds.length };
  } finally {
    lock.releaseLock();
  }
}

function unrecordFinance_(financeId) {
  if (!financeId) return { ok: false, error: 'missing financeId' };
  const fin = financeSheet_();
  const found = findRow_(fin, financeId);
  if (!found) return { ok: false, error: 'not found' };
  fin.getRange(found.idx, 8, 1, 2).setValues([[false, '']]); // Recorded, RecordedDate
  setShippingRecordedFlag_(found.row[1], found.row[2], false);
  return { ok: true };
}

// Finance's CardID column holds either a single card ID or (for a grouped shipping entry) a batch ID —
// flip ShippingRecorded on every Cards row it covers, which turns the Portfolio "shipped" tag into "sold".
function setShippingRecordedFlag_(cardOrBatchId, type, value) {
  if (!cardOrBatchId || type !== 'shipping') return;
  const cards = cardsSheet_();
  const rows = cards.getDataRange().getValues();
  for (let r = 1; r < rows.length; r++) {
    if (rows[r][0] === cardOrBatchId || rows[r][23] === cardOrBatchId) {
      cards.getRange(r + 1, 21, 1, 1).setValue(value); // ShippingRecorded (col U)
    }
  }
}

// cardId may hold several comma-separated IDs (a grouped shipping task). Every card is validated
// first, then all are marked, and each batch's Finance entry is created once at the end.
function markShipped_(cardId, dateIn, timeIn, byIn) {
  const ids = splitIds_(cardId);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'not found' };
  const d = String(dateIn || '').trim(), t = String(timeIn || '').trim();
  if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: 'invalid date' };
  if (t && !/^\d{1,2}:\d{2}$/.test(t)) return { ok: false, error: 'invalid time' };
  // no date given = shipped right now; a date given (backdated) keeps only the time that was typed
  const today = d || todayStr_(), now = d ? t : (t || nowTimeStr_()), batches = {};
  const by = String(byIn || '').trim().toLowerCase().slice(0, 40);   // who marked it shipped (Home alert: shipped by someone else)
  founds.forEach(f => {
    cards.getRange(f.idx, 10, 1, 1).setValue('shipped');
    cards.getRange(f.idx, 19, 1, 1).setValue(today);
    cards.getRange(f.idx, 26, 1, 1).setNumberFormat('@').setValue(now); // ShippedTime (col Z)
    cards.getRange(f.idx, 31, 1, 1).setValue(by);                      // ShippedBy (col AE)
    if (f.row[23]) batches[String(f.row[23])] = true;
  });
  Object.keys(batches).forEach(b => maybeCreateBatchFinance_(b, today, now));
  return { ok: true };
}

// cardId may hold several comma-separated IDs (a grouped shipping task); all-or-nothing.
function unmarkShipped_(cardId) {
  const ids = splitIds_(cardId);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const cards = cardsSheet_(), fin = financeSheet_();
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'not found' };
  if (founds.some(f => f.row[9] !== 'shipped')) return { ok: false, error: 'card is not marked shipped' };
  const keys = [];
  founds.forEach(f => { keys.push(f.row[23] || f.row[0]); keys.push(f.row[0]); });
  const finRows = findShippingFinance_(fin, keys);
  founds.forEach(f => {
    cards.getRange(f.idx, 10, 1, 1).setValue('shipping');
    cards.getRange(f.idx, 21, 1, 1).setValue(false);                                // ShippingRecorded
    cards.getRange(f.idx, 19, 1, 1).setValue('');
    if (cards.getMaxColumns() >= 26) cards.getRange(f.idx, 26, 1, 1).setValue(''); // ShippedTime
    if (cards.getMaxColumns() >= 31) cards.getRange(f.idx, 31, 1, 1).setValue(''); // ShippedBy
  });
  // batch is no longer complete, drop the not-yet-recorded entry (bottom-up so row numbers stay valid)
  finRows.map(f => f.idx).sort((a, b) => b - a).forEach(i => fin.deleteRow(i));
  return { ok: true };
}

function revertToOnhand_(cardId) {
  if (!cardId) return { ok: false, error: 'missing cardId' };
  const cards = cardsSheet_(), fin = financeSheet_();
  const found = findRow_(cards, cardId);
  if (!found) return { ok: false, error: 'not found' };
  if (found.row[9] === 'onhand') return { ok: false, error: 'already onhand' };
  const batchId = found.row[23];
  cards.getRange(found.idx, 10, 1, 1).setValue('onhand');           // Status
  cards.getRange(found.idx, 11, 1, 11).setValues([['', '', '', '', '', '', '', '', '', '', false]]); // SoldDate..ShippingRecorded (K-U)
  ensureCardsColumns_(cards);
  cards.getRange(found.idx, 23, 1, 6).setValues([['', '', '', '', '', '']]); // SaleReceiptURL, ShipBatchID, ShippingAddress, ShippedTime, ShippingContact, SaleNotes
  cards.getRange(found.idx, 31, 1, 1).setValue('');                          // ShippedBy (col AE)
  if (batchId) {
    const rows = cards.getDataRange().getValues();
    const stillInBatch = rows.slice(1).some(r => r[23] === batchId && r[0] !== cardId);
    if (!stillInBatch) {
      findShippingFinance_(fin, [batchId, cardId])
        .map(f => f.idx).sort((a, b) => b - a).forEach(i => fin.deleteRow(i));
    }
  }
  return { ok: true, note: 'Reverted to onhand.' };
}

function deleteCard_(cardId) {
  if (!cardId) return { ok: false, error: 'missing cardId' };
  const cards = cardsSheet_();
  const found = findRow_(cards, cardId);
  if (!found) return { ok: false, error: 'not found' };
  cards.deleteRow(found.idx);
  return { ok: true };
}

function deleteFinance_(financeId) {
  if (!financeId) return { ok: false, error: 'missing financeId' };
  const fin = financeSheet_();
  const found = findRow_(fin, financeId);
  if (!found) return { ok: false, error: 'not found' };
  fin.deleteRow(found.idx);
  return { ok: true };
}

// The Finance row(s) of type "shipping" whose CardID column (B) holds one of the given keys: the batch ID
// for a multi-card shipment, or the card's own ID for a single-card one. Returns [{ idx, row }].
function findShippingFinance_(fin, keys) {
  const wanted = {};
  keys.forEach(k => { if (k) wanted[String(k)] = true; });
  const data = fin.getDataRange().getValues();
  const out = [];
  for (let r = 1; r < data.length; r++) {
    if (String(data[r][2]) === 'shipping' && wanted[String(data[r][1])]) out.push({ idx: r + 1, row: data[r] });
  }
  return out;
}

// Change when already-shipped cards actually went out (date required, time optional). The shipping-fee
// Finance entry follows along unless it has already been recorded.
function updateShipped_(p) {
  const ids = splitIds_(p.cardId);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const date = String(p.date || '').trim(), time = String(p.time || '').trim();
  const hasMethod = Object.prototype.hasOwnProperty.call(p, 'method'), method = String(p.method || '').trim().slice(0, 60) || 'Others';
  const hasNotes = Object.prototype.hasOwnProperty.call(p, 'notes'), notes = String(p.notes || '').trim().slice(0, 1000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'invalid date' };
  if (time && !/^\d{1,2}:\d{2}$/.test(time)) return { ok: false, error: 'invalid time' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'not found' };
  if (founds.some(f => f.row[9] !== 'shipped')) return { ok: false, error: 'only shipped cards can be edited' };
  const keys = [];
  founds.forEach(f => {
    cards.getRange(f.idx, 19, 1, 1).setValue(date);                          // ShippedDate (col S)
    if (hasMethod) cards.getRange(f.idx, 15, 1, 1).setValue(method);         // ShippingMethod (col O)
    if (hasNotes) cards.getRange(f.idx, 28, 1, 1).setValue(notes);           // SaleNotes (col AB)
    cards.getRange(f.idx, 26, 1, 1).setNumberFormat('@').setValue(time);     // ShippedTime (col Z)
    keys.push(f.row[23] || f.row[0]); keys.push(f.row[0]);
  });
  const fin = financeSheet_();
  ensureFinanceColumns_(fin);
  findShippingFinance_(fin, keys).forEach(f => {
    fin.getRange(f.idx, 4, 1, 1).setValue(date);                             // Date (col D)
    fin.getRange(f.idx, 14, 1, 1).setNumberFormat('@').setValue(time);       // Time (col N)
  });
  return { ok: true };
}

// Called once a card is marked shipped; creates ONE Finance row per shipment batch as soon as every
// card sharing that batch ID is shipped — even when the total fee is PHP 0.
function maybeCreateBatchFinance_(batchId, dateStr, timeStr) {
  if (!batchId) return;
  const cards = cardsSheet_(), fin = financeSheet_();
  const rows = cards.getDataRange().getValues(); rows.shift();
  const group = rows.filter(r => r[23] === batchId);
  if (!group.length) return;
  if (!group.every(r => r[9] === 'shipped')) return;
  if (findShippingFinance_(fin, [batchId, group[0][0]]).length) return; // already created for this batch
  const totalFee = group.reduce((a, r) => a + (Number(r[15]) || 0), 0);
  const names = group.map(r => r[4]).join(', ');
  const payMethod = group[0][16] || '';
  const receiptUrl = group[0][22] || '';
  const idField = group.length > 1 ? batchId : group[0][0];
  ensureFinanceColumns_(fin);
  // Finance tasks are archive records now, so the entry is created already "recorded" and the cards flip to sold
  fin.appendRow([newId_('f'), idField, 'shipping', dateStr || todayStr_(), 'Shipping for ' + names, totalFee, payMethod, true, todayStr_(), receiptUrl, 'outflow', '', '', '']);
  fin.getRange(fin.getLastRow(), 14, 1, 1).setNumberFormat('@').setValue(timeStr != null ? timeStr : nowTimeStr_()); // Time (col N)
  setShippingRecordedFlag_(idField, 'shipping', true);
}

/* ---------- shipping edits + shared calendar events ---------- */

// Edit the shipping method (col O), scheduled date (col R), address (col Y), contact (col AA) and/or notes (col AB) of every card in a shipping task.
function updateShipping_(p) {
  const ids = splitIds_(p.cardId);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const hasSched = Object.prototype.hasOwnProperty.call(p, 'sched');
  const hasAddr = Object.prototype.hasOwnProperty.call(p, 'address');
  const hasMethod = Object.prototype.hasOwnProperty.call(p, 'method');
  const hasContact = Object.prototype.hasOwnProperty.call(p, 'contact');
  const hasNotes = Object.prototype.hasOwnProperty.call(p, 'notes');
  if (!hasSched && !hasAddr && !hasMethod && !hasContact && !hasNotes) return { ok: false, error: 'nothing to change' };
  const sched = String(p.sched || '').trim();
  if (hasSched && sched && !/^\d{4}-\d{2}-\d{2}$/.test(sched)) return { ok: false, error: 'invalid date' };
  const cards = cardsSheet_();
  ensureCardsColumns_(cards);
  const founds = ids.map(id => findRow_(cards, id));
  if (founds.some(f => !f)) return { ok: false, error: 'not found' };
  if (founds.some(f => f.row[9] !== 'shipping')) return { ok: false, error: 'only cards still to ship can be edited' };
  const address = String(p.address || '').trim().slice(0, 500);
  const method = String(p.method || '').trim().slice(0, 60) || 'Others';
  const contact = String(p.contact || '').trim().slice(0, 60);
  const notes = String(p.notes || '').trim().slice(0, 1000);
  founds.forEach(f => {
    if (hasMethod) cards.getRange(f.idx, 15, 1, 1).setValue(method);  // ShippingMethod (col O)
    if (hasSched) cards.getRange(f.idx, 18, 1, 1).setValue(sched);   // ShippingScheduledDate (col R)
    if (hasAddr) cards.getRange(f.idx, 25, 1, 1).setValue(address);  // ShippingAddress (col Y)
    if (hasContact) cards.getRange(f.idx, 27, 1, 1).setNumberFormat('@').setValue(contact); // ShippingContact (col AA)
    if (hasNotes) cards.getRange(f.idx, 28, 1, 1).setValue(notes);   // SaleNotes (col AB)
  });
  return { ok: true };
}

// A shipping task made before its sale receipt: the cards are shipping/shipped but have no sale date and no sale receipt yet.
function pendingSale_(r) { return (r[9] === 'shipping' || r[9] === 'shipped') && !r[10] && !r[22]; }

// Create a shipping task with no sale receipt yet (customer about to pay, or paying at shipping). The picked onhand cards move to
// "shipping" under one new batch ID; price, shipping type and fee are filled in when the sale receipt is linked to it.
// All-or-nothing, and a retried request fails cleanly because the cards are no longer onhand.
function createShippingTask_(p) {
  const ids = splitIds_(p.cardIds).filter((x, i, a) => a.indexOf(x) === i);
  if (!ids.length) return { ok: false, error: 'pick at least one card' };
  const sched = String(p.sched || '').trim();
  if (sched && !/^\d{4}-\d{2}-\d{2}$/.test(sched)) return { ok: false, error: 'invalid date' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cards = cardsSheet_();
    ensureCardsColumns_(cards);
    const data = cards.getDataRange().getValues(), rowOf = {};
    for (let r = 1; r < data.length; r++) if (data[r][0] !== '') rowOf[String(data[r][0])] = r + 1;
    if (ids.some(id => !rowOf[id])) return { ok: false, error: 'card not found' };
    const statusOf = id => String(data[rowOf[id] - 1][9] || 'onhand');
    const nKeep = ids.filter(id => statusOf(id) === 'safekeep').length;
    if (ids.some(id => statusOf(id) !== 'onhand' && statusOf(id) !== 'safekeep')) return { ok: false, error: 'only onhand or safekeep cards can go on a shipping task' };
    if (nKeep && nKeep !== ids.length) return { ok: false, error: 'pick either onhand cards or safekeep cards for one task, not both' };
    const contact = String(p.contact || '').trim().slice(0, 60), address = String(p.address || '').trim().slice(0, 500);
    const notes = String(p.notes || '').trim().slice(0, 1000), method = String(p.method || '').trim().slice(0, 60) || 'Others';
    const batchId = newId_('b');
    if (nKeep) {
      // safekeep cards are already sold and paid: the task keeps their buyer, price and sale receipt, so it is NOT pending.
      // Address, contact and notes are only replaced when something was typed (otherwise what the sale receipt had stays).
      const buyers = ids.map(id => partyKey_(data[rowOf[id] - 1][11])).filter((k, i, a) => a.indexOf(k) === i);
      if (buyers.length > 1) return { ok: false, error: 'safekeep cards in one shipping task must belong to the same buyer' };
      ids.forEach(id => {
        const idx = rowOf[id];
        cards.getRange(idx, 10, 1, 1).setValue('shipping');                     // Status (col J)
        cards.getRange(idx, 15, 1, 1).setValue(method);                         // ShippingMethod (col O)
        cards.getRange(idx, 18, 1, 1).setValue(sched);                          // ShippingScheduledDate (col R)
        cards.getRange(idx, 24, 1, 1).setValue(batchId);                        // ShipBatchID (col X): its own task
        if (address) cards.getRange(idx, 25, 1, 1).setValue(address);           // ShippingAddress (col Y)
        if (contact) cards.getRange(idx, 27, 1, 1).setNumberFormat('@').setValue(contact);   // ShippingContact (col AA)
        if (notes) cards.getRange(idx, 28, 1, 1).setValue(notes);               // SaleNotes (col AB)
      });
      return { ok: true, batchId, count: ids.length, safekeep: true };
    }
    const buyer = resolveParty_(p.buyer, contact, address);   // saved entity (spelling-safe), created on first use
    ids.forEach(id => {
      const idx = rowOf[id];
      cards.getRange(idx, 10, 1, 1).setValue('shipping');                     // Status (col J)
      cards.getRange(idx, 12, 1, 1).setValue(buyer);                          // SoldTo (col L)
      cards.getRange(idx, 15, 1, 1).setValue(method);                         // ShippingMethod (col O)
      cards.getRange(idx, 18, 1, 1).setValue(sched);                          // ShippingScheduledDate (col R)
      cards.getRange(idx, 24, 1, 2).setValues([[batchId, address]]);          // ShipBatchID, ShippingAddress (cols X-Y)
      cards.getRange(idx, 27, 1, 2).setNumberFormat('@').setValues([[contact, notes]]);   // ShippingContact, SaleNotes (cols AA-AB)
    });
    return { ok: true, batchId, count: ids.length };
  } finally { lock.releaseLock(); }
}

// Cancel shipping tasks that have no sale receipt: their cards go back to onhand. A task that already has a receipt is refused
// (delete that receipt instead, which unlinks it).
function cancelShipping_(cardIds) {
  const ids = splitIds_(cardIds);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cards = cardsSheet_(), data = cards.getDataRange().getValues(), byId = {};
    for (let r = 1; r < data.length; r++) byId[String(data[r][0])] = data[r];
    if (ids.some(id => !byId[id])) return { ok: false, error: 'not found' };
    if (ids.some(id => !pendingSale_(byId[id]))) return { ok: false, error: 'only shipping tasks without a sale receipt can be cancelled' };
    let n = 0;
    ids.forEach(id => { if (revertToOnhand_(id).ok) n++; });
    return { ok: true, reverted: n };
  } finally { lock.releaseLock(); }
}

// Safekeep: a card that is sold and paid but stays with us for the buyer. Works on paid cards still waiting to ship AND on sold (shipped) cards;
// a pending task is not paid, so it is refused. The card keeps buyer, price and sale receipt but leaves its shipping task: batch, schedule and, for a
// sold card, the shipped date/time/by are cleared. A shipping Finance entry that covered it is removed and, if other cards of that task are still
// shipped, made again for them alone, so the rest of the task is not left without its entry.
function setSafekeep_(cardIds) {
  const ids = splitIds_(cardIds);
  if (!ids.length) return { ok: false, error: 'missing cardId' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cards = cardsSheet_(), data = cards.getDataRange().getValues(), rowOf = {};
    for (let r = 1; r < data.length; r++) if (data[r][0] !== '') rowOf[String(data[r][0])] = r + 1;
    if (ids.some(id => !rowOf[id])) return { ok: false, error: 'not found' };
    const rowFor = id => data[rowOf[id] - 1];
    if (ids.some(id => { const r = rowFor(id); return (r[9] !== 'shipping' && r[9] !== 'shipped') || pendingSale_(r); })) return { ok: false, error: 'only paid cards (waiting to ship or sold) can be moved to safekeep' };
    ensureCardsColumns_(cards);
    const moved = {}, oldBatches = {}, finKeys = [];
    ids.forEach(id => {
      const r = rowFor(id), idx = rowOf[id];
      moved[id] = true;
      if (r[9] === 'shipped') { finKeys.push(r[23] || r[0]); finKeys.push(r[0]); }
      if (r[23]) oldBatches[String(r[23])] = true;
      cards.getRange(idx, 10, 1, 1).setValue('safekeep');          // Status (col J)
      cards.getRange(idx, 18, 1, 2).setValues([['', '']]);       // ShippingScheduledDate, ShippedDate (cols R-S)
      cards.getRange(idx, 21, 1, 1).setValue(false);               // ShippingRecorded (col U)
      cards.getRange(idx, 24, 1, 1).setValue('');                  // ShipBatchID (col X)
      cards.getRange(idx, 26, 1, 1).setNumberFormat('@').setValue('');   // ShippedTime (col Z)
      cards.getRange(idx, 31, 1, 1).setValue('');                  // ShippedBy (col AE)
    });
    try {   // the cards' sale inflows stay in Finance (a safekeep card is sold); mark them
      const finS = financeSheet_(); ensureFinanceColumns_(finS);
      const fdat = finS.getDataRange().getValues(), noteText = 'Held for safekeep: paid, the cards stay with us for the buyer';
      for (let i = 1; i < fdat.length; i++) if (String(fdat[i][2]) === 'sale' && moved[String(fdat[i][1])] && !String(fdat[i][12] || '').trim()) finS.getRange(i + 1, 13).setNumberFormat('@').setValue(noteText);
    } catch (err) {}
    if (finKeys.length) {
      const fin = financeSheet_();
      findShippingFinance_(fin, finKeys).map(f => f.idx).sort((x, y) => y - x).forEach(i => fin.deleteRow(i));
      // the cards that stayed in those tasks and are all shipped still need their (now smaller) shipping entry
      Object.keys(oldBatches).forEach(b => {
        const left = data.slice(1).filter(r => String(r[23]) === b && !moved[String(r[0])]);
        if (left.length && left.every(r => r[9] === 'shipped')) {
          const last = left.slice().sort((x, y) => fmtDateCell_(y[18]) < fmtDateCell_(x[18]) ? -1 : 1)[0];
          maybeCreateBatchFinance_(b, fmtDateCell_(last[18]), fmtTimeCell_(last[25]));
        }
      });
    }
    return { ok: true, updated: ids.length };
  } finally { lock.releaseLock(); }
}

// Merge unpaid (pending) shipping tasks of the same buyer into one. cardIds = every card of every task to merge; keepBatch = the task that
// survives (its batch ID is kept). Method, address and contact come from the kept task (blank ones are filled from the others), the schedule is
// the earliest one, and different notes are joined. All-or-nothing; each task must be sent whole.
function mergeShippingTasks_(p) {
  const ids = splitIds_(p.cardIds).filter((x, i, a) => a.indexOf(x) === i);
  if (ids.length < 2) return { ok: false, error: 'pick at least two tasks to merge' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cards = cardsSheet_();
    ensureCardsColumns_(cards);
    const data = cards.getDataRange().getValues(), rowOf = {};
    for (let r = 1; r < data.length; r++) if (data[r][0] !== '') rowOf[String(data[r][0])] = r + 1;
    if (ids.some(id => !rowOf[id])) return { ok: false, error: 'not found' };
    const rows = ids.map(id => data[rowOf[id] - 1]);
    if (rows.some(r => r[9] !== 'shipping' || !pendingSale_(r) || !r[23])) return { ok: false, error: 'only unpaid shipping tasks that are still to ship can be merged' };
    const batches = rows.map(r => String(r[23])).filter((b, i, a) => a.indexOf(b) === i);
    if (batches.length < 2) return { ok: false, error: 'these cards are already one task' };
    const inSet = {}; ids.forEach(id => inSet[id] = true);
    if (data.slice(1).some(r => batches.indexOf(String(r[23])) >= 0 && !inSet[String(r[0])])) return { ok: false, error: 'a task was only partly selected: send every card of each task' };
    if (rows.map(r => partyKey_(r[11])).filter((k, i, a) => a.indexOf(k) === i).length > 1) return { ok: false, error: 'only tasks for the same buyer can be merged' };
    const keep = batches.indexOf(String(p.keepBatch || '').trim()) >= 0 ? String(p.keepBatch).trim() : batches[0];
    const prim = rows.filter(r => String(r[23]) === keep)[0];
    const first = col => { const mine = String(prim[col] == null ? '' : prim[col]).trim(); if (mine) return mine; const o = rows.filter(r => String(r[col] == null ? '' : r[col]).trim())[0]; return o ? String(o[col]).trim() : ''; };
    const method = first(14), address = first(24), contact = first(26);
    const scheds = rows.map(r => fmtDateCell_(r[17])).filter(Boolean).sort();
    const sched = scheds[0] || '';
    const noteList = rows.map(r => String(r[27] || '').trim()).filter((n, i, a) => n && a.indexOf(n) === i);
    const notes = noteList.join('\n').slice(0, 1000);
    ids.forEach(id => {
      const idx = rowOf[id];
      cards.getRange(idx, 24, 1, 1).setValue(keep);                                           // ShipBatchID (col X)
      if (method) cards.getRange(idx, 15, 1, 1).setValue(method);                             // ShippingMethod (col O)
      cards.getRange(idx, 18, 1, 1).setValue(sched);                                          // ShippingScheduledDate (col R)
      cards.getRange(idx, 25, 1, 1).setValue(address);                                        // ShippingAddress (col Y)
      cards.getRange(idx, 27, 1, 2).setNumberFormat('@').setValues([[contact, notes]]);       // ShippingContact, SaleNotes (cols AA-AB)
    });
    return { ok: true, batchId: keep, count: ids.length, merged: batches.length };
  } finally { lock.releaseLock(); }
}

// Calendar events live in their own "Events" tab (created on first save). Columns: ID | Date | Title | Time | Notes.
const EVENTS_SHEET = 'Events';
function eventsSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(EVENTS_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(EVENTS_SHEET);
    sh.getRange(1, 1, 1, 5).setValues([['ID', 'Date', 'Title', 'Time', 'Notes']]);
    sh.getRange('A:E').setNumberFormat('@');
  }
  return sh;
}

function fmtTimeCell_(v) {
  if (!v) return '';
  return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'HH:mm') : String(v);
}

function getEvents_() {
  const sh = eventsSheet_(false);
  if (!sh) return { ok: true, events: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  const events = rows.filter(r => r[0] && r[1] && r[2]).map(r => ({
    id: String(r[0]), date: fmtDateCell_(r[1]), title: String(r[2]), time: fmtTimeCell_(r[3]), notes: String(r[4] || '')
  }));
  return { ok: true, events };
}

// Upsert by eventId: edits the row if it exists, otherwise appends a new one. Safe to retry.
function saveEvent_(p) {
  const title = String(p.title || '').trim().slice(0, 200);
  const date = String(p.date || '').trim();
  const time = String(p.time || '').trim();
  const notes = String(p.notes || '').trim().slice(0, 1000);
  if (!title) return { ok: false, error: 'missing title' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'invalid date' };
  if (time && !/^\d{2}:\d{2}$/.test(time)) return { ok: false, error: 'invalid time' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = eventsSheet_(true);
    const found = findRow_(sh, p.eventId);
    if (found) {
      sh.getRange(found.idx, 2, 1, 4).setNumberFormat('@').setValues([[date, title, time, notes]]);
      return { ok: true, id: String(found.row[0]) };
    }
    const id = /^e_[0-9a-f]{4,16}$/.test(String(p.eventId || '')) ? String(p.eventId) : newId_('e');
    const next = sh.getLastRow() + 1;
    sh.getRange(next, 1, 1, 5).setNumberFormat('@').setValues([[id, date, title, time, notes]]);
    return { ok: true, id };
  } finally {
    lock.releaseLock();
  }
}

function deleteEvent_(eventId) {
  if (!eventId) return { ok: false, error: 'missing eventId' };
  const sh = eventsSheet_(false);
  const found = sh && findRow_(sh, eventId);
  if (!found) return { ok: false, error: 'not found' };
  sh.deleteRow(found.idx);
  return { ok: true };
}

/* ---------- current balance (manual baseline; the app adds tasks + interest on top) ---------- */

const BALANCE_SHEET = 'Balance';

function balanceSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(BALANCE_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(BALANCE_SHEET);
    sh.getRange(1, 1, 1, 7).setValues([['UpdatedAt', 'Cash', 'Maribank', 'Others', 'Note', 'Reserves', 'Skip']]);
  }
  if (sh) {
    if (String(sh.getRange(1, 6).getValue() || '') !== 'Reserves') sh.getRange(1, 6).setValue('Reserves');
    if (sh.getMaxColumns() < 7) sh.insertColumnsAfter(sh.getMaxColumns(), 7 - sh.getMaxColumns());
    if (String(sh.getRange(1, 7).getValue() || '') !== 'Skip') sh.getRange(1, 7).setValue('Skip');
  }
  return sh;
}

function getBalance_() {
  const interest = getInterest_();
  const sh = balanceSheet_(false);
  if (!sh || sh.getLastRow() < 2) return { ok: true, balance: null, interest };
  const r = sh.getRange(sh.getLastRow(), 1, 1, 7).getValues()[0];
  const at = r[0] instanceof Date ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : String(r[0] || '');
  const skip = String(r[6] || '').split(',').map(s => s.trim()).filter(Boolean);
  return { ok: true, interest, balance: { updatedAt: at, cash: Number(r[1]) || 0, maribank: Number(r[2]) || 0, reserves: Number(r[5]) || 0, others: Number(r[3]) || 0, note: String(r[4] || ''), skip } };
}

function saveBalance_(p) {
  const num = v => (v === '' || v == null) ? 0 : Number(v);
  const cash = num(p.cash), maribank = num(p.maribank), reserves = num(p.reserves), others = num(p.others);
  if (![cash, maribank, reserves, others].every(isFinite)) return { ok: false, error: 'invalid amount' };
  const note = String(p.note || '').trim().slice(0, 500);
  const skip = String(p.skip || '').split(',').map(s => s.trim()).filter(s => /^f_[0-9a-f]{4,16}$/.test(s)).join(',').slice(0, 20000);
  let at = String(p.at || '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) at = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = balanceSheet_(true);
    const next = sh.getLastRow() + 1;
    if (next > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 1);
    sh.getRange(next, 1, 1, 1).setNumberFormat('@');
    sh.getRange(next, 5, 1, 1).setNumberFormat('@');
    sh.getRange(next, 7, 1, 1).setNumberFormat('@');
    sh.getRange(next, 1, 1, 7).setValues([[at, cash, maribank, others, note, reserves, skip]]);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// Interest settings live in script properties (one shared copy), NOT in the Balance tab, so changing a rate
// never creates a new balance row / resets the starting point.
function getInterest_() {
  try { const v = PropertiesService.getScriptProperties().getProperty('interest'); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}

function saveInterest_(json) {
  let c;
  try { c = JSON.parse(String(json || '')); } catch (e) { return { ok: false, error: 'invalid settings' }; }
  const n = v => Number(v);
  const a = c.accounts || {};
  const clean = { lo: n(c.lo), hi: n(c.hi), threshold: n(c.threshold), tax: n(c.tax),
    accounts: { cash: !!a.cash, maribank: !!a.maribank, reserves: !!a.reserves, others: !!a.others } };
  if (![clean.lo, clean.hi, clean.threshold, clean.tax].every(x => isFinite(x) && x >= 0) || clean.tax > 100) return { ok: false, error: 'invalid settings' };
  PropertiesService.getScriptProperties().setProperty('interest', JSON.stringify(clean));
  return { ok: true };
}

/* ---------- reads ---------- */

function getPortfolio_() {
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  const rmap = receiptMap_();
  const owned = [], sold = [], all = [];
  rows.forEach(r => {
    if (!r[4]) return;
    const status = r[9] || 'onhand';
    // pending = on a shipping task whose sale is not paid/receipted yet (no sale date, no sale receipt): still valued at cost until the receipt sets the price
    const tag = pendingSale_(r) ? 'pending'
      : status === 'onhand' ? 'onhand'
      : status === 'shipping' ? 'shipping'
      : status === 'safekeep' ? 'safekeep'   // sold and paid, kept for the buyer
      : status === 'traded' ? 'traded'
      : 'sold';   // shipped == sold now: Finance tasks are archive records, there is no separate "recorded" step
    const item = {
      id: r[0], name: r[4], photo: toDisplayUrl_(r[7]),
      purchaseDate: fmtDateCell_(r[1]), purchaseCost: Number(r[5]) || 0,
      tag, soldDate: fmtDateCell_(r[10]), soldPrice: Number(r[12]) || 0, soldTo: String(r[11] || ''),
      purchaseReceipt: r[21] || '', saleReceipt: r[22] || '',
      seller: String(r[2] || ''), boughtBy: String(r[3] || ''), purchaseNotes: String(r[8] || ''),   // Receipt Fix (rebuilds a purchase receipt image)
      receipts: receiptLinks_(r[21], r[22], rmap),
      lotId: String(r[28] || ''), lotName: String(r[29] || ''),
      targetPrice: Number(r[31]) || 0, targetMax: Number(r[32]) || 0,   // Commercial: target sale price (low end) and optional top of the range
      auction: isAuction_(r[33]),   // manual auction tag (Cards AH); kept after the card ships / sells
      auctionStart: String(stampCell_(r[34])).replace(' ', 'T'), auctionEnd: String(stampCell_(r[35])).replace(' ', 'T'), auctionLink: String(r[36] || ''), auctionBid: Number(r[37]) || 0, auctionStep: Number(r[38]) || 0   // AI-AM
    };
    (status === 'onhand' || status === 'shipping' || status === 'safekeep' ? owned : sold).push(item);
    all.push(item);
  });
  // cards = everything in one list; owned/sold kept for older app versions
  return { ok: true, cards: all.reverse(), owned: owned.reverse(), sold: sold.reverse() };
}

function getFinance_() {
  const rows = financeSheet_().getDataRange().getValues(); rows.shift();
  const rmap = receiptMap_();

  // cards indexed three ways, so a task can find the card(s) behind it
  const cRows = cardsSheet_().getDataRange().getValues(); cRows.shift();
  const byId = {}, byBatch = {}, byRcpt = {};
  const push = (map, k, v) => { (map[k] = map[k] || []).push(v); };
  cRows.forEach(c => {
    if (!c[0]) return;
    const photo = /^https?:\/\//i.test(String(c[7] || '')) ? String(c[7]) : '';
    const card = { name: String(c[4] || ''), link: photo };
    byId[String(c[0])] = card;
    if (c[23]) push(byBatch, String(c[23]), card);
    const out = fileKey_(c[22]), inn = fileKey_(c[21]);
    if (c[9] === 'traded' && out) push(byRcpt, out, { name: card.name, link: card.link, role: 'gave' });
    if (inn) push(byRcpt, inn, { name: card.name, link: card.link, role: 'received' });
  });
  const cardsFor = (r, key) => {
    const type = String(r[2]), ref = String(r[1] || '');
    if (type === 'trade') return key ? (byRcpt[key] || []) : [];
    if (type === 'shipping') return byId[ref] ? [byId[ref]] : (byBatch[ref] || []);
    if ((type === 'purchase' || type === 'sale') && byId[ref]) return [byId[ref]];
    return [];
  };

  const toRecord = [], recorded = [];
  rows.forEach(r => {
    if (!r[0]) return;
    const key = fileKey_(r[9]);
    const rc = key ? rmap[key] : null;
    const item = { id: r[0], date: fmtDateCell_(r[3]), description: r[4], amount: Number(r[5]) || 0, payMethod: r[6], receipt: r[9] || '', flow: r[10] || 'outflow',
      type: r[2] || '', groupKey: key,
      notes: r[12] || '',
      time: fmtTimeCell_(r[13]) || (['purchase', 'sale', 'trade', 'transfer'].indexOf(String(r[2])) >= 0 && rc ? rc.time : ''),
      images: taskImages_(r).map(u => ({ raw: u, thumb: toDisplayUrl_(u, 300), full: toDisplayUrl_(u, 1080) })),
      cards: cardsFor(r, key),
      groupType: rc ? rc.type : '', groupLabel: rc ? rc.description : '', groupDate: rc ? rc.date : '', groupTime: rc ? rc.time : '' };
    (r[7] === true ? recorded : toRecord).push(item);
  });
  return { ok: true, toRecord: toRecord.reverse(), recorded: recorded.reverse() };
}

// withSafekeep: also list safekeep cards (flagged), used by Shipping > New task. Everyone else still gets onhand only.
function getOnhandCards_(withSafekeep) {
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  // newest purchase first (ties: the card added last comes first); photo + date feed the Creatives card picker
  const cards = rows.map((r, i) => ({ r, i })).filter(x => x.r[4] && (x.r[9] === 'onhand' || (withSafekeep && x.r[9] === 'safekeep')))
    .map(x => ({ id: x.r[0], name: x.r[4], cost: Number(x.r[5]) || 0, safekeep: x.r[9] === 'safekeep', soldTo: String(x.r[11] || ''), soldPrice: Number(x.r[12]) || 0, date: fmtDateCell_(x.r[1]), photo: toDisplayUrl_(x.r[7], 300), lotId: String(x.r[28] || ''), lotName: String(x.r[29] || ''), i: x.i }))
    .sort((a, b) => a.date === b.date ? b.i - a.i : (a.date < b.date ? 1 : -1));
  cards.forEach(c => delete c.i);
  return { ok: true, cards };
}

function getShipping_() {
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  const toShip = [], shipped = [];
  rows.forEach(r => {
    if (!r[4]) return;
    const status = r[9];
    if (status !== 'shipping' && status !== 'shipped') return;
    const item = {
      id: r[0], name: r[4], photo: toDisplayUrl_(r[7]),
      soldTo: r[11], soldPrice: Number(r[12]) || 0,
      pending: !r[22] && !r[10], batchId: String(r[23] || ''), lotId: String(r[28] || ''), lotName: String(r[29] || ''), purchaseCost: Number(r[5]) || 0,   // pending = a task made before its sale receipt
      shipType: r[13], shipMethod: r[14], shipFee: Number(r[15]) || 0,
      deductedFrom: r[16], scheduledDate: fmtDateCell_(r[17]),
      shippedDate: fmtDateCell_(r[18]), shippedTime: fmtTimeCell_(r[25]), shippedBy: String(r[30] || ''), proofPhoto: toDisplayUrl_(r[19]),
      saleReceipt: r[22] || '',
      address: r[24] || '',
      contact: String(r[26] || ''),
      notes: String(r[27] || ''),
      // cards of one shipping task share a batch ID (a sale receipt gives all its cards the same one), so the app shows them as one task
      groupKey: r[23] ? 'b:' + r[23] : (fileKey_(r[22]) || 'c:' + r[0])
    };
    (status === 'shipping' ? toShip : shipped).push(item);
  });
  return { ok: true, toShip: toShip.reverse(), shipped: shipped.reverse() };
}

function getReceipts_() {
  const rows = receiptsSheet_().getDataRange().getValues(); rows.shift();
  const receipts = rows.filter(r => r[0]).map(r => ({ id: r[0], type: r[1], date: fmtDateCell_(r[2]), url: toDisplayUrl_(r[3]), full: toDisplayUrl_(r[3], 2400), link: String(r[3] || ''), description: r[4], time: fmtTimeCell_(r[5]) }));
  return { ok: true, receipts: receipts.reverse() };
}

/* ---------- creatives: vlog tasks (videos) and card edits (posts) ---------- */

// Optional: only show post groups for receipts dated on/after this day (yyyy-mm-dd). '' = every receipt on record.
const CREATIVES_POSTS_FROM = '';
const CREATIVES_SHEET = 'Creatives';
const CREATIVE_HEADERS = ['ID', 'Kind', 'ReceiptKey', 'Title', 'Date', 'Status', 'Platforms', 'Notes', 'Caption', 'Edited', 'Auto', 'Created', 'DoneDate', 'Cards', 'Previews', 'Time', 'Hidden', 'Thumb'];

function creativesSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(CREATIVES_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(CREATIVES_SHEET);
    sh.getRange(1, 1, 1, CREATIVE_HEADERS.length).setValues([CREATIVE_HEADERS]);
    sh.getRange(1, 1, sh.getMaxRows(), CREATIVE_HEADERS.length).setNumberFormat('@');
  }
  // older sheets had fewer columns: add the missing header(s) the first time we write
  if (sh && create && sh.getLastColumn() < CREATIVE_HEADERS.length) {
    sh.getRange(1, 1, 1, CREATIVE_HEADERS.length).setValues([CREATIVE_HEADERS]);
    sh.getRange(1, 1, sh.getMaxRows(), CREATIVE_HEADERS.length).setNumberFormat('@');
  }
  return sh;
}

// Planner thumbnail choice: 'ch:fb|ig|yt|tt' = that channel's embed thumbnail, an https image link = custom, '' = automatic
function cleanThumb_(v) {
  v = String(v || '').trim().slice(0, 600);
  return /^ch:(fb|ig|yt|tt)$/.test(v) || /^https:\/\//i.test(v) ? v : '';
}
function cleanDate_(d) { d = String(d || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ''; }
function cleanPlatforms_(json) {
  let o = {};
  try { o = JSON.parse(json || '{}') || {}; } catch (err) {}
  const out = {};
  ['fb', 'ig', 'yt', 'tt'].forEach(k => {
    const p = o[k]; if (!p) return;
    const link = String(p.link || '').trim().slice(0, 500);
    out[k] = { on: p.on === true || p.on === 'true', date: cleanDate_(p.date), link: /^https?:\/\//i.test(link) ? link : '' };
    const th = String(p.thumb || '').trim().slice(0, 500);   // the embed's own thumbnail (from linkPreview), shown on the planner card
    if (/^https:\/\//i.test(th) && out[k].link) out[k].thumb = th;
    if (p.views !== undefined && p.views !== '' && isFinite(Number(p.views))) { out[k].views = Math.max(0, Math.round(Number(p.views))); out[k].viewsAt = String(p.viewsAt || '').slice(0, 20); }
  });
  return JSON.stringify(out);
}
function cleanPreviews_(json) {
  let a = [];
  try { a = JSON.parse(json || '[]'); } catch (err) {}
  if (!Array.isArray(a)) a = [];
  const out = [];
  a.forEach(u => { u = String(u || '').trim().slice(0, 600); if (/^https?:\/\//i.test(u) && out.indexOf(u) < 0 && out.length < 30) out.push(u); });
  return JSON.stringify(out);
}
function parsePreviews_(cell) {
  let a = [];
  try { a = JSON.parse(cell || '[]'); } catch (err) {}
  return (Array.isArray(a) ? a : []).map(u => ({ u: String(u), t: toDisplayUrl_(u, 300), f: toDisplayUrl_(u, 1080) }));
}
function parsePlatforms_(cell) { try { return JSON.parse(cell || '{}') || {}; } catch (err) { return {}; } }
function pipeIds_(v) { return String(v || '').split('|').filter(Boolean); }
function writeCreativeRow_(sh, idx, row) {
  // always exactly as wide as the header: a row read from a wider sheet (or a short new one) must never break the write
  while (row.length < CREATIVE_HEADERS.length) row.push('');
  if (row.length > CREATIVE_HEADERS.length) row = row.slice(0, CREATIVE_HEADERS.length);
  const at = idx || (sh.getLastRow() + 1);
  if (at > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), at - sh.getMaxRows());
  sh.getRange(at, 1, 1, CREATIVE_HEADERS.length).setNumberFormat('@').setValues([row]);
}
function nowStamp_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'); }
function stampCell_(v) { return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : String(v || ''); }
// Created (col L) is the task-created timestamp, 'yyyy-MM-dd HH:mm' (older rows hold the date only)
function blankCreative_(id, kind, key) {
  return [id, kind, key || '', '', '', 'todo', '', '', '', '', '', nowStamp_(), '', '', '', '', '', ''];
}

// A vlog task made automatically from a purchase / trade receipt.
// Card IDs that belong to a receipt: bought / traded in (Cards col V) or sold / traded out (col W) under that receipt.
function receiptCardIds_(receiptUrl) {
  const key = fileKey_(receiptUrl);
  if (!key) return [];
  SpreadsheetApp.flush();
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  return rows.filter(c => c[0] && c[4] && (fileKey_(c[21]) === key || fileKey_(c[22]) === key)).map(c => String(c[0]));
}
function addVideoTask_(title, date, receiptUrl) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true);
    const row = blankCreative_(newId_('v'), 'video', fileKey_(receiptUrl));
    row[3] = String(title).slice(0, 200); row[4] = cleanDate_(date) || todayStr_(); row[10] = 'auto';
    row[13] = receiptCardIds_(receiptUrl).join('|');   // the cards of this receipt are linked to the vlog automatically
    writeCreativeRow_(sh, 0, row);
  } finally { lock.releaseLock(); }
}

// Fold a receipt into a vlog task that already exists: one line is appended to its notes.
function appendToVideoTask_(id, line, receiptUrl) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(false);
    const found = sh && findRow_(sh, id);
    if (!found || found.row[1] !== 'video') return false;
    const row = found.row.slice();
    row[7] = ((row[7] ? String(row[7]) + '\n' : '') + line).slice(0, 1000);
    const have = pipeIds_(row[13]).filter(x => x !== '-');
    receiptCardIds_(receiptUrl).forEach(x => { if (have.indexOf(x) < 0) have.push(x); });
    row[13] = have.join('|');
    writeCreativeRow_(sh, found.idx, row);
    return true;
  } finally { lock.releaseLock(); }
}

// Receipt with "Vlog needed" and/or "add to an existing vlog task": append when a valid task id came along, else a new task.
function addVlog_(body, title, date, receiptUrl) {
  const tid = String(body.vlogTaskId || '');
  if (/^v_[0-9a-f]{4,16}$/.test(tid) && appendToVideoTask_(tid, '+ ' + title + (date ? ' (' + date + ')' : ''), receiptUrl)) return;
  addVideoTask_('Vlog: ' + title, date, receiptUrl);
}

// Every auto post group is one receipt's worth of portfolio cards; its ID is stable (pg_ + receipt key).
function cardGroupId_(c) {
  const key = fileKey_(c[21]);
  return key ? 'pg_' + key : 'pg_n_' + fmtDateCell_(c[1]) + '_' + String(c[2] || '').replace(/[^\w]+/g, '').slice(0, 20);
}
function creativeObj_(r) {
  const plats = parsePlatforms_(r[6]);
  Object.keys(plats).forEach(k => { if (plats[k] && plats[k].thumb) plats[k].thumbD = toDisplayUrl_(plats[k].thumb, 480); });
  return { id: String(r[0]), kind: String(r[1]), receiptKey: String(r[2] || ''), title: String(r[3] || ''), date: fmtDateCell_(r[4]),
    status: r[5] === 'done' ? 'done' : r[5] === 'posted' ? 'posted' : 'todo', platforms: plats, notes: String(r[7] || ''), caption: String(r[8] || ''),
    edited: pipeIds_(r[9]), auto: r[10] === 'auto', titled: r[10] === 'titled', created: stampCell_(r[11]), doneDate: fmtDateCell_(r[12]), cardIds: pipeIds_(r[13]).filter(x => x !== '-'),
    cardsSet: String(r[13] || '') !== '', previews: parsePreviews_(r[14]), time: cleanTime_(fmtTimeCell_(r[15])), hidden: String(r[16] || '') === '1',
    thumbSel: String(r[17] || ''), thumbCustom: /^https:\/\//i.test(String(r[17] || '')) ? toDisplayUrl_(String(r[17]), 480) : '',
    media: r[1] === 'free' ? (r[10] === 'video' ? 'video' : 'photo') : '' };
}

function getCreatives_() {
  const sh = creativesSheet_(false);
  const rows = sh ? sh.getDataRange().getValues().slice(1) : [];
  const videos = [], free = [], stored = {}, claimed = {};
  rows.forEach(r => {
    if (!r[0]) return;
    const o = creativeObj_(r);
    if (o.kind === 'video') videos.push(o);
    else if (o.kind === 'free') free.push(o);   // a posted photo / video logged by hand, not tied to any task
    else {
      stored[o.id] = o;
      if (o.id.indexOf('pc_') === 0) o.cardIds.forEach(x => claimed[x] = o.id);   // cards that belong to a hand-made / merged task
    }
  });

  const rmap = receiptMap_();
  const cRows = cardsSheet_().getDataRange().getValues(); cRows.shift();
  const cardObj = c => ({ id: String(c[0]), name: String(c[4]), photo: toDisplayUrl_(c[7], 300), full: toDisplayUrl_(c[7], 1080), cost: Number(c[5]) || 0, onhand: (c[9] || 'onhand') === 'onhand', status: String(c[9] || 'onhand'),
    // what happened to the card: sold (shipped / shipping with a paid sale / safekeep) or traded, with the amount it went for
    outcome: (c[9] === 'traded') ? 'traded' : ((c[9] === 'shipped' || c[9] === 'safekeep' || (c[9] === 'shipping' && !pendingSale_(c))) ? 'sold' : ''),
    soldPrice: Number(c[12]) || 0, soldTo: String(c[11] || '') });
  const groups = {}, order = [], byId = {};
  cRows.forEach(c => {
    if (!c[0] || !c[4]) return;
    byId[String(c[0])] = c;
    if (claimed[String(c[0])]) return;   // lives in a combined task, not in its receipt group
    const key = fileKey_(c[21]), rc = key ? rmap[key] : null;
    if (rc && rc.type !== 'purchase' && rc.type !== 'trade') return;
    const date = rc ? rc.date : fmtDateCell_(c[1]);
    if (CREATIVES_POSTS_FROM && (!date || date < CREATIVES_POSTS_FROM)) return;
    const id = cardGroupId_(c);
    if (!groups[id]) {
      groups[id] = { id, receiptKey: key, type: rc ? rc.type : 'purchase', created: rc ? (rc.date + (rc.time ? ' ' + rc.time : '')) : fmtDateCell_(c[1]), label: rc ? rc.description : ('Purchase from ' + (c[2] || '\u2014')), date, cards: [] };
      order.push(id);
    }
    groups[id].cards.push(cardObj(c));
  });
  // video tasks: the cards linked to the vlog (stored list; a task from a receipt that was never edited falls back to that receipt's cards)
  videos.forEach(v => {
    let ids = v.cardIds;
    if (!v.cardsSet && v.receiptKey) ids = Object.keys(byId).filter(x => fileKey_(byId[x][21]) === v.receiptKey || fileKey_(byId[x][22]) === v.receiptKey);
    v.cards = ids.filter(x => byId[x]).map(x => cardObj(byId[x]));
  });
  const finish = (g, st) => {
    if (st.titled && st.title) g.label = st.title;   // a receipt group the user renamed keeps its own title
    const done = {}; st.edited.forEach(x => done[x] = true);
    g.cards.forEach(c => c.edited = !!done[c.id]);
    const n = g.cards.filter(c => c.edited).length;
    return Object.assign(g, { created: g.created || st.created, doneDate: st.doneDate, scheduled: st.date || g.date, time: st.time, hidden: st.hidden, thumbSel: st.thumbSel, thumbCustom: st.thumbCustom, platforms: st.platforms, notes: st.notes, caption: st.caption, previews: st.previews || [],
      editedCount: n, status: st.status === 'posted' ? 'posted' : (g.cards.length && n === g.cards.length ? 'edited' : 'toedit') });
  };
  const posts = order.map(id => finish(groups[id], stored[id] || creativeObj_(blankCreative_(id, 'post', groups[id].receiptKey)))).reverse();
  Object.keys(stored).forEach(id => {
    if (id.indexOf('pc_') !== 0) return;
    const st = stored[id];
    const cards = st.cardIds.filter(x => byId[x]).map(x => cardObj(byId[x]));
    // a hand-made task may have no cards (yet), so it stays on the list
    posts.push(finish({ id, receiptKey: '', type: 'custom', custom: true, label: st.title || 'Post', date: st.date, cards }, st));
  });
  return { ok: true, videos: videos.reverse(), posts, free: free.reverse() };
}

// Upsert by id. Only the fields that are present in the request are changed, so a date change never wipes the links.
function saveCreative_(p) {
  let id = String(p.id || '').trim();
  const isFree = /^pf_[0-9a-f]{4,16}$/.test(id), isPost = isFree || /^p[gc]_/.test(id);
  if (!isPost && !/^v_[0-9a-f]{4,16}$/.test(id)) id = newId_('v');
  if ('title' in p && !isPost && !String(p.title).trim()) return { ok: false, error: 'missing title' };
  if ('date' in p && p.date && !cleanDate_(p.date)) return { ok: false, error: 'invalid date' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true);
    const found = findRow_(sh, id);
    if (!found && (id.indexOf('pc_') === 0 || isFree)) return { ok: false, error: 'not found' };
    const row = found ? found.row.slice() : blankCreative_(id, isPost ? 'post' : 'video', id.indexOf('pg_') === 0 ? id.slice(3) : '');
    if (!found && !isPost) { row[3] = String(p.title || '').trim().slice(0, 200); row[4] = cleanDate_(p.date) || todayStr_(); }
    if (id.indexOf('pg_') === 0) {
      // receipt groups are named after their receipt unless the user renames them (renamed=1); Auto column = 'titled' marks that
      if (p.renamed === '1') { const nt = String(p.title || '').trim().slice(0, 200); row[3] = nt; row[10] = nt ? 'titled' : ''; }
    } else if ('title' in p && (!isPost || String(p.title).trim())) row[3] = String(p.title).trim().slice(0, 200);
    if ('date' in p) row[4] = cleanDate_(p.date);
    if ('status' in p) {
      const s = p.status === 'posted' ? 'posted' : p.status === 'done' ? 'done' : 'todo';
      // DoneDate = the day the task was accomplished. Videos: first time it leaves to-do (kept when it moves done -> posted).
      // Posts: set when every card is edited (setCreativeCards_ / completeCreatives_); 'posted' implies it.
      if (isPost) { if (s === 'posted' && !row[12]) row[12] = todayStr_(); }
      else if (row[5] !== s) row[12] = s === 'todo' ? '' : ((row[5] === 'todo' || !row[12]) ? todayStr_() : row[12]);
      row[5] = s;
    }
    if ('platforms' in p) row[6] = cleanPlatforms_(p.platforms);
    if ('time' in p) row[15] = cleanTime_(p.time);
    if ('hidden' in p) row[16] = (p.hidden === '1' || p.hidden === 'true') ? '1' : '';
    if ('thumb' in p) row[17] = cleanThumb_(p.thumb);   // planner thumbnail: 'ch:fb' (that channel's embed), an https image link, or '' = automatic
    if ('media' in p && isFree) row[10] = p.media === 'video' ? 'video' : 'photo';
    if ('notes' in p) row[7] = String(p.notes).trim().slice(0, 1000);
    if ('caption' in p) row[8] = String(p.caption).trim().slice(0, 1500);
    if ('previews' in p && isPost) row[14] = cleanPreviews_(p.previews);
    if ('cardIds' in p && !isPost) {
      const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
      const exists = {}; rows.forEach(c => { if (c[0]) exists[String(c[0])] = true; });
      const ids = splitIds_(p.cardIds).filter((x, i, a) => exists[x] && a.indexOf(x) === i);
      row[13] = ids.length ? ids.join('|') : '-';   // '-' = linked to nothing on purpose, so a receipt does not re-link it
    }
    writeCreativeRow_(sh, found ? found.idx : 0, row);
    return { ok: true, id };
  } finally { lock.releaseLock(); }
}

// Mark cards of one post group edited (edited=true) or put them back on the to-edit list (edited=false).
function setCreativeCards_(p) {
  const id = String(p.id || '');
  if (!/^p[gc]_/.test(id)) return { ok: false, error: 'not a post group' };
  const ids = splitIds_(p.cardIds), on = p.edited === 'true' || p.edited === true;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true);
    const found = findRow_(sh, id);
    if (!found && id.indexOf('pc_') === 0) return { ok: false, error: 'not found' };
    const row = found ? found.row.slice() : blankCreative_(id, 'post', id.slice(3));
    const set = {}; pipeIds_(row[9]).forEach(x => set[x] = true);
    ids.forEach(x => { if (on) set[x] = true; else delete set[x]; });
    row[9] = Object.keys(set).join('|');
    if (!on && row[5] === 'posted') row[5] = 'todo';   // a card went back to the to-edit list: no longer posted
    if (p.complete === '1') { if (!row[12]) row[12] = todayStr_(); } else if (p.complete === '0') row[12] = '';   // client says whether every card is now edited
    writeCreativeRow_(sh, found ? found.idx : 0, row);
    return { ok: true, edited: Object.keys(set) };
  } finally { lock.releaseLock(); }
}

// A photo or video that was posted without any video / post task. Kind 'free', id pf_...; it is already posted (links required).
//   media 'photo' | 'video'   title   date  time   platforms {fb:{link,views,thumb},...}   thumb (optional custom thumbnail)
function addFreePost_(p) {
  const title = String(p.title || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!title) return { ok: false, error: 'missing title' };
  if (p.date && !cleanDate_(p.date)) return { ok: false, error: 'invalid date' };
  let raw = {};
  try { raw = JSON.parse(p.platforms || '{}') || {}; } catch (err) {}
  const now = nowStamp_();
  Object.keys(raw).forEach(k => { const q = raw[k]; if (q && q.views !== undefined && q.views !== '') q.viewsAt = now; });
  const plats = cleanPlatforms_(JSON.stringify(raw)), parsed = JSON.parse(plats);
  if (!Object.keys(parsed).some(k => parsed[k].link)) return { ok: false, error: 'paste at least one link' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true), id = newId_('pf'), row = blankCreative_(id, 'free', '');
    row[3] = title; row[4] = cleanDate_(p.date) || todayStr_(); row[5] = 'posted'; row[6] = plats;
    row[10] = p.media === 'video' ? 'video' : 'photo'; row[12] = todayStr_(); row[15] = cleanTime_(p.time); row[17] = cleanThumb_(p.thumb);
    writeCreativeRow_(sh, 0, row);
    return { ok: true, id };
  } finally { lock.releaseLock(); }
}

// Merge other video tasks INTO one video task (id). The others are deleted afterwards.
//   cards      all cards, in order (target first, then each merged task; a receipt task never edited falls back to its receipt's cards)
//   notes / caption   joined, duplicates skipped
//   channels   a channel the target does not have yet (link, views, thumbnail) is taken over from the merged task; where both have one, the target's wins
//   status     to-do if any of them is still to do, else posted if any was posted, else done
//   skits      a skit that pointed at a merged task now points at the target
function mergeVideoTasks_(p) {
  const id = String(p.id || '').trim();
  if (!/^v_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'not a video task' };
  const others = splitIds_(p.mergeIds).filter((x, i, a) => x !== id && /^v_[0-9a-f]{4,16}$/.test(x) && a.indexOf(x) === i);
  if (!others.length) return { ok: false, error: 'pick a task to merge' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = creativesSheet_(false);
    const target = sh && findRow_(sh, id);
    if (!target || target.row[1] !== 'video') return { ok: false, error: 'not found' };
    const found = others.map(x => findRow_(sh, x)).filter(f => f && f.row[1] === 'video');
    if (found.length !== others.length) return { ok: false, error: 'a task to merge no longer exists' };

    let cRows = null;
    const cardsOf = r => {
      if (String(r[13] || '') !== '' || !r[2]) return pipeIds_(r[13]).filter(x => x !== '-');
      if (!cRows) { cRows = cardsSheet_().getDataRange().getValues(); cRows.shift(); }   // never edited: its receipt's cards
      return cRows.filter(c => c[0] && c[4] && (fileKey_(c[21]) === r[2] || fileKey_(c[22]) === r[2])).map(c => String(c[0]));
    };
    const row = target.row.slice();
    while (row.length < CREATIVE_HEADERS.length) row.push('');
    const all = [target.row].concat(found.map(f => f.row));
    const cards = [], notes = [], caps = [], pl = parsePlatforms_(row[6]);
    let anyTodo = false, anyPosted = false, firstDone = '';
    all.forEach((r, n) => {
      cardsOf(r).forEach(x => { if (cards.indexOf(x) < 0) cards.push(x); });
      const nt = String(r[7] || '').trim(), cp = String(r[8] || '').trim();
      if (nt && notes.indexOf(nt) < 0) notes.push(nt);
      if (cp && caps.indexOf(cp) < 0) caps.push(cp);
      if (r[5] === 'todo' || !r[5]) anyTodo = true;
      if (r[5] === 'posted') anyPosted = true;
      const dd = fmtDateCell_(r[12]); if (dd && (!firstDone || dd < firstDone)) firstDone = dd;
      if (n === 0) return;
      const op = parsePlatforms_(r[6]);
      Object.keys(op).forEach(k => {
        const q = op[k]; if (!q || !(q.link || q.views !== undefined)) return;
        if (!pl[k] || !(pl[k].link || pl[k].views !== undefined)) pl[k] = q;
      });
      if (!row[2] && r[2]) row[2] = r[2];
    });
    row[6] = cleanPlatforms_(JSON.stringify(pl));
    row[7] = notes.join('\n\n').slice(0, 1000);
    row[8] = caps.join('\n\n').slice(0, 1500);
    row[13] = cards.length ? cards.join('|') : '-';
    row[5] = anyTodo ? 'todo' : (anyPosted ? 'posted' : 'done');
    row[12] = row[5] === 'todo' ? '' : (fmtDateCell_(row[12]) || firstDone || todayStr_());
    writeCreativeRow_(sh, target.idx, row);

    // skits that followed a merged task now follow the target
    try {
      const ks = skitsSheet_(false);
      if (ks) {
        const kd = ks.getDataRange().getValues();
        for (let i = 1; i < kd.length; i++) if (others.indexOf(String(kd[i][7])) >= 0) ks.getRange(i + 1, 8).setNumberFormat('@').setValue(id);
      }
    } catch (err) {}

    // delete the merged rows from the bottom up so the row numbers stay right
    found.map(f => f.idx).sort((a, b) => b - a).forEach(ix => sh.deleteRow(ix));
    try { relinkSlots_(others, id); } catch (err) {}   // slots of the merged tasks follow the target (or empty if it already has a slot)
    return { ok: true, id, merged: found.length, cards: cards.length };
  } finally { lock.releaseLock(); }
}

// Calendar "Apply changes": many tasks at once. Videos -> done/todo. Post groups -> every card edited / none.
function completeCreatives_(p) {
  const ids = splitIds_(p.ids), done = p.status !== 'todo';
  if (!ids.length) return { ok: false, error: 'nothing selected' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = creativesSheet_(true);
    let cRows = null, changed = 0;
    ids.forEach(id => {
      const found = findRow_(sh, id);
      if (/^p[gc]_/.test(id)) {
        let cardIds;
        if (id.indexOf('pc_') === 0) {
          if (!found) return;
          cardIds = pipeIds_(found.row[13]);
        } else {
          if (!cRows) { cRows = cardsSheet_().getDataRange().getValues(); cRows.shift(); }
          cardIds = cRows.filter(c => c[0] && c[4] && cardGroupId_(c) === id).map(c => String(c[0]));
        }
        const row = found ? found.row.slice() : blankCreative_(id, 'post', id.slice(3));
        row[9] = done ? cardIds.join('|') : '';
        if (!done && row[5] === 'posted') row[5] = 'todo';
        if (done) { if (!row[12]) row[12] = todayStr_(); } else row[12] = '';
        writeCreativeRow_(sh, found ? found.idx : 0, row); changed++;
      } else if (found) {
        const row = found.row.slice();
        if ((done && row[5] !== 'todo') || (!done && row[5] === 'todo')) { changed++; return; }   // already there (posted counts as done)
        row[5] = done ? 'done' : 'todo'; row[12] = done ? todayStr_() : '';
        writeCreativeRow_(sh, found.idx, row); changed++;
      }
    });
    return { ok: true, changed };
  } finally { lock.releaseLock(); }
}

// Video tasks and hand-made / merged post tasks can be deleted. Deleting a combined task sends its cards back to their receipt groups.
function deleteCreative_(id) {
  id = String(id || '');
  if (!id || id.indexOf('pg_') === 0) return { ok: false, error: 'receipt groups cannot be deleted' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(false);
    const found = sh && findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    sh.deleteRow(found.idx);
    try { relinkSlots_([id], ''); } catch (err) {}   // a reserved slot that held this task becomes empty again
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Create or rebuild a post task from an explicit card list, optionally absorbing other tasks (mergeIds).
//   id        existing task to update ('' = brand new task)
//   cardIds   the FINAL card list of the task (comma separated). Cards of the sources that are not in it are released.
//   mergeIds  other post tasks (pg_/pc_) folded in: their notes, captions, links and edited cards come along and they disappear.
// A card belongs to at most one combined task: it is removed from any other one that held it.
function savePostGroup_(p) {
  const finalIds = splitIds_(p.cardIds).filter((x, i, a) => a.indexOf(x) === i);
  // a brand-new task may have no cards yet (it just needs a title); editing or merging needs at least one
  if (!finalIds.length && (String(p.id || '').trim() || splitIds_(p.mergeIds).length)) return { ok: false, error: 'pick at least one card' };
  if (!finalIds.length && !String(p.title || '').trim()) return { ok: false, error: 'give the task a title' };
  if (p.date && !cleanDate_(p.date)) return { ok: false, error: 'invalid date' };
  const id = String(p.id || '').trim();
  if (id && !/^p[gc]_/.test(id)) return { ok: false, error: 'not a post task' };
  const sources = id ? [id] : [];
  splitIds_(p.mergeIds).forEach(x => { if (/^p[gc]_/.test(x) && sources.indexOf(x) < 0) sources.push(x); });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = creativesSheet_(true);
    const cRows = cardsSheet_().getDataRange().getValues(); cRows.shift();
    const exists = {}; cRows.forEach(c => { if (c[0] && c[4]) exists[String(c[0])] = true; });
    if (finalIds.some(x => !exists[x])) return { ok: false, error: 'a selected card no longer exists' };
    const keep = {}; finalIds.forEach(x => keep[x] = true);

    const edited = {}, plats = {}, notes = [], caps = [], gone = [], oldIds = {};
    let target = null, primaryDate = '', primaryDone = '', wasPosted = false;
    sources.forEach((sid, n) => {
      const found = findRow_(sh, sid);
      const ids = sid.indexOf('pc_') === 0
        ? (found ? pipeIds_(found.row[13]) : [])
        : cRows.filter(c => c[0] && c[4] && cardGroupId_(c) === sid).map(c => String(c[0]));
      ids.forEach(x => oldIds[x] = true);
      if (!found) return;
      pipeIds_(found.row[9]).forEach(x => edited[x] = true);
      if (found.row[7] && notes.indexOf(String(found.row[7])) < 0) notes.push(String(found.row[7]));
      if (found.row[8] && caps.indexOf(String(found.row[8])) < 0) caps.push(String(found.row[8]));
      const pl = parsePlatforms_(found.row[6]);
      Object.keys(pl).forEach(k => {
        const q = pl[k]; if (!q || !q.on) return;
        const c = plats[k] || (plats[k] = { on: true, date: '', link: '' });
        c.date = c.date || q.date || ''; c.link = c.link || q.link || ''; if (!c.thumb && q.thumb && c.link === q.link) c.thumb = q.thumb;
      });
      if (n === 0) { primaryDate = fmtDateCell_(found.row[4]); primaryDone = fmtDateCell_(found.row[12]); wasPosted = found.row[5] === 'posted'; }
      if (n === 0 && id && sid === id && sid.indexOf('pc_') === 0) target = found; else gone.push(found.idx);
    });

    const newId = target ? String(target.row[0]) : newId_('pc');
    const row = target ? target.row.slice() : blankCreative_(newId, 'post', '');
    while (row.length < CREATIVE_HEADERS.length) row.push('');
    row[1] = 'post'; row[2] = '';
    row[3] = String(p.title || '').trim().slice(0, 200) || String(row[3] || '') || 'Post';
    row[4] = cleanDate_(p.date) || primaryDate || todayStr_();
    if ('time' in p) row[15] = cleanTime_(p.time);
    const stillPosted = sources.length === 1 && wasPosted && finalIds.every(x => oldIds[x]);   // adding cards un-posts it
    row[5] = stillPosted ? 'posted' : 'todo';
    row[12] = finalIds.length && finalIds.every(x => edited[x]) ? (primaryDone || todayStr_()) : '';   // accomplished = every card edited
    row[6] = JSON.stringify(plats);
    row[7] = notes.join('\n\n').slice(0, 1000);
    row[8] = caps.join('\n\n').slice(0, 1500);
    row[9] = Object.keys(edited).filter(x => keep[x]).join('|');
    row[13] = finalIds.join('|');
    writeCreativeRow_(sh, target ? target.idx : 0, row);

    // a card lives in one combined task only: take these cards out of any other
    const data = sh.getDataRange().getValues();
    for (let r = 1; r < data.length; r++) {
      const rid = String(data[r][0]);
      if (rid.indexOf('pc_') !== 0 || rid === newId || gone.indexOf(r + 1) >= 0) continue;
      const ids = pipeIds_(data[r][13]), left = ids.filter(x => !keep[x]);
      if (left.length === ids.length) continue;
      if (!left.length) { gone.push(r + 1); continue; }
      const nr = data[r].slice(); nr[13] = left.join('|'); nr[9] = pipeIds_(nr[9]).filter(x => left.indexOf(x) >= 0).join('|');
      writeCreativeRow_(sh, r + 1, nr);
    }
    if (gone.length) deleteRowsBatch_(sh, gone);
    try { relinkSlots_(sources.filter(x => x !== newId), newId); } catch (err) {}
    return { ok: true, id: newId };
  } finally { lock.releaseLock(); }
}

// Every card (any status), newest first: feeds the card picker of a video task, where sold or shipped cards are linked too.
function getAllCards_() {
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  const cards = rows.map((r, i) => ({ r, i })).filter(x => x.r[0] && x.r[4])
    .map(x => ({ id: String(x.r[0]), name: String(x.r[4]), cost: Number(x.r[5]) || 0, date: fmtDateCell_(x.r[1]), status: String(x.r[9] || 'onhand'), photo: toDisplayUrl_(x.r[7], 300), full: toDisplayUrl_(x.r[7], 1080), i: x.i }))
    .sort((a, b) => a.date === b.date ? b.i - a.i : (a.date < b.date ? 1 : -1))
    .slice(0, 1500);
  cards.forEach(c => delete c.i);
  return { ok: true, cards };
}

/* ---------- Planner slots & weekly templates ----------
   A TEMPLATE item is a weekly outline (weekday, type, channels, time, title, note).
   Applying a template to a week COPIES it into PlanSlots: from then on the slot is independent, so editing or deleting a slot never touches the template.
   A SLOT is an empty reserved place in the Socials planner (date, time, type, channels, title, note). A task is linked to it by hand (TaskID);
   one task sits in at most one slot. */
const PLAN_SLOTS_SHEET = 'PlanSlots';
const PLAN_SLOT_HEADERS = ['ID', 'Kind', 'Channels', 'Date', 'Time', 'Title', 'Note', 'TaskID', 'TemplateID', 'Created'];
const PLAN_TPL_SHEET = 'PlanTemplates';
const PLAN_TPL_HEADERS = ['ID', 'Kind', 'Channels', 'Weekday', 'Time', 'Title', 'Note', 'Created'];
function planSlotsSheet_(create) { return textSheet_(PLAN_SLOTS_SHEET, PLAN_SLOT_HEADERS, create); }
function planTplSheet_(create) { return textSheet_(PLAN_TPL_SHEET, PLAN_TPL_HEADERS, create); }
function planWriteRow_(sh, headers, idx, row) {
  while (row.length < headers.length) row.push('');
  if (row.length > headers.length) row = row.slice(0, headers.length);
  const at = idx || (sh.getLastRow() + 1);
  if (at > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), at - sh.getMaxRows());
  sh.getRange(at, 1, 1, headers.length).setNumberFormat('@').setValues([row]);
}
function cleanChannels_(v) {
  const out = [];
  String(v || '').split(',').forEach(x => { x = x.trim(); if (['fb', 'ig', 'yt', 'tt'].indexOf(x) >= 0 && out.indexOf(x) < 0) out.push(x); });
  return out.join(',');
}
function addDaysIso_(iso, n) {
  const m = String(iso).split('-');
  return Utilities.formatDate(new Date(+m[0], +m[1] - 1, +m[2] + n, 12), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}
function slotOut_(r) {
  return { id: String(r[0]), kind: String(r[1]) === 'video' ? 'video' : 'post', channels: cleanChannels_(r[2]).split(',').filter(Boolean), date: fmtDateCell_(r[3]),
    time: cleanTime_(fmtTimeCell_(r[4])), title: String(r[5] || ''), note: String(r[6] || ''), taskId: String(r[7] || ''), templateId: String(r[8] || '') };
}
function tplOut_(r) {
  const wd = Number(r[3]);
  return { id: String(r[0]), kind: String(r[1]) === 'video' ? 'video' : 'post', channels: cleanChannels_(r[2]).split(',').filter(Boolean), weekday: wd >= 0 && wd <= 6 ? wd : 0,
    time: cleanTime_(fmtTimeCell_(r[4])), title: String(r[5] || ''), note: String(r[6] || '') };
}
function getPlan_() {
  const ss = planSlotsSheet_(false), ts = planTplSheet_(false);
  const slots = ss ? ss.getDataRange().getValues().slice(1).filter(r => r[0]).map(slotOut_) : [];
  const templates = ts ? ts.getDataRange().getValues().slice(1).filter(r => r[0]).map(tplOut_) : [];
  return { ok: true, templates, slots };
}

// Upsert a slot. Only the fields present in the request change.
function saveSlot_(p) {
  const id = String(p.id || '').trim();
  if (id && !/^sl_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'not a slot' };
  if ('kind' in p && ['video', 'post'].indexOf(String(p.kind)) < 0) return { ok: false, error: 'invalid type' };
  if ('date' in p && !cleanDate_(p.date)) return { ok: false, error: 'invalid date' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planSlotsSheet_(true), found = id ? findRow_(sh, id) : null;
    if (id && !found) return { ok: false, error: 'not found' };
    if (!found && !cleanDate_(p.date)) return { ok: false, error: 'pick a date' };
    const row = found ? found.row.slice() : [newId_('sl'), 'post', '', '', '', '', '', '', '', nowStamp_()];
    if ('kind' in p) {
      if (found && row[7] && String(row[1]) !== String(p.kind)) return { ok: false, error: 'unlink the task before changing the type' };
      row[1] = String(p.kind);
    }
    if ('channels' in p) row[2] = cleanChannels_(p.channels);
    if ('date' in p) row[3] = cleanDate_(p.date);
    if ('time' in p) row[4] = cleanTime_(p.time);
    if ('title' in p) row[5] = String(p.title || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if ('note' in p) row[6] = String(p.note || '').trim().slice(0, 1000);
    planWriteRow_(sh, PLAN_SLOT_HEADERS, found ? found.idx : 0, row);
    return { ok: true, id: String(row[0]) };
  } finally { lock.releaseLock(); }
}

function deleteSlot_(id) {
  id = String(id || '');
  if (!/^sl_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'not a slot' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planSlotsSheet_(false), found = sh && findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    sh.deleteRow(found.idx);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Link a task to a slot by hand (taskId '' = unlink). A task sits in one slot at most: any other slot that held it is emptied.
function linkSlot_(p) {
  const slotId = String(p.slotId || '').trim(), taskId = String(p.taskId || '').trim();
  if (!/^sl_[0-9a-f]{4,16}$/.test(slotId)) return { ok: false, error: 'not a slot' };
  if (taskId && !/^(v_[0-9a-f]{4,16}|pc_[0-9a-f]{4,16}|pg_.+)$/.test(taskId)) return { ok: false, error: 'not a video or post task' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planSlotsSheet_(false), found = sh && findRow_(sh, slotId);
    if (!found) return { ok: false, error: 'slot not found' };
    if (taskId && (String(found.row[1]) === 'video') !== (taskId.indexOf('v_') === 0)) return { ok: false, error: 'a video slot takes a video task and a post slot takes a post task' };
    if (taskId) {
      const data = sh.getDataRange().getValues();
      for (let r = 1; r < data.length; r++) {
        if (r + 1 !== found.idx && String(data[r][7]) === taskId) { const nr = data[r].slice(); nr[7] = ''; planWriteRow_(sh, PLAN_SLOT_HEADERS, r + 1, nr); }
      }
    }
    const row = found.row.slice(); row[7] = taskId;
    planWriteRow_(sh, PLAN_SLOT_HEADERS, found.idx, row);
    return { ok: true, slotId, taskId };
  } finally { lock.releaseLock(); }
}

// Called by deleteCreative_ / mergeVideoTasks_ / savePostGroup_ (inside their lock): slots that held these tasks follow newId, or become empty.
function relinkSlots_(oldIds, newId) {
  const sh = planSlotsSheet_(false); if (!sh || !oldIds.length) return;
  const data = sh.getDataRange().getValues();
  let taken = !!newId && data.some((r, i) => i > 0 && String(r[7]) === newId);
  for (let r = 1; r < data.length; r++) {
    if (oldIds.indexOf(String(data[r][7])) < 0) continue;
    const nr = data[r].slice();
    if (newId && !taken) { nr[7] = newId; taken = true; } else nr[7] = '';
    planWriteRow_(sh, PLAN_SLOT_HEADERS, r + 1, nr);
  }
}

// Delete every EMPTY slot of one week (weekStart = its Sunday). Slots with a task are kept. Templates are never touched.
function clearSlots_(p) {
  const start = cleanDate_(p.weekStart);
  if (!start) return { ok: false, error: 'pick a week' };
  const end = addDaysIso_(start, 6);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planSlotsSheet_(false);
    if (!sh) return { ok: true, cleared: 0, kept: 0 };
    const data = sh.getDataRange().getValues(), del = []; let kept = 0;
    for (let r = 1; r < data.length; r++) {
      const d = fmtDateCell_(data[r][3]);
      if (!data[r][0] || d < start || d > end) continue;
      if (String(data[r][7] || '')) kept++; else del.push(r + 1);
    }
    if (del.length) deleteRowsBatch_(sh, del);
    return { ok: true, cleared: del.length, kept };
  } finally { lock.releaseLock(); }
}

function saveTemplate_(p) {
  const id = String(p.id || '').trim();
  if (id && !/^tp_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'not a template' };
  if ('kind' in p && ['video', 'post'].indexOf(String(p.kind)) < 0) return { ok: false, error: 'invalid type' };
  if ('weekday' in p && !(Number(p.weekday) >= 0 && Number(p.weekday) <= 6)) return { ok: false, error: 'invalid day' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planTplSheet_(true), found = id ? findRow_(sh, id) : null;
    if (id && !found) return { ok: false, error: 'not found' };
    const row = found ? found.row.slice() : [newId_('tp'), 'post', '', '0', '', '', '', nowStamp_()];
    if ('kind' in p) row[1] = String(p.kind);
    if ('channels' in p) row[2] = cleanChannels_(p.channels);
    if ('weekday' in p) row[3] = String(Math.round(Number(p.weekday)));
    if ('time' in p) row[4] = cleanTime_(p.time);
    if ('title' in p) row[5] = String(p.title || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if ('note' in p) row[6] = String(p.note || '').trim().slice(0, 1000);
    planWriteRow_(sh, PLAN_TPL_HEADERS, found ? found.idx : 0, row);
    return { ok: true, id: String(row[0]) };
  } finally { lock.releaseLock(); }
}

function deleteTemplate_(id) {
  id = String(id || '');
  if (!/^tp_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'not a template' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = planTplSheet_(false), found = sh && findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    sh.deleteRow(found.idx);   // slots already made from it stay as they are
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Save one week of slots AS the weekly template (replaces the current template items), so it can be applied to other weeks.
// The week's slots are tagged with the new template items, so applying the template to that same week again adds nothing twice.
function saveWeekAsTemplate_(p) {
  const start = cleanDate_(p.weekStart);
  if (!start) return { ok: false, error: 'pick a week' };
  const end = addDaysIso_(start, 6);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = planSlotsSheet_(false);
    const data = ss ? ss.getDataRange().getValues() : [];
    const mine = [];
    for (let r = 1; r < data.length; r++) { const d = fmtDateCell_(data[r][3]); if (data[r][0] && d >= start && d <= end) mine.push({ idx: r + 1, row: data[r].slice(), d }); }
    if (!mine.length) return { ok: false, error: 'that week has no slots to save' };
    mine.sort((a, b) => (a.d + cleanTime_(fmtTimeCell_(a.row[4]))).localeCompare(b.d + cleanTime_(fmtTimeCell_(b.row[4]))));
    const ts = planTplSheet_(true);
    if (ts.getLastRow() > 1) ts.deleteRows(2, ts.getLastRow() - 1);
    const now = nowStamp_(), rows = [];
    mine.forEach(m => {
      let wd = 0; for (let i = 0; i < 7; i++) if (addDaysIso_(start, i) === m.d) wd = i;
      const id = newId_('tp'); m.tpl = id;
      rows.push([id, String(m.row[1]) === 'video' ? 'video' : 'post', cleanChannels_(m.row[2]), String(wd), cleanTime_(fmtTimeCell_(m.row[4])), String(m.row[5] || ''), String(m.row[6] || ''), now]);
    });
    const at = ts.getLastRow() + 1, need = at + rows.length - 1;
    if (need > ts.getMaxRows()) ts.insertRowsAfter(ts.getMaxRows(), need - ts.getMaxRows());
    ts.getRange(at, 1, rows.length, PLAN_TPL_HEADERS.length).setNumberFormat('@').setValues(rows);
    mine.forEach(m => { m.row[8] = m.tpl; planWriteRow_(ss, PLAN_SLOT_HEADERS, m.idx, m.row); });
    return { ok: true, saved: rows.length };
  } finally { lock.releaseLock(); }
}

// Copy the weekly template into one week (weekStart = that week's Sunday). A template item that already has a slot in that week is skipped.
function applyTemplates_(p) {
  const start = cleanDate_(p.weekStart);
  if (!start) return { ok: false, error: 'pick a week' };
  const end = addDaysIso_(start, 6);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ts = planTplSheet_(false);
    const tpls = ts ? ts.getDataRange().getValues().slice(1).filter(r => r[0]).map(tplOut_) : [];
    if (!tpls.length) return { ok: false, error: 'the template is empty: add items first' };
    const sh = planSlotsSheet_(true), data = sh.getDataRange().getValues(), have = {};
    for (let r = 1; r < data.length; r++) { const d = fmtDateCell_(data[r][3]); if (data[r][8] && d >= start && d <= end) have[String(data[r][8])] = true; }
    const rows = []; let skipped = 0; const now = nowStamp_();
    tpls.forEach(t => {
      if (have[t.id]) { skipped++; return; }
      rows.push([newId_('sl'), t.kind, t.channels.join(','), addDaysIso_(start, t.weekday), t.time, t.title, t.note, '', t.id, now]);
    });
    if (rows.length) {
      const at = sh.getLastRow() + 1, need = at + rows.length - 1;
      if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
      sh.getRange(at, 1, rows.length, PLAN_SLOT_HEADERS.length).setNumberFormat('@').setValues(rows);
    }
    return { ok: true, added: rows.length, skipped };
  } finally { lock.releaseLock(); }
}

/* ---------- socials (Facebook): published posts, daily page metrics and the all-time panels ---------- */

// All-time views of one published task (post or video), with the time the number was last updated.
function setPostViews_(p) {
  const id = String(p.id || '').trim();
  const views = Number(p.views);
  if (!id) return { ok: false, error: 'missing id' };
  if (!isFinite(views) || views < 0) return { ok: false, error: 'invalid views' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true);
    const found = findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    const row = found.row.slice();
    const pl = parsePlatforms_(row[6]);
    const key = ['fb', 'ig', 'yt', 'tt'].indexOf(String(p.platform || '')) >= 0 ? String(p.platform) : 'fb';
    const fb = pl[key] || { on: true, date: '', link: '' };
    fb.views = Math.round(views); fb.viewsAt = nowStamp_();
    pl[key] = fb;
    row[6] = JSON.stringify(pl);
    writeCreativeRow_(sh, found.idx, row);
    return { ok: true, views: fb.views, viewsAt: fb.viewsAt };
  } finally { lock.releaseLock(); }
}

const SOCIALS_SHEET = 'Socials';
// Unfollows (E) and Followers (F) are no longer shown in the app but their old values are kept. Profile visits is column H.
const SOCIALS_HEADERS = ['Date', 'Views', 'Engagement', 'Follows', 'Unfollows', 'Followers', 'Reach', 'ProfileVisits'];
const SOCIALS_META = 'SocialsMeta';
const SOCIALS_META_HEADERS = ['Key', 'Value', 'Updated'];
const SOCIALS_IG_SHEET = 'SocialsIG';
const SOCIALS_IG_META = 'SocialsMetaIG';
// which channel a social request is about: Instagram (ig) or Facebook (fb, the default)
function socPlat_(p) { return p && String(p.platform || '') === 'ig' ? 'ig' : 'fb'; }

function socialsSheet_(create, plat) {
  const sh = textSheet_(plat === 'ig' ? SOCIALS_IG_SHEET : SOCIALS_SHEET, SOCIALS_HEADERS, create);
  // older sheets stop at Followers (F): add the Reach column (G) the first time we write
  if (sh && create && sh.getLastColumn() < SOCIALS_HEADERS.length) {
    sh.getRange(1, 1, 1, SOCIALS_HEADERS.length).setValues([SOCIALS_HEADERS]);
    sh.getRange(1, 1, sh.getMaxRows(), SOCIALS_HEADERS.length).setNumberFormat('@');
  }
  return sh;
}
function socialsMetaSheet_(create, plat) { return textSheet_(plat === 'ig' ? SOCIALS_IG_META : SOCIALS_META, SOCIALS_META_HEADERS, create); }
function numOrBlank_(v) { return v === '' || v == null || !isFinite(Number(v)) ? '' : Math.max(0, Math.round(Number(v))); }

function readSocialDaily_(sh) {
  const daily = sh ? sh.getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({
    d: fmtDateCell_(r[0]).slice(0, 10), views: Number(r[1]) || 0, eng: Number(r[2]) || 0, fol: Number(r[3]) || 0, unf: Number(r[4]) || 0,
    tot: r[5] === '' || r[5] == null ? null : Number(r[5]), reach: Number(r[6]) || 0, pv: Number(r[7]) || 0 })) : [];
  daily.sort((a, b) => a.d < b.d ? -1 : 1);
  return daily;
}
function readSocialMeta_(ms) {
  const meta = {};
  if (ms) ms.getDataRange().getValues().slice(1).forEach(r => { if (r[0]) { let v = {}; try { v = JSON.parse(r[1] || '{}'); } catch (err) {} meta[String(r[0])] = { value: v, updated: String(r[2] || '') }; } });
  return meta;
}
// Facebook stays at the top level (older app versions read it there); Instagram comes along under `ig`.
function getSocials_() {
  const props = PropertiesService.getScriptProperties();
  return { ok: true, daily: readSocialDaily_(socialsSheet_(false, 'fb')), meta: readSocialMeta_(socialsMetaSheet_(false, 'fb')),
    ig: { daily: readSocialDaily_(socialsSheet_(false, 'ig')), meta: readSocialMeta_(socialsMetaSheet_(false, 'ig')) },
    configured: !!(props.getProperty('FB_PAGE_ID') && props.getProperty('FB_PAGE_TOKEN')) };
}

// Manual entry / correction of one day.
function saveSocialDay_(p) {
  const d = cleanDate_(p.date);
  if (!d) return { ok: false, error: 'invalid date' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = socialsSheet_(true, socPlat_(p));
    const found = (() => { const data = sh.getDataRange().getValues(); for (let r = 1; r < data.length; r++) if (fmtDateCell_(data[r][0]).slice(0, 10) === d) return { idx: r + 1, row: data[r] }; return null; })();
    const old = found ? found.row : ['', '', '', '', '', '', '', ''];
    const row = [d, 'views' in p ? numOrBlank_(p.views) : old[1], 'eng' in p ? numOrBlank_(p.eng) : old[2], 'fol' in p ? numOrBlank_(p.fol) : old[3],
      'unf' in p ? numOrBlank_(p.unf) : old[4], 'tot' in p ? numOrBlank_(p.tot) : old[5], 'reach' in p ? numOrBlank_(p.reach) : (old[6] == null ? '' : old[6]),
      'pv' in p ? numOrBlank_(p.pv) : (old[7] == null ? '' : old[7])];
    sh.getRange(found ? found.idx : sh.getLastRow() + 1, 1, 1, SOCIALS_HEADERS.length).setNumberFormat('@').setValues([row]);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Bulk import of ONE metric from a Meta Business Suite CSV. The app picks the metric; this only touches that column of the given days.
//   metric  views | reach | eng | fol | pv       data  'yyyy-mm-dd:value,yyyy-mm-dd:value,...' (sent in chunks)
function importSocialMetric_(p) {
  const col = { views: 1, eng: 2, fol: 3, unf: 4, tot: 5, reach: 6, pv: 7 }[String(p.metric || '')];
  if (col == null) return { ok: false, error: 'unknown metric' };
  const items = String(p.data || '').split(',').map(s => s.split(':')).map(a => ({ d: cleanDate_(a[0]), v: numOrBlank_(a[1]) })).filter(x => x.d && x.v !== '');
  if (!items.length) return { ok: false, error: 'no valid rows' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = socialsSheet_(true, socPlat_(p));
    const rows = sh.getDataRange().getValues().slice(1).filter(r => r[0]).map(r => {
      const o = r.slice(0, SOCIALS_HEADERS.length); while (o.length < SOCIALS_HEADERS.length) o.push('');
      o[0] = fmtDateCell_(o[0]).slice(0, 10); return o;
    });
    const at = {}; rows.forEach((r, i) => { at[r[0]] = i; });
    let added = 0, updated = 0;
    items.forEach(x => {
      if (x.d in at) { rows[at[x.d]][col] = x.v; updated++; }
      else { const r = ['', '', '', '', '', '', '', '']; r[0] = x.d; r[col] = x.v; at[x.d] = rows.length; rows.push(r); added++; }
    });
    sh.getRange(2, 1, rows.length, SOCIALS_HEADERS.length).setNumberFormat('@').setValues(rows);
    return { ok: true, added, updated };
  } finally { lock.releaseLock(); }
}

// The all-time panels and the Total followers scorecard. key: audience ({followers, nonFollowers}) | traffic ({items:[{label, value}]}) | followers ({total}).
function saveSocialPanel_(p) {
  const key = String(p.key || '');
  if (['audience', 'traffic', 'followers'].indexOf(key) < 0) return { ok: false, error: 'unknown panel' };
  let v = {};
  try { v = JSON.parse(p.json || '{}') || {}; } catch (err) { return { ok: false, error: 'invalid data' }; }
  if (key === 'audience') v = { followers: Math.max(0, Number(v.followers) || 0), nonFollowers: Math.max(0, Number(v.nonFollowers) || 0) };
  else if (key === 'followers') v = { total: Math.max(0, Math.round(Number(v.total) || 0)) };   // the Total followers scorecard: one number + the time it was saved
  else v = { items: (Array.isArray(v.items) ? v.items : []).slice(0, 20).map(i => ({ label: String(i.label || '').trim().slice(0, 40), value: Math.max(0, Number(i.value) || 0) })).filter(i => i.label) };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = socialsMetaSheet_(true, socPlat_(p)), found = findRow_(sh, key), now = nowStamp_();
    sh.getRange(found ? found.idx : sh.getLastRow() + 1, 1, 1, 3).setNumberFormat('@').setValues([[key, JSON.stringify(v), now]]);
    return { ok: true, updated: now };
  } finally { lock.releaseLock(); }
}

// Pull daily Page metrics from Facebook (Graph API) into the Socials tab.
//   days    how many days to fetch (1-90, default 30)     offset   end the window this many days ago (to backfill older history in 90-day steps)
// Metric names are the current ones (page_media_view replaced page_impressions in Nov 2025). Each metric is asked for on its own, so one that
// Meta no longer serves does not stop the others.
function syncSocials_(p) {
  const props = PropertiesService.getScriptProperties();
  const pageId = props.getProperty('FB_PAGE_ID'), token = props.getProperty('FB_PAGE_TOKEN');
  if (!pageId || !token) return { ok: false, error: 'Facebook is not connected. Add FB_PAGE_ID and FB_PAGE_TOKEN in Apps Script > Project Settings > Script properties.' };
  const days = Math.min(90, Math.max(1, Number(p.days) || 30)), offset = Math.max(0, Number(p.offset) || 0);
  const until = Math.floor(Date.now() / 1000) - offset * 86400, since = until - days * 86400;
  const METRICS = { views: 'page_media_view', eng: 'page_post_engagements', fol: 'page_daily_follows_unique', pv: 'page_views_total' };   // profile visits; if Meta does not serve it the others still sync
  const byDay = {}, problems = [];
  Object.keys(METRICS).forEach(k => {
    try {
      const url = 'https://graph.facebook.com/v25.0/' + encodeURIComponent(pageId) + '/insights?metric=' + METRICS[k] + '&period=day&since=' + since + '&until=' + until + '&access_token=' + encodeURIComponent(token);
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      const js = JSON.parse(res.getContentText());
      if (js.error) { problems.push(METRICS[k] + ': ' + (js.error.message || 'error')); return; }
      ((js.data && js.data[0] && js.data[0].values) || []).forEach(v => {
        // Meta stamps a day at its end (08:00 UTC next day for Pacific time), so the date is the day before the end time
        const dt = new Date(v.end_time); dt.setDate(dt.getDate() - 1);
        const d = Utilities.formatDate(dt, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        (byDay[d] = byDay[d] || {})[k] = Number(v.value) || 0;
      });
    } catch (err) { problems.push(METRICS[k] + ': ' + err); }
  });
  const dates = Object.keys(byDay);
  if (!dates.length) return { ok: false, error: problems.length ? problems.join(' | ').slice(0, 400) : 'Facebook returned no data for that period.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = socialsSheet_(true);
    const data = sh.getDataRange().getValues(), at = {};
    for (let r = 1; r < data.length; r++) at[fmtDateCell_(data[r][0]).slice(0, 10)] = r + 1;
    let added = 0, updated = 0;
    dates.sort().forEach(d => {
      const v = byDay[d], i = at[d], old = i ? data[i - 1] : ['', '', '', '', '', '', '', ''];
      const row = [d, 'views' in v ? v.views : old[1], 'eng' in v ? v.eng : old[2], 'fol' in v ? v.fol : old[3], old[4] == null ? '' : old[4], old[5] == null ? '' : old[5], old[6] == null ? '' : old[6], 'pv' in v ? v.pv : (old[7] == null ? '' : old[7])];
      sh.getRange(i || sh.getLastRow() + 1, 1, 1, SOCIALS_HEADERS.length).setNumberFormat('@').setValues([row]);
      if (i) updated++; else { added++; at[d] = sh.getLastRow(); }
    });
    const ms = socialsMetaSheet_(true), found = findRow_(ms, 'sync'), now = nowStamp_();
    ms.getRange(found ? found.idx : ms.getLastRow() + 1, 1, 1, 3).setNumberFormat('@').setValues([['sync', JSON.stringify({ ok: true, problems: problems.slice(0, 5) }), now]]);
    return { ok: true, added, updated, problems, updatedAt: now };
  } finally { lock.releaseLock(); }
}

// Link + all-time views for each channel a task was posted on, in one save.
//   json  {fb:{link,views}, ig:{...}, yt:{...}, tt:{...}}   A channel that is sent with no link and no views is switched off.
function setPostChannels_(p) {
  const id = String(p.id || '').trim();
  if (!id) return { ok: false, error: 'missing id' };
  let inp = {};
  try { inp = JSON.parse(p.json || '{}') || {}; } catch (err) { return { ok: false, error: 'invalid data' }; }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = creativesSheet_(true);
    const found = findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    const row = found.row.slice(), pl = parsePlatforms_(row[6]), now = nowStamp_();
    ['fb', 'ig', 'yt', 'tt'].forEach(k => {
      const q = inp[k]; if (!q) return;
      const c = pl[k] || { on: false, date: '', link: '' };
      if ('link' in q) { const l = String(q.link || '').trim().slice(0, 500), nl = /^https?:\/\//i.test(l) ? l : ''; if (nl !== c.link) delete c.thumb; c.link = nl; }
      if ('thumb' in q) { const th = String(q.thumb || '').trim().slice(0, 500); if (/^https:\/\//i.test(th) && c.link) c.thumb = th; else delete c.thumb; }
      if ('views' in q) {
        if (q.views === '' || q.views == null) { delete c.views; delete c.viewsAt; }
        else { const v = Number(q.views); if (isFinite(v) && v >= 0) { const nv = Math.round(v); if (c.views !== nv) c.viewsAt = now; c.views = nv; } }
      }
      c.on = !!(c.link || c.views !== undefined);
      if (c.on && !c.date) c.date = todayStr_();
      if (c.on) pl[k] = c; else delete pl[k];
    });
    row[6] = cleanPlatforms_(JSON.stringify(pl));
    writeCreativeRow_(sh, found.idx, row);
    return { ok: true, platforms: parsePlatforms_(row[6]) };
  } finally { lock.releaseLock(); }
}

/* ---------- Skits: video ideas (with or without a link), moved to Creatives > Video when it is time to edit ---------- */
const SKITS_SHEET = 'Skits';
const SKIT_HEADERS = ['ID', 'Title', 'Link', 'Platform', 'Thumb', 'Notes', 'Status', 'VideoID', 'Created', 'Done', 'Updated', 'EmbedId', 'By'];
const SKIT_PLAT_NAME = { yt: 'YouTube', ig: 'Instagram', fb: 'Facebook', tt: 'TikTok' };

function skitsSheet_(create) { return textSheet_(SKITS_SHEET, SKIT_HEADERS, create); }
function writeSkitRow_(sh, idx, row) {
  while (row.length < SKIT_HEADERS.length) row.push('');
  if (row.length > SKIT_HEADERS.length) row = row.slice(0, SKIT_HEADERS.length);
  const at = idx || (sh.getLastRow() + 1);
  if (at > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), at - sh.getMaxRows());
  sh.getRange(at, 1, 1, SKIT_HEADERS.length).setNumberFormat('@').setValues([row]);
}
// Which channel a pasted link belongs to ('' = not a supported video site). Only these hosts are ever fetched.
function skitPlatform_(url) {
  const m = String(url || '').trim().match(/^https?:\/\/([^\/?#:]+)/i);
  if (!m) return '';
  const h = m[1].toLowerCase().replace(/^(www|m|mobile|web|vm|vt)\./, '');
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(h)) return 'yt';
  if (/(^|\.)instagram\.com$|^instagr\.am$/.test(h)) return 'ig';
  if (/(^|\.)facebook\.com$|^fb\.watch$|^fb\.com$|^fb\.me$/.test(h)) return 'fb';
  if (/(^|\.)tiktok\.com$/.test(h)) return 'tt';
  return '';
}
// Creatives video tasks by id, so a skit can follow its video (posted = the skit is done)
function videoMap_() {
  const map = {}, cs = creativesSheet_(false);
  if (cs) cs.getDataRange().getValues().slice(1).forEach(r => { if (r[0] && String(r[1]) === 'video') map[String(r[0])] = { status: String(r[5] || 'todo'), doneDate: fmtDateCell_(r[12]) }; });
  return map;
}
function skitOut_(r, vmap) {
  let status = String(r[6] || 'todo'); if (['todo', 'edit', 'done'].indexOf(status) < 0) status = 'todo';
  const vid = String(r[7] || ''); let doneAt = String(r[9] || ''), videoStatus = '';
  if (status === 'edit') {
    const v = vmap[vid];
    if (!v) status = 'todo';                                  // the video task was deleted: back to the to-do list
    else { videoStatus = v.status; if (v.status === 'posted') { status = 'done'; doneAt = doneAt || v.doneDate; } }
  }
  return { id: String(r[0]), title: String(r[1] || ''), link: String(r[2] || ''), platform: String(r[3] || ''), thumb: toDisplayUrl_(r[4], 640),
    notes: String(r[5] || ''), status, videoId: status === 'todo' ? '' : vid, videoStatus, createdAt: String(r[8] || ''), doneAt, updatedAt: String(r[10] || ''), embedId: String(r[11] || ''), by: String(r[12] || '') };
}
function getSkits_() {
  const sh = skitsSheet_(false);
  if (!sh) return { ok: true, skits: [] };
  const vmap = videoMap_();
  return { ok: true, skits: sh.getDataRange().getValues().slice(1).filter(r => r[0]).map(r => skitOut_(r, vmap)).reverse() };   // newest first
}

// Upsert. Only the fields that are sent change. status: todo | done (moving to video edit is skitToVideo).
function saveSkit_(p) {
  const id = String(p.id || '').trim();
  if (id && !/^sk_[0-9a-f]{4,16}$/.test(id)) return { ok: false, error: 'invalid id' };
  const link = 'link' in p ? String(p.link || '').trim().slice(0, 500) : null;
  if (link && !skitPlatform_(link)) return { ok: false, error: 'Paste a YouTube, Instagram, Facebook or TikTok link.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = skitsSheet_(true), found = id ? findRow_(sh, id) : null;
    if (id && !found) return { ok: false, error: 'not found' };
    if (!String(sh.getRange(1, SKIT_HEADERS.length).getValue() || '').trim()) sh.getRange(1, SKIT_HEADERS.length).setValue('By');   // sheets made before the By column existed
    const row = found ? found.row.slice() : [newId_('sk'), '', '', '', '', '', 'todo', '', nowStamp_(), '', '', '', knownUser_(p.by)];   // By is set once, when the skit is added
    while (row.length < SKIT_HEADERS.length) row.push('');
    if ('title' in p) row[1] = String(p.title || '').trim().slice(0, 120);
    if (link !== null) {
      if (link !== String(row[2] || '')) { row[4] = ''; row[11] = ''; }   // a different link: the old preview no longer applies
      row[2] = link; row[3] = skitPlatform_(link);
    }
    if ('thumb' in p) { const t = String(p.thumb || '').trim().slice(0, 600); row[4] = /^https?:\/\//i.test(t) ? t : ''; }
    if ('embedId' in p) row[11] = String(p.embedId || '').replace(/[^\w-]/g, '').slice(0, 40);
    if ('notes' in p) row[5] = String(p.notes || '').trim().slice(0, 1000);
    if ('status' in p) {
      if (p.status === 'done') { row[6] = 'done'; row[9] = row[9] || todayStr_(); }
      else { row[6] = 'todo'; row[7] = ''; row[9] = ''; }
    }
    if (!row[1] && !row[2]) return { ok: false, error: 'Add a title or paste a link.' };
    if (!row[1]) row[1] = (SKIT_PLAT_NAME[row[3]] || 'Video') + ' skit';
    row[10] = nowStamp_();
    writeSkitRow_(sh, found ? found.idx : 0, row);
    return { ok: true, id: String(row[0]) };
  } finally { lock.releaseLock(); }
}

// "We will do this skit now": it becomes a to-do video task in Creatives and the skit follows that task.
function skitToVideo_(p) {
  const id = String(p.id || '').trim();
  const sh0 = skitsSheet_(false), f0 = sh0 && findRow_(sh0, id);
  if (!f0) return { ok: false, error: 'not found' };
  const cur = skitOut_(f0.row, videoMap_());
  if (cur.status === 'edit' && cur.videoId) return { ok: true, videoId: cur.videoId, already: true };
  if (cur.status === 'done') return { ok: false, error: 'This skit is already done.' };
  const notes = [f0.row[2], f0.row[5]].filter(Boolean).join('\n\n');
  const r = saveCreative_({ title: ('Skit: ' + (f0.row[1] || 'Untitled')).slice(0, 200), notes, date: cleanDate_(p.date) || todayStr_() });   // takes its own lock
  if (!r.ok) return r;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = skitsSheet_(true), f = findRow_(sh, id);
    if (!f) return { ok: false, error: 'not found' };
    const row = f.row.slice(); while (row.length < SKIT_HEADERS.length) row.push('');
    row[6] = 'edit'; row[7] = r.id; row[9] = ''; row[10] = nowStamp_();
    writeSkitRow_(sh, f.idx, row);
    return { ok: true, videoId: r.id };
  } finally { lock.releaseLock(); }
}

// Deleting a skit never deletes the video task it was moved to.
function deleteSkit_(id) {
  id = String(id || '').trim();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = skitsSheet_(false), found = sh && findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    sh.deleteRow(found.idx);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Title / author / thumbnail for a pasted video link.
//   YouTube and TikTok: their public oEmbed. Instagram and Facebook: the preview image they give link crawlers (public posts only).
// Anything that is not a plain YouTube thumbnail is copied to Drive, because TikTok / Instagram / Facebook image links expire.
function linkPreview_(p) {
  const url = String(p.url || '').trim().slice(0, 500), plat = skitPlatform_(url);
  if (!plat) return { ok: false, error: 'Paste a YouTube, Instagram, Facebook or TikTok link.' };
  const out = { ok: true, platform: plat, title: '', author: '', thumb: '', embedId: '' };
  const getJson = u => { try { const r = UrlFetchApp.fetch(u, { muteHttpExceptions: true, followRedirects: true }); return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null; } catch (err) { return null; } };
  try {
    if (plat === 'yt') {
      const j = getJson('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url));
      if (j) { out.title = String(j.title || ''); out.author = String(j.author_name || ''); out.thumb = String(j.thumbnail_url || ''); }
    } else if (plat === 'tt') {
      const j = getJson('https://www.tiktok.com/oembed?url=' + encodeURIComponent(url));
      if (j) {
        out.title = String(j.title || ''); out.author = String(j.author_name || '');
        const m = String(j.html || '').match(/data-video-id="(\d+)"/); if (m) out.embedId = m[1];
        out.thumb = cacheSkitThumb_(String(j.thumbnail_url || '')) || '';
      }
      if (!out.embedId) { const m2 = url.match(/\/video\/(\d+)/); if (m2) out.embedId = m2[1]; }
    } else {
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'Accept-Language': 'en' } });
      if (res.getResponseCode() === 200) {
        const html = res.getContentText().slice(0, 400000);
        out.title = ogTag_(html, 'og:title').slice(0, 120);
        out.thumb = cacheSkitThumb_(ogTag_(html, 'og:image')) || '';
      }
    }
  } catch (err) {}
  return out;
}
function decodeHtml_(s) { return String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); }
function ogTag_(html, prop) {
  const a = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  const b = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + prop + '["\']', 'i');
  const m = html.match(a) || html.match(b);
  return m ? decodeHtml_(m[1]) : '';
}
// A YouTube thumbnail link never expires, so it is used as is; anything else is saved to a Drive folder (made on first use).
function cacheSkitThumb_(url) {
  try {
    if (!/^https:\/\//i.test(url || '')) return '';
    if (/^https:\/\/i\.ytimg\.com\//i.test(url)) return url;
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (res.getResponseCode() !== 200) return '';
    const blob = res.getBlob();
    if (!/^image\//i.test(String(blob.getContentType() || '')) || blob.getBytes().length > 4000000) return '';
    const it = DriveApp.getFoldersByName('trackello skit thumbs');
    const folder = it.hasNext() ? it.next() : DriveApp.createFolder('trackello skit thumbs');
    blob.setName(newId_('skit') + '.jpg');
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return file.getUrl();
  } catch (err) { return ''; }
}

/* ---------- entities: sellers, buyers and trade partners ---------- */

// One saved entity per real person/shop. Every receipt resolves the typed name through this list, so "Kuya Rick" and
// "KUYA RICK" (or any spelling saved as an alias) end up as the same entity and the same text in every sheet.
// Matching ignores capitals and extra spaces. Renaming or merging rewrites the old spellings everywhere they were stored.
const ENTITIES_SHEET = 'Entities';
const PARTY_TEXT = /^(Purchase from |Sale to |Trade with |Packaging: sale to |Shipping paid by buyer: sale to |Shipping: purchase from )(.+?)( \u2014 .*)?$/;

function entitiesSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(ENTITIES_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(ENTITIES_SHEET);
    sh.getRange(1, 1, 1, 11).setValues([ENTITY_HEADERS]);
    sh.getRange('A:K').setNumberFormat('@');   // text, so a contact number keeps its leading 0
    ENT_COLS_OK_ = true;
  }
  if (sh && !ENT_COLS_OK_) ensureEntityColumns_(sh);
  return sh;
}
const ENTITY_HEADERS = ['ID', 'Name', 'Contact', 'Aliases', 'Created', 'Address', 'Email', 'Facebook', 'Payment', 'Notes', 'Profile'];
let ENT_COLS_OK_ = false;
// Older Entities tabs stop at column E (or J). Add Address..Notes (F-J) and Profile (K) on first use.
function ensureEntityColumns_(sh) {
  ENT_COLS_OK_ = true;
  if (sh.getMaxColumns() < 11) sh.insertColumnsAfter(sh.getMaxColumns(), 11 - sh.getMaxColumns());
  if (!sh.getRange(1, 6).getValue()) {
    sh.getRange(1, 6, 1, 5).setValues([ENTITY_HEADERS.slice(5)]);
    sh.getRange('F:J').setNumberFormat('@');
  }
  if (!sh.getRange(1, 11).getValue()) {
    sh.getRange(1, 11).setValue('Profile');
    sh.getRange('K:K').setNumberFormat('@');
  }
}

function cleanParty_(s) { return String(s == null ? '' : s).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120); }
function partyKey_(s) { return cleanParty_(s).toLowerCase(); }

function readEntities_(sh) {
  const rows = sh.getDataRange().getValues(), out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row[0] || !row[1]) continue;
    out.push({ idx: r + 1, id: String(row[0]), name: String(row[1]), contact: String(row[2] || ''),
      aliases: String(row[3] || '').split('|').map(a => a.trim()).filter(Boolean),
      address: String(row[5] || ''), email: String(row[6] || ''), facebook: String(row[7] || ''),
      payment: String(row[8] || '').split('|').map(a => a.trim()).filter(Boolean), notes: String(row[9] || ''),
      profile: parseProfile_(row[10]) });
  }
  return out;
}
function entityKeys_(e) { return [e.name].concat(e.aliases).map(partyKey_).filter(Boolean); }
// normalized name or alias -> entity (names win over aliases)
function entityMap_(list) {
  const map = {};
  list.forEach(e => { const k = partyKey_(e.name); if (k && !map[k]) map[k] = e; });
  list.forEach(e => e.aliases.forEach(a => { const k = partyKey_(a); if (k && !map[k]) map[k] = e; }));
  return map;
}

// Used by the receipt handlers: the canonical name for what was typed (the entity is created on first use).
// A contact number, when given, is remembered on the entity. Never lets an entity problem block a receipt.
function resolveParty_(raw, contact, address) {
  const name = cleanParty_(raw);
  if (!name || name === '\u2014') return String(raw || '').trim();
  try {
    const sh = entitiesSheet_(true), e = entityMap_(readEntities_(sh))[partyKey_(name)];
    const c = String(contact || '').trim().slice(0, 60), a = String(address || '').trim().slice(0, 300);
    if (e) {
      if (c && c !== e.contact) sh.getRange(e.idx, 3, 1, 1).setValue(c);
      if (a && !e.address) sh.getRange(e.idx, 6, 1, 1).setValue(a);   // only fills a blank: a hand-typed address is never overwritten
      return e.name;
    }
    appendRows_(sh, [[newId_('en'), name, c, '', todayStr_(), a, '', '', '', '']]);
    return name;
  } catch (err) { return name; }
}

/* ---------- entity profiles: gender, nickname, flags, blacklist, photo (column K, JSON) ---------- */
function parseProfile_(raw) {
  try { return cleanProfile_(JSON.parse(String(raw || '{}'))); } catch (err) { return {}; }
}
// Whitelist + trim. Returns only the fields that are set, so an empty profile is {}.
function cleanProfile_(o) {
  o = o && typeof o === 'object' ? o : {};
  const word = (v, max) => String(v == null ? '' : v).replace(/[^\w-]/g, '').slice(0, max);
  const out = {};
  const g = String(o.g || ''); if (g === 'm' || g === 'f') out.g = g;
  const n = String(o.n || '').replace(/\s+/g, ' ').trim().slice(0, 40); if (n) out.n = n;
  const fc = word(o.fc, 20); if (fc) out.fc = fc;
  const fs = word(o.fs, 20); if (fs) out.fs = fs;
  if (o.bl === true || o.bl === 'true' || o.bl === 1) { out.bl = true; const r = String(o.blr || '').trim().slice(0, 120); if (r) out.blr = r; }
  const pic = String(o.pic || '').trim(); if (/^https?:\/\//i.test(pic) && pic.length <= 600) out.pic = pic;
  return out;
}
function profileJson_(o) { const c = cleanProfile_(o); return Object.keys(c).length ? JSON.stringify(c) : ''; }
// what the app receives: the photo as a link an <img> can show
function profileOut_(o) {
  const c = cleanProfile_(o);
  if (c.pic) c.pic = toDisplayUrl_(c.pic, 256);
  return c;
}
// Saves a cropped profile photo (data URL, sent by POST because it is too big for a GET) to the Drive folder
function handleEntityPhoto_(body) {
  const id = String(body.entityId || '');
  if (!id) return { ok: false, error: 'missing entityId' };
  if (!body.photo || !String(body.photo).startsWith('data:')) return { ok: false, error: 'missing photo' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = entitiesSheet_(true), e = readEntities_(sh).filter(x => x.id === id)[0];
    if (!e) return { ok: false, error: 'not found' };
    const url = saveImage_(body.photo, 'profile-' + e.name + '-' + newId_('p'), PROFILE_FOLDER_ID);
    if (!url) return { ok: false, error: 'could not save the photo' };
    const prof = Object.assign({}, e.profile, { pic: url });
    sh.getRange(e.idx, 11).setValue(profileJson_(prof));
    return { ok: true, pic: toDisplayUrl_(url, 256) };
  } finally { lock.releaseLock(); }
}

function getEntityNames_() {
  const sh = entitiesSheet_(false);
  const list = sh ? readEntities_(sh) : [];
  return { ok: true, entities: list.map(e => ({ name: e.name, contact: e.contact, aliases: e.aliases })).sort((a, b) => a.name.localeCompare(b.name)) };
}

// Every party name found in the sheets, by normalized key -> { spelling: count }.
function scanParties_() {
  const found = {};
  const add = raw => {
    const n = cleanParty_(raw);
    if (!n || n === '\u2014') return;
    const k = n.toLowerCase(), c = found[k] || (found[k] = {});
    c[n] = (c[n] || 0) + 1;
  };
  const cRows = cardsSheet_().getDataRange().getValues(); cRows.shift();
  cRows.forEach(r => { if (r[0]) { add(r[2]); add(r[11]); } });
  const rs = receiptsSheet_();
  if (rs) { const rr = rs.getDataRange().getValues(); rr.shift(); rr.forEach(r => { const m = String(r[4] || '').match(PARTY_TEXT); if (m) add(m[2]); }); }
  return found;
}

function mapPartyText_(text, canon) {
  const m = String(text || '').match(PARTY_TEXT);
  if (!m) return null;
  const c = canon(m[2]);
  return c ? m[1] + c + (m[3] || '') : null;
}

// Rewrite one column (from row 2 down) through fn(value) -> new value, or null to leave it. One write per column.
function rewriteColumn_(sheet, col, fn) {
  const n = sheet.getLastRow() - 1;
  if (n < 1) return 0;
  const rng = sheet.getRange(2, col, n, 1), vals = rng.getValues();
  let changed = 0;
  vals.forEach(v => { const nv = fn(v[0]); if (nv != null && nv !== v[0]) { v[0] = nv; changed++; } });
  if (changed) rng.setValues(vals);
  return changed;
}

// canon(raw) -> the name it should have, or null when it is already right. Applied to Cards (Seller, SoldTo),
// Receipts descriptions and Finance descriptions. Finance is skipped when nothing else changed (unless forced).
function rewriteParties_(canon, forceFinance) {
  let changed = 0;
  const cards = cardsSheet_();
  changed += rewriteColumn_(cards, 3, canon);    // Seller
  changed += rewriteColumn_(cards, 12, canon);   // SoldTo
  const text = t => mapPartyText_(t, canon);
  const rs = receiptsSheet_();
  if (rs) changed += rewriteColumn_(rs, 5, text);
  if (forceFinance || changed) changed += rewriteColumn_(financeSheet_(), 5, text);
  return changed;
}

// Make sure every name already in the sheets is a saved entity, and that spelling variants (capitals / spaces / aliases)
// are written the same way everywhere. Safe to run repeatedly: when everything is in order it changes nothing.
function syncEntities_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = entitiesSheet_(true), ents = readEntities_(sh), map = entityMap_(ents), found = scanParties_(), fresh = [];
    Object.keys(found).forEach(k => {
      if (map[k]) return;
      const sp = found[k], best = Object.keys(sp).sort((a, b) => sp[b] - sp[a])[0];   // most used spelling wins
      fresh.push([newId_('en'), best, '', '', todayStr_()]);
    });
    if (fresh.length) {
      appendRows_(sh, fresh);
      fresh.forEach(row => ents.push({ idx: 0, id: row[0], name: row[1], contact: '', aliases: [] }));
    }
    const map2 = entityMap_(ents);
    rewriteParties_(raw => {
      const n = cleanParty_(raw);
      if (!n) return null;
      const e = map2[n.toLowerCase()];
      return e && e.name !== raw ? e.name : null;
    }, false);
    return fresh.length;
  } finally { lock.releaseLock(); }
}

// Entities + one slim line per card movement: [entityName, kind, date, value]
//   buy   = a card we bought (value = what we paid)       sell  = a card we sold (value = sold price)
//   trade = a card traded in or out (value = its stated value). Trade-in cards are the ones saved with no pay method.
//   A 5th item marks trades: 'in' = card we received, 'out' = card we gave.
function getEntities_() {
  syncEntities_();
  const ents = readEntities_(entitiesSheet_(true)), map = entityMap_(ents);
  const nameOf = raw => { const e = map[partyKey_(raw)]; return e ? e.name : ''; };
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  const tx = [];
  rows.forEach(r => {
    if (!r[0] || !r[4]) return;
    const status = String(r[9] || 'onhand');
    const from = nameOf(r[2]);
    if (from) tx.push([from, (r[6] === '' || r[6] == null) ? 'trade' : 'buy', fmtDateCell_(r[1]), Number(r[5]) || 0, (r[6] === '' || r[6] == null) ? 'in' : '']);
    const to = nameOf(r[11]);
    if (to && (status === 'shipping' || status === 'shipped' || status === 'safekeep') && !pendingSale_(r)) tx.push([to, 'sell', fmtDateCell_(r[10]), Number(r[12]) || 0]);
    else if (to && status === 'traded') tx.push([to, 'trade', fmtDateCell_(r[10]), Number(r[12]) || 0, 'out']);
  });
  return { ok: true, entities: ents.map(e => ({ id: e.id, name: e.name, contact: e.contact, aliases: e.aliases, address: e.address, email: e.email, facebook: e.facebook, payment: e.payment, notes: e.notes, profile: profileOut_(e.profile) })), tx };
}

// Every card behind one entity, same rules as the ranking above: kind buy | sell | trade.
function getEntityCards_(entityId) {
  const e = readEntities_(entitiesSheet_(true)).filter(x => x.id === String(entityId))[0];
  if (!e) return { ok: false, error: 'not found' };
  const keys = {}; entityKeys_(e).forEach(k => keys[k] = true);
  const rows = cardsSheet_().getDataRange().getValues(); rows.shift();
  const cards = [];
  rows.forEach(r => {
    if (!r[0] || !r[4]) return;
    const status = String(r[9] || 'onhand'), photo = toDisplayUrl_(r[7], 200);
    if (keys[partyKey_(r[2])]) cards.push({ id: String(r[0]), name: String(r[4]), kind: (r[6] === '' || r[6] == null) ? 'trade' : 'buy', date: fmtDateCell_(r[1]), value: Number(r[5]) || 0, photo, status, dir: (r[6] === '' || r[6] == null) ? 'in' : '' });
    if (keys[partyKey_(r[11])] && (status === 'shipping' || status === 'shipped' || status === 'safekeep' || status === 'traded') && !pendingSale_(r))
      cards.push({ id: String(r[0]), name: String(r[4]), kind: status === 'traded' ? 'trade' : 'sell', date: fmtDateCell_(r[10]), value: Number(r[12]) || 0, photo, status, dir: status === 'traded' ? 'out' : '' });
  });
  return { ok: true, cards };
}

// Create (no entityId) or edit (entityId): rename and/or contact. A rename keeps the old spelling as an alias and
// rewrites it everywhere. A name another entity already uses is refused: that is what Merge is for.
// The detail fields in column order F-J. A field the caller did not send keeps its current value.
function entityExtras_(p, self) {
  const txt = (k, max, cur) => p[k] === undefined ? (cur || '') : String(p[k] || '').trim().slice(0, max);
  const pay = p.payment === undefined ? (self ? self.payment : []) : String(p.payment || '').split('|').map(x => x.replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean).slice(0, 12);
  return [txt('address', 300, self && self.address), txt('email', 120, self && self.email), txt('facebook', 300, self && self.facebook), pay.join('|'), txt('notes', 1000, self && self.notes)];
}

function saveEntity_(p) {
  const name = cleanParty_(p.name);
  if (!name) return { ok: false, error: 'name cannot be empty' };
  const contact = String(p.contact || '').trim().slice(0, 60);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = entitiesSheet_(true), ents = readEntities_(sh), key = name.toLowerCase();
    const self = p.entityId ? ents.filter(e => e.id === String(p.entityId))[0] : null;
    if (p.entityId && !self) return { ok: false, error: 'not found' };
    const clash = ents.filter(e => (!self || e.id !== self.id) && entityKeys_(e).indexOf(key) >= 0)[0];
    if (clash) return { ok: false, error: '"' + clash.name + '" already uses that name. Use Merge instead.' };
    const extras = entityExtras_(p, self);
    // the profile (JSON) is replaced only when the caller sends one; a notes-only save keeps it
    const profTxt = p.profile === undefined ? null : profileJson_(parseProfile_(p.profile));
    if (!self) { appendRows_(sh, [[newId_('en'), name, contact, '', todayStr_()].concat(extras, [profTxt || ''])]); return { ok: true }; }
    sh.getRange(self.idx, 6, 1, 5).setValues([extras]);
    if (profTxt !== null) sh.getRange(self.idx, 11).setValue(profTxt);
    if (name === self.name) { sh.getRange(self.idx, 3, 1, 1).setValue(contact); return { ok: true }; }
    const oldKey = partyKey_(self.name), keys = {};
    entityKeys_(self).forEach(k => keys[k] = true);
    let aliases = self.aliases.filter(a => partyKey_(a) !== key);
    if (oldKey !== key && !aliases.some(a => partyKey_(a) === oldKey)) aliases.push(self.name);
    sh.getRange(self.idx, 2, 1, 3).setValues([[name, contact, aliases.join('|')]]);
    rewriteParties_(raw => { const n = cleanParty_(raw); return n && keys[n.toLowerCase()] && raw !== name ? name : null; }, true);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

// Fold one or more entities (fromIds, comma-separated) into another (intoId). Their names become aliases of the target,
// every record is rewritten to the target's name, and the folded entities are removed.
function mergeEntities_(p) {
  const into = String(p.intoId || ''), ids = splitIds_(p.fromIds).filter(i => i !== into);
  if (!into || !ids.length) return { ok: false, error: 'pick what to merge and where' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = entitiesSheet_(true), ents = readEntities_(sh);
    const target = ents.filter(e => e.id === into)[0], from = ents.filter(e => ids.indexOf(e.id) >= 0);
    if (!target || from.length !== ids.length) return { ok: false, error: 'not found' };
    const keys = {}, have = {};
    let aliases = target.aliases.slice(), contact = target.contact;
    let address = target.address, email = target.email, facebook = target.facebook, notes = target.notes;
    const profile = Object.assign({}, target.profile);   // the kept profile inherits photo / gender / nickname / blacklist it lacks
    const pay = target.payment.slice();
    entityKeys_(target).forEach(k => { keys[k] = true; have[k] = true; });
    from.forEach(e => {
      entityKeys_(e).forEach(k => keys[k] = true);
      [e.name].concat(e.aliases).forEach(a => { const k = partyKey_(a); if (k && !have[k]) { have[k] = true; aliases.push(a); } });
      if (!contact && e.contact) contact = e.contact;
      if (!address && e.address) address = e.address;
      if (!email && e.email) email = e.email;
      if (!facebook && e.facebook) facebook = e.facebook;
      ['g', 'pic', 'n', 'fc', 'fs'].forEach(k => { if (!profile[k] && e.profile[k]) profile[k] = e.profile[k]; });
      if (!profile.bl && e.profile.bl) { profile.bl = true; if (e.profile.blr) profile.blr = e.profile.blr; }
      e.payment.forEach(x => { if (pay.indexOf(x) < 0) pay.push(x); });
      if (e.notes && notes.indexOf(e.notes) < 0) notes = notes ? notes + '\n' + e.notes : e.notes;
    });
    sh.getRange(target.idx, 6, 1, 5).setValues([[address, email, facebook, pay.join('|'), notes.slice(0, 1000)]]);
    sh.getRange(target.idx, 11).setValue(profileJson_(profile));
    sh.getRange(target.idx, 3, 1, 2).setValues([[contact, aliases.join('|')]]);
    deleteRowsBatch_(sh, from.map(e => e.idx));
    rewriteParties_(raw => { const n = cleanParty_(raw); return n && keys[n.toLowerCase()] && raw !== target.name ? target.name : null; }, true);
    return { ok: true, merged: from.length };
  } finally { lock.releaseLock(); }
}

// Only an entity with no history can be deleted (otherwise the next sync would recreate it): merge it instead.
function deleteEntity_(entityId) {
  if (!entityId) return { ok: false, error: 'missing entityId' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = entitiesSheet_(true), e = readEntities_(sh).filter(x => x.id === String(entityId))[0];
    if (!e) return { ok: false, error: 'not found' };
    const found = scanParties_();
    if (entityKeys_(e).some(k => found[k])) return { ok: false, error: 'it has receipts or cards on record. Merge it into another entity instead.' };
    sh.deleteRow(e.idx);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/* ---------- organization: team chart, goals, FAQ ---------- */

const ORG_SHEET = 'Organization';
const ORG_HEADERS = ['ID', 'Kind', 'Title', 'Role', 'ParentID', 'Apps', 'Body', 'Created', 'Notifs', 'Metric', 'Target', 'Start', 'Deadline', 'Archived', 'Channel'];
function orgSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(ORG_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(ORG_SHEET);
    sh.getRange(1, 1, 1, ORG_HEADERS.length).setValues([ORG_HEADERS]);
    sh.getRange('A:O').setNumberFormat('@');
  }
  // goals (kind 'goal') use columns J-M: Metric (cards|profit|value), Target, Start and Deadline (yyyy-MM-dd)
  if (sh && sh.getMaxColumns() < 13) sh.insertColumnsAfter(sh.getMaxColumns(), 13 - sh.getMaxColumns());
  if (sh && !sh.getRange(1, 10).getValue()) { sh.getRange(1, 10, 1, 4).setValues([['Metric', 'Target', 'Start', 'Deadline']]); sh.getRange('J:M').setNumberFormat('@'); }
  // Archived (col N): '1' = an archived goal. Channel (col O): fb | ig | all, for the followers / views goals
  if (sh && sh.getMaxColumns() < 15) sh.insertColumnsAfter(sh.getMaxColumns(), 15 - sh.getMaxColumns());
  if (sh && !sh.getRange(1, 14).getValue()) { sh.getRange(1, 14).setValue('Archived'); sh.getRange('N:N').setNumberFormat('@'); }
  if (sh && !sh.getRange(1, 15).getValue()) { sh.getRange(1, 15).setValue('Channel'); sh.getRange('O:O').setNumberFormat('@'); }
  // older sheets stop at column H: add Notifs (Home alerts assigned to a person, pipe-separated keys)
  if (sh && !sh.getRange(1, 9).getValue()) { sh.getRange(1, 9).setValue('Notifs'); sh.getRange('I:I').setNumberFormat('@'); }
  return sh;
}
function getOrg_() {
  const sh = orgSheet_(false), items = [];
  if (sh) {
    const rows = sh.getDataRange().getValues();
    for (let r = 1; r < rows.length; r++) {
      const x = rows[r];
      if (!x[0] || !x[2]) continue;
      items.push({ id: String(x[0]), kind: String(x[1]), title: String(x[2]), role: String(x[3] || ''), parent: String(x[4] || ''),
        apps: String(x[5] || '').split('|').filter(Boolean), body: String(x[6] || ''), notifs: String(x[8] || '').split('|').filter(Boolean),
        metric: String(x[9] || ''), target: Number(x[10]) || 0, start: fmtDateCell_(x[11]), deadline: fmtDateCell_(x[12]), archived: String(x[13] || '') === '1', channel: String(x[14] || '') });
    }
  }
  return { ok: true, items };
}
// Create (no id) or edit (id). Kind never changes after creation. A person cannot report to themselves or to someone below them.
function saveOrgItem_(p) {
  const kind = String(p.kind || '');
  if (['person', 'process', 'goal', 'faq'].indexOf(kind) < 0) return { ok: false, error: 'unknown kind' };
  const title = String(p.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!title) return { ok: false, error: 'title cannot be empty' };
  const role = String(p.role || '').trim().slice(0, 120), body = String(p.body || '').trim().slice(0, 2000);
  const apps = String(p.apps || '').split('|').filter(a => /^[a-z]{2,20}$/.test(a)).filter((a, i, all) => all.indexOf(a) === i).join('|');
  const notifs = kind === 'person' ? String(p.notifs || '').split('|').filter(a => /^[a-z_]{2,20}$/.test(a)).filter((a, i, all) => all.indexOf(a) === i).join('|') : '';
  // goals: what to measure, the number to reach, and the period (Start is optional)
  const metric = kind === 'goal' ? String(p.metric || '') : '', target = kind === 'goal' ? Number(p.target) : 0;
  let start = kind === 'goal' ? cleanDate_(p.start) : '';
  const deadline = kind === 'goal' ? cleanDate_(p.deadline) : '';
  // Socials goals: followers = the Total followers scorecard today; views = the daily view counts from Start (blank = all time) up to the deadline. Channel = fb | ig | all (Facebook + Instagram).
  const social = metric === 'followers' || metric === 'views';
  const channel = kind === 'goal' && social ? (['fb', 'ig', 'all'].indexOf(String(p.channel)) >= 0 ? String(p.channel) : 'all') : '';
  if (kind === 'goal') {
    if (['cards', 'profit', 'value', 'followers', 'views'].indexOf(metric) < 0) return { ok: false, error: 'unknown goal type' };
    if (metric === 'followers') start = '';
    if (!isFinite(target) || target <= 0) return { ok: false, error: 'target must be above zero' };
    if (!deadline) return { ok: false, error: 'deadline is required' };
    if (start && start > deadline) return { ok: false, error: 'start must be before the deadline' };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = orgSheet_(true), id = String(p.id || '');
    const found = id ? findRow_(sh, id) : null;
    if (id && !found) return { ok: false, error: 'not found' };
    let parent = kind === 'person' ? String(p.parent || '') : '';
    if (parent) {
      const rows = sh.getDataRange().getValues(), up = {};
      for (let r = 1; r < rows.length; r++) if (rows[r][0]) up[String(rows[r][0])] = String(rows[r][4] || '');
      if (!up.hasOwnProperty(parent)) parent = '';
      for (let cur = parent, n = 0; cur && id && n < 200; cur = up[cur], n++) if (cur === id) return { ok: false, error: 'a person cannot report to someone who reports to them' };
    }
    if (found) { sh.getRange(found.idx, 3, 1, 5).setValues([[title, role, parent, apps, body]]); sh.getRange(found.idx, 9).setValue(notifs);
      if (kind === 'goal') { sh.getRange(found.idx, 10, 1, 4).setValues([[metric, String(target), start, deadline]]); sh.getRange(found.idx, 15).setNumberFormat('@').setValue(channel); }
      return { ok: true, id }; }
    const nid = newId_('og');
    appendRows_(sh, [[nid, kind, title, role, parent, apps, body, todayStr_(), notifs, metric, kind === 'goal' ? String(target) : '', start, deadline, '', channel]]);
    return { ok: true, id: nid };
  } finally { lock.releaseLock(); }
}
// Archive (archived=1) or restore (archived=0) a goal. Archived goals leave the Goals list and the Home widget; nothing is deleted.
function archiveOrgItem_(id, archived) {
  id = String(id || '').trim();
  if (!id) return { ok: false, error: 'missing id' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = orgSheet_(true), found = findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    if (String(found.row[1]) !== 'goal') return { ok: false, error: 'only goals can be archived' };
    sh.getRange(found.idx, 14).setNumberFormat('@').setValue(String(archived) === '1' ? '1' : '');
    return { ok: true };
  } finally { lock.releaseLock(); }
}
// Deleting a person moves their direct reports up to whoever the deleted person reported to.
function deleteOrgItem_(id) {
  if (!id) return { ok: false, error: 'missing id' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = orgSheet_(false), found = sh && findRow_(sh, id);
    if (!found) return { ok: false, error: 'not found' };
    if (found.row[1] === 'person') {
      const rows = sh.getDataRange().getValues();
      for (let r = 1; r < rows.length; r++) if (String(rows[r][4]) === String(id)) sh.getRange(r + 1, 5, 1, 1).setValue(String(found.row[4] || ''));
    }
    sh.deleteRow(found.idx);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/* ---------- helpers ---------- */

// "a,b,c" -> ['a','b','c'] (blank entries dropped)
function splitIds_(v) { return String(v || '').split(',').map(s => s.trim()).filter(Boolean); }

// Cards needs columns Y-AE (ShippingAddress, ShippedTime, ShippingContact, SaleNotes, LotID, LotName, ShippedBy). Older sheets stop at X; add them on first use.
function ensureCardsColumns_(cards) {
  const need = 31;
  if (cards.getMaxColumns() < need) cards.insertColumnsAfter(cards.getMaxColumns(), need - cards.getMaxColumns());
  const h = cards.getRange(1, 25, 1, 7).getValues()[0];
  ['ShippingAddress', 'ShippedTime', 'ShippingContact', 'SaleNotes', 'LotID', 'LotName', 'ShippedBy'].forEach((name, i) => { if (!h[i]) cards.getRange(1, 25 + i).setValue(name); });
}

// Opening the spreadsheet is the slowest single call here; do it once per request, not once per helper call.
let SS_ = null;
function ss_() { return SS_ || (SS_ = SpreadsheetApp.openById(SHEET_ID)); }

// Append many rows with ONE write (appendRow per row is a round trip each).
function appendRows_(sheet, rows) {
  if (!rows.length) return;
  const start = sheet.getLastRow() + 1, width = rows[0].length;
  const needRows = start + rows.length - 1 - sheet.getMaxRows();
  if (needRows > 0) sheet.insertRowsAfter(sheet.getMaxRows(), needRows);
  sheet.getRange(start, 1, rows.length, width).setValues(rows);
}

// body.payments = [{method, amount}] when a receipt was paid from / received in several accounts. Fewer than two
// usable entries means the normal single body.pay, so this returns [] and nothing changes.
function cleanPayments_(list) {
  if (!Array.isArray(list)) return [];
  const out = list.map(p => ({ method: String((p && p.method) || '').trim().slice(0, 60), left: Math.round((Number(p && p.amount) || 0) * 100) }))
    .filter(p => p.method && p.left > 0);
  return out.length > 1 ? out : [];
}
// Spread Finance rows (amount = col F, PayMethod = col G) over the payment sources in order: the first source covers rows
// until its amount is used up, a row that straddles two sources becomes two rows (one per account), and the last source
// absorbs any rounding. Finance then moves each account's balance by exactly what was paid from it.
function splitByPayments_(rows, pays) {
  if (!pays.length) return rows;
  const q = pays.map(p => ({ method: p.method, left: p.left })), out = [];
  rows.forEach(r => {
    let need = Math.round((Number(r[5]) || 0) * 100), first = true;
    if (need <= 0) { out.push(r); return; }
    while (need > 0) {
      while (q.length > 1 && q[0].left <= 0) q.shift();
      const src = q[0], take = q.length > 1 ? Math.min(need, src.left) : need;
      const row = r.slice(); row[5] = take / 100; row[6] = src.method; if (!first) row[0] = newId_('f');
      out.push(row); src.left -= take; need -= take; first = false;
    }
  });
  return out;
}

// id -> 1-based row number, from a single read of the sheet.
function rowIndex_(sheet) {
  const data = sheet.getDataRange().getValues(), map = {};
  for (let r = 1; r < data.length; r++) if (data[r][0] !== '') map[String(data[r][0])] = r + 1;
  return map;
}

function cardsSheet_() { return ss_().getSheetByName(CARDS_SHEET); }
function financeSheet_() { return ss_().getSheetByName(FINANCE_SHEET); }
function receiptsSheet_() { return ss_().getSheetByName(RECEIPTS_SHEET); }
function todayStr_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function nowTimeStr_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm'); }
function cleanTime_(t) { t = String(t || '').trim(); return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : ''; }

// Receipts needs column F (Time). Older sheets stop at E; add it on first use.
function ensureReceiptsColumns_(sh) {
  if (sh.getMaxColumns() < 6) sh.insertColumnsAfter(sh.getMaxColumns(), 6 - sh.getMaxColumns());
  if (!sh.getRange(1, 6).getValue()) sh.getRange(1, 6).setValue('Time');
}
// One Receipts row. The time is written as text so Sheets never turns "14:30" into a time-of-day value.
function appendReceipt_(type, date, url, description, time) {
  const sh = receiptsSheet_();
  ensureReceiptsColumns_(sh);
  sh.appendRow([newId_('rc'), type, date, url, description, '']);
  const t = cleanTime_(time);
  if (t) sh.getRange(sh.getLastRow(), 6, 1, 1).setNumberFormat('@').setValue(t);
}
function newId_(prefix) { return prefix + '_' + Utilities.getUuid().split('-')[0]; }

function findRow_(sheet, id) {
  if (!id) return null;
  const data = sheet.getDataRange().getValues();
  for (let r = 1; r < data.length; r++) if (String(data[r][0]) === String(id)) return { idx: r + 1, row: data[r] };
  return null;
}

function fmtDateCell_(v) {
  if (!v) return '';
  return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(v);
}

function toDisplayUrl_(url, size) {
  if (!url) return '';
  url = String(url);
  if (/drive\.google\.com/.test(url)) {
    const m = url.match(/[-\w]{25,}/);
    if (m) return 'https://drive.google.com/thumbnail?id=' + m[0] + '&sz=w' + (size || 600);
  }
  return url;
}

// Stable identity for a stored file URL: its Drive file ID when it has one, else the URL itself.
function fileKey_(url) {
  if (!url) return '';
  url = String(url);
  const m = url.match(/[-\w]{25,}/);
  return m ? m[0] : url;
}

// fileKey -> { id, type, date, description, time } for every row in Receipts
function receiptMap_() {
  const map = {};
  const sheet = receiptsSheet_();
  if (!sheet) return map;
  const rows = sheet.getDataRange().getValues(); rows.shift();
  rows.forEach(r => {
    const k = fileKey_(r[3]);
    if (r[0] && k) map[k] = { id: r[0], type: r[1] || '', date: fmtDateCell_(r[2]), description: r[4] || '', time: fmtTimeCell_(r[5]) };
  });
  return map;
}

// The receipts attached to a card (purchase/trade-in receipt first, then sale/trade-out receipt).
function receiptLinks_(purchaseUrl, saleUrl, rmap) {
  const NAMES = { purchase: 'Purchase receipt', sale: 'Sale receipt', trade: 'Trade receipt' };
  const out = [];
  [[purchaseUrl, 'Purchase receipt'], [saleUrl, 'Sale receipt']].forEach(pair => {
    if (!pair[0]) return;
    const rc = rmap[fileKey_(pair[0])];
    out.push({ label: (rc && NAMES[rc.type]) || pair[1], url: toDisplayUrl_(pair[0], 1080), link: String(pair[0]) });
  });
  return out;
}

function saveImage_(dataUrl, name, folderId) {
  const m = String(dataUrl).match(/^data:(.+);base64,(.*)$/);
  if (!m) return '';
  const folder = DriveApp.getFolderById(folderId);
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], (name || 'item').replace(/[^\w.-]+/g, '_') + '.jpg');
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function jsonpOut_(obj, callback) {
  if (callback) {
    return ContentService.createTextOutput(callback + '(' + JSON.stringify(obj) + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return json_(obj);
}

/* ---------- Topic board: meeting topics, comments and conclusions ---------- */
// One row per topic in the "Topics" tab (created on first use). Columns:
//   ID | Title | Body | AddedBy | Added | Status | Conclusion | ConcludedBy | Concluded | Comments | Updated
// Status: open | resolved.  Added / Concluded / Updated are "yyyy-MM-dd HH:mm" in the script's time zone.
// Comments is a JSON array of {id, by, at, text}. The person who adds a note, comment or conclusion is recorded from the logged-in username.
const TOPICS_SHEET = 'Topics';
const TOPIC_HEADERS = ['ID', 'Title', 'Body', 'AddedBy', 'Added', 'Status', 'Conclusion', 'ConcludedBy', 'Concluded', 'Comments', 'Updated'];
const TOPIC_LIMITS = { title: 120, body: 1000, comment: 800, conclusion: 800 };   // kept short because these travel in a GET URL

function topicsSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(TOPICS_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(TOPICS_SHEET);
    sh.getRange(1, 1, 1, TOPIC_HEADERS.length).setValues([TOPIC_HEADERS]);
    sh.getRange(1, 1, sh.getMaxRows(), TOPIC_HEADERS.length).setNumberFormat('@');
  }
  return sh;
}
function stampNow_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'); }
// the username must be one of the team logins (the Users tab); returns it lowercased, or '' when unknown
function knownUser_(by) {
  const name = String(by || '').trim().toLowerCase();
  if (!name) return '';
  const rows = usersSheet_().getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) if (String(rows[i][0]).trim().toLowerCase() === name) return name;
  return '';
}
function parseComments_(cell) { try { const a = JSON.parse(cell || '[]'); return Array.isArray(a) ? a : []; } catch (err) { return []; } }
function topicOut_(r) {
  return { id: String(r[0]), title: String(r[1] || ''), body: String(r[2] || ''), by: String(r[3] || ''), at: String(r[4] || ''),
    status: String(r[5] || 'open') === 'resolved' ? 'resolved' : 'open',
    conclusion: String(r[6] || ''), concludedBy: String(r[7] || ''), concludedAt: String(r[8] || ''),
    comments: parseComments_(r[9]), updatedAt: String(r[10] || '') };
}
function getTopics_() {
  const sh = topicsSheet_(false);
  if (!sh) return { ok: true, topics: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  return { ok: true, topics: rows.filter(r => r[0] && r[1]).map(topicOut_).reverse() };   // newest first
}
// p.by = the person the note / comment is recorded as. p.actor = who is really logged in (defaults to p.by).
// Only the admin (ADMIN_USER) may record things as somebody else, so no login for that person is needed.
// Returns { who, admin } or { error }.
function topicActor_(p) {
  const who = knownUser_(p.by);
  if (!who) return { error: 'Please log in again.' };
  const actor = String(p.actor || p.by).trim().toLowerCase();
  if (actor !== who && actor !== ADMIN_USER) return { error: 'Only ' + ADMIN_USER + ' can post as another person.' };
  return { who: who, admin: actor === ADMIN_USER };
}
// names only (never passwords): who the admin can post as
function getTopicUsers_() {
  const rows = usersSheet_().getDataRange().getValues().slice(1);
  return { ok: true, users: rows.map(r => String(r[0] || '').trim().toLowerCase()).filter(Boolean) };
}
// runs fn(sh, found, who, admin) under the lock for an existing topic; fn returns the response
function withTopic_(p, fn) {
  const a = topicActor_(p);
  if (a.error) return { ok: false, error: a.error };
  const who = a.who, admin = a.admin;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = topicsSheet_(false), found = sh && findRow_(sh, p.topicId);
    if (!found) return { ok: false, error: 'not found' };
    return fn(sh, found, who, admin);
  } finally { lock.releaseLock(); }
}
const canEditTopic_ = (found, who, admin) => admin || who === ADMIN_USER || String(found.row[3]).trim().toLowerCase() === who;

// Create a topic, or (topicId given) edit its title/details. Only the person who added it, or the admin, can edit.
function saveTopic_(p) {
  const a = topicActor_(p);
  if (a.error) return { ok: false, error: a.error };
  const who = a.who, admin = a.admin;
  const title = String(p.title || '').trim().slice(0, TOPIC_LIMITS.title), body = String(p.body || '').trim().slice(0, TOPIC_LIMITS.body);
  if (!title) return { ok: false, error: 'missing title' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = topicsSheet_(true), now = stampNow_();
    if (p.topicId) {
      const found = findRow_(sh, p.topicId);
      if (!found) return { ok: false, error: 'not found' };
      if (!canEditTopic_(found, who, admin)) return { ok: false, error: 'Only the person who added this topic can edit it.' };
      sh.getRange(found.idx, 2, 1, 2).setNumberFormat('@').setValues([[title, body]]);
      sh.getRange(found.idx, 11, 1, 1).setNumberFormat('@').setValue(now);
      return { ok: true, topic: topicOut_(sh.getRange(found.idx, 1, 1, TOPIC_HEADERS.length).getValues()[0]) };
    }
    const row = [newId_('t'), title, body, who, now, 'open', '', '', '', '[]', now];
    sh.getRange(sh.getLastRow() + 1, 1, 1, TOPIC_HEADERS.length).setNumberFormat('@').setValues([row]);
    return { ok: true, topic: topicOut_(row) };
  } finally { lock.releaseLock(); }
}

// Add a comment (e.g. a note for the next meeting). Anyone on the team can comment.
function addTopicComment_(p) {
  const text = String(p.text || '').trim().slice(0, TOPIC_LIMITS.comment);
  if (!text) return { ok: false, error: 'missing comment' };
  return withTopic_(p, (sh, found, who) => {
    const now = stampNow_(), list = parseComments_(found.row[9]);
    list.push({ id: newId_('m'), by: who, at: now, text });
    sh.getRange(found.idx, 10, 1, 2).setNumberFormat('@').setValues([[JSON.stringify(list), now]]);
    found.row[9] = JSON.stringify(list); found.row[10] = now;
    return { ok: true, topic: topicOut_(found.row) };
  });
}

// After the meeting: record the conclusion and move the topic to resolved.
function resolveTopic_(p) {
  const conclusion = String(p.conclusion || '').trim().slice(0, TOPIC_LIMITS.conclusion);
  if (!conclusion) return { ok: false, error: 'Write a conclusion before resolving.' };
  return withTopic_(p, (sh, found, who) => {
    const now = stampNow_();
    sh.getRange(found.idx, 6, 1, 4).setNumberFormat('@').setValues([['resolved', conclusion, who, now]]);   // Status..Concluded (F-I)
    sh.getRange(found.idx, 11, 1, 1).setNumberFormat('@').setValue(now);
    found.row[5] = 'resolved'; found.row[6] = conclusion; found.row[7] = who; found.row[8] = now; found.row[10] = now;
    return { ok: true, topic: topicOut_(found.row) };
  });
}

// Bring a resolved topic back to open. Its conclusion is kept as a comment so nothing is lost.
function reopenTopic_(p) {
  return withTopic_(p, (sh, found, who) => {
    const now = stampNow_(), list = parseComments_(found.row[9]);
    if (found.row[6]) list.push({ id: newId_('m'), by: String(found.row[7] || who), at: String(found.row[8] || now), text: 'Previous conclusion: ' + String(found.row[6]) });
    list.push({ id: newId_('m'), by: who, at: now, text: 'Reopened for discussion.' });
    sh.getRange(found.idx, 6, 1, 4).setNumberFormat('@').setValues([['open', '', '', '']]);
    sh.getRange(found.idx, 10, 1, 2).setNumberFormat('@').setValues([[JSON.stringify(list), now]]);
    found.row[5] = 'open'; found.row[6] = ''; found.row[7] = ''; found.row[8] = ''; found.row[9] = JSON.stringify(list); found.row[10] = now;
    return { ok: true, topic: topicOut_(found.row) };
  });
}

function deleteTopic_(p) {
  return withTopic_(p, (sh, found, who, admin) => {
    if (!canEditTopic_(found, who, admin)) return { ok: false, error: 'Only the person who added this topic can delete it.' };
    sh.deleteRow(found.idx);
    return { ok: true };
  });
}

/* ---------- App Dev (Tech): feature / bug tickets + version history ---------- */
// Tickets tab (created on first use):  ID | Type | Title | Body | By | Created | Status | Accepted | Done | Version | Note | Updated
//   Type: feature | bug.   Status: pending -> building (accepted, in the admin's build queue) -> done, or declined.
// Anyone on the team can send a ticket and edit / delete their own while it is still pending. Only ADMIN_USER can accept, decline,
// complete or reopen tickets, and edit / delete any ticket.
// Versions tab (created on first use):  ID | Version | Notes | Date | By | Updated.  Everyone can read it; only ADMIN_USER can change it.
const TICKETS_SHEET = 'Tickets';
const TICKET_HEADERS = ['ID', 'Type', 'Title', 'Body', 'By', 'Created', 'Status', 'Accepted', 'Done', 'Version', 'Note', 'Updated'];
const TICKET_LIMITS = { title: 120, body: 1000, note: 500, version: 30 };
const TICKET_STATUSES = ['pending', 'building', 'done', 'declined'];
const VERSIONS_SHEET = 'Versions';
const VERSION_HEADERS = ['ID', 'Version', 'Notes', 'Date', 'By', 'Updated'];
const VERSION_LIMITS = { version: 30, notes: 1200 };

// every cell is plain text so a version like 1.10 stays "1.10" and not the number 1.1
function textSheet_(name, headers, create) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh && create) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat('@');
  }
  return sh;
}

function ticketOut_(r) {
  const st = String(r[6] || 'pending');
  return { id: String(r[0]), type: String(r[1]) === 'bug' ? 'bug' : 'feature', title: String(r[2] || ''), body: String(r[3] || ''),
    by: String(r[4] || ''), at: String(r[5] || ''), status: TICKET_STATUSES.indexOf(st) >= 0 ? st : 'pending',
    acceptedAt: String(r[7] || ''), doneAt: String(r[8] || ''), version: String(r[9] || ''), note: String(r[10] || ''), updatedAt: String(r[11] || '') };
}
function getTickets_() {
  const sh = textSheet_(TICKETS_SHEET, TICKET_HEADERS, false);
  if (!sh) return { ok: true, tickets: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  return { ok: true, tickets: rows.filter(r => r[0] && r[2]).map(ticketOut_).reverse() };   // newest first
}

// Create a ticket, or (ticketId given) edit its type / title / details.
function saveTicket_(p) {
  const actor = knownUser_(p.by);
  if (!actor) return { ok: false, error: 'Please log in again.' };
  const admin = actor === ADMIN_USER;
  // only the admin can send a NEW request in somebody else's name (p.forUser); the ticket is then recorded as theirs
  let who = actor;
  if (!p.ticketId && p.forUser && String(p.forUser).trim().toLowerCase() !== actor) {
    if (!admin) return { ok: false, error: 'Only ' + ADMIN_USER + ' can send a request as another person.' };
    who = knownUser_(p.forUser);
    if (!who) return { ok: false, error: 'Unknown person.' };
  }
  const type = String(p.type) === 'bug' ? 'bug' : 'feature';
  const title = String(p.title || '').trim().slice(0, TICKET_LIMITS.title), body = String(p.body || '').trim().slice(0, TICKET_LIMITS.body);
  if (!title) return { ok: false, error: 'Add a short title.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = textSheet_(TICKETS_SHEET, TICKET_HEADERS, true), now = stampNow_();
    if (p.ticketId) {
      const found = findRow_(sh, p.ticketId);
      if (!found) return { ok: false, error: 'not found' };
      const mine = String(found.row[4]).trim().toLowerCase() === who;
      if (!admin && !(mine && String(found.row[6]) === 'pending')) return { ok: false, error: 'Only the person who sent this request can edit it, and only until it is accepted.' };
      sh.getRange(found.idx, 2, 1, 3).setNumberFormat('@').setValues([[type, title, body]]);
      sh.getRange(found.idx, 12, 1, 1).setNumberFormat('@').setValue(now);
    } else {
      const row = [newId_('k'), type, title, body, who, now, 'pending', '', '', '', '', now];
      sh.getRange(sh.getLastRow() + 1, 1, 1, TICKET_HEADERS.length).setNumberFormat('@').setValues([row]);
    }
    return getTickets_();
  } finally { lock.releaseLock(); }
}

// Admin only. status: building (accept) | done (+ version, note) | declined (+ note) | pending (back to requests).
function setTicketStatus_(p) {
  const who = knownUser_(p.by);
  if (!who) return { ok: false, error: 'Please log in again.' };
  if (who !== ADMIN_USER) return { ok: false, error: 'Only ' + ADMIN_USER + ' can change the status of a request.' };
  const status = String(p.status || '');
  if (TICKET_STATUSES.indexOf(status) < 0) return { ok: false, error: 'Unknown status.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = textSheet_(TICKETS_SHEET, TICKET_HEADERS, false), found = sh && findRow_(sh, p.ticketId);
    if (!found) return { ok: false, error: 'not found' };
    const now = stampNow_();
    let accepted = String(found.row[7] || ''), doneAt = '', version = '', note = '';
    if (status === 'pending' || status === 'declined') accepted = '';
    if (status === 'building' || status === 'done') accepted = accepted || now;
    if (status === 'done') { doneAt = now; version = String(p.version || '').trim().slice(0, TICKET_LIMITS.version); }
    if (status === 'done' || status === 'declined') note = String(p.note || '').trim().slice(0, TICKET_LIMITS.note);
    sh.getRange(found.idx, 7, 1, 6).setNumberFormat('@').setValues([[status, accepted, doneAt, version, note, now]]);   // Status..Updated (G-L)
    return getTickets_();
  } finally { lock.releaseLock(); }
}

// The person who sent a ticket can delete it while it is pending; the admin can delete any.
function deleteTicket_(p) {
  const who = knownUser_(p.by);
  if (!who) return { ok: false, error: 'Please log in again.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = textSheet_(TICKETS_SHEET, TICKET_HEADERS, false), found = sh && findRow_(sh, p.ticketId);
    if (!found) return { ok: false, error: 'not found' };
    const mine = String(found.row[4]).trim().toLowerCase() === who;
    if (who !== ADMIN_USER && !(mine && String(found.row[6]) === 'pending')) return { ok: false, error: 'Only the person who sent this request can delete it, and only until it is accepted.' };
    sh.deleteRow(found.idx);
    return getTickets_();
  } finally { lock.releaseLock(); }
}

function versionOut_(r) {
  return { id: String(r[0]), version: String(r[1] || ''), notes: String(r[2] || ''), date: String(r[3] || ''), by: String(r[4] || ''), updatedAt: String(r[5] || '') };
}
function getVersions_() {
  const sh = textSheet_(VERSIONS_SHEET, VERSION_HEADERS, false);
  if (!sh) return { ok: true, versions: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  return { ok: true, versions: rows.filter(r => r[0] && r[1]).map(versionOut_).reverse() };   // newest first = the last row added
}

// Admin only. Add a version (versionId empty) or edit one (versionId given). The date is stamped when it is added and kept on edit.
function saveVersion_(p) {
  const who = knownUser_(p.by);
  if (!who) return { ok: false, error: 'Please log in again.' };
  if (who !== ADMIN_USER) return { ok: false, error: 'Only ' + ADMIN_USER + ' can edit the version history.' };
  const version = String(p.version || '').trim().slice(0, VERSION_LIMITS.version), notes = String(p.notes || '').trim().slice(0, VERSION_LIMITS.notes);
  if (!version) return { ok: false, error: 'Enter the version number.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = textSheet_(VERSIONS_SHEET, VERSION_HEADERS, true), now = stampNow_();
    if (p.versionId) {
      const found = findRow_(sh, p.versionId);
      if (!found) return { ok: false, error: 'not found' };
      sh.getRange(found.idx, 2, 1, 2).setNumberFormat('@').setValues([[version, notes]]);
      sh.getRange(found.idx, 6, 1, 1).setNumberFormat('@').setValue(now);
    } else {
      const row = [newId_('v'), version, notes, todayStr_(), who, now];
      sh.getRange(sh.getLastRow() + 1, 1, 1, VERSION_HEADERS.length).setNumberFormat('@').setValues([row]);
    }
    return getVersions_();
  } finally { lock.releaseLock(); }
}

function deleteVersion_(p) {
  const who = knownUser_(p.by);
  if (!who) return { ok: false, error: 'Please log in again.' };
  if (who !== ADMIN_USER) return { ok: false, error: 'Only ' + ADMIN_USER + ' can edit the version history.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = textSheet_(VERSIONS_SHEET, VERSION_HEADERS, false), found = sh && findRow_(sh, p.versionId);
    if (!found) return { ok: false, error: 'not found' };
    sh.deleteRow(found.idx);
    return getVersions_();
  } finally { lock.releaseLock(); }
}

/* ---------- Team logins ---------- */
// One row per person. The first time any login action runs, the tab is created with the five team members on the default password.
const USERS_SHEET = 'Users';
const SEED_USERS = ['neo', 'ariel', 'justine', 'yuki', 'lemuel'];
const DEFAULT_PASSWORD = 'cvaug19!';
const ADMIN_USER = 'neo';          // the only login that can list other people's passwords

function usersSheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName(USERS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USERS_SHEET);
    sh.getRange('A:C').setNumberFormat('@');   // keep passwords like 123456 as text
    const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
    sh.getRange(1, 1, 1, 3).setValues([['Username', 'Password', 'UpdatedAt']]);
    sh.getRange(2, 1, SEED_USERS.length, 3).setValues(SEED_USERS.map(u => [u, DEFAULT_PASSWORD, now]));
  }
  return sh;
}

// returns { row, user, pass } when username + password match, else null
function checkLogin_(user, pass) {
  const name = String(user || '').trim().toLowerCase();
  if (!name) return null;
  const rows = usersSheet_().getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toLowerCase() === name) {
      return String(rows[i][1]) === String(pass || '') ? { row: i + 1, user: name, pass: String(rows[i][1]) } : null;
    }
  }
  return null;
}

function login_(p) {
  const who = checkLogin_(p.user, p.pass);
  if (!who) { Utilities.sleep(600); return { ok: false, error: 'Wrong username or password.' }; }   // small delay slows down guessing
  return { ok: true, user: who.user };
}

function changePassword_(p) {
  const who = checkLogin_(p.user, p.pass);
  if (!who) { Utilities.sleep(600); return { ok: false, error: 'Current password is wrong.' }; }
  const next = String(p.newPass || '');
  if (next.length < 6) return { ok: false, error: 'New password must be at least 6 characters.' };
  if (next.length > 64) return { ok: false, error: 'New password is too long.' };
  if (next === who.pass) return { ok: false, error: 'New password must be different from the current one.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = usersSheet_();
    sh.getRange(who.row, 2, 1, 2).setValues([[next, Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm')]]);
  } finally { lock.releaseLock(); }
  return { ok: true };
}

// admin only: everyone else's password
function listUsers_(p) {
  const who = checkLogin_(p.user, p.pass);
  if (!who) { Utilities.sleep(600); return { ok: false, error: 'Wrong password.' }; }
  if (who.user !== ADMIN_USER) return { ok: false, error: 'Not allowed.' };
  const rows = usersSheet_().getDataRange().getValues().slice(1);
  return { ok: true, users: rows.filter(r => r[0] && String(r[0]).trim().toLowerCase() !== ADMIN_USER).map(r => ({ user: String(r[0]), password: String(r[1]), updatedAt: String(r[2] || '') })) };
}

/* ---------- Commercial offers: what you offered a card (or a whole lot) to each entity ----------
   Own "Offers" tab, created on first save. Columns: ID | ItemKey | EntityID | Amount | Date | By.
   ItemKey is a card ID, or a LotID when the offer is for the whole lot. The entity is stored by ID so a rename keeps its offers. */
const OFFERS_SHEET = 'Offers';
function offersSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(OFFERS_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(OFFERS_SHEET);
    sh.getRange(1, 1, 1, 6).setValues([['ID', 'ItemKey', 'EntityID', 'Amount', 'Date', 'By']]);
    sh.getRange('A:C').setNumberFormat('@');
  }
  return sh;
}
function getOffers_() {
  const sh = offersSheet_(false);
  if (!sh) return { ok: true, offers: [] };
  const rows = sh.getDataRange().getValues(); rows.shift();
  return { ok: true, offers: rows.filter(r => r[0] && r[1] && r[2]).map(r => ({ id: String(r[0]), item: String(r[1]), entityId: String(r[2]), amount: Number(r[3]) || 0, date: fmtDateCell_(r[4]), by: String(r[5] || '') })) };
}
// Replaces the whole set of offers for one item. pairs = "entityId:amount,entityId:amount". An empty pairs clears the item.
// An entity that already had an offer keeps its row (and date) unless the amount changed.
function saveOffers_(p) {
  const item = String(p.item || '').trim().slice(0, 60);
  if (!item) return { ok: false, error: 'missing item' };
  const want = {};
  String(p.pairs || '').split(',').map(s => s.trim()).filter(Boolean).forEach(s => {
    const part = s.split(':'), amt = Math.round((Number(part[1]) || 0) * 100) / 100;
    if (part[0] && amt > 0) want[part[0]] = amt;
  });
  const by = String(p.by || '').trim().slice(0, 30);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = offersSheet_(true);
    const rows = sh.getDataRange().getValues();
    const drop = [];
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][1]) !== item) continue;
      const eid = String(rows[i][2]);
      if (want[eid] === undefined) { drop.push(i + 1); continue; }
      if (Number(rows[i][3]) !== want[eid]) sh.getRange(i + 1, 4, 1, 3).setNumberFormat('@').setValues([[want[eid], todayStr_(), by]]);
      delete want[eid];
    }
    drop.reverse().forEach(r => sh.deleteRow(r));
    const add = Object.keys(want).map(eid => [newId_('of'), item, eid, want[eid], todayStr_(), by]);
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 6).setNumberFormat('@').setValues(add);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/* ---------- photo editor: finished card photos ----------
   EditedPhotos tab (A-I, created on first save): ID | CardID | Name | Photo | Source | Settings | Updated | By | Rev
     CardID = the card it belongs to (blank = a photo that is not linked to a card). A card has one edited photo: saving again replaces it.
     Photo = the finished PNG, Source = the untouched photo, Settings = JSON of the crop and layout, so an edit can be reopened. Rev changes on every save.
     Finished PNGs are kept in EDITED_FOLDER_ID, the originals in its Originals subfolder. A replaced or deleted photo goes to the Drive trash.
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
    const source = b.source ? editedFile_(b.source, name + ' (original).jpg', true) : (old ? String(old[4] || '') : '');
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

function editedFile_(dataUrl, name, original) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.*)$/);
  if (!m) return '';
  let folder = DriveApp.getFolderById(EDITED_FOLDER_ID);
  if (original) { const it = folder.getFoldersByName('Originals'); folder = it.hasNext() ? it.next() : folder.createFolder('Originals'); }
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
