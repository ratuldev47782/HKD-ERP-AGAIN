// Run from the project root (the folder that holds backend/ and frontend/):  node apply-fixes.js
const fs = require('fs');
const M = 'backend/controllers/McControllers/';
const STOCK = M + 'bulkStockController.js';
const RECV = M + 'bulkReceivingController.js';
const PO = M + 'bulkPoController.js';
const PAGE = 'frontend/app/(MC-Pages)/mc-order-tracking/page.js';
const files = {};
const crlf = {};
for (const f of [STOCK, RECV, PO, PAGE]) {
  const text = fs.readFileSync(f, 'utf8');
  crlf[f] = text.includes('\r\n');
  files[f] = text.replace(/\r\n/g, '\n');
}
function find(f, anchor) {
  const i = files[f].indexOf(anchor);
  if (i < 0) throw new Error('Not found in ' + f + ':\n' + anchor + '\nNothing was changed.');
  return i;
}
// replace the text from `start` up to (not including) `end`; without `end`, replace `start` only
function swap(f, start, code, end) {
  const a = find(f, start);
  const b = end ? find(f, end) : a + start.length;
  files[f] = files[f].slice(0, a) + code + files[f].slice(b);
}

swap(STOCK, '/** Active Bulk PO ordered qty and valid received qty per pool key. */', String.raw`/** Stock committed to active Bulk POs: min(PO qty, received), counted per PO line. */
async function activePoTotals() {
  const pos = await BulkPurchaseOrder.find({ status: 'Active' })
    .select('poNo lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.qty receipts.rowId receipts.qty receipts.voided')
    .sort({ createdAt: 1 })
    .lean();
  const committed = new Map();
  const byPo = new Map();
  for (const po of pos) {
    const received = new Map();
    for (const r of po.receipts || []) {
      if (r.voided || !(Number(r.qty) > 0)) continue;
      received.set(r.rowId, round3((received.get(r.rowId) || 0) + Number(r.qty)));
    }
    const local = new Map();
    for (const l of po.lines || []) {
      if (!norm(l.articleCode)) continue;
      const qty = Math.min(Number(l.qty) || 0, received.get(l.rowId) || 0);
      if (!(qty > 0)) continue;
      const k = poolKeyOf(l);
      local.set(k, round3((local.get(k) || 0) + qty));
    }
    for (const [k, qty] of local) {
      committed.set(k, round3((committed.get(k) || 0) + qty));
      if (!byPo.has(k)) byPo.set(k, []);
      byPo.get(k).push({ poNo: po.poNo, qty });
    }
  }
  const ended = await BulkStyle.find({ seasonCompletedAt: { $ne: null } }).select('styleNo modelCode season').lean();
  return { committed, byPo, ended: new Set(ended.map((s) => styleKeyOf(s))) };
}

const committedReceivedOf = (totals, key, issued = 0) => {
  // An ended season keeps nothing for its POs: everything not booked or used is free.
  if (totals.ended.has(key.split('|').slice(0, 3).join('|'))) return 0;
  return Math.max(round3((totals.committed.get(key) || 0) - (Number(issued) || 0)), 0);
};

/** Stops a receipt from being reduced when that stock is already booked or used. */
async function assertCanReduce(receipt, lineQty, rowReceived, less) {
  const k = normalizeKey(receipt);
  const d = await BulkMaterialStock.findOne(k).select('-ledger').lean();
  if (!d) return;
  const totals = await activePoTotals();
  const pk = poolKeyOf(k);
  const ended = totals.ended.has(styleKeyOf(k));
  const committed = totals.committed.get(pk) || 0;
  const drop = Math.min(lineQty, rowReceived) - Math.min(lineQty, rowReceived - less);
  const freeWith = (left, c) => round3(left - (ended ? 0 : Math.max(c - (d.issuedQty || 0), 0)));
  const now = freeWith(leftOf(d), committed);
  const after = freeWith(leftOf(d) - less, committed - drop);
  if (after < -EPS && after < now - EPS) {
    throw new HttpError(409, 'Cannot reduce by ' + less + ': part of this stock is already booked or used.');
  }
}

`, '/** Set of "STYLE|MODEL|SEASON"');
swap(STOCK, '    const poReceipts = await activePoReceiptsByPo();\n', '');
swap(STOCK, 'of poReceipts.get(pk) || [])', 'of poTotals.byPo.get(pk) || [])');
swap(STOCK, 'Math.min(po.receivedQty, remaining)', 'Math.min(po.qty, remaining)');
swap(STOCK, '    style.seasonCompletedAt = null;', String.raw`    // Reopening gives received stock back to its POs. Refuse if it was used meanwhile.
    const totals = await activePoTotals();
    const docs = await BulkMaterialStock.find(key).select('-ledger').lean();
    const short = docs.find(
      (d) => leftOf(d) - Math.max((totals.committed.get(poolKeyOf(d)) || 0) - (d.issuedQty || 0), 0) < -EPS
    );
    if (short) throw new HttpError(409, 'Cannot reopen: freed stock of article ' + short.articleCode + ' is already used.');
    style.seasonCompletedAt = null;`);
swap(STOCK, '  poolKeyOf,\n  leftOf,\n', '  poolKeyOf,\n  leftOf,\n  assertCanReduce,\n');

swap(RECV, '{ BulkPurchaseOrder, BulkMaterialStock }', '{ BulkPurchaseOrder }');
swap(RECV, '      if (less > EPS) {', `      if (less > EPS) {
        await bulkStock.syncStockFromReceipts();
        await bulkStock.assertCanReduce(r, poLine.qty, receivedMap(po).get(r.rowId) || 0, less);
      }
`, '      r.qty = newQty;');

swap(PO, '      if (newQ > EPS && !po.shippingTerm) {', String.raw`      // PO qty must not grow over surplus that is already booked or used.
      if (newQ > Q + EPS && got > Q + EPS) {
        if (extra) {
          const ex = extra;
          extra = null;
          await stock.unreserve(ex.sources, ex.ctx, 'Rollback: surplus already booked or used');
        }
        throw new HttpError(409, 'The extra received qty is already booked or used. Increase only up to the free stock, then make a new PO for the rest.');
      }

      if (newQ > EPS && !po.shippingTerm) {`);

swap(PAGE, 'r.pos.some((p) => p.poId === h.poId));', 'r.pos.some((p) => p.poId === h.poId && p.qty > 0));');
swap(PAGE, 'if (!h.poId || poQty === undefined) {', 'if (!h.poId || !(poQty > 0)) {');

// write only after every change was found; keep a .bak copy of each file
for (const f of Object.keys(files)) {
  fs.copyFileSync(f, f + '.bak');
  fs.writeFileSync(f, crlf[f] ? files[f].replace(/\n/g, '\r\n') : files[f]);
  console.log('Updated', f);
}