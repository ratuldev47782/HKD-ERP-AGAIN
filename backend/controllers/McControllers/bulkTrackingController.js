/**
 * backend/controllers/McControllers/bulkTrackingController.js
 *
 * MC Order Tracking (Bulk): every material of every Bulk style of a season.
 * Same rules as Development Order Tracking:
 *   'stock' - quantity booked from bulk stock on an active Bulk PO (line.stockQty)
 *   'po'    - quantity bought on an active Bulk PO (line.qty)
 *   'bom'   - material still waiting for a Bulk PO
 * Received quantity and stock come only from the Bulk Material Receiving Store
 * (valid, not voided receipts on the Bulk PO). Logistics fields can be updated
 * by any signed-in user at any time.
 */

const { SalesStyle, DevelopmentPurchaseOrder } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, norm, round3, calcRequiredExact } = require('../DevelopmentControllers/requirements');

const TEXT = ['responsible', 'easySampleOrder', 'labDipStatus', 'awb', 'parcelWeight', 'dataSheet', 'remarks'];
const DATES = ['etd', 'eta', 'atd', 'ata'];
const ON_RECEIPT = ['etd', 'eta', 'atd', 'ata', 'awb', 'labDipStatus'];
const LAB_DIP = ['', 'Validated', 'Not Validated', 'N/A', 'Pending'];

const day = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');
const plain = (v) => (v?.toObject ? v.toObject() : v || {});

/** The editable cells of one sheet row. A receipt value wins over the saved note. */
function cells(t, { receipt, po, received = 0, owner }) {
  const r = receipt || {};
  return {
    responsible: t.responsible || owner || '',
    easySampleOrder: t.easySampleOrder || '',
    labDipStatus: r.labDipStatus || t.labDipStatus || '',
    etd: day(r.etd || t.etd || po?.etd),
    eta: day(r.eta || t.eta || po?.deliveryDate),
    awb: r.awb || t.awb || '',
    parcelWeight: t.parcelWeight || '',
    atd: day(r.atd || t.atd),
    ata: day(r.ata || (received > 0 ? r.inDate : null) || t.ata),
    dataSheet: t.dataSheet || '',
    remarks: t.remarks || '',
  };
}

const latestReceipt = (po, rowId) =>
  (po.receipts || [])
    .filter((r) => !r.voided && r.rowId === rowId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .pop();

/** Season / style / model choices for the filters. */
async function listTrackingOptions(req, res, next) {
  try {
    const records = await SalesStyle.find({ 'boms.0': { $exists: true } })
      .select('season styleNo modelCode -_id')
      .lean();
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/** GET /bulk/tracking?season=&styleNo=&modelCode=   (season required, the others optional) */
async function getTracking(req, res, next) {
  try {
    const season = norm(req.query.season);
    if (!season) throw new HttpError(400, 'Select a season.');
    const filter = { season, 'boms.0': { $exists: true } };
    if (req.query.styleNo) filter.styleNo = norm(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = norm(req.query.modelCode);

    const styles = await SalesStyle.find(filter).sort({ styleNo: 1, modelCode: 1 });
    // Make sure every BOM row has a stable rowId (older rows may not have one yet).
    let changed = false;
    styles.forEach((s) =>
      s.boms.forEach((b) =>
        b.rows.forEach((r) => {
          if (!r.rowId) {
            r.rowId = require('crypto').randomUUID();
            changed = true;
          }
        })
      )
    );
    if (changed) for (const s of styles) await s.save();

    const docs = styles.map((s) => s.toObject());
    const rowIds = docs.flatMap((s) => s.boms.flatMap((b) => b.rows.map((r) => r.rowId)));
    const pos = rowIds.length
      ? await DevelopmentPurchaseOrder.find({ orderType: 'Bulk', status: 'Active', 'lines.rowId': { $in: rowIds } })
          .sort({ createdAt: 1 })
          .lean()
      : [];

    const linesOf = new Map();
    pos.forEach((po) =>
      po.lines.forEach((line) => {
        if (!linesOf.has(line.rowId)) linesOf.set(line.rowId, []);
        linesOf.get(line.rowId).push({ po, line });
      })
    );

    const rows = [];
    for (const style of docs) {
      for (const b of style.boms || []) {
        for (const m of b.rows || []) {
          const base = {
            rowId: m.rowId,
            brand: style.brandName || '',
            styleNo: style.styleNo,
            gmtColor: [style.modelCode, style.colorName].filter(Boolean).join(' - '),
            modelCode: style.modelCode,
            season: style.season,
            materialName: m.materialName,
            materialModelCode: m.materialModelCode || '',
            materialDescription: m.materialDescription || '',
            articleCode: m.articleCode || '',
            materialColorName: m.materialColorName || '',
            size: m.size || '',
            unit: m.unit,
            supplier: m.supplier || '',
            countryOrigin: m.countryOrigin || '',
          };
          const shared = plain(m.track);
          const lines = linesOf.get(m.rowId) || [];
          let covered = 0;

          for (const { po, line } of lines) {
            const poId = String(po._id);
            const owner = po.registeredBy?.username;
            covered = round3(covered + (line.stockQty || 0) + line.qty);
            if (line.stockQty > EPS) {
              rows.push({
                ...base,
                ...cells({ ...shared, ...plain(line.stockTrack) }, { owner }),
                key: `stock|${poId}|${m.rowId}`,
                kind: 'stock',
                poId,
                qty: line.stockQty,
                poNo: '0',
                bookedOn: po.poNo,
                poDate: '',
                inHouse: 'Stock',
              });
            }
            if (line.qty > EPS) {
              const received = round3((po.receipts || []).reduce((n, r) => (r.rowId === m.rowId && !r.voided ? n + r.qty : n), 0));
              const c = cells({ ...shared, ...plain(line.track) }, { owner, po, received, receipt: latestReceipt(po, m.rowId) });
              let inHouse = c.ata ? 'Inhouse' : '';
              if (received > 0) inHouse = received + EPS >= line.qty ? 'Inhouse' : 'Partial';
              rows.push({ ...base, ...c, key: `po|${poId}|${m.rowId}`, kind: 'po', poId, qty: line.qty, received, poNo: po.poNo, poDate: day(po.orderDate), inHouse });
            }
          }

          const remaining = round3(calcRequiredExact(m, b.qty) - covered);
          if (!lines.length || remaining > EPS) {
            rows.push({
              ...base,
              ...cells(shared, { owner: b.registeredBy?.username || style.registeredBy?.username }),
              key: `bom||${m.rowId}`,
              kind: 'bom',
              poId: '',
              qty: remaining > EPS ? remaining : '',
              poNo: '',
              poDate: '',
              inHouse: 'PO Pending',
            });
          }
        }
      }
    }
    res.json({ rows });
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
      doc = await SalesStyle.findOne({ 'boms.rows.rowId': rowId });
      target = doc?.boms.flatMap((b) => b.rows).find((r) => r.rowId === rowId);
    } else if (kind === 'po' || kind === 'stock') {
      if (!DevelopmentPurchaseOrder.base.isValidObjectId(poId)) throw new HttpError(404, 'Purchase order not found.');
      doc = await DevelopmentPurchaseOrder.findById(poId);
      if (doc && doc.orderType !== 'Bulk') throw new HttpError(404, 'Purchase order not found.');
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

module.exports = { listTrackingOptions, getTracking, saveTrackingRow };
