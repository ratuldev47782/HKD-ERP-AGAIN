/**
 * backend/controllers/DevelopmentControllers/stockController.js
 *
 * Development material stock. Stock comes ONLY from Material Receiving Store entries
 * (valid, not voided). No opening stock.
 *
 * One MaterialStock document = Style No + Model Code + Season + Article Code.
 * BUYER IS NOT PART OF THE KEY: every buyer draws from the same pool.
 *
 *   receivedQty       total valid received qty of this style/model/season/article (synced from receipts)
 *   reservedQty       reserved by POs of this same style/model/season (own stock)
 *   releasedUsedQty   reserved by POs of any season once the season is completed (free stock)
 *
 * Material of a style + model + season belongs to that style record until its season is
 * completed (DevelopmentBom.seasonCompletedAt). After that, all its material is free to
 * use in ANY season (matched by Article Code).
 *
 * Available for a PO line (Style, Model, Season, Article A):
 *   own left of (Style, Model, Season, A) when the season is not completed
 *   + left of every completed style record of Article A (any style, any season)
 *
 * Every change is also appended to the embedded `ledger`. Nothing is ever deleted.
 */

const crypto = require('crypto');
const { DevelopmentMaterialStock, DevelopmentBom, DevelopmentPurchaseOrder, MaterialRequisition } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm, bomNoOf, requisitionUsage } = require('./requirements');
const { locked } = require('./lock');

/* ---------- helpers ---------- */

// "SS 2026" / "FW 2027" / "AW 2027" -> sortable number, or null when the label is not understood.
const seasonRank = (season) => {
  const m = /^(SS|SU|FW|AW)\s*-?\s*(\d{2,4})$/.exec(norm(season));
  if (!m) return null;
  let year = Number(m[2]);
  if (year < 100) year += 2000;
  return year * 10 + (m[1] === 'SS' || m[1] === 'SU' ? 1 : 2);
};

const styleKeyOf = (k) => `${norm(k.styleNo)}|${norm(k.modelCode)}|${norm(k.season)}`;
const poolKeyOf = (k) => `${styleKeyOf(k)}|${norm(k.articleCode)}`;

// Received - reserved (own) - reserved (free pool) - deducted by approved CAD requisitions.
const leftOf = (d) => round3((d.receivedQty || 0) + (d.adjustQty || 0) - (d.reservedQty || 0) - (d.releasedUsedQty || 0) - (d.requisitionUsedQty || 0));

/**
 * Active Development PO ordered qty and valid (not voided) received qty per pool key
 * (Style + Model + Season + Article Code). Cancelled POs and voided receipts are skipped.
 * The received qty of an active PO is part of that PO's ordered qty, so it must not be
 * counted again as free available stock for a new PO.
 */
async function activePoTotals() {
  const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active' })
    .select('lines.styleNo lines.modelCode lines.season lines.articleCode lines.qty receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided')
    .lean();
  const poQty = new Map();
  const received = new Map();
  for (const po of pos) {
    for (const l of po.lines || []) {
      if (!norm(l.articleCode)) continue;
      const k = poolKeyOf(l);
      poQty.set(k, round3((poQty.get(k) || 0) + (Number(l.qty) || 0)));
    }
    for (const r of po.receipts || []) {
      if (r.voided || !(Number(r.qty) > 0) || !norm(r.articleCode)) continue;
      const k = poolKeyOf(r);
      received.set(k, round3((received.get(k) || 0) + Number(r.qty)));
    }
  }
  return { poQty, received, usage: await requisitionUsage() };
}

// PO material already used by CAD is no longer on the shelf, so it is not subtracted a second time.
const committedReceivedOf = (poTotals, key) =>
  round3(Math.max(Math.min(poTotals.poQty.get(key) || 0, poTotals.received.get(key) || 0) - (poTotals.usage.get(key)?.fromPo || 0), 0));

/**
 * Actual usable (free) stock of one stock document:
 *   - completed season: all stock left is free to use in any season
 *   - open season: stock is free only when it is more than the qty received against the
 *     active POs of that same style + model + season + article code
 */
function freeLeftOf(doc, completed, poTotals) {
  const left = Math.max(leftOf(doc), 0);
  if (!left) return 0;
  if (completed.has(styleKeyOf(doc))) return round3(left);
  const committed = committedReceivedOf(poTotals, poolKeyOf(doc));
  return round3(Math.max(left - committed, 0));
}
const whoIs = (u) => ({ userId: u._id, username: u.username });
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ledgerEntry(type, bucket, qty, ctx = {}) {
  return {
    entryId: crypto.randomUUID(),
    type,
    bucket,
    qty: round3(qty),
    at: new Date(),
    by: ctx.by || null,
    poId: ctx.poId ? String(ctx.poId) : '',
    poNo: ctx.poNo || '',
    buyer: ctx.buyer || '', // history only, never restricts usage
    rowId: ctx.rowId || '',
    styleNo: ctx.styleNo || '',
    modelCode: ctx.modelCode || '',
    season: ctx.season || '',
    note: ctx.note || '',
  };
}

/* ---------- received qty sync (from Material Receiving Store) ---------- */

/** Rebuilds receivedQty of every MaterialStock document from valid (not voided) receipts. */
async function syncStockFromReceipts() {
  const agg = await DevelopmentPurchaseOrder.aggregate([
    { $match: { orderType: { $ne: 'Bulk' }, status: 'Active' } },
    { $unwind: '$receipts' },
    { $match: { 'receipts.voided': { $ne: true }, 'receipts.qty': { $gt: 0 } } },
    {
      $group: {
        _id: {
          styleNo: '$receipts.styleNo',
          modelCode: '$receipts.modelCode',
          season: '$receipts.season',
          articleCode: '$receipts.articleCode',
        },
        qty: { $sum: '$receipts.qty' },
      },
    },
  ]);

  const totals = new Map();
  for (const g of agg) {
    const k = {
      styleNo: norm(g._id.styleNo),
      modelCode: norm(g._id.modelCode),
      season: norm(g._id.season),
      articleCode: norm(g._id.articleCode),
    };
    if (!k.styleNo || !k.season || !k.articleCode) continue;
    const id = poolKeyOf(k);
    totals.set(id, round3((totals.get(id) || 0) + (Number(g.qty) || 0)));
  }

  const docs = await DevelopmentMaterialStock.find({ styleNo: { $exists: true, $ne: '' } })
    .select('styleNo modelCode season articleCode receivedQty')
    .lean();
  const seen = new Set();
  const ops = [];
  for (const d of docs) {
    const id = poolKeyOf(d);
    if (!norm(d.styleNo) || !norm(d.season) || !norm(d.articleCode)) continue;
    seen.add(id);
    const qty = totals.get(id) || 0;
    if (round3(d.receivedQty || 0) !== qty) {
      ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: { receivedQty: qty } } } });
    }
  }
  for (const [id, qty] of totals) {
    if (seen.has(id) || !(qty > 0)) continue;
    const [styleNo, modelCode, season, articleCode] = id.split('|');
    ops.push({
      updateOne: {
        filter: { styleNo, modelCode, season, articleCode },
        update: { $set: { receivedQty: qty } },
        upsert: true,
      },
    });
  }
  if (ops.length) {
    await DevelopmentMaterialStock.bulkWrite(ops, { ordered: false }).catch((e) => {
      if (e.code !== 11000) throw e; // another sync created the same document first
    });
  }
  return totals;
}

/* ---------- stock booked on a style's own POs, used by its CAD requisitions ---------- */

const fieldOf = (bucket) => (bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty');

/** Booked and not yet used, for every "STYLE|MODEL|SEASON|ARTICLE" key. */
async function bookedSources(keys, session = null) {
  const wanted = new Set(keys.map(poolKeyOf));
  const out = new Map();
  if (!wanted.size) return out;
  const q = DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.styleNo': { $in: keys.map((k) => norm(k.styleNo)) } })
    .select('lines').sort({ createdAt: 1 });
  if (session) q.session(session);
  for (const po of await q.lean()) {
    for (const l of po.lines || []) {
      const key = poolKeyOf(l);
      if (!wanted.has(key)) continue;
      for (const s of l.stockSources || []) {
        const free = round3(s.qty - (s.usedQty || 0));
        if (free <= EPS) continue;
        if (!out.has(key)) out.set(key, []);
        out.get(key).push({ poId: po._id, rowId: l.rowId, stockId: s.stockId, bucket: s.bucket, used: s.usedQty || 0, free });
      }
    }
  }
  return out;
}

const sourceUpdate = (s, inc, session) => ({
  arrayFilters: [{ 'l.rowId': s.rowId }, { 's.stockId': s.stockId, 's.bucket': s.bucket }],
  ...(session ? { session } : {}),
});
const USED = 'lines.$[l].stockSources.$[s].usedQty';

/** Turns booked stock into used stock. Returns false when it changed meanwhile. */
async function useBooked(s, take, ctx, session) {
  const po = await DevelopmentPurchaseOrder.updateOne(
    { _id: s.poId, status: 'Active', lines: { $elemMatch: { rowId: s.rowId, stockSources: { $elemMatch: { stockId: s.stockId, bucket: s.bucket, usedQty: s.used || { $in: [0, null] } } } } } },
    { $inc: { [USED]: take } },
    sourceUpdate(s, take, session)
  );
  if (!po.modifiedCount) return false;
  const field = fieldOf(s.bucket);
  const doc = await DevelopmentMaterialStock.findOneAndUpdate(
    { _id: s.stockId, [field]: { $gte: round3(take - EPS) } },
    { $inc: { [field]: -take, requisitionUsedQty: take }, $push: { ledger: ledgerEntry('Requisition', s.bucket, take, ctx) } },
    { new: true, ...(session ? { session } : {}) }
  ).lean();
  if (doc) return true;
  await DevelopmentPurchaseOrder.updateOne({ _id: s.poId }, { $inc: { [USED]: -take } }, sourceUpdate(s, -take, session));
  return false;
}

/** Reverses the deductions of a failed approval. */
async function undoDeduction(sources, ctx, session = null) {
  for (const s of [...sources].reverse()) {
    const inc = { requisitionUsedQty: -s.qty };
    if (s.bucket) {
      inc[fieldOf(s.bucket)] = s.qty;
      await DevelopmentPurchaseOrder.updateOne({ _id: s.poId }, { $inc: { [USED]: -s.qty } }, sourceUpdate(s, -s.qty, session));
    }
    await DevelopmentMaterialStock.updateOne(
      { _id: s.stockId },
      { $inc: inc, $push: { ledger: ledgerEntry('Requisition', s.bucket || '', -s.qty, { ...ctx, note: ctx.note || 'Rollback: approval failed' }) } },
      session ? { session } : {}
    );
  }
}

/** Gives the unused stock bookings of one style record back to the free pool. */
async function releaseBookings(key, by) {
  const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.styleNo': norm(key.styleNo) });
  for (const po of pos) {
    const jobs = [];
    for (const line of po.lines) {
      if (styleKeyOf(line) !== styleKeyOf(key)) continue;
      const free = [];
      const keep = [];
      for (const s of line.stockSources || []) {
        const unused = round3(s.qty - (s.usedQty || 0));
        if (unused > EPS) free.push({ stockId: s.stockId, bucket: s.bucket, qty: unused });
        if ((s.usedQty || 0) > EPS) keep.push({ stockId: s.stockId, bucket: s.bucket, qty: s.usedQty, usedQty: s.usedQty });
      }
      if (!free.length) continue;
      const qty = round3(free.reduce((n, s) => n + s.qty, 0));
      line.stockQty = round3(Math.max((line.stockQty || 0) - qty, 0));
      line.stockSources = keep;
      po.stockAdjustments.push({
        adjId: crypto.randomUUID(), kind: 'Update', rowId: line.rowId, buyer: po.customer, articleCode: line.articleCode,
        season: line.season, styleNo: line.styleNo, modelCode: line.modelCode, materialName: line.materialName,
        requiredQty: line.requiredQty, adjustedQty: -qty, newPoQty: line.qty, at: new Date(), by: by?.username || '',
      });
      jobs.push({ free, ctx: { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: line.rowId, styleNo: line.styleNo, modelCode: line.modelCode, season: line.season } });
    }
    if (!jobs.length) continue;
    await po.save();
    for (const j of jobs) await unreserve(j.free, j.ctx, 'Season completed: unused booking released');
  }
}

/* ---------- pool calculation ---------- */

/** Set of "STYLE|MODEL|SEASON" whose season is completed. */
async function completedSet(keys, { session = null } = {}) {
  const unique = new Map();
  for (const k of keys) {
    if (!norm(k.styleNo) || !norm(k.season)) continue;
    unique.set(styleKeyOf(k), {
      styleNo: norm(k.styleNo),
      modelCode: norm(k.modelCode),
      season: norm(k.season),
    });
  }
  if (!unique.size) return new Set();
  const q = DevelopmentBom.find({
    $or: [...unique.values()],
    seasonCompletedAt: { $ne: null },
  })
    .select('styleNo modelCode season');
  if (session) q.session(session);
  const boms = await q.lean();
  return new Set(boms.map((b) => styleKeyOf(b)));
}

// forRequisition: CAD of the same style + model + season may use ALL of its own stock left,
// including what was received against its active POs.
function buildPool(k, docs, completed, poTotals, { forRequisition = false } = {}) {
  const key = {
    styleNo: norm(k.styleNo),
    modelCode: norm(k.modelCode),
    season: norm(k.season),
    articleCode: norm(k.articleCode),
  };
  const myStyleKey = styleKeyOf(key);
  const ownCompleted = completed.has(myStyleKey);
  const ownDoc =
    docs.find((d) => styleKeyOf(d) === myStyleKey && norm(d.articleCode) === key.articleCode) || null;
  const own = ownCompleted ? null : ownDoc;

  const released = docs
    .filter((d) => norm(d.articleCode) === key.articleCode && completed.has(styleKeyOf(d)) && (d.receivedQty || 0) + (d.adjustQty || 0) > 0)
    .sort((a, b) => (seasonRank(a.season) ?? 0) - (seasonRank(b.season) ?? 0) || styleKeyOf(a).localeCompare(styleKeyOf(b)))
    .map((d) => ({ doc: d, left: Math.max(leftOf(d), 0) }));

  // Own open-season stock that came in against an active PO is already counted in that
  // PO's ordered qty. Only genuine free stock (surplus) is available for a new PO.
  const committed = own && !forRequisition ? committedReceivedOf(poTotals, poolKeyOf(own)) : 0;
  const ownAvailable = own ? round3(Math.max(leftOf(own) - committed, 0)) : 0;
  const releasedAvailable = round3(released.reduce((n, r) => n + Math.max(r.left, 0), 0));
  const available = round3(ownAvailable + releasedAvailable);
  const poolTotal = round3(
    (own ? (own.receivedQty || 0) + (own.adjustQty || 0) : 0) + released.reduce((n, r) => n + (r.doc.receivedQty || 0) + (r.doc.adjustQty || 0), 0)
  );
  return {
    articleCode: key.articleCode,
    styleNo: key.styleNo,
    modelCode: key.modelCode,
    season: key.season,
    own,
    released,
    ownAvailable,
    releasedAvailable,
    available,
    poolTotal,
    previouslyAdjusted: round3(Math.max(poolTotal - available, 0)),
  };
}

/** Plain numbers only (safe to send to the browser or store in history). */
const summary = (p) => ({
  articleCode: p.articleCode,
  season: p.season,
  ownAvailable: p.ownAvailable,
  releasedAvailable: p.releasedAvailable,
  available: p.available,
  poolTotal: p.poolTotal,
  previouslyAdjusted: p.previouslyAdjusted,
});

/** keys: [{ styleNo, modelCode, season, articleCode }] -> Map(poolKey -> pool). One query for all. */
async function poolsFor(keys, options) {
  const list = keys
    .map((k) => ({
      styleNo: norm(k.styleNo),
      modelCode: norm(k.modelCode),
      season: norm(k.season),
      articleCode: norm(k.articleCode),
    }))
    .filter((k) => k.articleCode && k.season);
  const codes = [...new Set(list.map((k) => k.articleCode))];
  const docs = codes.length
    ? await DevelopmentMaterialStock.find({ articleCode: { $in: codes }, styleNo: { $exists: true, $ne: '' } })
        .select('-ledger')
        .lean()
    : [];
  const completed = await completedSet([...list, ...docs]);
  const poTotals = await activePoTotals();
  const booked = options?.forRequisition ? await bookedSources(list) : new Map();
  const out = new Map();
  for (const k of list) {
    const id = poolKeyOf(k);
    if (out.has(id)) continue;
    const articleDocs = docs.filter((d) => norm(d.articleCode) === k.articleCode);
    const pool = buildPool(k, articleDocs, completed, poTotals, options);
    const mine = round3((booked.get(id) || []).reduce((n, x) => n + x.free, 0));
    pool.available = round3(pool.available + mine);
    out.set(id, pool);
  }
  return out;
}

async function getPool(key, options) {
  const k = {
    styleNo: norm(key.styleNo),
    modelCode: norm(key.modelCode),
    season: norm(key.season),
    articleCode: norm(key.articleCode),
  };
  const pools = await poolsFor([k], options);
  return pools.get(poolKeyOf(k));
}

/* ---------- atomic reserve / unreserve ---------- */

async function tryReserve(id, bucket, take, ctx) {
  const field = bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
  const avail = {
    $subtract: [
      {
        $subtract: [
          {
            $subtract: [
              { $add: [{ $ifNull: ['$receivedQty', 0] }, { $ifNull: ['$adjustQty', 0] }] },
              { $ifNull: ['$reservedQty', 0] },
            ],
          },
          { $ifNull: ['$releasedUsedQty', 0] },
        ],
      },
      { $ifNull: ['$requisitionUsedQty', 0] },
    ],
  };
  // The guard and the increment are ONE atomic operation: two POs can never take the same stock.
  return DevelopmentMaterialStock.findOneAndUpdate(
    { _id: id, $expr: { $gte: [avail, round3(take - EPS)] } },
    { $inc: { [field]: take }, $push: { ledger: ledgerEntry('Reserve', bucket, take, ctx) } },
    { new: true }
  ).lean();
}

/**
 * Reserves up to `want` for key = { styleNo, modelCode, season, articleCode }:
 * own material first (not completed), then material of completed seasons (any season).
 * strict = true: all or nothing (everything is rolled back and a 409 is thrown).
 * Returns { qty, sources: [{ stockId, bucket, qty }] }.
 */
async function reserve(key, want, ctx, { strict = false } = {}) {
  const k = {
    styleNo: norm(key.styleNo),
    modelCode: norm(key.modelCode),
    season: norm(key.season),
    articleCode: norm(key.articleCode),
  };
  let left = round3(want);
  const sources = [];

  for (let i = 0; i < 30 && left > EPS; i += 1) {
    const pool = await getPool(k);
    let target = null;
    let bucket = '';
    let avail = 0;
    if (pool.own && pool.ownAvailable > EPS) {
      target = pool.own;
      bucket = 'Own';
      avail = pool.ownAvailable;
    } else {
      const r = pool.released.find((x) => x.left > EPS);
      if (r) {
        target = r.doc;
        bucket = 'Released';
        avail = r.left;
      }
    }
    if (!target) break;

    const take = round3(Math.min(left, avail));
    const ok = await tryReserve(target._id, bucket, take, { ...ctx, season: k.season });
    if (!ok) continue; // somebody else took it first: look again
    left = round3(left - take);
    const same = sources.find((x) => x.stockId === String(target._id) && x.bucket === bucket);
    if (same) same.qty = round3(same.qty + take);
    else sources.push({ stockId: String(target._id), bucket, qty: take });
  }

  const got = round3(round3(want) - left);
  if (strict && left > EPS) {
    await unreserve(sources, ctx, 'Rollback: not enough stock');
    throw new HttpError(
      409,
      `Stock of article ${k.articleCode} (${k.styleNo} / ${k.modelCode} / ${k.season}) changed: only ${got} of ${round3(want)} could be reserved. Reload and try again.`
    );
  }
  return { qty: got, sources };
}

/** Returns reserved stock to its pool (newest source first). Ledger gets an Unreserve entry. */
async function unreserve(sources, ctx, note) {
  for (const src of [...(sources || [])].reverse()) {
    const qty = round3(src.qty);
    if (qty <= EPS) continue;
    const field = src.bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
    const doc = await DevelopmentMaterialStock.findOneAndUpdate(
      { _id: src.stockId, [field]: { $gte: round3(qty - EPS) } },
      { $inc: { [field]: -qty }, $push: { ledger: ledgerEntry('Unreserve', src.bucket, qty, { ...ctx, note: note || ctx.note }) } },
      { new: true }
    ).lean();
    if (!doc) {
      throw new HttpError(500, 'Stock ledger mismatch while returning stock. Nothing was lost; contact the administrator.');
    }
  }
}

/** Stock a CAD requisition of this style record can use (own stock + completed seasons). */
async function poolAvailable(key) {
  const pool = await getPool(key, { forRequisition: true });
  return pool ? round3(pool.available) : 0;
}

/**
 * Deduct `want` of one article code (own style stock first, including received qty of its
 * active POs, then completed seasons in season order), incrementing requisitionUsedQty.
 * Throws when less than `want` is available; rolls back its own deduction before throwing.
 */
async function deductRequisitionPool(key, want, ctx, { session = null } = {}) {
  const k = {
    styleNo: norm(key.styleNo),
    modelCode: norm(key.modelCode),
    season: norm(key.season),
    articleCode: norm(key.articleCode),
  };
  const wantQty = round3(want);
  if (!(wantQty > EPS)) return { qty: 0, sources: [] };

  const q = DevelopmentMaterialStock.find({ articleCode: k.articleCode, styleNo: { $exists: true, $ne: '' } }).select('-ledger');
  if (session) q.session(session);
  const docs = await q.lean();
  // Ask about every style that holds this article, not only the requesting one.
  const completed = await completedSet([...docs, k], { session });

  const ownDoc = docs.find((d) => styleKeyOf(d) === styleKeyOf(k)) || null;
  const candidates = [];
  if (ownDoc) {
    const cap = Math.max(leftOf(ownDoc), 0);
    if (cap > EPS) candidates.push({ doc: ownDoc, capacity: round3(cap) });
  }
  const released = docs
    .filter((d) => completed.has(styleKeyOf(d)) && styleKeyOf(d) !== styleKeyOf(k))
    .sort((a, b) => (seasonRank(a.season) ?? 0) - (seasonRank(b.season) ?? 0) || styleKeyOf(a).localeCompare(styleKeyOf(b)))
    .map((d) => ({ doc: d, capacity: round3(Math.max(leftOf(d), 0)) }))
    .filter((c) => c.capacity > EPS);
  candidates.push(...released);

  let left = wantQty;
  const sources = [];
  let committed = committedReceivedOf(await activePoTotals(), poolKeyOf(k));
  // 1. stock already booked for this style record, 2. free stock
  const mine = (await bookedSources([k], session)).get(poolKeyOf(k)) || [];
  for (const b of mine) {
    if (left <= EPS) break;
    const take = round3(Math.min(left, b.free));
    if (!(await useBooked(b, take, { ...ctx, ...k }, session))) continue;
    left = round3(left - take);
    sources.push({ stockId: b.stockId, qty: take, bucket: b.bucket, poId: b.poId, rowId: b.rowId });
  }
  for (const c of candidates) {
    while (left > EPS && c.capacity > EPS) {
      const take = round3(Math.min(left, c.capacity));
      // Atomic guard: what is left in the database right now must still cover `take`.
      const guard = {
        _id: c.doc._id,
        $expr: {
          $gte: [
            {
              $subtract: [
                { $add: [{ $ifNull: ['$receivedQty', 0] }, { $ifNull: ['$adjustQty', 0] }] },
                {
                  $add: [
                    { $ifNull: ['$reservedQty', 0] },
                    { $ifNull: ['$releasedUsedQty', 0] },
                    { $ifNull: ['$requisitionUsedQty', 0] },
                  ],
                },
              ],
            },
            round3(take - EPS),
          ],
        },
      };
      const update = {
        $inc: { requisitionUsedQty: take },
        $push: { ledger: ledgerEntry('Requisition', '', take, { ...ctx, styleNo: k.styleNo, modelCode: k.modelCode, season: k.season, note: ctx?.note || '' }) },
      };
      const opts = { new: true };
      if (session) opts.session = session;
      const updated = await DevelopmentMaterialStock.findOneAndUpdate(guard, update, opts).lean();
      if (!updated) break;
      left = round3(left - take);
      c.capacity = round3(c.capacity - take);
      const same = sources.find((s) => !s.bucket && s.stockId === String(c.doc._id));
      const external = styleKeyOf(c.doc) !== styleKeyOf(k);
      const fromPo = external ? 0 : round3(Math.min(take, committed)); // own PO material is used first
      committed = round3(committed - fromPo);
      const fromFree = external ? 0 : round3(take - fromPo);
      if (same) {
        same.qty = round3(same.qty + take);
        same.fromFree = round3((same.fromFree || 0) + fromFree);
      } else sources.push({ stockId: String(c.doc._id), qty: take, external, fromFree });
    }
    if (left <= EPS) break;
  }

  const got = round3(wantQty - left);
  if (got + EPS < wantQty) {
    await undoDeduction(sources, { ...ctx, ...k }, session);
    throw new HttpError(409, `Not enough stock for article ${k.articleCode}: only ${got} of ${wantQty} available. Nothing was deducted.`);
  }
  return { qty: got, sources };
}

/* ---------- HTTP: search style record, see its materials, complete season ---------- */

/** GET /stock/records?styleNo=&modelCode=&season=  — style records with their stock summary. */
async function listStockRecords(req, res, next) {
  try {
    await syncStockFromReceipts();
    const rx = (v) => new RegExp(escapeRe(String(v || '').trim()), 'i');
    const filter = {};
    if (req.query.styleNo) filter.styleNo = rx(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = rx(req.query.modelCode);
    if (req.query.season) filter.season = rx(req.query.season);

    const boms = await DevelopmentBom.find(filter).sort({ styleNo: 1, modelCode: 1, season: 1 }).limit(500).lean();
    const styleNos = [...new Set(boms.map((b) => norm(b.styleNo)))];
    const docs = styleNos.length
      ? await DevelopmentMaterialStock.find({ styleNo: { $in: styleNos } }).select('-ledger').lean()
      : [];
    const completed = new Set(boms.filter((b) => b.seasonCompletedAt).map((b) => styleKeyOf(b)));
    const poTotals = await activePoTotals();

    const records = boms.map((b) => {
      const myKey = styleKeyOf(b);
      const myDocs = docs.filter((d) => styleKeyOf(d) === myKey);
      const articles = [...new Set(b.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
      const stockOf = (a) => myDocs.find((d) => norm(d.articleCode) === a);
      let receivedQty = 0;
      let reservedQty = 0;
      let availableQty = 0;
      for (const a of articles) {
        const d = stockOf(a);
        if (!d) continue;
        receivedQty += d.receivedQty || 0;
        reservedQty += d.reservedQty || 0;
        availableQty += freeLeftOf(d, completed, poTotals);
      }
      return {
        bomNo: b.bomNo || bomNoOf(b.styleNo, b.modelCode, b.season),
        styleNo: b.styleNo,
        modelCode: b.modelCode,
        season: b.season,
        completed: Boolean(b.seasonCompletedAt),
        completedAt: b.seasonCompletedAt || null,
        materialCount: b.rows.length,
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
        availableQty: round3(availableQty),
      };
    });
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/** GET /stock/materials?styleNo=&modelCode=&season= — all material of one style record. */
async function listStockMaterials(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    await syncStockFromReceipts();
    const bom = await DevelopmentBom.findOne({ styleNo, modelCode, season }).lean();
    if (!bom) throw new HttpError(404, 'No style record found for this style no, model and season.');
    const docs = await DevelopmentMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const docOf = (a) => docs.find((d) => norm(d.articleCode) === norm(a)) || null;
    const completed = new Set(bom.seasonCompletedAt ? [styleKeyOf(bom)] : []);
    const poTotals = await activePoTotals();

    // PO-wise receiving balances of this exact style + model + season, grouped by article code.
    const pos = await DevelopmentPurchaseOrder.find({
      orderType: { $ne: 'Bulk' },
      status: 'Active',
      'lines.styleNo': bom.styleNo,
      'lines.modelCode': bom.modelCode,
      'lines.season': bom.season,
    })
      .select('poNo supplier orderDate lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts.rowId receipts.qty receipts.voided')
      .sort({ createdAt: 1 })
      .lean();
    const poByArticle = new Map();
    const poOf = (a) => {
      const code = norm(a);
      if (!poByArticle.has(code)) poByArticle.set(code, { poQty: 0, poReceivedQty: 0, remainingToReceiveQty: 0, previousPos: [] });
      return poByArticle.get(code);
    };
    for (const po of pos) {
      const receivedByRow = new Map();
      for (const r of po.receipts || []) {
        if (r.voided || !(Number(r.qty) > 0)) continue;
        receivedByRow.set(r.rowId, round3((receivedByRow.get(r.rowId) || 0) + Number(r.qty)));
      }
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        if (norm(l.styleNo) !== styleNo || norm(l.modelCode) !== modelCode || norm(l.season) !== season) continue;
        const qty = round3(l.qty);
        const got = receivedByRow.get(l.rowId) || 0;
        const remaining = round3(Math.max(qty - got, 0));
        const bucket = poOf(l.articleCode);
        bucket.poQty = round3(bucket.poQty + qty);
        bucket.poReceivedQty = round3(bucket.poReceivedQty + got);
        bucket.remainingToReceiveQty = round3(bucket.remainingToReceiveQty + remaining);
        bucket.previousPos.push({
          poId: String(po._id),
          poNo: po.poNo,
          orderDate: po.orderDate || null,
          supplier: po.supplier || '',
          styleNo: l.styleNo,
          modelCode: l.modelCode,
          season: l.season,
          articleCode: l.articleCode,
          materialName: l.materialName || '',
          unit: l.unit || '',
          qty,
          receivedQty: got,
          remainingQty: remaining,
          overQty: round3(Math.max(got - qty, 0)),
        });
      }
    }
    for (const bucket of poByArticle.values()) bucket.previousPos.sort((a, b) => String(a.poNo).localeCompare(String(b.poNo)));

    const usage = await stockUsageOf(bom, docs);

    const materials = bom.rows.map((r) => {
      const d = norm(r.articleCode) ? docOf(r.articleCode) : null;
      const po = norm(r.articleCode) ? poOf(r.articleCode) : { poQty: 0, poReceivedQty: 0, remainingToReceiveQty: 0, previousPos: [] };
      return {
        rowId: r.rowId,
        category: r.category,
        materialName: r.materialName,
        articleCode: r.articleCode || '',
        unit: r.unit,
        receivedQty: round3(d?.receivedQty || 0),
        onHandQty: round3((d?.receivedQty || 0) + (d?.adjustQty || 0) - (d?.requisitionUsedQty || 0)),
        reservedQty: round3(d?.reservedQty || 0),
        availableQty: d ? freeLeftOf(d, completed, poTotals) : 0,
        poQty: po.poQty,
        poReceivedQty: po.poReceivedQty,
        remainingToReceiveQty: po.remainingToReceiveQty,
        previousPos: po.previousPos,
        ...usage(r.articleCode),
      };
    });

    const articles = [...new Set(bom.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
    let receivedQty = 0;
    let reservedQty = 0;
    let availableQty = 0;
    let poQty = 0;
    let poReceivedQty = 0;
    let remainingToReceiveQty = 0;
    for (const a of articles) {
      const d = docOf(a);
      const po = poOf(a);
      poQty = round3(poQty + po.poQty);
      poReceivedQty = round3(poReceivedQty + po.poReceivedQty);
      remainingToReceiveQty = round3(remainingToReceiveQty + po.remainingToReceiveQty);
      if (!d) continue;
      receivedQty += d.receivedQty || 0;
      reservedQty += d.reservedQty || 0;
      availableQty += freeLeftOf(d, completed, poTotals);
    }

    res.json({
      bomNo: bom.bomNo || bomNoOf(bom.styleNo, bom.modelCode, bom.season),
      styleNo: bom.styleNo,
      modelCode: bom.modelCode,
      season: bom.season,
      completed: Boolean(bom.seasonCompletedAt),
      completedAt: bom.seasonCompletedAt || null,
      materials,
      totals: {
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
        availableQty: round3(availableQty),
        poQty: round3(poQty),
        poReceivedQty: round3(poReceivedQty),
        remainingToReceiveQty: round3(remainingToReceiveQty),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Simple stock numbers of one style record, per article code:
 *   receivedQty + adjustQty - issuedQty - otherBookedQty = leftQty
 *   canIssueQty = leftQty + bookedFromOthersQty (booked here, not yet issued) + freeFromOthersQty (completed seasons)
 *   usedBy      = the PO bookings and approved requisitions that took THIS record's stock
 */
async function stockUsageOf(bom, docs) {
  const me = styleKeyOf(bom);
  const codes = [...new Set(bom.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
  const ids = docs.map((d) => String(d._id));
  const [pos, reqs, same, booked] = await Promise.all([
    DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.stockSources.stockId': { $in: ids } })
      .select('poNo lines').sort({ createdAt: 1 }).lean(),
    MaterialRequisition.find({ status: 'Approved', 'approval.deductions.sources.stockId': { $in: ids } })
      .select('requisitionNo styleNo modelCode season approval.deductions').lean(),
    DevelopmentMaterialStock.find({ articleCode: { $in: codes } }).select('-ledger').lean(),
    bookedSources(codes.map((articleCode) => ({ styleNo: bom.styleNo, modelCode: bom.modelCode, season: bom.season, articleCode }))),
  ]);
  const completed = await completedSet(same);

  return (articleCode) => {
    const code = norm(articleCode);
    const doc = docs.find((d) => code && norm(d.articleCode) === code);
    const id = doc ? String(doc._id) : '';
    const usedBy = [];
    let otherBooked = 0;
    for (const po of pos) {
      for (const l of po.lines) {
        for (const s of l.stockSources || []) {
          if (s.stockId !== id) continue;
          if (styleKeyOf(l) !== me) otherBooked += Math.max(s.qty - (s.usedQty || 0), 0);
          usedBy.push({ type: 'PO', no: po.poNo, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, qty: round3(s.qty), issuedQty: round3(s.usedQty || 0) });
        }
      }
    }
    for (const q of reqs) {
      const qty = (q.approval?.deductions || []).flatMap((d) => d.sources || []).reduce((n, s) => (s.stockId === id ? n + s.qty : n), 0);
      if (qty > EPS) usedBy.push({ type: 'Requisition', no: q.requisitionNo, styleNo: q.styleNo, modelCode: q.modelCode, season: q.season, qty: round3(qty) });
    }
    const free = same
      .filter((d) => norm(d.articleCode) === code && styleKeyOf(d) !== me && completed.has(styleKeyOf(d)))
      .reduce((n, d) => n + Math.max(leftOf(d), 0), 0);
    // Stock this style already booked from other records is also its own to issue.
    const mine = (booked.get(poolKeyOf({ ...bom, articleCode: code })) || [])
      .reduce((n, b) => (ids.includes(String(b.stockId)) ? n : n + b.free), 0);

    const receivedQty = round3(doc?.receivedQty || 0);
    const adjustQty = round3(doc?.adjustQty || 0);
    const issuedQty = round3(doc?.requisitionUsedQty || 0);
    const otherBookedQty = round3(otherBooked);
    const leftQty = round3(receivedQty + adjustQty - issuedQty - otherBookedQty);
    const bookedFromOthersQty = round3(mine);
    const freeFromOthersQty = round3(free);
    return { receivedQty, adjustQty, issuedQty, otherBookedQty, leftQty, bookedFromOthersQty, freeFromOthersQty, canIssueQty: round3(Math.max(leftQty, 0) + mine + free), usedBy };
  };
}

/**
 * GET /stock/by-article — stock grouped by article code.
 * allocatedQty = received material of open seasons (kept for that season).
 * freeQty      = material of completed seasons still free to use in any season.
 */
async function listStockByArticle(req, res, next) {
  try {
    await syncStockFromReceipts();
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active' })
      .select('poNo supplier orderDate status lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts.rowId receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided')
      .sort({ createdAt: 1 })
      .lean();

    // One row = one PO + one exact Style + Model + Season + Article Code. Balances of different
    // POs / styles / models / seasons are never added into one row.
    const rows = [];
    const rowByKey = new Map();
    const receivedByPool = new Map();
    const poQtyByPool = new Map();

    for (const po of pos) {
      const receivedByRow = new Map();
      for (const r of po.receipts || []) {
        if (r.voided || !(Number(r.qty) > 0)) continue;
        receivedByRow.set(r.rowId, round3((receivedByRow.get(r.rowId) || 0) + Number(r.qty)));
        if (norm(r.articleCode)) {
          const pk = poolKeyOf(r);
          receivedByPool.set(pk, round3((receivedByPool.get(pk) || 0) + Number(r.qty)));
        }
      }
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        const qty = round3(l.qty);
        const got = receivedByRow.get(l.rowId) || 0;
        const remaining = round3(Math.max(qty - got, 0));
        const pk = poolKeyOf(l);
        poQtyByPool.set(pk, round3((poQtyByPool.get(pk) || 0) + qty));
        const key = `${po._id}|${pk}`;
        let row = rowByKey.get(key);
        if (!row) {
          row = {
            key,
            poolKey: pk,
            articleCode: l.articleCode,
            styleNo: l.styleNo,
            modelCode: l.modelCode,
            season: l.season,
            poId: String(po._id),
            poNo: po.poNo,
            orderDate: po.orderDate || null,
            supplier: po.supplier || '',
            poQty: 0,
            receivedQty: 0,
            remainingQty: 0,
            overQty: 0,
            availableStock: 0,
          };
          rowByKey.set(key, row);
          rows.push(row);
        }
        row.poQty = round3(row.poQty + qty);
        row.receivedQty = round3(row.receivedQty + got);
        row.remainingQty = round3(row.remainingQty + remaining);
        row.overQty = round3(row.overQty + Math.max(got - qty, 0));
      }
    }

    const docs = await DevelopmentMaterialStock.find({ styleNo: { $exists: true, $ne: '' }, articleCode: { $exists: true, $ne: '' } })
      .select('-ledger')
      .lean();
    const completed = await completedSet(docs);
    const usage = await requisitionUsage();
    const availableByPool = new Map();
    const docByPool = new Map();
    for (const d of docs) {
      if (!norm(d.articleCode)) continue;
      const pk = poolKeyOf(d);
      if (!docByPool.has(pk)) docByPool.set(pk, d);
      const left = Math.max(leftOf(d), 0);
      let available = 0;
      if (completed.has(styleKeyOf(d))) {
        available = round3(left);
      } else {
        const committed = committedReceivedOf({ poQty: poQtyByPool, received: receivedByPool, usage }, pk);
        available = round3(Math.max(left - committed, 0));
      }
      if (available > EPS) availableByPool.set(pk, round3((availableByPool.get(pk) || 0) + available));
    }

    const poolsWithRows = new Set(rows.map((r) => r.poolKey));
    for (const [pk, d] of docByPool) {
      const available = availableByPool.get(pk) || 0;
      if (!poolsWithRows.has(pk) && available > EPS) {
        rows.push({
          key: `stock|${pk}`,
          poolKey: pk,
          articleCode: d.articleCode,
          styleNo: d.styleNo,
          modelCode: d.modelCode,
          season: d.season,
          poId: '',
          poNo: '',
          orderDate: null,
          supplier: '',
          poQty: 0,
          receivedQty: 0,
          remainingQty: 0,
          overQty: 0,
          availableStock: 0,
        });
      }
    }

    for (const row of rows) row.availableStock = availableByPool.get(row.poolKey) || 0;
    rows.sort(
      (a, b) =>
        String(a.articleCode).localeCompare(String(b.articleCode)) ||
        String(a.styleNo).localeCompare(String(b.styleNo)) ||
        String(a.modelCode).localeCompare(String(b.modelCode)) ||
        String(a.season).localeCompare(String(b.season)) ||
        String(a.poNo).localeCompare(String(b.poNo))
    );
    res.json({ rows });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /stock/complete-season  body: { styleNo, modelCode, season }
 * Completes the season of one style + model: all its material becomes free to use in any season.
 * Repeating this is harmless.
 */
async function completeSeason(req, res, next) {
  try {
    const styleNo = norm(req.body.styleNo);
    const modelCode = norm(req.body.modelCode);
    const season = norm(req.body.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    const bom = await DevelopmentBom.findOne({ styleNo, modelCode, season });
    if (!bom) throw new HttpError(404, 'No style record found for this style no, model and season.');
    if (!bom.seasonCompletedAt && !req.body.force) {
      const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.styleNo': styleNo }).lean();
      const pending = pos.filter((po) => po.lines.some((l) => styleKeyOf(l) === styleKeyOf(bom) &&
        l.qty - (po.receipts || []).filter((r) => !r.voided && r.rowId === l.rowId).reduce((n, r) => n + r.qty, 0) > EPS));
      if (pending.length) throw new HttpError(409, `Material is still to receive on ${pending.map((p) => p.poNo).join(', ')}.`);
    }
    if (!bom.seasonCompletedAt) {
      bom.seasonCompletedAt = new Date();
      await bom.save();
    }
    await releaseBookings({ styleNo, modelCode, season }, whoIs(req.currentUser));

    await syncStockFromReceipts();
    const docs = await DevelopmentMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const availableQty = round3(docs.reduce((n, d) => n + Math.max(leftOf(d), 0), 0));
    res.json({
      styleNo,
      modelCode,
      season,
      completedAt: bom.seasonCompletedAt,
      availableQty,
      materials: docs
        .filter((d) => leftOf(d) > EPS)
        .map((d) => ({ articleCode: d.articleCode, availableQty: round3(Math.max(leftOf(d), 0)) })),
    });
  } catch (error) {
    next(error);
  }
}

/* ---------- opening stock / corrections, reopen season ---------- */

/** POST /stock/adjust  body: { styleNo, modelCode, season, articleCode, qty (+ or -), reason } */
async function adjustStock(req, res, next) {
  try {
    const key = { styleNo: norm(req.body.styleNo), modelCode: norm(req.body.modelCode), season: norm(req.body.season), articleCode: norm(req.body.articleCode) };
    const qty = round3(Number(req.body.qty));
    const reason = String(req.body.reason || '').trim();
    if (!qty) throw new HttpError(400, 'Enter a quantity (+ to add, - to remove).');
    if (!reason) throw new HttpError(400, 'Enter the reason.');
    const bom = await DevelopmentBom.findOne({ styleNo: key.styleNo, modelCode: key.modelCode, season: key.season }).lean();
    if (!bom?.rows.some((r) => norm(r.articleCode) === key.articleCode)) throw new HttpError(404, 'This article code is not in the BOM of this style.');
    await syncStockFromReceipts();
    const doc = await DevelopmentMaterialStock.findOne(key).select('-ledger').lean();
    const left = doc ? leftOf(doc) : 0;
    if (qty < 0 && -qty > left + EPS) throw new HttpError(409, `Only ${left} is unused, so ${-qty} cannot be removed.`);
    const entry = ledgerEntry('Adjust', '', qty, { ...key, by: whoIs(req.currentUser), note: reason.slice(0, 200) });
    await DevelopmentMaterialStock.updateOne(key, { $inc: { adjustQty: qty }, $push: { ledger: entry } }, { upsert: true });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

/** POST /stock/reopen-season — only while no booking or other style depends on this stock. */
async function reopenSeason(req, res, next) {
  try {
    const key = { styleNo: norm(req.body.styleNo), modelCode: norm(req.body.modelCode), season: norm(req.body.season) };
    const docs = await DevelopmentMaterialStock.find(key).lean();
    const taken = docs.some((d) => d.releasedUsedQty > EPS);
    // Also check the real records: another style's PO booking or requisition on this stock.
    const ids = docs.map((d) => String(d._id));
    const [bookedElsewhere, usedElsewhere] = await Promise.all([
      DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.stockSources.stockId': { $in: ids } }).select('lines').lean()
        .then((pos) => pos.some((po) => po.lines.some((l) => styleKeyOf(l) !== styleKeyOf(key) && (l.stockSources || []).some((s) => ids.includes(s.stockId))))),
      MaterialRequisition.exists({ status: 'Approved', 'approval.deductions.sources': { $elemMatch: { stockId: { $in: ids }, external: true } } }),
    ]);
    if (taken || bookedElsewhere || usedElsewhere) throw new HttpError(409, 'Stock of this season is already booked or used, so it cannot be reopened.');
    await DevelopmentBom.updateOne(key, { $set: { seasonCompletedAt: null } });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
    // used by poController / receivingController / requisitionController
  leftOf,
  seasonRank,
  poolKeyOf,
  syncStockFromReceipts,
  getPool,
  poolsFor,
  poolAvailable,
  deductRequisitionPool,
  undoDeduction,
  summary,
  reserve,
  unreserve,
  releaseBookings,
  // routes
  listStockRecords,
  listStockMaterials,
  listStockByArticle,
  completeSeason: locked(completeSeason),
  adjustStock: locked(adjustStock),
  reopenSeason: locked(reopenSeason),
};