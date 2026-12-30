/**
 * backend/controllers/DevelopmentControllers/poController.js
 *
 * Material Purchase Orders (Development only; Bulk/MC has its own controller and is untouched).
 * One PO = one buyer + one supplier, material lines from any number of styles / models / seasons.
 *
 * STOCK (see stockController.js): material received for a style + model + season (NOT by buyer).
 *   Material of a completed season is free to use in any season (matched by Article Code).
 *   Received qty of an ACTIVE PO is part of that PO's ordered qty. It is never shown as
 *   free available stock for a new PO (that would count the same quantity twice).
 *   Per BOM row:
 *     Required        = Consumption x sample qty x (1 + wastage%)
 *     Adjusted        = stock reserved by ACTIVE PO lines of this row        (PO line `stockQty`)
 *     Need            = max(Required - Adjusted, 0)
 *     Ordered         = PO qty of ACTIVE PO lines of this row                (PO line `qty`)
 *     Received        = valid (not voided) receipts of those active PO lines
 *     Remaining to receive = per PO max(PO qty - received qty, 0), summed
 *     Remaining purchase requirement = Need - Ordered
 *   A PO line covers  stockQty (taken from the free pool)  +  qty (to buy).
 *   Stock is reserved on the server, atomically, when the PO is created. It is returned
 *   when the PO is cancelled / deleted or when its line total is reduced.
 *
 * Cancel / delete: only the creator or an admin. Blocked while the PO has shipments or valid receipts.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const { DevelopmentStyle, DevelopmentBom, DevelopmentPurchaseOrder, SHIPPING_TERMS, PAYMENT_TERMS } = require('../../models/model');
const { HttpError, isAdmin } = require('../userControllers/userController');
const { EPS, round3, keyOf, bomNoOf, calcRequired, calcNeed, styleTotals, orderedByRow, adjustedByRow, poLinesByRow, requisitionUsage, coveredByRow } = require('./requirements');
const { locked } = require('./lock');
const stock = require('./stockController');

// false: a completed season has nothing left to order. Set true to allow new POs for it.
const ALLOW_PO_FOR_COMPLETED_SEASON = false;
const MIN_QTY = 0.001; // PO line qty has a minimum of 0.001 in the schema
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });
const whoIs = (u) => ({ userId: u._id, username: u.username });

/**
 * Every style + model + season of the buyer that has a BOM, with its material rows
 * (only rows of `supplier` when one is given) and Required / Adjusted / Need / Ordered / Remaining,
 * plus the shared stock pool of each row (Article Code + Season).
 */
async function loadGroups(customer, supplier, season = '') {
  const filter = { customer };
  if (season) filter.season = String(season).trim().toUpperCase();
  const totals = await styleTotals(filter);
  if (!totals.size) return [];

  const styleNos = [...new Set([...totals.values()].map((g) => g.styleNo))];
  const found = await DevelopmentBom.find({ styleNo: { $in: styleNos } }).lean();
  const boms = found.filter((b) => totals.has(keyOf(b.styleNo, b.modelCode, b.season)));

  const rowIds = boms.flatMap((b) => b.rows.map((r) => r.rowId));
  const [ordered, adjusted, pools, poLines] = await Promise.all([
    orderedByRow(rowIds),
    adjustedByRow(rowIds),
    stock.poolsFor(boms.flatMap((b) => b.rows.map((r) => ({ articleCode: r.articleCode, styleNo: b.styleNo, modelCode: b.modelCode, season: b.season })))),
    poLinesByRow(rowIds),
  ]);

  const usage = await requisitionUsage({ styleNo: { $in: styleNos } });

  const groups = [];
  for (const b of boms) {
    const orderQty = totals.get(keyOf(b.styleNo, b.modelCode, b.season)).orderQty;
    const bomNo = b.bomNo || bomNoOf(b.styleNo, b.modelCode, b.season);
    const reqCovered = coveredByRow(b, orderQty, adjusted, ordered, usage);
    const closed = !ALLOW_PO_FOR_COMPLETED_SEASON && Boolean(b.seasonCompletedAt);
    const rowOut = (r) => {
      const requiredQty = calcRequired(r, orderQty);
      const stockQty = adjusted.get(r.rowId) || 0;
      const needQty = calcNeed(requiredQty, stockQty);
      const orderedQty = ordered.get(r.rowId) || 0;
      const previousPos = poLines.get(r.rowId) || [];
      const receivedQty = round3(previousPos.reduce((n, p) => n + p.receivedQty, 0));
      const remainingToReceiveQty = round3(previousPos.reduce((n, p) => n + p.remainingQty, 0));
      const pool = pools.get(stock.poolKeyOf({ styleNo: b.styleNo, modelCode: b.modelCode, season: b.season, articleCode: r.articleCode }));
      const fromReq = reqCovered.get(r.rowId) || 0;
      return {
        rowId: r.rowId,
        category: r.category,
        materialName: r.materialName,
        materialModelCode: r.materialModelCode || '',
        materialDescription: r.materialDescription || '',
        articleCode: r.articleCode || '',
        materialColorName: r.materialColorName || '',
        gmtsModel: r.gmtsModel || '',
        cuttableWidth: r.cuttableWidth || '',
        countryOrigin: r.countryOrigin || '',
        size: r.size || '',
        unit: r.unit,
        supplier: r.supplier || '',
        consumption: r.consumption || 0,
        wastage: r.wastage || 0,
        unitPrice: Number(r.unitPrice) || 0, // price comes from the BOM, never from the PO page
        requiredQty,
        stockQty, // already adjusted against active POs
        needQty: closed ? orderedQty : round3(Math.max(needQty - fromReq, 0)),
        orderedQty,
        receivedQty,
        remainingToReceiveQty,
        previousPos,
        remainingQty: closed ? 0 : round3(needQty - fromReq - orderedQty),
        pool: pool ? stock.summary(pool) : null,
      };
    };
    const bomRows = b.rows.map(rowOut);
    const items = bomRows.filter((r) => !supplier || same(r.supplier, supplier));
    if (items.length) groups.push({ bomNo, styleNo: b.styleNo, modelCode: b.modelCode, season: b.season, orderQty, items, bomRows });
  }
  return groups.sort(
    (a, b) => a.styleNo.localeCompare(b.styleNo) || a.modelCode.localeCompare(b.modelCode) || a.season.localeCompare(b.season)
  );
}

/** rowId -> { bom, row, requiredQty, orderedQty, adjustedQty } (used when a saved PO line is edited). */
async function loadRowInfo(rowIds, line) {
  const ids = [...new Set(rowIds.filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const boms = await DevelopmentBom.find({ 'rows.rowId': { $in: ids } }).lean();
  const [ordered, adjusted] = await Promise.all([orderedByRow(ids), adjustedByRow(ids)]);
  for (const b of boms) {
    const totals = await styleTotals({ styleNo: b.styleNo, modelCode: b.modelCode, season: b.season });
    const orderQty = totals.get(keyOf(b.styleNo, b.modelCode, b.season))?.orderQty || 0;
    // Requisition cover of the row, ignoring the line being edited.
    const without = (map, n) => new Map(map).set(line?.rowId, round3((map.get(line?.rowId) || 0) - (n || 0)));
    const covered = coveredByRow(b, orderQty, without(adjusted, line?.stockQty), without(ordered, line?.qty), await requisitionUsage({ styleNo: b.styleNo }));
    for (const r of b.rows) {
      if (ids.includes(r.rowId)) {
        out.set(r.rowId, { bom: b, row: r, requiredQty: calcRequired(r, orderQty), orderedQty: ordered.get(r.rowId) || 0, adjustedQty: adjusted.get(r.rowId) || 0, coveredQty: covered.get(r.rowId) || 0, completed: Boolean(b.seasonCompletedAt) });
      }
    }
  }
  return out;
}

async function nextPoNo(type = 'PO') {
  const d = new Date();
  const prefix = `${type}-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const last = await DevelopmentPurchaseOrder.findOne({ poNo: new RegExp(`^${prefix}`) }).sort({ poNo: -1 }).select('poNo').lean();
  const n = last ? Number(last.poNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

async function listCustomers(req, res, next) {
  try {
    res.json({ customers: (await DevelopmentStyle.distinct('customer')).filter(Boolean).sort() });
  } catch (error) {
    next(error);
  }
}

async function listSuppliers(req, res, next) {
  try {
    const customer = String(req.query.customer || '').trim();
    if (!customer) throw new HttpError(400, 'Buyer is required.');
    const groups = await loadGroups(customer, '');
    const byLower = new Map();
    groups.forEach((g) =>
      g.items.forEach((it) => {
        const name = it.supplier.trim();
        if (name && !byLower.has(name.toLowerCase())) byLower.set(name.toLowerCase(), name);
      })
    );
    res.json({ suppliers: [...byLower.values()].sort((a, b) => a.localeCompare(b)) });
  } catch (error) {
    next(error);
  }
}

async function listSeasons(req, res, next) {
  try {
    const customer = String(req.query.customer || '').trim();
    const supplier = String(req.query.supplier || '').trim();
    if (!customer) throw new HttpError(400, 'Buyer is required.');
    const groups = await loadGroups(customer, supplier);
    res.json({ seasons: [...new Set(groups.map((g) => g.season).filter(Boolean))].sort((a, b) => a.localeCompare(b)) });
  } catch (error) {
    next(error);
  }
}

async function listMaterials(req, res, next) {
  try {
    const customer = String(req.query.customer || '').trim();
    const supplier = String(req.query.supplier || '').trim();
    const season = String(req.query.season || '').trim();
    if (!customer || !supplier) throw new HttpError(400, 'Buyer and supplier are required.');
    if (!season) throw new HttpError(400, 'Season is required.');
    res.json({ groups: await loadGroups(customer, supplier, season) });
  } catch (error) {
    next(error);
  }
}

async function listPos(req, res, next) {
  try {
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' } }).sort({ createdAt: -1 }).lean();
    res.json({ pos: pos.map(toClient) });
  } catch (error) {
    next(error);
  }
}

const toDateOrNull = (v, label) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${label} is invalid.`);
  return d;
};

/* ------------------------------------------------------------------ */
/* create                                                              */
/* ------------------------------------------------------------------ */

async function createPo(req, res, next) {
  try {
    const customer = String(req.body.customer || '').trim();
    const supplier = String(req.body.supplier || '').trim();
    if (!customer) throw new HttpError(400, 'Buyer is required.');
    if (!supplier) throw new HttpError(400, 'Supplier is required.');

    const shippingTerm = String(req.body.shippingTerm || '').trim();
    const paymentTerms = String(req.body.paymentTerms || '').trim();
    const stockOnly = Array.isArray(req.body.lines) && req.body.lines.length > 0 && req.body.lines.every((l) => !(Number(l.qty) > 0));
    if (!stockOnly && !SHIPPING_TERMS.includes(shippingTerm)) throw new HttpError(400, 'Select a shipping term.');
    if (!stockOnly && !PAYMENT_TERMS.includes(paymentTerms)) throw new HttpError(400, 'Select payment terms.');

    const orderDate = new Date(req.body.orderDate || Date.now());
    const etd = toDateOrNull(req.body.etd, 'ETD');
    const deliveryDate = toDateOrNull(req.body.deliveryDate, 'ETA');
    if (Number.isNaN(orderDate.getTime())) throw new HttpError(400, 'Dates are invalid.');
    if (etd && etd < orderDate) throw new HttpError(400, 'ETD cannot be before the order date.');
    if (deliveryDate && deliveryDate < (etd || orderDate)) throw new HttpError(400, 'ETA cannot be before the ETD / order date.');

    if (!Array.isArray(req.body.lines) || req.body.lines.length === 0) throw new HttpError(400, 'Add at least one material with an order quantity.');
    const wanted = new Map(); // rowId -> { qty, stock }
    for (const l of req.body.lines) {
      const qty = round3(Number(l.qty));
      const stockWanted = round3(Number(l.stockQty) || 0);
      if (!l.rowId || !(qty >= 0) || !(qty > 0 || stockWanted > 0)) throw new HttpError(400, 'Every line needs a PO quantity or a stock quantity.');
      if (stockWanted < 0) throw new HttpError(400, 'Stock adjustment cannot be negative.');
      if (wanted.has(l.rowId)) throw new HttpError(400, 'The same material is listed twice.');
      wanted.set(l.rowId, { qty, stock: stockWanted });
    }

    // Material details and limits always come from the BOM on the server.
    const season = String(req.body.season || '').trim();
    const groups = await loadGroups(customer, supplier, season);
    const byRow = new Map();
    groups.forEach((g) => g.items.forEach((it) => byRow.set(it.rowId, { g, it })));

    const plan = [];
    for (const [rowId, w] of wanted) {
      const hit = byRow.get(rowId);
      if (!hit) throw new HttpError(400, 'A selected material does not belong to this buyer and supplier any more. Reload and try again.');
      const { g, it } = hit;
      if (!String(it.articleCode || '').trim()) throw new HttpError(400, `${g.styleNo} / ${it.materialName}: the BOM row has no Article Code. Add it in the BOM first.`);
      const open = round3(Math.max(it.remainingQty, 0)); // still to cover
      if (w.qty + w.stock > open + EPS) {
        throw new HttpError(400, `${g.styleNo} / ${it.materialName}: stock ${w.stock} + PO qty ${w.qty} is more than the remaining ${open}.`);
      }
      plan.push({ g, it, rowId, ...w });
    }

    const poId = new mongoose.Types.ObjectId();
    const by = whoIs(req.currentUser); // never trusted from the browser

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const poNo = await nextPoNo(stockOnly ? 'STK' : 'PO');
      const reservations = []; // for rollback
      try {
        const lines = [];
        const adjustments = [];
        for (const p of plan) {
          const ctx = { by, poId, poNo, buyer: customer, rowId: p.rowId, styleNo: p.g.styleNo, modelCode: p.g.modelCode, season: p.g.season, note: 'PO created' };
          const poolKey = { styleNo: p.g.styleNo, modelCode: p.g.modelCode, season: p.g.season, articleCode: p.it.articleCode };
          const before = await stock.getPool(poolKey);
          let got = 0;
          let sources = [];
          if (p.stock > EPS) {
            const r = await stock.reserve(poolKey, p.stock, ctx, { strict: true });
            got = r.qty;
            sources = r.sources;
            reservations.push({ sources, ctx });
          }
          adjustments.push({
            adjId: crypto.randomUUID(),
            kind: 'Create',
            rowId: p.rowId,
            buyer: customer,
            articleCode: p.it.articleCode,
            season: p.g.season,
            styleNo: p.g.styleNo,
            modelCode: p.g.modelCode,
            materialName: p.it.materialName,
            requiredQty: p.it.requiredQty,
            poolTotal: before.poolTotal,
            availableAtCreation: before.available,
            previouslyAdjusted: before.previouslyAdjusted,
            adjustedQty: got,
            remainingAvailable: round3(Math.max(before.available - got, 0)),
            newPoQty: p.qty,
            at: new Date(),
            by: by.username,
          });
          lines.push({
            bomNo: p.g.bomNo,
            styleNo: p.g.styleNo,
            modelCode: p.g.modelCode,
            season: p.g.season,
            rowId: p.rowId,
            category: p.it.category,
            materialName: p.it.materialName,
            materialModelCode: p.it.materialModelCode,
            materialDescription: p.it.materialDescription,
            articleCode: p.it.articleCode,
            materialColorName: p.it.materialColorName,
            gmtsModel: p.it.gmtsModel,
            cuttableWidth: p.it.cuttableWidth,
            consumption: p.it.consumption,
            wastage: p.it.wastage,
            supplier: p.it.supplier,
            countryOrigin: p.it.countryOrigin,
            size: p.it.size,
            unit: p.it.unit,
            requiredQty: p.it.requiredQty,
            unitPrice: Number(p.it.unitPrice) || 0, // copied from the BOM row
            qty: p.qty,
            stockQty: got,
            stockSources: sources,
          });
        }

        const po = await DevelopmentPurchaseOrder.create({
          _id: poId,
          poNo,
          customer,
          supplier,
          shippingTerm,
          paymentTerms,
          piNo: String(req.body.piNo || '').trim(),
          orderDate,
          etd,
          deliveryDate,
          remarks: String(req.body.remarks || '').trim(),
          registeredBy: by,
          lines,
          stockAdjustments: adjustments,
        });
        return res.status(201).json({ po: toClient(po.toObject()) });
      } catch (error) {
        // Whatever failed, give the stock back before anything else happens.
        for (const r of reservations) await stock.unreserve(r.sources, r.ctx, 'Rollback: PO was not saved').catch(() => {});
        if (error.code === 11000 && error.keyPattern?.poNo) continue; // two people got the same number: take the next
        throw error;
      }
    }
    throw new HttpError(409, 'Could not generate a PO number. Try again.');
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/* ------------------------------------------------------------------ */
/* edit / cancel / delete                                              */
/* ------------------------------------------------------------------ */

async function findOwnPo(req) {
  const { id } = req.params;
  if (!DevelopmentPurchaseOrder.base.isValidObjectId(id)) throw new HttpError(404, 'Purchase order not found.');
  const po = await DevelopmentPurchaseOrder.findById(id);
  if (!po || po.orderType === 'Bulk') throw new HttpError(404, 'Purchase order not found.');
  return po;
}

const isOwnerOrAdmin = (po, user) => String(po.registeredBy?.userId) === String(user._id) || isAdmin(user);
const validReceipts = (po) => (po.receipts || []).filter((r) => !r.voided && Number(r.qty) > 0);

function assertNoShipmentsOrReceipts(po, action) {
  if (po.lines.some((l) => usedOf(l) > EPS)) {
    throw new HttpError(409, `${po.poNo} has booked stock already used by a CAD requisition, so you cannot ${action} it.`);
  }
  if ((po.shipments || []).length) {
    throw new HttpError(409, `${po.poNo} has ${po.shipments.length} shipment${po.shipments.length === 1 ? '' : 's'}. Delete the shipments on Development Order Tracking first, then ${action} the PO.`);
  }
  const n = validReceipts(po).length;
  if (n) throw new HttpError(409, `${po.poNo} has ${n} receiving entr${n === 1 ? 'y' : 'ies'}. A PO with receiving entries cannot be ${action}ed.`);
}

const plainSources = (line) => (line.stockSources || []).map((s) => ({ stockId: s.stockId, bucket: s.bucket, qty: s.qty, usedQty: s.usedQty || 0 }));
const usedOf = (line) => round3((line.stockSources || []).reduce((n, s) => n + (s.usedQty || 0), 0));

/** Takes `give` out of the sources, newest first. Returns { keep, take }. */
function splitSources(sources, give) {
  const keep = sources.map((s) => ({ ...s }));
  const take = [];
  let left = round3(give);
  for (let i = keep.length - 1; i >= 0 && left > EPS; i -= 1) {
    const q = round3(Math.min(keep[i].qty - (keep[i].usedQty || 0), left));
    if (q <= EPS) continue;
    take.push({ ...keep[i], qty: q });
    keep[i].qty = round3(keep[i].qty - q);
    left = round3(left - q);
  }
  return { keep: keep.filter((s) => s.qty > EPS), take };
}

function mergeSources(a, b) {
  const out = a.map((s) => ({ ...s }));
  b.forEach((s) => {
    const m = out.find((x) => x.stockId === s.stockId && x.bucket === s.bucket);
    if (m) m.qty = round3(m.qty + s.qty);
    else out.push({ ...s });
  });
  return out;
}

/**
 * Edit one line of an ACTIVE PO.
 *   body.totalQty  = new line total (stock adjusted + PO qty). The reservation is recalculated:
 *     - total goes DOWN: the PO qty is reduced first; stock is returned only when the total is
 *       smaller than the stock itself (the excess reserved stock).
 *     - total goes UP:   extra stock is reserved from the pool first; what the pool cannot cover
 *       becomes extra PO qty.
 *   body.unitPrice = removed: the line price always comes from the BOM row.
 * Every change is written to the PO's stock adjustment history and to the stock ledger.
 */
async function updatePoLine(req, res, next) {
  let extra = null;
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can edit it.');
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot be edited.');

    const rowId = String(req.body.rowId || '');
    const line = po.lines.find((l) => l.rowId === rowId);
    if (!line) throw new HttpError(404, 'Material line not found in this PO.');

    let returned = [];
    let ctx = null;

    if (req.body.totalQty !== undefined) {
      const total = round3(Number(req.body.totalQty));
      if (!(total > 0)) throw new HttpError(400, 'Quantity must be greater than 0.');
      const info = (await loadRowInfo([rowId], line)).get(rowId);
      if (!info) throw new HttpError(404, 'The BOM row of this material no longer exists.');

      const S = round3(line.stockQty || 0);
      const Q = round3(line.qty);
      const D = round3(S + Q);
      // The most this line may cover = requirement not taken by the other lines of this BOM row.
      const maxTotal = round3(info.requiredQty - info.coveredQty - (info.adjustedQty - S) - (info.orderedQty - Q));
      if (total > D + EPS && info.completed && !ALLOW_PO_FOR_COMPLETED_SEASON) throw new HttpError(409, 'This season is completed, so the quantity cannot be increased.');
      if (total > D + EPS && total > maxTotal + EPS) { // reducing is always allowed
        throw new HttpError(400, `${line.styleNo} / ${line.materialName}: total ${total} is more than the BOM still allows (${maxTotal}).`);
      }

      const delta = round3(total - D);
      ctx = { by: whoIs(req.currentUser), poId: po._id, poNo: po.poNo, buyer: po.customer, rowId, styleNo: line.styleNo, modelCode: line.modelCode, season: line.season, note: 'PO quantity changed' };
      const linePoolKey = { styleNo: line.styleNo, modelCode: line.modelCode, season: line.season, articleCode: line.articleCode };
      const before = line.articleCode ? await stock.getPool(linePoolKey) : null;

      let newS = S;
      let newQ = Q;
      let sources = plainSources(line);
      if (delta > EPS) {
        if (!line.articleCode) throw new HttpError(400, 'This line has no Article Code.');
        const r = await stock.reserve(linePoolKey, delta, ctx); // as much as the pool has
        extra = { sources: r.sources, ctx };
        newS = round3(S + r.qty);
        newQ = round3(Q + delta - r.qty); // what the pool could not cover is bought
        sources = mergeSources(sources, r.sources);
      } else if (delta < -EPS) {
        newQ = Math.max(round3(total - S), 0);
        newS = round3(total - newQ);
        const give = round3(S - newS);
        if (give > EPS) {
          const split = splitSources(sources, give);
          sources = split.keep;
          returned = split.take;
        }
      }

      const got = round3(validReceipts(po).filter((r) => r.rowId === rowId).reduce((n, r) => n + r.qty, 0));
      if (newQ < Q && newQ + EPS < got) throw new HttpError(409, `${line.materialName}: ${got} is already received, so the PO qty cannot be ${newQ}.`);
      if (newS + EPS < usedOf(line)) throw new HttpError(409, `${line.materialName}: ${usedOf(line)} of the booked stock is already used by CAD.`);
      line.qty = newQ;
      line.stockQty = newS;
      line.stockSources = sources;
      po.stockAdjustments.push({
        adjId: crypto.randomUUID(),
        kind: 'Update',
        rowId,
        buyer: po.customer,
        articleCode: line.articleCode,
        season: line.season,
        styleNo: line.styleNo,
        modelCode: line.modelCode,
        materialName: line.materialName,
        requiredQty: info.requiredQty,
        poolTotal: before?.poolTotal || 0,
        availableAtCreation: before?.available || 0,
        previouslyAdjusted: before?.previouslyAdjusted || 0,
        adjustedQty: round3(newS - S), // + reserved more, - returned
        remainingAvailable: round3(Math.max((before?.available || 0) - (newS - S), 0)),
        newPoQty: newQ,
        at: new Date(),
        by: req.currentUser.username,
      });
    }

    try {
      await po.save();
      extra = null;
    } catch (error) {
      if (extra) await stock.unreserve(extra.sources, extra.ctx, 'Rollback: PO line was not saved').catch(() => {});
      throw error;
    }
    if (returned.length) await stock.unreserve(returned, ctx, 'PO quantity reduced');

    res.json({ po: toClient(po.toObject()) });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

async function cancelPo(req, res, next) {
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can cancel it.');
    if (po.status === 'Cancelled') throw new HttpError(409, 'This PO is already cancelled.');
    assertNoShipmentsOrReceipts(po, 'cancel');

    const by = whoIs(req.currentUser);
    const jobs = [];
    po.lines.forEach((l) => {
      const sources = plainSources(l);
      if (!sources.length) return;
      jobs.push({ sources, ctx: { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: l.rowId, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, note: 'PO cancelled' } });
      po.stockAdjustments.push({
        adjId: crypto.randomUUID(),
        kind: 'Cancel',
        rowId: l.rowId,
        buyer: po.customer,
        articleCode: l.articleCode,
        season: l.season,
        styleNo: l.styleNo,
        modelCode: l.modelCode,
        materialName: l.materialName,
        requiredQty: l.requiredQty,
        adjustedQty: -round3(l.stockQty || 0),
        newPoQty: 0,
        at: new Date(),
        by: by.username,
      });
      l.stockSources = []; // so the stock can never be returned twice
    });

    po.status = 'Cancelled';
    po.cancelledAt = new Date();
    await po.save(); // status first: if returning stock fails, the stock stays locked instead of being used twice
    for (const j of jobs) await stock.unreserve(j.sources, j.ctx, 'PO cancelled');
    res.json({ po: toClient(po.toObject()) });
  } catch (error) {
    next(error);
  }
}

/** Deletes the whole PO. Its stock goes back to the pool; the stock ledger keeps the full story. */
async function deletePo(req, res, next) {
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can delete it.');
    assertNoShipmentsOrReceipts(po, 'delete');

    const by = whoIs(req.currentUser);
    const jobs = po.lines
      .map((l) => ({ sources: plainSources(l), ctx: { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: l.rowId, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, note: 'PO deleted' } }))
      .filter((j) => j.sources.length);

    await po.deleteOne();
    for (const j of jobs) await stock.unreserve(j.sources, j.ctx, 'PO deleted');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listCustomers, listSuppliers, listSeasons, listMaterials, listPos,
  createPo: locked(createPo), updatePoLine: locked(updatePoLine), cancelPo: locked(cancelPo), deletePo: locked(deletePo),
};