// backend/controllers/DevelopmentControllers/poController.js

/**
 * backend/controllers/DevelopmentControllers/poController.js
 *
 * Material Purchase Orders, created straight from the BOMs.
 * One PO = one buyer (customer) + one supplier, with material lines from any
 * number of styles / models / seasons of that buyer.
 *
 * Before a PO is saved it needs a Shipping Term and Payment Terms.
 *
 * The server never trusts quantities or material details from the browser:
 * every line is re-read from the BOM and checked against its Remaining Qty:
 *
 *   Remaining = max(Required - Stock, 0) - Ordered (active POs)
 *
 * Stock is entered here (BOM row `stockQty`). Changing the stock changes the Need to Order.
 * Stock + Ordered can never be more than Required.
 *
 * Cancel rule: only the person who created the PO, or an admin. A cancelled PO
 * stops counting as "ordered", so its quantity becomes available again.
 *
 * Delete rule: same people. The whole PO (all lines, all styles) is removed.
 * A PO that already has shipments cannot be cancelled or deleted: delete its shipments first
 * on the Development Order Tracking page.
 */

const { SalesStyle, DevelopmentPurchaseOrder, SHIPPING_TERMS, PAYMENT_TERMS } = require('../../models/model');
const { HttpError, isAdmin } = require('../userControllers/userController');
const { EPS, round3, keyOf, bomNoOf, calcRequiredExact, calcNeed, styleTotals, orderedByRow } = require('../DevelopmentControllers/requirements');

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });

/**
 * Every style + model + season of the buyer that has a BOM, with its material rows
 * (only rows of `supplier` when one is given) and Required / Stock / Need / Ordered / Remaining.
 */
function rowOut(s, b, r, ordered) {
  const requiredQty = calcRequiredExact(r, b.qty);
  const stockQty = round3(s.bulkStock?.get(r.rowId) || 0);
  const needQty = calcNeed(requiredQty, stockQty);
  const orderedQty = ordered.get(r.rowId) || 0;
  return { ...r.toObject(), gmtsModel: s.modelCode, requiredQty, stockQty, needQty, orderedQty, remainingQty: round3(needQty - orderedQty) };
}

async function loadBoms(filter = {}) {
  const styles = await SalesStyle.find(filter);
  for (const s of styles) {
    let changed = false;
    s.boms.forEach((b) => b.rows.forEach((r) => {
      if (!r.rowId) { r.rowId = require('crypto').randomUUID(); changed = true; }
    }));
    if (changed) await s.save();
  }
  const ordered = await orderedByRow(styles.flatMap((s) => s.boms.flatMap((b) => b.rows.map((r) => r.rowId))));
  return styles.flatMap((s) => s.boms.map((b) => ({
    bomId: String(b._id), bomNo: b.bomNo, status: b.status, orderQty: b.qty,
    styleNo: s.styleNo, modelCode: s.modelCode, season: s.season,
    customer: s.customer, brandName: s.brandName, colorName: s.colorName, image: s.image,
    bomRows: b.rows.map((r) => rowOut(s, b, r, ordered)),
  })));
}

async function loadGroups(customer, supplier, season = '') {
  const filter = { customer };
  if (season) filter.season = String(season).trim().toUpperCase();
  return (await loadBoms(filter))
    .filter((g) => g.status !== 'CAD')
    .map((g) => ({ ...g, items: g.bomRows.filter((r) => !supplier || same(r.supplier, supplier)) }))
    .filter((g) => g.items.length)
    .sort((a, b) => a.styleNo.localeCompare(b.styleNo) || a.bomNo.localeCompare(b.bomNo));
}

async function loadRowInfo(rowIds) {
  const map = new Map();
  for (const g of await loadBoms({ 'boms.rows.rowId': { $in: rowIds } })) {
    for (const r of g.bomRows) {
      if (rowIds.includes(r.rowId)) map.set(r.rowId, { bom: g, row: r, requiredQty: r.requiredQty, orderedQty: r.orderedQty });
    }
  }
  return map;
}

async function loadTrackingBom(bomId) {
  const found = SalesStyle.base.isValidObjectId(bomId) ? await loadBoms({ 'boms._id': bomId }) : [];
  const g = found.find((x) => x.bomId === bomId);
  if (!g) throw new HttpError(404, 'BOM not found.');
  return { bom: { ...g, rows: g.bomRows }, style: g };
}

function readStocks(raw) {
  const map = new Map();
  if (raw === undefined || raw === null) return map;
  if (!Array.isArray(raw)) throw new HttpError(400, 'Invalid stock data.');
  for (const s of raw) {
    const v = Number(s.stockQty);
    if (!s.rowId || Number.isNaN(v) || v < 0) throw new HttpError(400, 'Stock quantity cannot be negative.');
    map.set(String(s.rowId), round3(v));
  }
  return map;
}

/** Stock + already ordered (+ the qty being ordered now) can never be more than Required. */
async function checkStocks(stocks, qtyByRow) {
  const info = await loadRowInfo([...stocks.keys()]);
  for (const [rowId, stock] of stocks) {
    const i = info.get(rowId);
    if (!i) throw new HttpError(404, 'A material in the stock list was not found. Reload and try again.');
    const need = calcNeed(i.requiredQty, stock);
    const ordering = qtyByRow.get(rowId) || 0;
    if (i.orderedQty + ordering > need + EPS) {
      throw new HttpError(
        400,
        `${i.bom.styleNo} / ${i.row.materialName}: stock ${stock} + ordered ${round3(i.orderedQty + ordering)} is more than the BOM required ${i.requiredQty}.`
      );
    }
  }
}

async function applyStocks(stocks) {
  for (const [rowId, qty] of stocks) {
    await SalesStyle.updateOne({ 'boms.rows.rowId': rowId }, { $set: { [`bulkStock.${rowId}`]: qty } });
  }
}

async function nextPoNo() {
  const d = new Date();
  const prefix = `BPO-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const last = await DevelopmentPurchaseOrder.findOne({ poNo: new RegExp(`^${prefix}`) }).sort({ poNo: -1 }).select('poNo').lean();
  const n = last ? Number(last.poNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

async function listCustomers(req, res, next) {
  try {
    res.json({ customers: (await SalesStyle.distinct('customer')).filter(Boolean).sort() });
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
    const seasons = [...new Set(groups.map((g) => g.season).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    res.json({ seasons });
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
    const pos = await DevelopmentPurchaseOrder.find({ orderType: 'Bulk' }).sort({ createdAt: -1 }).lean();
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

async function createPo(req, res, next) {
  try {
    const customer = String(req.body.customer || '').trim();
    const supplier = String(req.body.supplier || '').trim();
    if (!customer) throw new HttpError(400, 'Buyer is required.');
    if (!supplier) throw new HttpError(400, 'Supplier is required.');

    const shippingTerm = String(req.body.shippingTerm || '').trim();
    const paymentTerms = String(req.body.paymentTerms || '').trim();
    if (!SHIPPING_TERMS.includes(shippingTerm)) throw new HttpError(400, 'Select a shipping term.');
    if (!PAYMENT_TERMS.includes(paymentTerms)) throw new HttpError(400, 'Select payment terms.');

    const orderDate = new Date(req.body.orderDate || Date.now());
    const etd = toDateOrNull(req.body.etd, 'ETD');
    const deliveryDate = toDateOrNull(req.body.deliveryDate, 'ETA');
    if (Number.isNaN(orderDate.getTime())) throw new HttpError(400, 'Dates are invalid.');
    if (etd && etd < orderDate) throw new HttpError(400, 'ETD cannot be before the order date.');
    if (deliveryDate && deliveryDate < (etd || orderDate)) throw new HttpError(400, 'ETA cannot be before the ETD / order date.');

    if (!Array.isArray(req.body.lines) || req.body.lines.length === 0) throw new HttpError(400, 'Add at least one material with an order quantity.');
    const stocks = readStocks(req.body.stocks);
    const wanted = new Map();
    const prices = new Map();
    for (const l of req.body.lines) {
      const qty = Number(l.qty);
      if (!l.rowId || !(qty > 0)) throw new HttpError(400, 'Every line needs a quantity greater than 0.');
      if (wanted.has(l.rowId)) throw new HttpError(400, 'The same material is listed twice.');
      const price = Number(l.unitPrice) || 0;
      if (price < 0) throw new HttpError(400, 'Unit price cannot be negative.');
      wanted.set(l.rowId, round3(qty));
      prices.set(l.rowId, price);
    }

    // Re-read the BOMs: material details and limits come from the server.
    const season = String(req.body.season || '').trim();
    const groups = await loadGroups(customer, supplier, season);
    const byRow = new Map();
    groups.forEach((g) => g.items.forEach((it) => byRow.set(it.rowId, { g, it })));

    // Stock changes are checked together with the quantities of this PO.
    for (const rowId of stocks.keys()) {
      if (!byRow.has(rowId)) throw new HttpError(400, 'A stock row does not belong to this buyer and supplier any more. Reload and try again.');
    }
    await checkStocks(stocks, wanted);

    const lines = [];
    for (const [rowId, qty] of wanted) {
      const hit = byRow.get(rowId);
      if (!hit) throw new HttpError(400, 'A selected material does not belong to this buyer and supplier any more. Reload and try again.');
      const { g, it } = hit;
      const stock = stocks.has(rowId) ? stocks.get(rowId) : it.stockQty;
      const remaining = round3(calcNeed(it.requiredQty, stock) - it.orderedQty);
      if (qty > remaining + EPS) {
        throw new HttpError(400, `${g.styleNo} / ${it.materialName}: order qty ${qty} is more than the remaining ${remaining}.`);
      }
      lines.push({
        bomNo: g.bomNo,
        styleNo: g.styleNo,
        modelCode: g.modelCode,
        season: g.season,
        rowId,
        category: it.category,
        materialName: it.materialName,
        materialModelCode: it.materialModelCode,
        materialDescription: it.materialDescription,
        articleCode: it.articleCode,
        materialColorName: it.materialColorName,
        gmtsModel: it.gmtsModel,
        cuttableWidth: it.cuttableWidth,
        consumption: it.consumption,
        wastage: it.wastage,
        supplier: it.supplier,
        countryOrigin: it.countryOrigin,
        size: it.size,
        unit: it.unit,
        requiredQty: it.requiredQty,
        unitPrice: prices.get(rowId) || 0,
        qty,
      });
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const po = await DevelopmentPurchaseOrder.create({
          orderType: 'Bulk',
          poNo: await nextPoNo(),
          customer,
          supplier,
          shippingTerm,
          paymentTerms,
          piNo: String(req.body.piNo || '').trim(),
          orderDate,
          etd,
          deliveryDate,
          remarks: String(req.body.remarks || '').trim(),
          registeredBy: { userId: req.currentUser._id, username: req.currentUser.username }, // never trusted from the browser
          lines,
        });
        await applyStocks(stocks);
        return res.status(201).json({ po: toClient(po.toObject()) });
      } catch (error) {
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

/** Stock adjustment without a new PO: body { stocks: [{ rowId, stockQty }] }. */
async function saveStock(req, res, next) {
  try {
    const stocks = readStocks(req.body.stocks);
    if (!stocks.size) throw new HttpError(400, 'No stock quantity to save.');
    await checkStocks(stocks, new Map());
    await applyStocks(stocks);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

async function findOwnPo(req) {
  const { id } = req.params;
  if (!DevelopmentPurchaseOrder.base.isValidObjectId(id)) throw new HttpError(404, 'Purchase order not found.');
  const po = await DevelopmentPurchaseOrder.findById(id);
  if (!po || po.orderType !== 'Bulk') throw new HttpError(404, 'Purchase order not found.');
  return po;
}

const isOwnerOrAdmin = (po, user) => String(po.registeredBy?.userId) === String(user._id) || isAdmin(user);
const receivedOn = (po, rowId) => round3((po.shipments || []).reduce((n, s) => n + ((s.lines || []).find((l) => l.rowId === rowId)?.qty || 0), 0));

function assertNoShipments(po, action) {
  if ((po.shipments || []).length) {
    throw new HttpError(409, `${po.poNo} has ${po.shipments.length} shipment${po.shipments.length === 1 ? '' : 's'}. Delete the shipments on Development Order Tracking first, then ${action} the PO.`);
  }
}

/**
 * Edit the ordered qty (and unit price) of one line of an ACTIVE PO.
 * The new qty can never be more than the BOM still allows, nor less than what already arrived.
 */
async function updatePoLine(req, res, next) {
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can edit it.');
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot be edited.');

    const rowId = String(req.body.rowId || '');
    const line = po.lines.find((l) => l.rowId === rowId);
    if (!line) throw new HttpError(404, 'Material line not found in this PO.');

    if (req.body.qty !== undefined) {
      const qty = round3(Number(req.body.qty));
      if (!(qty > 0)) throw new HttpError(400, 'Order quantity must be greater than 0.');
      const info = (await loadRowInfo([rowId])).get(rowId);
      if (!info) throw new HttpError(404, 'The BOM row of this material no longer exists.');
      const need = calcNeed(info.requiredQty, Number(info.row.stockQty) || 0);
      const maxQty = round3(need - (info.orderedQty - line.qty)); // everything except this line is already taken
      if (qty > maxQty + EPS) {
        throw new HttpError(400, `${info.bom.styleNo} / ${line.materialName}: order qty ${qty} is more than the allowed ${maxQty} (BOM required ${info.requiredQty}, stock ${round3(Number(info.row.stockQty) || 0)}).`);
      }
      const received = receivedOn(po, rowId);
      if (qty + EPS < received) throw new HttpError(400, `${line.materialName}: ${received} has already been received, so the order qty cannot be lower.`);
      line.qty = qty;
    }

    if (req.body.unitPrice !== undefined) {
      const price = Number(req.body.unitPrice);
      if (Number.isNaN(price) || price < 0) throw new HttpError(400, 'Unit price cannot be negative.');
      line.unitPrice = price;
    }

    await po.save();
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
    assertNoShipments(po, 'cancel');

    po.status = 'Cancelled';
    po.cancelledAt = new Date();
    await po.save();
    res.json({ po: toClient(po.toObject()) });
  } catch (error) {
    next(error);
  }
}

/** Deletes the whole PO (every line, every style). Its quantities become available again. */
async function deletePo(req, res, next) {
  try {
    const po = await findOwnPo(req);
    if (!isOwnerOrAdmin(po, req.currentUser)) throw new HttpError(403, 'Only the person who created this PO or an admin can delete it.');
    assertNoShipments(po, 'delete');

    await po.deleteOne();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = { loadBoms, loadTrackingBom, listCustomers, listSuppliers, listSeasons, listMaterials, listPos, createPo, saveStock, updatePoLine, cancelPo, deletePo };