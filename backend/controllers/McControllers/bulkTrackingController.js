/**
 * backend/controllers/McControllers/bulkTrackingController.js
 *
 * MC Order Tracking (Bulk): one Excel-style sheet for every BOM of a season
 * (style + model + season + BOM). Same columns as the material sheet:
 *   1. Material, 2. Requirement, Stock, 3. Purchase (PO), 4. Shipment & receive,
 *   5. Store & result.
 *
 * Data comes ONLY from bulk data (never from Development):
 *   - BOM rows + PO lines (price, qty, stock qty) -> BulkStyle.boms + Bulk POs
 *   - received entries -> valid (not voided) receipts of Bulk POs
 *     (Bulk Material Receiving Store), grouped per PO + supplier invoice.
 *
 * Any signed-in user can update the logistics notes of a row (saveTrackingRow).
 */

const { BulkStyle, BulkPurchaseOrder, BulkMaterialStock, CuttingRequisition } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, norm, round3 } = require('../DevelopmentControllers/requirements');
const { loadBoms } = require('./bulkPoController');
const { atomic } = require('./stockTx');

const TEXT = ['responsible', 'easySampleOrder', 'labDipStatus', 'awb', 'parcelWeight', 'dataSheet', 'remarks'];
const DATES = ['etd', 'eta', 'atd', 'ata'];
const ON_RECEIPT = ['etd', 'eta', 'atd', 'ata', 'awb', 'labDipStatus'];
const LAB_DIP = ['', 'Validated', 'Not Validated', 'N/A', 'Pending'];

const plain = (v) => (v?.toObject ? v.toObject() : v || {});
// only a received qty has an in date (ATA); an ETA is not an arrival
const receiptDate = (r) => (Number(r.qty) > 0 ? r.ata || r.inDate || null : null);
const stockKey = (o) => [o.styleNo, o.modelCode, o.season, o.articleCode].map(norm).join('|');

/** style+model+season+articleCode -> total qty issued in production (same as MC Stock 'Used'). */
async function issuedInProduction(groups) {
  const styleNos = [...new Set(groups.map((g) => norm(g.styleNo)).filter(Boolean))];
  const out = new Map();
  if (!styleNos.length) return out;
  const add = (k, qty) => out.set(k, round3((out.get(k) || 0) + (Number(qty) || 0)));
  const docs = await BulkMaterialStock.find({ styleNo: { $in: styleNos } })
    .select('styleNo modelCode season articleCode issuedQty')
    .lean();
  docs.forEach((d) => add(stockKey(d), d.issuedQty));
  // Booked stock counts for the style whose PO line used it, not for the style that owns the stock.
  const pos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.stockSources.0': { $exists: true } })
    .select('lines.styleNo lines.modelCode lines.season lines.articleCode lines.stockSources')
    .lean();
  for (const po of pos) {
    for (const l of po.lines || []) {
      for (const src of l.stockSources || []) add(stockKey(l), src.usedQty);
    }
  }
  // Cutting issues from unreserved stock. Issues from reservations are in usedQty above.
  const reqs = await CuttingRequisition.find({ styleNo: { $in: styleNos } }).lean();
  for (const q of reqs) {
    for (const it of q.items || []) {
      for (const issue of it.issues || []) {
        if (issue.voided) continue;
        for (const src of issue.sources || []) {
          if (src.kind !== 'Reserved') add(stockKey({ ...q, articleCode: it.articleCode }), src.qty);
        }
      }
    }
  }
  return out;
}

/**
 * Used qty is saved once per style + model + season + article, but several BOM rows
 * can share that key. Split it across them in BOM order so it is counted only once.
 * Returns rowId -> issued qty.
 */
function splitIssuedByRow(groups, issued) {
  const rowsByKey = new Map();
  for (const g of groups) {
    for (const r of g.bomRows) {
      const k = stockKey({ styleNo: g.styleNo, modelCode: g.modelCode, season: g.season, articleCode: r.articleCode });
      if (!rowsByKey.has(k)) rowsByKey.set(k, []);
      rowsByKey.get(k).push(r);
    }
  }

  const out = new Map();
  for (const [k, rows] of rowsByKey) {
    let left = issued.get(k) || 0;
    rows.forEach((r, i) => {
      const has = round3((Number(r.receivedQty) || 0) + (Number(r.stockQty) || 0));
      // the last row takes any remainder, so the total always matches MC Stock
      const take = i === rows.length - 1 ? left : Math.min(left, has);
      out.set(r.rowId, round3(take));
      left = round3(left - take);
    });
  }
  return out;
}

const latestReceipt = (po, rowId) =>
  (po.receipts || [])
    .filter((r) => !r.voided && r.rowId === rowId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .pop();

/** Season / style / model choices for the filters. */
async function listTrackingOptions(req, res, next) {
  try {
    const records = await BulkStyle.find({ 'boms.0': { $exists: true } })
      .select('season styleNo modelCode -_id')
      .lean();
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /bulk/tracking?season=&styleNo=&modelCode=   (season required, the others optional)
 * Returns every BOM of the season with its rows, its Bulk POs and its receiving entries.
 */
async function getTracking(req, res, next) {
  try {
    const season = norm(req.query.season);
    if (!season) throw new HttpError(400, 'Select a season.');
    const filter = { season, 'boms.0': { $exists: true } };
    if (req.query.styleNo) filter.styleNo = norm(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = norm(req.query.modelCode);

    const groups = (await loadBoms(filter)).sort(
      (a, b) =>
        String(a.styleNo).localeCompare(String(b.styleNo)) ||
        String(a.modelCode).localeCompare(String(b.modelCode)) ||
        String(a.season).localeCompare(String(b.season)) ||
        String(a.bomNo).localeCompare(String(b.bomNo))
    );
    if (!groups.length) return res.json({ boms: [] });

    const allRowIds = groups.flatMap((g) => g.bomRows.map((r) => r.rowId)).filter(Boolean);
    const issued = await issuedInProduction(groups);
    const issuedByRow = splitIssuedByRow(groups, issued);
    const pos = allRowIds.length
      ? await BulkPurchaseOrder.find({ status: 'Active', 'lines.rowId': { $in: allRowIds } })
          .sort({ createdAt: 1 })
          .lean()
      : [];

    const boms = groups.map((g) => {
      const rowIds = new Set(g.bomRows.map((r) => r.rowId));
      // POs of this BOM: at least one line of this BOM with a qty to buy or stock booked.
      const bomPos = pos.filter((po) =>
        po.lines.some((l) => rowIds.has(l.rowId) && (round3(l.qty) > EPS || round3(l.stockQty || 0) > EPS))
      );
      const poList = bomPos.map((po) => ({
        poId: String(po._id),
        poNo: po.poNo,
        supplier: po.supplier || '',
      }));

      // Receiving entries: one column = one PO + supplier invoice.
      // A receipt with qty 0 and expectedQty > 0 is a planned entry (expected qty saved
      // from Order Tracking); its actual received qty comes from the Bulk Receiving Store.
      const entries = [];
      for (const po of bomPos) {
        const poId = String(po._id);
        const byInvoice = new Map();
        for (const r of po.receipts || []) {
          if (r.voided) continue;
          if (!(Number(r.qty) > 0) && !(Number(r.expectedQty) > 0)) continue;
          const invoice = String(r.supplierInvoiceNo || '').trim();
          const key = `${poId}|${invoice.toUpperCase()}`;
          if (!byInvoice.has(key)) {
            byInvoice.set(key, { key, poId, poNo: po.poNo, supplier: po.supplier || '', invoiceNo: invoice, receipts: [] });
          }
          byInvoice.get(key).receipts.push(r);
        }
        for (const grp of byInvoice.values()) {
          const qtys = {}; // rowId -> actual received qty (valid receipts)
          const expected = {}; // rowId -> expected qty to receive (manual entry)
          const receiptIds = {};
          let otherQty = 0;
          let inDate = null;
          let awb = '';
          let labDipStatus = '';
          let shipType = '';
          let port = '';
          let pkg = '';
          let atd = null;
          let eta = null;
          let createdAt = null;
          grp.receipts.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
          for (const r of grp.receipts) {
            if (!rowIds.has(r.rowId)) {
              otherQty = round3(otherQty + (Number(r.qty) || 0));
              continue;
            }
            qtys[r.rowId] = round3((qtys[r.rowId] || 0) + (Number(r.qty) || 0));
            expected[r.rowId] = Math.max(Number(expected[r.rowId]) || 0, Number(r.expectedQty) || 0);
            receiptIds[r.rowId] = r.receiptId;
            const d = receiptDate(r);
            if (d && (!inDate || new Date(d) > new Date(inDate))) inDate = d;
            if (r.shipType) shipType = r.shipType;
            if (r.port) port = r.port;
            if (r.pkg) pkg = r.pkg;
            if (r.awb) awb = r.awb;
            if (r.labDipStatus) labDipStatus = r.labDipStatus;
            if (r.atd) atd = r.atd;
            if (r.eta) eta = r.eta;
            if (r.createdAt && (!createdAt || new Date(r.createdAt) > new Date(createdAt))) createdAt = r.createdAt;
          }
          // An entry that only carries other BOMs' materials is not part of this BOM.
          if (!Object.keys(qtys).length) continue;
          entries.push({
            entryId: grp.key,
            poId,
            poNo: po.poNo,
            supplier: grp.supplier,
            invoiceNo: grp.invoiceNo,
            shipType,
            port,
            pkg,
            atd: atd ? new Date(atd).toISOString() : null,
            eta: eta ? new Date(eta).toISOString() : null,
            inDate: inDate ? new Date(inDate).toISOString() : null, // ATA (auto = receiving in date)
            awb,
            labDipStatus,
            qtys,
            expected,
            receiptIds,
            otherQty,
            createdAt: createdAt || po.createdAt || null,
          });
        }
      }
      entries.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

      const rows = g.bomRows.map((r) => ({
        rowId: r.rowId,
        category: r.category,
        materialName: r.materialName,
        materialModelCode: r.materialModelCode || '',
        materialDescription: r.materialDescription || '',
        articleCode: r.articleCode || '',
        materialColorName: r.materialColorName || '',
        cuttableWidth: r.cuttableWidth || '',
        size: r.size || '',
        unit: r.unit,
        supplier: r.supplier || '',
        countryOrigin: r.countryOrigin || '',
        unitPrice: Number(r.unitPrice) || 0,
        consumption: r.consumption || 0,
        wastage: r.wastage || 0,
        requiredQty: r.requiredQty,
        issuedQty: issuedByRow.get(r.rowId) || 0,
        stockQty: r.stockQty,
        needQty: r.needQty,
        orderedQty: r.orderedQty,
        remainingQty: r.remainingQty,
        pos: (r.previousPos || [])
          .filter((p) => round3(p.qty) > EPS || round3(p.stockQty || 0) > EPS)
          .map((p) => ({ poId: p.poId, poNo: p.poNo, qty: p.qty, stockQty: p.stockQty || 0, unitPrice: p.unitPrice || 0 })),
      }));

      return {
        bomId: g.bomId,
        bomNo: g.bomNo,
        status: g.status,
        orderQty: g.orderQty,
        styleNo: g.styleNo,
        modelCode: g.modelCode,
        season: g.season,
        customer: g.customer || '',
        brandName: g.brandName || '',
        colorName: g.colorName || '',
        image: g.image || null,
        rows,
        pos: poList,
        entries,
      };
    });

    res.json({ boms });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /bulk/tracking/invoice?poId=&invoiceNo=
 * Received info of one PO + supplier invoice (Bulk Material Receiving Store).
 * The Order Tracking page uses it to fill a new entry when the entered invoice
 * no already exists for the selected PO.
 */
async function lookupInvoice(req, res, next) {
  try {
    const poId = String(req.query.poId || '');
    const invoiceNo = String(req.query.invoiceNo || '').trim();
    if (!invoiceNo || !BulkPurchaseOrder.base.isValidObjectId(poId)) return res.json({ found: false });
    const po = await BulkPurchaseOrder.findById(poId).lean();
    if (!po) return res.json({ found: false });
    const invKey = invoiceNo.toUpperCase();
    const receipts = (po.receipts || [])
      .filter(
        (r) =>
          !r.voided &&
          String(r.supplierInvoiceNo || '').trim().toUpperCase() === invKey &&
          (Number(r.qty) > 0 || Number(r.expectedQty) > 0)
      )
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    if (!receipts.length) return res.json({ found: false });

    const qtys = {};
    const expected = {};
    let inDate = null;
    let shipType = '';
    let port = '';
    let pkg = '';
    let awb = '';
    let atd = null;
    let eta = null;
    for (const r of receipts) {
      const qty = Number(r.qty) || 0;
      if (qty > 0) qtys[r.rowId] = round3((qtys[r.rowId] || 0) + qty);
      expected[r.rowId] = Math.max(Number(expected[r.rowId]) || 0, Number(r.expectedQty) || 0);
      const d = receiptDate(r);
      if (d && (!inDate || new Date(d) > new Date(inDate))) inDate = d;
      if (r.shipType) shipType = r.shipType;
      if (r.port) port = r.port;
      if (r.pkg) pkg = r.pkg;
      if (r.awb) awb = r.awb;
      if (r.atd) atd = r.atd;
      if (r.eta) eta = r.eta;
    }
    res.json({
      found: true,
      entry: {
        poId,
        poNo: po.poNo,
        supplier: po.supplier || '',
        invoiceNo,
        shipType,
        port,
        pkg,
        awb,
        atd: atd ? new Date(atd).toISOString() : null,
        eta: eta ? new Date(eta).toISOString() : null,
        inDate: inDate ? new Date(inDate).toISOString() : null,
        qtys,
        expected,
      },
    });
  } catch (error) {
    next(error);
  }
}

function readChanges(changes = {}) {
  const out = {};
  for (const k of TEXT) {
    if (changes[k] !== undefined) out[k] = String(changes[k] || '').trim().slice(0, k === 'remarks' ? 500 : 120);
  }
  for (const k of DATES) {
    if (changes[k] === undefined) continue;
    const d = changes[k] ? new Date(changes[k]) : null;
    if (d && Number.isNaN(d.getTime())) throw new HttpError(400, `${k.toUpperCase()} is invalid.`);
    out[k] = d;
  }
  if (out.labDipStatus !== undefined && !LAB_DIP.includes(out.labDipStatus)) throw new HttpError(400, 'Select a valid Lab Dip Status.');
  return out;
}

/** PUT /bulk/tracking/row   body: { kind, poId, rowId, changes } */
async function saveTrackingRow(req, res, next) {
  try {
    const { kind, poId, rowId } = req.body;
    const patch = readChanges(req.body.changes);
    const now = new Date();
    const by = { userId: req.currentUser._id, username: req.currentUser.username };

    let doc;
    let target;
    let field = 'track';
    if (kind === 'bom') {
      doc = await BulkStyle.findOne({ 'boms.rows.rowId': rowId });
      target = doc?.boms.flatMap((b) => b.rows).find((r) => r.rowId === rowId);
    } else if (kind === 'po' || kind === 'stock') {
      if (!BulkPurchaseOrder.base.isValidObjectId(poId)) throw new HttpError(404, 'Purchase order not found.');
      doc = await BulkPurchaseOrder.findById(poId);
      if (doc && doc.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot be updated.');
      target = doc?.lines.find((l) => l.rowId === rowId);
      if (kind === 'stock') field = 'stockTrack';
    }
    if (!target) throw new HttpError(404, 'This row no longer exists. Reload the page.');

    target.set(field, { ...plain(target[field]), ...patch, updatedAt: now, updatedBy: by.username });

    // Keep the Bulk Material Receiving Store showing the same dates / AWB / lab dip.
    const receipt = kind === 'po' ? latestReceipt(doc, rowId) : null;
    if (receipt) {
      const shared = ON_RECEIPT.filter((k) => patch[k] !== undefined);
      shared.forEach((k) => {
        receipt[k] = patch[k];
      });
      if (patch.ata) receipt.inDate = patch.ata;
      if (shared.length) {
        receipt.updatedAt = now;
        receipt.updatedBy = by;
        receipt.history.push({ at: now, by: by.username, action: 'Edited', qty: receipt.qty, supplierInvoiceNo: receipt.supplierInvoiceNo, inDate: receipt.inDate });
      }
    }

    await doc.save();
    res.json({ ok: true });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

module.exports = { listTrackingOptions, getTracking, lookupInvoice, saveTrackingRow: atomic(saveTrackingRow) };