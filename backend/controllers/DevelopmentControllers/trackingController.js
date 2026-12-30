/**
 * backend/controllers/DevelopmentControllers/trackingController.js
 *
 * Development Order Tracking sheet: every material of every style of a season.
 * One sheet row is one of:
 *   'stock' - quantity booked from stock on a PO (line.stockQty)
 *   'po'    - quantity bought on a PO (line.qty)
 *   'bom'   - material still waiting for a PO
 * Received date = ATA. Logistics fields can be updated by any signed-in user at any time.
 * Received quantity (and so stock) still comes only from Material Receiving Store.
 */

const { DevelopmentStyle, DevelopmentBom, DevelopmentPurchaseOrder } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, norm, round3, keyOf, calcRequired, ensureRowIds, requisitionUsage, coveredByRow } = require('./requirements');
const { locked } = require('./lock');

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
    const records = await DevelopmentBom.find().select('season styleNo modelCode -_id').lean();
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/** GET /tracking?season=&styleNo=&modelCode=   (season required, the others optional) */
async function getTracking(req, res, next) {
  try {
    const season = norm(req.query.season);
    if (!season) throw new HttpError(400, 'Select a season.');
    const filter = { season };
    if (req.query.styleNo) filter.styleNo = norm(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = norm(req.query.modelCode);

    const [docs, styles] = await Promise.all([
      DevelopmentBom.find(filter).sort({ styleNo: 1, modelCode: 1 }),
      DevelopmentStyle.find(filter).lean(),
    ]);
    for (const d of docs) await ensureRowIds(d);
    const styleOf = new Map(styles.map((s) => [keyOf(s.styleNo, s.modelCode, s.season), s]));
    const rowIds = docs.flatMap((d) => d.rows.map((r) => r.rowId));
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.rowId': { $in: rowIds } })
      .sort({ createdAt: 1 })
      .lean();

    const linesOf = new Map();
    pos.forEach((po) =>
      po.lines.forEach((line) => {
        if (!linesOf.has(line.rowId)) linesOf.set(line.rowId, []);
        linesOf.get(line.rowId).push({ po, line });
      })
    );

    const usage = await requisitionUsage({ season });
    const rows = [];
    for (const doc of docs) {
      const bom = doc.toObject();
      const style = styleOf.get(keyOf(bom.styleNo, bom.modelCode, bom.season)) || {};
      const booked = new Map();
      const ordered = new Map();
      bom.rows.forEach((r) => (linesOf.get(r.rowId) || []).forEach(({ line }) => {
        booked.set(r.rowId, round3((booked.get(r.rowId) || 0) + (line.stockQty || 0)));
        ordered.set(r.rowId, round3((ordered.get(r.rowId) || 0) + line.qty));
      }));
      const fromReq = coveredByRow(bom, style.orderQty, booked, ordered, usage);
      for (const m of bom.rows) {
        const base = {
          rowId: m.rowId,
          brand: style.brandName || '',
          styleNo: bom.styleNo,
          gmtColor: [bom.modelCode, style.colorName].filter(Boolean).join(' - '),
          modelCode: bom.modelCode,
          season: bom.season,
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
            let inHouse = ''; // only a real receipt makes a material in-house
            if (received > 0) inHouse = received + EPS >= line.qty ? 'Inhouse' : 'Partial';
            rows.push({ ...base, ...c, key: `po|${poId}|${m.rowId}`, kind: 'po', poId, qty: line.qty, received, poNo: po.poNo, poDate: day(po.orderDate), inHouse });
          }
        }

        const remaining = bom.seasonCompletedAt ? 0 : round3(calcRequired(m, style.orderQty) - covered - (fromReq.get(m.rowId) || 0));
        if (!lines.length || remaining > EPS) {
          rows.push({
            ...base,
            ...cells(shared, { owner: bom.registeredBy?.username }),
            key: `bom||${m.rowId}`,
            kind: 'bom',
            poId: '',
            qty: remaining > EPS ? remaining : '',
            poNo: '',
            poDate: '',
            inHouse: bom.seasonCompletedAt ? 'Season completed' : fromReq.get(m.rowId) > 0 && !(remaining > EPS) ? 'Stock' : 'PO Pending',
          });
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

/** PUT /tracking/row   body: { kind, poId, rowId, changes } */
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
      doc = await DevelopmentBom.findOne({ 'rows.rowId': rowId });
      target = doc?.rows.find((r) => r.rowId === rowId);
    } else if (kind === 'po' || kind === 'stock') {
      if (!DevelopmentPurchaseOrder.base.isValidObjectId(poId)) throw new HttpError(404, 'Purchase order not found.');
      doc = await DevelopmentPurchaseOrder.findById(poId);
      if (doc && doc.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot be updated.');
      target = doc?.lines.find((l) => l.rowId === rowId);
      if (kind === 'stock') field = 'stockTrack';
    }
    if (!target) throw new HttpError(404, 'This row no longer exists. Reload the page.');

    target.set(field, { ...plain(target[field]), ...patch, updatedAt: now, updatedBy: by.username });

    // Keep Material Receiving Store showing the same dates / AWB / lab dip.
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

module.exports = { listTrackingOptions, getTracking, saveTrackingRow: locked(saveTrackingRow) };