/**
 * backend/controllers/DevelopmentControllers/requirements.js
 *
 * Shared calculations for the BOM, Purchase Order and Order Tracking screens.
 *
 *   Required Qty    = Consumption x Sample qty x (1 + Wastage% / 100), rounded UP to a whole number
 *                     (10.0 -> 10, 10.2 -> 11)
 *   Stock Qty       = stock already in the store for this material (BOM row `stockQty`,
 *                     edited ONLY on the Material Purchase Orders page)
 *   Need to Order   = max(Required Qty - Stock Qty, 0)
 *   Ordered Qty     = sum of that BOM row's qty on all ACTIVE purchase orders
 *   Remaining Qty   = Need to Order - Ordered Qty
 *   pos             = the same Ordered Qty split by PO: [{ poNo, qty }] (ACTIVE POs only)
 *
 * One BOM belongs to ONE style record (style no + model code + season), so
 * "Sample qty" is simply the orderQty of that style record.
 *
 * Nothing calculated is stored on the BOM. Only the stock qty (an input) and PO lines are stored.
 */

const crypto = require('crypto');
const { DevelopmentStyle, DevelopmentBom, DevelopmentPurchaseOrder, MaterialRequisition } = require('../../models/model');

const EPS = 0.0005;
const norm = (v) => String(v || '').trim().toUpperCase();
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const keyOf = (styleNo, modelCode, season) => `${norm(styleNo)}|${norm(modelCode)}|${norm(season)}`;
/** BOM number of a development BOM: BOM-<style no>-<model no>-<season>. */
const bomNoOf = (styleNo, modelCode, season) =>
  `BOM-${norm(styleNo)}-${norm(modelCode)}-${norm(season).replace(/\s+/g, '-')}`;

/** Required before rounding (3 decimals). Bulk (MC) pages still use this value. */
const calcRequiredExact = (row, orderQty) =>
  round3((Number(row.consumption) || 0) * (Number(orderQty) || 0) * (1 + (Number(row.wastage) || 0) / 100));

/** Required Qty = Consumption x Sample qty x (1 + Wastage% / 100), rounded UP to a whole number. */
const calcRequired = (row, orderQty) => Math.ceil(calcRequiredExact(row, orderQty));

/** Need to Order = Required - Stock, never below 0. */
const calcNeed = (requiredQty, stockQty) => round3(Math.max((Number(requiredQty) || 0) - (Number(stockQty) || 0), 0));

/** "PO-1, PO-2, PO-3 +4 more" for error messages. */
const fmtList = (items, max = 5) => items.slice(0, max).join(', ') + (items.length > max ? ` +${items.length - max} more` : '');

/** Sample qty per style no + model code + season. `filter` is a Style query. */
async function styleTotals(filter = {}) {
  const styles = await DevelopmentStyle.find(filter).select('styleNo modelCode season orderQty').lean();
  const map = new Map();
  for (const s of styles) {
    const k = keyOf(s.styleNo, s.modelCode, s.season);
    const g = map.get(k) || { styleNo: norm(s.styleNo), modelCode: norm(s.modelCode), season: norm(s.season), orderQty: 0 };
    g.orderQty += Number(s.orderQty) || 0;
    map.set(k, g);
  }
  return map;
}

const useKey = (k) => `${keyOf(k.styleNo, k.modelCode, k.season)}|${norm(k.articleCode)}`;

/**
 * What approved CAD requisitions took without a booking, per style + model + season + article:
 *   fromPo  = material received against this style's own POs (already counted as ordered)
 *   covered = free stock (own surplus / opening stock, or other styles) - no need to buy it
 * Booked stock is not counted here, it is already in the PO line `stockQty`.
 */
async function requisitionUsage(filter = {}) {
  const out = new Map();
  const list = await MaterialRequisition.find({ ...filter, status: 'Approved' })
    .select('styleNo modelCode season approval.deductions')
    .lean();
  for (const q of list) {
    for (const d of q.approval?.deductions || []) {
      const k = useKey({ ...q, articleCode: d.articleCode });
      const u = out.get(k) || { fromPo: 0, covered: 0 };
      for (const s of d.sources || []) {
        if (s.bucket) continue;
        if (s.external) u.covered = round3(u.covered + s.qty);
        else {
          const fromFree = Number(s.fromFree) || 0; // older approvals have no split: all from PO material
          u.covered = round3(u.covered + fromFree);
          u.fromPo = round3(u.fromPo + s.qty - fromFree);
        }
      }
      out.set(k, u);
    }
  }
  return out;
}

/** rowId -> qty of this BOM covered by requisitions (shared once between rows of the same article). */
function coveredByRow(bom, orderQty, booked, ordered, usage) {
  const left = new Map();
  const out = new Map();
  for (const r of bom.rows) {
    if (!norm(r.articleCode)) continue;
    const k = useKey({ ...bom, articleCode: r.articleCode });
    if (!left.has(k)) left.set(k, usage.get(k)?.covered || 0);
    const room = Math.max(calcRequired(r, orderQty) - (booked.get(r.rowId) || 0) - (ordered.get(r.rowId) || 0), 0);
    const take = round3(Math.min(room, left.get(k)));
    left.set(k, round3(left.get(k) - take));
    out.set(r.rowId, take);
  }
  return out;
}

/** rowId -> total qty on active Development POs. */
async function orderedByRow(rowIds) {
  const ids = rowIds.filter(Boolean);
  if (!ids.length) return new Map();
  const agg = await DevelopmentPurchaseOrder.aggregate([
    { $match: { status: 'Active', orderType: { $ne: 'Bulk' }, 'lines.rowId': { $in: ids } } },
    { $unwind: '$lines' },
    { $match: { 'lines.rowId': { $in: ids } } },
    { $group: { _id: '$lines.rowId', qty: { $sum: '$lines.qty' } } },
  ]);
  return new Map(agg.map((a) => [a._id, round3(a.qty)]));
}

/**
 * rowId -> active Development PO lines of that BOM row, each with its own receiving balance:
 * [{ poId, poNo, orderDate, supplier, qty, stockQty, receivedQty, remainingQty, overQty, unitPrice }]
 * Receiving is always read from the receipts embedded in that exact PO and only valid
 * (not voided) receipts are counted. Cancelled POs are skipped.
 */
async function poLinesByRow(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const pos = await DevelopmentPurchaseOrder.find({
    orderType: { $ne: 'Bulk' },
    status: 'Active',
    'lines.rowId': { $in: ids },
  })
    .select('poNo supplier orderDate status lines receipts')
    .sort({ createdAt: 1 })
    .lean();
  for (const po of pos) {
    const received = new Map();
    for (const r of po.receipts || []) {
      if (r.voided || !(Number(r.qty) > 0)) continue;
      received.set(r.rowId, round3((received.get(r.rowId) || 0) + (Number(r.qty) || 0)));
    }
    for (const l of po.lines || []) {
      if (!ids.includes(l.rowId)) continue;
      const qty = round3(l.qty);
      const got = received.get(l.rowId) || 0;
      if (!out.has(l.rowId)) out.set(l.rowId, []);
      out.get(l.rowId).push({
        poId: String(po._id),
        poNo: po.poNo,
        orderDate: po.orderDate || null,
        supplier: po.supplier || '',
        qty,
        stockQty: round3(l.stockQty || 0),
        receivedQty: got,
        remainingQty: round3(Math.max(qty - got, 0)),
        overQty: round3(Math.max(got - qty, 0)),
        unitPrice: Number(l.unitPrice) || 0,
      });
    }
  }
  for (const list of out.values()) list.sort((a, b) => String(a.poNo).localeCompare(String(b.poNo)));
  return out;
}

/** rowId -> stock qty reserved on active POs (PO line `stockQty`). */
async function adjustedByRow(rowIds) {
  const ids = rowIds.filter(Boolean);
  if (!ids.length) return new Map();
  const agg = await DevelopmentPurchaseOrder.aggregate([
    { $match: { status: 'Active', orderType: { $ne: 'Bulk' }, 'lines.rowId': { $in: ids } } },
    { $unwind: '$lines' },
    { $match: { 'lines.rowId': { $in: ids } } },
    { $group: { _id: '$lines.rowId', stockQty: { $sum: { $ifNull: ['$lines.stockQty', 0] } } } },
  ]);
  return new Map(agg.map((a) => [a._id, round3(a.stockQty)]));
}

/** rowId -> [{ poId, poNo, qty, receivedQty, remainingQty, ... }] on active Development POs. */
async function poBreakdownByRow(rowIds) {
  const lines = await poLinesByRow(rowIds);
  const map = new Map();
  for (const [rowId, list] of lines) {
    map.set(
      rowId,
      list.map((l) => ({
        poId: l.poId,
        poNo: l.poNo,
        qty: l.qty,
        receivedQty: l.receivedQty,
        remainingQty: l.remainingQty,
      }))
    );
  }
  return map;
}

/**
 * What is attached to a style record?
 *  - hasBom / bomRows: its BOM
 *  - poNos: every PO (Active AND Cancelled) that has a line of this style
 * A style can only be deleted when both are empty.
 */
async function usageOf(styleNo, modelCode, season) {
  const key = { styleNo: norm(styleNo), modelCode: norm(modelCode), season: norm(season) };
  const [bom, poNos] = await Promise.all([
    DevelopmentBom.findOne(key).select('rows.rowId').lean(),
    DevelopmentPurchaseOrder.distinct('poNo', { orderType: { $ne: 'Bulk' }, lines: { $elemMatch: key } }),
  ]);
  return { hasBom: Boolean(bom), bomRows: bom ? bom.rows.length : 0, poNos: poNos.sort() };
}

/** Rows without a rowId get one (one-time, lazy). */
async function ensureRowIds(doc) {
  let changed = false;
  doc.rows.forEach((r) => {
    if (!r.rowId) {
      r.rowId = crypto.randomUUID();
      changed = true;
    }
  });
  if (changed) await doc.save();
  return doc;
}

/**
 * Older BOMs could have the same rowId in two different BOMs (for example ROW-001).
 * PO lines and receipts point to a rowId, so a PO of one style record showed up on another
 * style record (same style no + model code, different season).
 * This gives every duplicated rowId a new, globally unique id. The row of the BOM that owns
 * a PO line / receipt (same style no + model code + season) keeps the old id.
 */
async function fixDuplicateRowIds() {
  const boms = await DevelopmentBom.find({ 'rows.0': { $exists: true } });
  const byRowId = new Map(); // rowId -> [{ bom, row }]
  for (const b of boms) {
    for (const r of b.rows) {
      const id = String(r.rowId || '');
      if (!id) continue;
      if (!byRowId.has(id)) byRowId.set(id, []);
      byRowId.get(id).push({ bom: b, row: r });
    }
  }
  const dupIds = [...byRowId.entries()].filter(([, list]) => list.length > 1).map(([id]) => id);
  if (!dupIds.length) return 0;

  const pos = await DevelopmentPurchaseOrder.find({
    $or: [{ 'lines.rowId': { $in: dupIds } }, { 'receipts.rowId': { $in: dupIds } }],
  })
    .select('lines.rowId lines.styleNo lines.modelCode lines.season receipts.rowId receipts.styleNo receipts.modelCode receipts.season')
    .lean();
  const owners = new Map(); // rowId -> Set(style key of the PO lines / receipts)
  for (const po of pos) {
    for (const x of [...(po.lines || []), ...(po.receipts || [])]) {
      if (!dupIds.includes(x.rowId)) continue;
      if (!owners.has(x.rowId)) owners.set(x.rowId, new Set());
      owners.get(x.rowId).add(keyOf(x.styleNo, x.modelCode, x.season));
    }
  }

  const changed = new Set();
  let fixed = 0;
  for (const id of dupIds) {
    const keep = owners.get(id) || new Set();
    let kept = false;
    for (const { bom, row } of byRowId.get(id)) {
      const isOwner = keep.has(keyOf(bom.styleNo, bom.modelCode, bom.season));
      if (isOwner && !kept) {
        kept = true;
        continue;
      }
      if (!keep.size && !kept) {
        kept = true;
        continue;
      }
      row.rowId = crypto.randomUUID();
      changed.add(String(bom._id));
      fixed += 1;
    }
  }
  for (const b of boms) if (changed.has(String(b._id))) await b.save();
  return fixed;
}

/**
 * Adds orderQty (sample qty), and requiredQty / stockQty / needQty / orderedQty / remainingQty / pos
 * to each row of a plain BOM object.
 */
async function withCalcs(bom) {
  const key = { styleNo: norm(bom.styleNo), modelCode: norm(bom.modelCode), season: norm(bom.season) };
  const totals = await styleTotals(key);
  const orderQty = totals.get(keyOf(key.styleNo, key.modelCode, key.season))?.orderQty || 0;
  const rowIds = bom.rows.map((r) => r.rowId);
  const [ordered, breakdown, adjusted] = await Promise.all([orderedByRow(rowIds), poBreakdownByRow(rowIds), adjustedByRow(rowIds)]);
  const fromReq = coveredByRow(bom, orderQty, adjusted, ordered, await requisitionUsage({ styleNo: key.styleNo }));
  const rows = bom.rows.map((r) => {
    const requiredQty = calcRequired(r, orderQty);
    const stockQty = adjusted.get(r.rowId) || 0;
    const needQty = round3(Math.max(calcNeed(requiredQty, stockQty) - (fromReq.get(r.rowId) || 0), 0));
    const orderedQty = ordered.get(r.rowId) || 0;
    return { ...r, stockQty, requiredQty, needQty, orderedQty, remainingQty: round3(needQty - orderedQty), pos: breakdown.get(r.rowId) || [] };
  });
  return { ...bom, bomNo: bom.bomNo || bomNoOf(bom.styleNo, bom.modelCode, bom.season), orderQty, rows };
}

module.exports = {
  EPS,
  norm,
  round3,
  keyOf,
  bomNoOf,
  fmtList,
  calcRequired,
  calcRequiredExact,
  calcNeed,
  styleTotals,
  orderedByRow,
  adjustedByRow,
  poLinesByRow,
  poBreakdownByRow,
  usageOf,
  useKey,
  requisitionUsage,
  coveredByRow,
  ensureRowIds,
  withCalcs,
  fixDuplicateRowIds,
};