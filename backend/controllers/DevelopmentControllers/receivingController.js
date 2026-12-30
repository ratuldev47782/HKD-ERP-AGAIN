/**
 * backend/controllers/DevelopmentControllers/receivingController.js
 *
 * Material Receiving Store. Receipts live in PurchaseOrders.receipts (embedded) and are
 * the ONE receiving record of the project: Development Order Tracking shows the same
 * receipts as its receiving entries (one entry = one PO No. + one Supplier Invoice No.).
 *
 * - Every received line is its own receipt row (one row = one material of an entry).
 * - Several invoices per PO, several entries per invoice: all fine.
 * - Over-delivery is allowed. `overQty` is the part of an entry that goes above the PO qty (shown red).
 * - Delete = void (voided: true). Voided entries stay, but do not count in any total.
 * - Received material is the stock of its style + model + season. It becomes free to use in any
 *   season when that season is completed on Stock Management (see stockController.js).
 * - ETD, ETA, ATA, Type, Port and PKG are managed on Development Order Tracking (section 4), not here.
 * - AWB and Lab Dip Status are typed manually on the receiving form and on Order Tracking.
 * - Expected-only rows (qty 0, made on Order Tracking before arrival) are not listed here
 *   until a received qty is entered for them.
 * - Any signed-in user can create, edit and void (no roles yet).
 */

const crypto = require('crypto');
const { DevelopmentPurchaseOrder, DevelopmentMaterialStock } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3 } = require('./requirements');
const stock = require('./stockController');
const { locked } = require('./lock');

const recent = new Map(); // same receiving form sent twice -> time of the first save
const REPEAT_MS = 15000;

const LAB_DIP_STATUSES = ['Validated', 'Not Validated', 'N/A', 'Pending'];

const whoIs = (u) => ({ userId: u._id, username: u.username });
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });

function readDate(v, label) {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new HttpError(400, `${label} is invalid.`);
  return d;
}

const validQty = (v) => {
  const qty = round3(Number(v));
  if (!(qty > 0)) throw new HttpError(400, 'Received quantity must be greater than 0.');
  return qty;
};

/** Optional date typed by hand (null when empty). */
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

async function findDevPo(id) {
  if (!DevelopmentPurchaseOrder.base.isValidObjectId(id)) throw new HttpError(404, 'Purchase order not found.');
  const po = await DevelopmentPurchaseOrder.findById(id);
  if (!po || po.orderType === 'Bulk') throw new HttpError(404, 'Purchase order not found.');
  return po;
}

/** Active Development POs with their lines and what is already received (for the receiving form). */
async function listReceivablePos(req, res, next) {
  try {
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active' })
      .select('poNo customer supplier orderDate lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts')
      .sort({ createdAt: -1 })
      .lean();
    res.json({
      pos: pos.filter((po) => po.lines.some((l) => l.qty > 0)).map((po) => {
        // Existing receiving entries of this PO (for the auto In date = ATA of the entry).
        const entries = new Map();
        for (const r of po.receipts || []) {
          if (r.voided) continue;
          const key = String(r.supplierInvoiceNo || '').trim().toUpperCase();
          if (!key || entries.has(key)) continue;
          entries.set(key, {
            invoiceNo: r.supplierInvoiceNo,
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

/** Every receipt entry of every Development PO, newest first, with the over-delivery part of each entry. */
async function listReceipts(req, res, next) {
  try {
    const includeVoided = String(req.query.includeVoided || '') === '1';
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, 'receipts.0': { $exists: true } }).lean();

    const out = [];
    for (const po of pos) {
      const lineOf = new Map(po.lines.map((l) => [l.rowId, l]));
      const valid = (po.receipts || []).filter((r) => !r.voided).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const total = new Map();
      const over = new Map(); // receiptId -> part of the entry above the PO qty
      valid.forEach((r) => {
        const poQty = lineOf.get(r.rowId)?.qty || 0;
        const before = total.get(r.rowId) || 0;
        const after = round3(before + r.qty);
        total.set(r.rowId, after);
        over.set(r.receiptId, round3(Math.max(after - poQty, 0) - Math.max(before - poQty, 0)));
      });

      for (const r of po.receipts) {
        if (r.voided && !includeVoided) continue;
        if (!(Number(r.qty) > 0)) continue; // expected-only row of a receiving entry (not received yet)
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
    const po = await findDevPo(req.body.poId);
    if (po.status !== 'Active') throw new HttpError(409, 'A cancelled PO cannot receive material.');

    const supplierInvoiceNo = String(req.body.supplierInvoiceNo || '').trim();
    if (!supplierInvoiceNo) throw new HttpError(400, 'Supplier invoice no is required.');
    const inDate = readDate(req.body.inDate, 'In date');
    const awb = String(req.body.awb || '').trim().slice(0, 120);
    const labDipStatus = readLabDip(req.body.labDipStatus);

    const lines = Array.isArray(req.body.lines) ? req.body.lines.filter((l) => Number(l.qty) > 0) : [];
    if (!lines.length) throw new HttpError(400, 'Enter a received quantity for at least one material.');

    const invKey = supplierInvoiceNo.trim().toUpperCase();
    const signature = JSON.stringify([String(po._id), invKey, lines.map((l) => [l.rowId, Number(l.qty)]).sort()]);
    if (Date.now() - (recent.get(signature) || 0) < REPEAT_MS) {
      throw new HttpError(409, 'This entry was just saved. Check the list before saving it again.');
    }
    const batchId = crypto.randomUUID();
    const now = new Date();
    const by = whoIs(req.currentUser); // never trusted from the browser
    for (const l of lines) {
      const poLine = po.lines.find((x) => x.rowId === l.rowId);
      if (!poLine) throw new HttpError(400, 'A material does not belong to this PO.');
      if (!(poLine.qty > 0)) throw new HttpError(400, 'This material is fully covered by stock.');
      const qty = validQty(l.qty);
      // Reuse the receiving entry of the same PO + invoice + material (created on Order Tracking)
      // instead of adding a duplicate row. Qty of the same invoice is added to that entry.
      const sameEntry = po.receipts.filter(
        (r) =>
          !r.voided &&
          String(r.supplierInvoiceNo || '').trim().toUpperCase() === invKey
      );
      const target =
        sameEntry.find((r) => r.rowId === poLine.rowId && !(Number(r.qty) > 0)) ||
        sameEntry.find((r) => r.rowId === poLine.rowId);
      if (target) {
        const totalQty = round3((Number(target.qty) || 0) + qty);
        target.batchId = batchId;
        target.qty = totalQty;
        target.expectedQty = poLine.qty;
        // In Date = ATA of the receiving entry when it has one.
        if (target.ata) target.inDate = target.ata;
        else if (inDate) target.inDate = inDate;
        target.awb = awb || target.awb;
        target.labDipStatus = labDipStatus || target.labDipStatus;
        target.updatedAt = now;
        target.updatedBy = by;
        target.history.push({ at: now, by: by.username, action: 'Created', qty: totalQty, supplierInvoiceNo, inDate: target.inDate });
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
        inDate,
        awb,
        labDipStatus,
        expectedQty: poLine.qty,
        qty,
        createdAt: now,
        createdBy: by,
        history: [{ at: now, by: by.username, action: 'Created', qty, supplierInvoiceNo, inDate }],
      });
    }
    await po.save();
    recent.set(signature, Date.now());
    await stock.syncStockFromReceipts();
    res.status(201).json({ ok: true, count: lines.length, batchId });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/** Received stock that is already booked or used cannot be taken back. */
async function assertCanRemove(r, qty) {
  if (!(qty > 0) || !r.articleCode) return;
  await stock.syncStockFromReceipts();
  const doc = await DevelopmentMaterialStock.findOne({ styleNo: r.styleNo, modelCode: r.modelCode, season: r.season, articleCode: r.articleCode.trim().toUpperCase() }).select('-ledger').lean();
  const left = Math.max(doc ? stock.leftOf(doc) : 0, 0);
  if (qty > left + EPS) throw new HttpError(409, `Only ${round3(left)} of article ${r.articleCode} is still unused. The rest is booked or used.`);
}

/** PATCH /receiving/:poId/:receiptId   body: { supplierInvoiceNo?, inDate?, qty?, awb?, labDipStatus? } */
async function updateReceipt(req, res, next) {
  try {
    const po = await findDevPo(req.params.poId);
    const r = po.receipts.find((x) => x.receiptId === req.params.receiptId);
    if (!r) throw new HttpError(404, 'Receiving entry not found.');
    if (r.voided) throw new HttpError(409, 'A voided entry cannot be edited.');

    if (req.body.supplierInvoiceNo !== undefined) {
      const inv = String(req.body.supplierInvoiceNo).trim();
      if (!inv) throw new HttpError(400, 'Supplier invoice no is required.');
      r.supplierInvoiceNo = inv;
    }
    if (req.body.inDate !== undefined) r.inDate = r.ata || readDate(req.body.inDate, 'In date');
    if (req.body.qty !== undefined) {
      const qty = validQty(req.body.qty);
      await assertCanRemove(r, round3(r.qty - qty));
      r.qty = qty;
    }
    if (req.body.awb !== undefined) r.awb = String(req.body.awb || '').trim().slice(0, 120);
    if (req.body.labDipStatus !== undefined) r.labDipStatus = readLabDip(req.body.labDipStatus);

    const by = whoIs(req.currentUser);
    r.updatedAt = new Date();
    r.updatedBy = by;
    r.history.push({ at: r.updatedAt, by: by.username, action: 'Edited', qty: r.qty, supplierInvoiceNo: r.supplierInvoiceNo, inDate: r.inDate });
    await po.save();
    await stock.syncStockFromReceipts();
    res.json({ ok: true });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/** DELETE /receiving/:poId/:receiptId   body: { reason? } — allowed only while the qty is unused. */
async function voidReceipt(req, res, next) {
  try {
    const po = await findDevPo(req.params.poId);
    const r = po.receipts.find((x) => x.receiptId === req.params.receiptId);
    if (!r) throw new HttpError(404, 'Receiving entry not found.');
    if (r.voided) throw new HttpError(409, 'This entry is already voided.');
    await assertCanRemove(r, r.qty);
    const by = whoIs(req.currentUser);
    r.voided = true;
    r.voidedAt = new Date();
    r.voidedBy = by;
    r.voidReason = String(req.body?.reason || '').trim().slice(0, 200);
    r.history.push({ at: r.voidedAt, by: by.username, action: 'Voided', qty: r.qty, supplierInvoiceNo: r.supplierInvoiceNo, inDate: r.inDate });
    await po.save();
    await stock.syncStockFromReceipts();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listReceivablePos, listReceipts, receivedMap, EPS,
  createReceipts: locked(createReceipts), updateReceipt: locked(updateReceipt), voidReceipt: locked(voidReceipt),
};