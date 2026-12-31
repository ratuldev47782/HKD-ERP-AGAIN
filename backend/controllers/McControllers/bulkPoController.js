/**
 * backend/controllers/McControllers/bulkPoController.js
 *
 * MC Bulk Material Purchase Orders, created straight from the Sales BOMs
 * (the BOMs of the booking module). Same rules as Development Material POs:
 *
 *   Required qty    = Consumption x BOM qty x (1 + Wastage% / 100), 3 decimals
 *   Adjusted stock  = stock reserved by ACTIVE bulk PO lines of this BOM row
 *   Need            = max(Required - Adjusted stock, 0)
 *   Ordered         = PO qty of ACTIVE bulk PO lines of this BOM row
 *   Received        = valid (not voided) receipts of those active bulk POs
 *   Remaining purchase requirement = Need - Ordered
 *
 * A bulk PO line covers stockQty (taken from the free bulk stock pool of the Bulk
 * Material Receiving Store) + qty (to buy). Unit price comes from the BOM row.
 * Stock is reserved atomically when the PO is saved and returned when the PO is
 * cancelled / deleted or its line total is reduced. Price is never trusted from
 * the browser. A PO with shipments or valid receiving entries cannot be cancelled
 * or deleted. Over-delivery is allowed in the Bulk Material Receiving Store.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const { BulkStyle, BulkPurchaseOrder, BulkMaterialStock, SHIPPING_TERMS, PAYMENT_TERMS } = require('../../models/model');
const { HttpError, isAdmin } = require('../userControllers/userController');
const { EPS, norm, round3, calcRequiredExact, calcNeed } = require('../DevelopmentControllers/requirements');
const stock = require('./bulkStockController');
const { atomic } = require('./stockTx');

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });
const whoIs = stock.whoIs;

/* ---------- bulk BOM queries (Bulk POs only) ---------- */

async function orderedByRowBulk(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const agg = await BulkPurchaseOrder.aggregate([
    { $match: { status: 'Active', 'lines.rowId': { $in: ids } } },
    { $unwind: '$lines' },
    { $match: { 'lines.rowId': { $in: ids } } },
    { $group: { _id: '$lines.rowId', qty: { $sum: '$lines.qty' } } },
  ]);
  return new Map(agg.map((a) => [a._id, round3(a.qty)]));
}

async function adjustedByRowBulk(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const agg = await BulkPurchaseOrder.aggregate([
    { $match: { status: 'Active', 'lines.rowId': { $in: ids } } },
    { $unwind: '$lines' },
    { $match: { 'lines.rowId': { $in: ids } } },
    { $group: { _id: '$lines.rowId', stockQty: { $sum: { $ifNull: ['$lines.stockQty', 0] } } } },
  ]);
  return new Map(agg.map((a) => [a._id, round3(a.stockQty)]));
}

/** rowId -> active Bulk PO lines of that BOM row with their own receiving balance. */
async function poLinesByRowBulk(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const pos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.rowId': { $in: ids } })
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

/**
 * Every Sales BOM group with its material rows. Required, stock adjusted, need,
 * ordered, previous PO balance and free bulk stock pool come from the server data.
 */
async function loadBoms(filter = {}) {
  const styles = await BulkStyle.find(filter);
  for (const s of styles) {
    let changed = false;
    s.boms.forEach((b) =>
      b.rows.forEach((r) => {
        if (!r.rowId) {
          r.rowId = crypto.randomUUID();
          changed = true;
        }
      })
    );
    if (changed) await s.save();
  }
  const rowIds = styles.flatMap((s) => s.boms.flatMap((b) => b.rows.map((r) => r.rowId)));
  // One after another: parallel queries are not allowed inside a transaction.
  const ordered = await orderedByRowBulk(rowIds);
  const adjusted = await adjustedByRowBulk(rowIds);
  const poLines = await poLinesByRowBulk(rowIds);
  const pools = await stock.poolsFor(
    styles.flatMap((s) =>
      s.boms.flatMap((b) =>
        b.rows.map((r) => ({ styleNo: s.styleNo, modelCode: s.modelCode, season: s.season, articleCode: r.articleCode }))
      )
    )
  );

  return styles.flatMap((s) =>
    s.boms.map((b) => {
      const bomRows = b.rows.map((r) => {
        const requiredQty = calcRequiredExact(r, b.qty);
        const stockQty = round3(adjusted.get(r.rowId) || 0);
        const needQty = calcNeed(requiredQty, stockQty);
        const orderedQty = round3(ordered.get(r.rowId) || 0);
        const previousPos = poLines.get(r.rowId) || [];
        const receivedQty = round3(previousPos.reduce((n, p) => n + p.receivedQty, 0));
        const remainingToReceiveQty = round3(previousPos.reduce((n, p) => n + p.remainingQty, 0));
        const pool = pools.get(
          stock.poolKeyOf({ styleNo: s.styleNo, modelCode: s.modelCode, season: s.season, articleCode: r.articleCode })
        );
        return {
          ...r.toObject(),
          gmtsModel: s.modelCode,
          unitPrice: Number(r.unitPrice) || 0, // price comes from the BOM, never from the PO page
          requiredQty,
          stockQty, // already adjusted against active Bulk POs
          needQty,
          orderedQty,
          receivedQty,
          remainingToReceiveQty,
          previousPos,
          remainingQty: round3(needQty - orderedQty),
          pool: pool ? stock.summary(pool) : null,
        };
      });
      return {
        bomId: String(b._id),
        bomNo: b.bomNo,
        status: b.status,
        orderQty: b.qty,
        seasonEnded: Boolean(s.seasonCompletedAt),
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        customer: s.customer,
        brandName: s.brandName,
        colorName: s.colorName,
        image: s.image,
        bomRows,
      };
    })
  );
}

/** Orderable BOMs (a BOM that is with CAD cannot be ordered yet). */
async function loadGroups(customer, supplier, season = '') {
  const filter = { customer };
  if (season) filter.season = String(season).trim().toUpperCase();
  return (await loadBoms(filter))
    .filter((g) => g.status !== 'CAD' && !g.seasonEnded)
    .map((g) => ({ ...g, items: g.bomRows.filter((r) => !supplier || same(r.supplier, supplier)) }))
    .filter((g) => g.items.length)
    .sort(
      (a, b) =>
        a.styleNo.localeCompare(b.styleNo) ||
        a.modelCode.localeCompare(b.modelCode) ||
        a.season.localeCompare(b.season) ||
        a.bomNo.localeCompare(b.bomNo)
    );
}

async function loadRowInfo(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  const map = new Map();
  if (!ids.length) return map;
  for (const g of await loadBoms({ 'boms.rows.rowId': { $in: ids } })) {
    for (const r of g.bomRows) {
      if (ids.includes(r.rowId)) {
        map.set(r.rowId, { bom: g, row: r, requiredQty: r.requiredQty, orderedQty: r.orderedQty, adjustedQty: r.stockQty });
      }
    }
  }
  return map;
}

async function loadTrackingBom(bomId) {
  const found = BulkStyle.base.isValidObjectId(bomId) ? await loadBoms({ 'boms._id': bomId }) : [];
  const g = found.find((x) => x.bomId === bomId);
  if (!g) throw new HttpError(404, 'BOM not found.');
  return { bom: { ...g, rows: g.bomRows }, style: g };
}

/* ---------- PO number, customer/supplier/season/material lists ---------- */

// Bulk purchase orders use PO-BLK, bulk stock bookings use STK-BLK.
async function nextPoNo(type = 'PO-BLK') {
  const d = new Date();
  const prefix = `${type}-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const rx = new RegExp(`^${prefix}`);
  const pos = await BulkPurchaseOrder.find({ poNo: rx }).select('poNo').lean();
  const ledgerNos = await BulkMaterialStock.distinct('ledger.poNo', { 'ledger.poNo': rx });
  let max = 0;
  for (const poNo of [...pos.map((p) => p.poNo), ...(ledgerNos || [])]) {
    const n = Number(String(poNo).slice(prefix.length));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

async function listCustomers(req, res, next) {
  try {
    res.json({ customers: (await BulkStyle.distinct('customer')).filter(Boolean).sort() });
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
        const name = String(it.supplier || '').trim();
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
    const pos = await BulkPurchaseOrder.find({}).sort({ createdAt: -1 }).lean();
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

/* ---------- create ---------- */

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
    const wanted = new Map();
    for (const l of req.body.lines) {
      const qty = round3(Number(l.qty));
      const stockWanted = round3(Number(l.stockQty) || 0);
      if (!l.rowId || !(qty >= 0) || !(qty > 0 || stockWanted > 0)) throw new HttpError(400, 'Every line needs a PO quantity or a stock quantity.');
      if (stockWanted < 0) throw new HttpError(400, 'Stock adjustment cannot be negative.');
      if (wanted.has(l.rowId)) throw new HttpError(400, 'The same material is listed twice.');
      wanted.set(l.rowId, { qty, stock: stockWanted });
    }

    // Material details, price and limits always come from the BOM on the server.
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
      const open = round3(Math.max(it.requiredQty - it.stockQty - it.orderedQty, 0));
      if (w.qty + w.stock > open + EPS) {
        throw new HttpError(400, `${g.styleNo} / ${it.materialName}: stock ${w.stock} + PO qty ${w.qty} is more than the remaining ${open}.`);
      }
      plan.push({ g, it, rowId, ...w });
    }

    const poId = new mongoose.Types.ObjectId();
    const by = whoIs(req.currentUser);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const poNo = await nextPoNo(stockOnly ? 'STK-BLK' : 'PO-BLK');
      const reservations = [];
      try {
        const lines = [];
        const adjustments = [];
        for (const p of plan) {
          const ctx = {
            by,
            poId,
            poNo,
            buyer: customer,
            rowId: p.rowId,
            styleNo: p.g.styleNo,
            modelCode: p.g.modelCode,
            season: p.g.season,
            note: 'PO created',
          };
          const linePoolKey = { styleNo: p.g.styleNo, modelCode: p.g.modelCode, season: p.g.season, articleCode: p.it.articleCode };
          const before = await stock.getPool(linePoolKey);
          let got = 0;
          let sources = [];
          if (p.stock > EPS) {
            const r = await stock.reserve(linePoolKey, p.stock, ctx, { strict: true });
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
            poolTotal: before?.poolTotal || 0,
            availableAtCreation: before?.available || 0,
            previouslyAdjusted: before?.previouslyAdjusted || 0,
            adjustedQty: got,
            remainingAvailable: round3(Math.max((before?.available || 0) - got, 0)),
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

        const po = await BulkPurchaseOrder.create({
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
        if (reservations.length) {
          try {
            await releaseReservations(reservations, 'Rollback: PO was not saved');
          } catch (rollbackError) {
            throw new HttpError(500, `${error.message} ${rollbackError.message}`);
          }
        }
        if (error.code === 11000 && error.keyPattern?.poNo) continue;
        throw error;
      }
    }
    throw new HttpError(409, 'Could not generate a PO number. Try again.');
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/* ---------- edit / cancel / delete ---------- */

async function findOwnPo(req) {
  const { id } = req.params;
  if (!BulkPurchaseOrder.base.isValidObjectId(id)) throw new HttpError(404, 'Purchase order not found.');
  const po = await BulkPurchaseOrder.findById(id);
  if (!po) throw new HttpError(404, 'Purchase order not found.');
  return po;
}

const isOwnerOrAdmin = (po, user) => String(po.registeredBy?.userId) === String(user._id) || isAdmin(user);
const validReceipts = (po) => (po.receipts || []).filter((r) => !r.voided && Number(r.qty) > 0);

function assertNoShipmentsOrReceipts(po, action) {
  if ((po.shipments || []).length) {
    throw new HttpError(409, `${po.poNo} has ${po.shipments.length} shipment${po.shipments.length === 1 ? '' : 's'}. Delete the shipments first, then ${action} the PO.`);
  }
  if ((po.lines || []).some((l) => usedSources(l).length)) {
    throw new HttpError(409, `${po.poNo} has reserved stock already issued to Cutting. Void those issues before you ${action} the PO.`);
  }
  const n = validReceipts(po).length;
  if (n) throw new HttpError(409, `${po.poNo} has ${n} receiving entr${n === 1 ? 'y' : 'ies'}. A PO with receiving entries cannot be ${action}ed.`);
}

// Booked stock that is not used yet: only this can go back to the pool.
const plainSources = (line) =>
  (line.stockSources || [])
    .map((s) => ({ stockId: s.stockId, bucket: s.bucket, qty: round3(s.qty - (s.usedQty || 0)) }))
    .filter((s) => s.qty > EPS);
const usedSources = (line) =>
  (line.stockSources || [])
    .filter((s) => s.usedQty > EPS)
    .map((s) => ({ stockId: s.stockId, bucket: s.bucket, qty: s.usedQty, usedQty: s.usedQty }));

function splitSources(sources, give) {
  const keep = sources.map((s) => ({ ...s }));
  const take = [];
  let left = round3(give);
  for (let i = keep.length - 1; i >= 0 && left > EPS; i -= 1) {
    const q = round3(Math.min(keep[i].qty, left));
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

/** Release several reservation jobs. If one fails, the jobs already released are restored. */
async function releaseReservations(jobs, note) {
  const done = [];
  try {
    for (const job of jobs) {
      await stock.unreserve(job.sources, job.ctx, note);
      done.push(job);
    }
  } catch (error) {
    if (done.length) {
      try {
        await restoreReservations(done, 'Rollback: stock change failed');
      } catch (rollbackError) {
        throw new HttpError(500, `${error.message} ${rollbackError.message}`);
      }
    }
    throw error;
  }
}

/** Put back several reservation jobs that were released before a PO change failed. */
async function restoreReservations(jobs, note) {
  let firstError = null;
  for (const job of [...jobs].reverse()) {
    try {
      await stock.restoreReserved(job.sources, job.ctx, note);
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  if (firstError) throw firstError;
}

/**
 * Edit one line of an ACTIVE bulk PO.
 * body.totalQty = new line total (stock adjusted + PO qty). The reservation is recalculated:
 *   - total goes DOWN: PO qty is reduced first; stock is returned only when the total is
 *     smaller than the stock itself (the excess reserved stock).
 *   - total goes UP: extra stock is reserved from the pool first; what the pool cannot cover
 *     becomes extra PO qty.
 * The line price always comes from the BOM row.
 */
async function updatePoLine(req, res, next) {
  let extra = null;
  let released = null;
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can edit it.');
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot be edited.');

    const rowId = String(req.body.rowId || '');
    const line = po.lines.find((l) => l.rowId === rowId);
    if (!line) throw new HttpError(404, 'Material line not found in this PO.');

    if (req.body.totalQty !== undefined) {
      const total = round3(Number(req.body.totalQty));
      if (!(total > 0)) throw new HttpError(400, 'Quantity must be greater than 0.');
      const info = (await loadRowInfo([rowId])).get(rowId);
      if (!info) throw new HttpError(404, 'The BOM row of this material no longer exists.');

      const S = round3(line.stockQty || 0);
      const Q = round3(line.qty);
      const D = round3(S + Q);
      const maxTotal = round3(info.requiredQty - (info.adjustedQty - S) - (info.orderedQty - Q));
      if (total > maxTotal + EPS) {
        throw new HttpError(400, `${line.styleNo} / ${line.materialName}: total ${total} is more than the BOM still allows (${maxTotal}).`);
      }

      const got = round3(validReceipts(po).filter((r) => r.rowId === rowId).reduce((n, r) => n + Number(r.qty || 0), 0));

      if (info.bom.seasonEnded && total > D + EPS) throw new HttpError(409, 'This season is ended. The line cannot be increased.');
      const delta = round3(total - D);
      const ctx = {
        by: whoIs(req.currentUser),
        poId: po._id,
        poNo: po.poNo,
        buyer: po.customer,
        rowId,
        styleNo: line.styleNo,
        modelCode: line.modelCode,
        season: line.season,
        note: 'PO quantity changed',
      };
      const linePoolKey = { styleNo: line.styleNo, modelCode: line.modelCode, season: line.season, articleCode: line.articleCode };
      const before = line.articleCode ? await stock.getPool(linePoolKey) : null;

      let newS = S;
      let newQ = Q;
      let sources = plainSources(line);
      let returned = [];
      if (delta > EPS) {
        if (!line.articleCode) throw new HttpError(400, 'This line has no Article Code.');
        const r = await stock.reserve(linePoolKey, delta, ctx);
        if (r.sources.length) extra = { sources: r.sources, ctx };
        newS = round3(S + r.qty);
        newQ = round3(Q + delta - r.qty);
        sources = mergeSources(sources, r.sources);
      } else if (delta < -EPS) {
        // Reducing the line total first lowers the PO qty down to the received qty
        // (never below the qty already received); any further reduction releases stock.
        const floorQ = Math.min(Q, got);
        newQ = Math.max(floorQ, round3(total - S));
        newS = round3(total - newQ);
        if (newS < -EPS) {
          throw new HttpError(409, `${line.materialName}: ${got} is already received, so the line total cannot be less than that.`);
        }
        const used = round3(usedSources(line).reduce((n, s) => n + s.qty, 0));
        if (newS < used - EPS) throw new HttpError(409, `${line.materialName}: ${used} of the booked stock is already used.`);
        const give = round3(S - newS);
        if (give > EPS) {
          const split = splitSources(sources, give);
          sources = split.keep;
          returned = split.take;
        }
      }

      // PO qty must not grow over surplus that is already booked or used.
      if (newQ > Q + EPS && got > Q + EPS) {
        if (extra) {
          const ex = extra;
          extra = null;
          await stock.unreserve(ex.sources, ex.ctx, 'Rollback: surplus already booked or used');
        }
        throw new HttpError(409, 'The extra received qty is already booked or used. Increase only up to the free stock, then make a new PO for the rest.');
      }

      if (newQ > EPS && !po.shippingTerm) {
        if (extra) {
          const ex = extra;
          extra = null;
          await stock.unreserve(ex.sources, ex.ctx, 'Rollback: not enough free stock');
        }
        throw new HttpError(409, 'Not enough free stock. Make a purchase order for the extra quantity.');
      }

      if (returned.length) {
        await stock.unreserve(returned, ctx, 'PO quantity reduced');
        released = { sources: returned, ctx };
      }

      line.qty = newQ;
      line.stockQty = newS;
      line.stockSources = mergeSources(usedSources(line), sources);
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
        adjustedQty: round3(newS - S),
        remainingAvailable: round3(Math.max((before?.available || 0) - (newS - S), 0)),
        newPoQty: newQ,
        at: new Date(),
        by: req.currentUser.username,
      });
    }

    try {
      await po.save();
      extra = null;
      released = null;
    } catch (error) {
      let rollbackError = null;
      if (extra) {
        const ex = extra;
        extra = null;
        try {
          await stock.unreserve(ex.sources, ex.ctx, 'Rollback: PO line was not saved');
        } catch (e) {
          rollbackError = e;
        }
      }
      if (released) {
        const rb = released;
        released = null;
        try {
          await stock.restoreReserved(rb.sources, rb.ctx, 'Rollback: PO line was not saved');
        } catch (e) {
          rollbackError = rollbackError || e;
        }
      }
      if (rollbackError) throw new HttpError(500, `${error.message} ${rollbackError.message}`);
      throw error;
    }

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
      jobs.push({
        line: l,
        sources,
        ctx: { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: l.rowId, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, note: 'PO cancelled' },
        adjustment: {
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
        },
      });
    });

    // Return the stock first, then save the cancelled PO. If the save fails, put the exact
    // same reservations back so the PO and the stock ledger never get out of step.
    await releaseReservations(jobs, 'PO cancelled');
    for (const j of jobs) {
      po.stockAdjustments.push(j.adjustment);
      j.line.stockSources = [];
    }
    po.status = 'Cancelled';
    po.cancelledAt = new Date();
    try {
      await po.save();
    } catch (error) {
      let rollbackError = null;
      try {
        await restoreReservations(jobs, 'Rollback: PO was not cancelled');
      } catch (e) {
        rollbackError = e;
      }
      if (rollbackError) throw new HttpError(500, `${error.message} ${rollbackError.message}`);
      throw error;
    }
    res.json({ po: toClient(po.toObject()) });
  } catch (error) {
    next(error);
  }
}

async function deletePo(req, res, next) {
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can delete it.');
    assertNoShipmentsOrReceipts(po, 'delete');

    const by = whoIs(req.currentUser);
    const jobs = po.lines
      .map((l) => ({
        sources: plainSources(l),
        ctx: { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: l.rowId, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, note: 'PO deleted' },
      }))
      .filter((j) => j.sources.length);

    await releaseReservations(jobs, 'PO deleted');
    try {
      await po.deleteOne();
    } catch (error) {
      let rollbackError = null;
      try {
        await restoreReservations(jobs, 'Rollback: PO was not deleted');
      } catch (e) {
        rollbackError = e;
      }
      if (rollbackError) throw new HttpError(500, `${error.message} ${rollbackError.message}`);
      throw error;
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  loadBoms,
  loadTrackingBom,
  orderedByRowBulk,
  adjustedByRowBulk,
  listCustomers,
  listSuppliers,
  listSeasons,
  listMaterials,
  listPos,
  createPo: atomic(createPo),
  updatePoLine: atomic(updatePoLine),
  cancelPo: atomic(cancelPo),
  deletePo: atomic(deletePo),
};