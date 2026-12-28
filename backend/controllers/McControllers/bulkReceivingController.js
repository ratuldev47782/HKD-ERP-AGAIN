/**
 * backend/controllers/McControllers/bulkReceivingController.js
 *
 * MC Bulk Material Receiving Store. Receipts live in BulkPurchaseOrder.receipts
 * (embedded) for Bulk POs (orderType: 'Bulk').
 *
 * - Every received line is its own receipt row (one row = one material of an entry).
 * - Each PO keeps its own receiving records, linked to PO No. + Style + Model + Season + Article Code.
 * - Several invoices per PO, several entries per invoice: all fine.
 * - Over-delivery is allowed. `overQty` is the part of an entry above the PO qty (shown red).
 * - Voiding is disabled (DELETE returns 403). Voided entries stay and do not count in any total.
 * - Received material becomes bulk stock of its style + model + season + article code and is
 *   available to Bulk Purchase Orders through the free bulk stock pool.
 */

const crypto = require('crypto');
const { BulkPurchaseOrder, BulkMaterialStock } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3 } = require('../DevelopmentControllers/requirements');
const bulkStock = require('./bulkStockController');

const LAB_DIP_STATUSES = ['Validated', 'Not Validated', 'N/A', 'Pending'];
const SHIP_MODES = ['', 'FCL', 'LCL', 'Air Freight', 'Courier', 'Sea-Air', 'Air-Sea', 'By Road', 'By Rail', 'Hand Carry', 'Break Bulk', 'Local Delivery'];

const whoIs = (u) => ({ userId: u._id, username: u.username });

function readDate(v, label) {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new HttpError(400, `${label} is invalid.`);
  return d;
}

const readOptDate = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${label} is invalid.`);
  return d;
};

const readMode = (v) => {
  const s = String(v || '').trim();
  if (!SHIP_MODES.includes(s)) throw new HttpError(400, 'Select a valid Shipment Mode.');
  return s;
};

const readExpected = (v) => {
  const qty = round3(Number(v));
  if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'Expected quantity must be 0 or more.');
  return qty;
};

const validQty = (v) => {
  const qty = round3(Number(v));
  if (!(qty > 0)) throw new HttpError(400, 'Received quantity must be greater than 0.');
  return qty;
};

const readLabDip = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  if (!LAB_DIP_STATUSES.includes(s)) throw new HttpError(400, 'Select a valid Lab Dip Status.');
  return s;
};

/** rowId -> total of valid (not voided) receipts of one PO. */
const receivedMap = (po) => {
  const m = new Map();
  (po.receipts || []).forEach((r) => {
    if (!r.voided) m.set(r.rowId, round3((m.get(r.rowId) || 0) + r.qty));
  });
  return m;
};

async function findBulkPo(id) {
  if (!BulkPurchaseOrder.base.isValidObjectId(id)) throw new HttpError(404, 'Purchase order not found.');
  const po = await BulkPurchaseOrder.findById(id);
  if (!po) throw new HttpError(404, 'Purchase order not found.');
  return po;
}

/** Active Bulk POs with their lines and what is already received (for the receiving form). */
async function listReceivablePos(req, res, next) {
  try {
    await bulkStock.syncStockFromReceipts();
    const pos = await BulkPurchaseOrder.find({ status: 'Active' })
      .select('poNo customer supplier orderDate lines.rowId lines.bomNo lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts')
      .sort({ createdAt: -1 })
      
      .lean();
    res.json({
      pos: pos
        .filter((po) => po.lines.some((l) => l.qty > 0))
        .map((po) => {
          const entries = new Map();
          for (const r of po.receipts || []) {
            if (r.voided) continue;
            const key = String(r.supplierInvoiceNo || '').trim().toUpperCase();
            if (!key) continue;
            if (entries.has(key)) {
              if (Number(r.qty) > 0) entries.get(key).rows.push(r.rowId);
              continue;
            }
            entries.set(key, {
              invoiceNo: r.supplierInvoiceNo,
              rows: Number(r.qty) > 0 ? [r.rowId] : [],
              inDate: r.ata || r.inDate || null,
              ata: r.ata || null,
              awb: r.awb || '',
              labDipStatus: r.labDipStatus || '',
            });
          }
          return {
            id: String(po._id),
            poNo: po.poNo,
            customer: po.customer,
            supplier: po.supplier,
            orderDate: po.orderDate,
            lines: po.lines.filter((l) => l.qty > 0),
            received: Object.fromEntries(receivedMap(po)),
            entries: [...entries.values()],
          };
        }),
    });
  } catch (error) {
    next(error);
  }
}

/** Every receipt entry of every Bulk PO, newest first, with the over-delivery part of each entry. */
async function listReceipts(req, res, next) {
  try {
    await bulkStock.syncStockFromReceipts();
    const includeVoided = String(req.query.includeVoided || '') === '1';
    const pos = await BulkPurchaseOrder.find({ 'receipts.0': { $exists: true } }).lean();

    const out = [];
    for (const po of pos) {
      const lineOf = new Map(po.lines.map((l) => [l.rowId, l]));
      const valid = (po.receipts || [])
        .filter((r) => !r.voided)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const total = new Map();
      const over = new Map();
      valid.forEach((r) => {
        const poQty = lineOf.get(r.rowId)?.qty || 0;
        const before = total.get(r.rowId) || 0;
        const after = round3(before + r.qty);
        total.set(r.rowId, after);
        over.set(r.receiptId, round3(Math.max(after - poQty, 0) - Math.max(before - poQty, 0)));
      });

      for (const r of po.receipts) {
        if (r.voided && !includeVoided) continue;
        if (!(Number(r.qty) > 0)) continue;
        const line = lineOf.get(r.rowId) || {};
        out.push({
          poId: String(po._id),
          poNo: po.poNo,
          buyer: r.buyer || po.customer,
          supplier: po.supplier,
          receiptId: r.receiptId,
          batchId: r.batchId,
          rowId: r.rowId,
          styleNo: r.styleNo,
          modelCode: r.modelCode,
          season: r.season,
          articleCode: r.articleCode,
          materialName: line.materialName || '',
          unit: line.unit || '',
          supplierInvoiceNo: r.supplierInvoiceNo,
          inDate: r.ata || r.inDate,
          awb: r.awb || '',
          labDipStatus: r.labDipStatus || '',
          qty: r.qty,
          poQty: line.qty || 0,
          totalReceived: total.get(r.rowId) || 0,
          overQty: r.voided ? 0 : over.get(r.receiptId) || 0,
          voided: Boolean(r.voided),
          voidReason: r.voidReason || '',
          voidedAt: r.voidedAt || null,
          createdAt: r.createdAt,
          createdBy: r.createdBy?.username || '',
          history: r.history || [],
        });
      }
    }
    out.sort((a, b) => new Date(b.inDate) - new Date(a.inDate) || new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ receipts: out });
  } catch (error) {
    next(error);
  }
}

/**
 * body: { poId, supplierInvoiceNo, inDate, lines: [{ rowId, qty }] }
 * Each line becomes a separate receipt entry. No limit against the PO qty.
 */
async function createReceipts(req, res, next) {
  try {
    const po = await findBulkPo(req.body.poId);
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot receive material.');

    const supplierInvoiceNo = String(req.body.supplierInvoiceNo || '').trim();
    if (!supplierInvoiceNo) throw new HttpError(400, 'Supplier invoice no is required.');
    const inDateRaw = req.body.inDate ? readDate(req.body.inDate, 'In date') : null;
    const awb = String(req.body.awb || '').trim().slice(0, 120);
    const labDipStatus = readLabDip(req.body.labDipStatus);
    const shipType = readMode(req.body.shipType);
    const port = String(req.body.port || '').trim().slice(0, 120);
    const pkg = String(req.body.pkg || '').trim().slice(0, 120);
    const atd = readOptDate(req.body.atd, 'ATD');
    const eta = readOptDate(req.body.eta, 'ETA');

    const lines = Array.isArray(req.body.lines)
      ? req.body.lines.filter((l) => Number(l.qty) > 0 || Number(l.expectedQty) > 0)
      : [];
    if (lines.some((l) => Number(l.qty) > 0) && !inDateRaw) throw new HttpError(400, 'In date is required.');

    const invKey = supplierInvoiceNo.trim().toUpperCase();
    const batchId = crypto.randomUUID();
    const now = new Date();
    const by = whoIs(req.currentUser);

    // Header-only save of an invoice that already exists for this PO (no quantity lines yet).
    if (!lines.length) {
      const sameInv = po.receipts.filter(
        (r) => !r.voided && String(r.supplierInvoiceNo || '').trim().toUpperCase() === invKey
      );
      if (!sameInv.length) throw new HttpError(400, 'Enter an expected or received quantity for at least one material.');
      for (const target of sameInv) {
        if (shipType) target.shipType = shipType;
        if (port) target.port = port;
        if (pkg) target.pkg = pkg;
        if (atd) target.atd = atd;
        if (eta) target.eta = eta;
        if (awb) target.awb = awb;
        if (labDipStatus) target.labDipStatus = labDipStatus;
        target.updatedAt = now;
        target.updatedBy = by;
      }
      await po.save();
      return res.status(201).json({ ok: true, count: 0, batchId });
    }
    for (const l of lines) {
      const poLine = po.lines.find((x) => x.rowId === l.rowId);
      if (!poLine) throw new HttpError(400, 'A material does not belong to this PO.');
      if (!(poLine.qty > 0)) throw new HttpError(400, 'This material is fully covered by stock.');
      const qty = Number(l.qty) > 0 ? validQty(l.qty) : 0;
      const exp = l.expectedQty !== undefined && l.expectedQty !== null && l.expectedQty !== '' ? readExpected(l.expectedQty) : null;
      const sameEntry = po.receipts.filter(
        (r) => !r.voided && String(r.supplierInvoiceNo || '').trim().toUpperCase() === invKey
      );
      const target =
        sameEntry.find((r) => r.rowId === poLine.rowId && !(Number(r.qty) > 0)) ||
        sameEntry.find((r) => r.rowId === poLine.rowId);
      if (target) {
        if (qty > 0) {
          const totalQty = round3((Number(target.qty) || 0) + qty);
          target.batchId = batchId;
          target.qty = totalQty;
          target.inDate = inDateRaw || target.inDate;
          target.ata = target.inDate; // ATA (in date) is automatic
          target.history.push({ at: now, by: by.username, action: 'Created', qty: totalQty, supplierInvoiceNo, inDate: target.inDate });
        }
        if (exp !== null) target.expectedQty = exp;
        else if (!(Number(target.expectedQty) > 0)) target.expectedQty = target.qty;
        if (shipType) target.shipType = shipType;
        if (port) target.port = port;
        if (pkg) target.pkg = pkg;
        if (atd) target.atd = atd;
        if (eta) target.eta = eta;
        target.awb = awb || target.awb;
        target.labDipStatus = labDipStatus || target.labDipStatus;
        target.updatedAt = now;
        target.updatedBy = by;
        continue;
      }
      po.receipts.push({
        receiptId: crypto.randomUUID(),
        batchId,
        rowId: poLine.rowId,
        styleNo: poLine.styleNo,
        modelCode: poLine.modelCode,
        season: poLine.season,
        articleCode: poLine.articleCode,
        buyer: po.customer,
        supplierInvoiceNo,
        shipType,
        port,
        pkg,
        inDate: inDateRaw,
        atd,
        eta,
        ata: qty > 0 ? inDateRaw : null,
        awb,
        labDipStatus,
        expectedQty: exp !== null ? exp : qty,
        qty,
        createdAt: now,
        createdBy: by,
        history: [{ at: now, by: by.username, action: 'Created', qty, supplierInvoiceNo, inDate: inDateRaw }],
      });
    }
    await po.save();
    await bulkStock.syncStockFromReceipts();
    res.status(201).json({ ok: true, count: lines.length, batchId });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/** PATCH /bulk/receiving/:poId/:receiptId  body: { supplierInvoiceNo?, inDate?, qty?, awb?, labDipStatus? } */
async function updateReceipt(req, res, next) {
  try {
    const po = await findBulkPo(req.params.poId);
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot receive or edit material.');
    const r = po.receipts.find((x) => x.receiptId === req.params.receiptId);
    if (!r) throw new HttpError(404, 'Receiving entry not found.');
    if (r.voided) throw new HttpError(409, 'A voided entry cannot be edited.');
    const oldInvoice = String(r.supplierInvoiceNo || '').trim().toUpperCase();

    if (req.body.supplierInvoiceNo !== undefined) {
      const inv = String(req.body.supplierInvoiceNo).trim();
      if (!inv) throw new HttpError(400, 'Supplier invoice no is required.');
      r.supplierInvoiceNo = inv;
    }
    if (req.body.inDate !== undefined) {
      r.inDate = readDate(req.body.inDate, 'In date');
      if (Number(r.qty) > 0) r.ata = r.inDate; // ATA (in date) is automatic
    }
    if (req.body.qty !== undefined) {
      if (req.body.qty === '' || req.body.qty === null) throw new HttpError(400, 'Enter the received quantity.');
      const newQty = Number(req.body.qty) === 0 ? 0 : validQty(req.body.qty); // 0 = remove a wrong receipt
      const poLine = po.lines.find((x) => x.rowId === r.rowId);
      if (!poLine) throw new HttpError(400, 'A material does not belong to this PO.');
      if (!(poLine.qty > 0)) throw new HttpError(400, 'This material is fully covered by stock.');
      const less = round3((Number(r.qty) || 0) - newQty);
      if (less > EPS) {
        const key = (v) => String(v || '').trim().toUpperCase();
        await bulkStock.syncStockFromReceipts();
        const d = await BulkMaterialStock.findOne({
          styleNo: key(r.styleNo), modelCode: key(r.modelCode), season: key(r.season), articleCode: key(r.articleCode),
        }).select('-ledger').lean();
        if (d && bulkStock.leftOf(d) - less < -EPS) {
          throw new HttpError(409, `Cannot reduce by ${less}: only ${Math.max(bulkStock.leftOf(d), 0)} of this stock is not yet booked or used.`);
        }
      }
      r.qty = newQty;
      if (newQty === 0) {
        r.expectedQty = 0;
        r.ata = null;
      }
    }
    if (req.body.awb !== undefined) r.awb = String(req.body.awb || '').trim().slice(0, 120);
    if (req.body.labDipStatus !== undefined) r.labDipStatus = readLabDip(req.body.labDipStatus);
    if (req.body.shipType !== undefined) r.shipType = readMode(req.body.shipType);
    if (req.body.port !== undefined) r.port = String(req.body.port || '').trim().slice(0, 120);
    if (req.body.pkg !== undefined) r.pkg = String(req.body.pkg || '').trim().slice(0, 120);
    if (req.body.atd !== undefined) r.atd = readOptDate(req.body.atd, 'ATD');
    if (req.body.eta !== undefined) r.eta = readOptDate(req.body.eta, 'ETA');
    if (req.body.expectedQty !== undefined) r.expectedQty = readExpected(req.body.expectedQty);
    if (Number(r.qty) > 0 && r.inDate) r.ata = r.inDate;

    if (req.body.wholeInvoice) {
      for (const o of po.receipts) {
        if (o.voided || o.receiptId === r.receiptId || String(o.supplierInvoiceNo || '').trim().toUpperCase() !== oldInvoice) continue;
        for (const k of ['supplierInvoiceNo', 'shipType', 'port', 'awb', 'pkg', 'atd', 'eta']) {
          if (req.body[k] !== undefined) o[k] = r[k];
        }
      }
    }

    const by = whoIs(req.currentUser);
    r.updatedAt = new Date();
    r.updatedBy = by;
    r.history.push({ at: r.updatedAt, by: by.username, action: 'Edited', qty: r.qty, supplierInvoiceNo: r.supplierInvoiceNo, inDate: r.inDate });
    await po.save();
    await bulkStock.syncStockFromReceipts();
    res.json({ ok: true });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/** DELETE /bulk/receiving/:poId/:receiptId — voiding bulk receipts is disabled. */
async function voidReceipt(req, res, next) {
  return next(new HttpError(403, 'Voiding a received material receipt is not allowed.'));
}

module.exports = { listReceivablePos, listReceipts, createReceipts, updateReceipt, voidReceipt, receivedMap, EPS };
