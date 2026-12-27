/**
 * Run AFTER apply-fixes.js and apply-fixes-2.js, from the project root:
 *     node apply-fixes-3.js
 * Working-process fixes only. If one change does not match, NOTHING is written.
 */
const fs = require('fs');
const path = require('path');

const P = {
  po: 'backend/controllers/McControllers/bulkPoController.js',
  recv: 'backend/controllers/McControllers/bulkReceivingController.js',
  stock: 'backend/controllers/McControllers/bulkStockController.js',
  route: 'backend/routes/route.js',
  uiRecv: 'frontend/app/(MC-Pages)/mc-material-receiving-store/page.js',
  uiTrack: 'frontend/app/(MC-Pages)/mc-order-tracking/page.js',
  uiStock: 'frontend/app/(MC-Pages)/mc-stock-management/page.js',
};
const edits = [];
const edit = (file, find, text, mode = 'replace') => edits.push({ file, find, text, mode });

/* 1. Two users (or two tabs) saving together could over-order or lose an update */
edit('route', `const router = express.Router();`,
`

// Stock and PO changes run one at a time (single Node process).
let queue = Promise.resolve();
function oneAtATime(req, res, next) {
  queue = queue.then(
    () =>
      new Promise((done) => {
        if (res.closed) return done();
        res.once('close', done);
        next();
      })
  );
}`, 'after');
const locked = [
  `router.post('/bulk/po', authMiddleware, bulkPo.createPo);`,
  `router.patch('/bulk/po/:id/line', authMiddleware, bulkPo.updatePoLine);`,
  `router.patch('/bulk/po/:id/cancel', authMiddleware, bulkPo.cancelPo);`,
  `router.delete('/bulk/po/:id', authMiddleware, bulkPo.deletePo);`,
  `router.post('/bulk/receiving', authMiddleware, bulkReceiving.createReceipts);`,
  `router.patch('/bulk/receiving/:poId/:receiptId', authMiddleware, bulkReceiving.updateReceipt);`,
  `router.post('/bulk/stock/complete-season', authMiddleware, bulkStock.completeSeason);`,
  `router.put('/sales/boms/:bomId', authMiddleware, bookingBomController.saveBom);`,
  `router.delete('/sales/boms/:bomId', authMiddleware, bookingBomController.deleteBom);`,
];
const lock = (line) => line.replace('authMiddleware, ', 'authMiddleware, oneAtATime, ');
locked.forEach((line) => edit('route', line, lock(line)));

/* 2. A season ended by mistake could not be reopened */
edit('route', `router.post('/bulk/stock/issue', authMiddleware, bulkStock.issueStock);`,
`router.post('/bulk/stock/issue', authMiddleware, oneAtATime, bulkStock.issueStock);
router.post('/bulk/stock/reopen-season', authMiddleware, oneAtATime, bulkStock.reopenSeason);`);
edit('stock', `module.exports = {`,
`/** POST /bulk/stock/reopen-season  body: { styleNo, modelCode, season } */
async function reopenSeason(req, res, next) {
  try {
    const key = { styleNo: norm(req.body.styleNo), modelCode: norm(req.body.modelCode), season: norm(req.body.season) };
    const style = await SalesStyle.findOne(key);
    if (!style || !style.seasonCompletedAt) throw new HttpError(409, 'This season is not ended.');
    if (await BulkMaterialStock.exists({ ...key, releasedUsedQty: { $gt: EPS } })) {
      throw new HttpError(409, 'Freed stock of this style is already booked. Cancel that booking first.');
    }
    style.seasonCompletedAt = null;
    await style.save();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

`, 'before');
edit('stock', `issueStock, };`, `issueStock,
  reopenSeason,
};`);
/* 3. Styles after the first 500 were missing from Stock Management */
edit('stock', `.limit(500)`, ``);
edit('uiStock', `const materialGroups = useMemo(`,
`const reopenSeason = async (rec) => {
    if (!window.confirm(\`Reopen season \${rec.season} for \${rec.styleNo} / \${rec.modelCode}?\`)) return;
    setMessage(null);
    try {
      await call('/bulk/stock/reopen-season', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleNo: rec.styleNo, modelCode: rec.modelCode, season: rec.season }),
      });
      setMessage({ type: 'ok', text: 'Season reopened.' });
      await loadRecords();
      if (selected && recordKey(selected) === recordKey(rec)) await loadMaterials(rec, { keepMessage: true });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  `, 'before');
edit('uiStock', `<button type="button" onClick={() => loadMaterials(r)} className={btnSmall}>View material</button>`,
`
                          {r.completed ? (
                            <button type="button" onClick={() => reopenSeason(r)} className={\`\${btnSmall} ml-2\`}>Reopen season</button>
                          ) : null}`, 'after');

/* 4. The same invoice entered twice added the quantity again without asking */
edit('recv', `if (!key || entries.has(key)) continue;`,
`if (!key) continue;
            if (entries.has(key)) {
              if (Number(r.qty) > 0) entries.get(key).rows.push(r.rowId);
              continue;
            }`);
edit('recv', `invoiceNo: r.supplierInvoiceNo,`,
`
              rows: Number(r.qty) > 0 ? [r.rowId] : [],`, 'after');
edit('uiRecv', `setSaving(true);`,
`const already = entered.filter((l) => matchedEntry?.rows?.includes(l.rowId));
    if (already.length && !window.confirm(\`Invoice \${invoice.trim()} already has received quantity for \${already.map((l) => l.materialName).join(', ')}.\\n\\nAdd this quantity to it?\`)) return;
    `, 'before');

/* 5. Expected qty of a part delivery showed the full PO qty */
edit('recv', `target.expectedQty = poLine.qty;`, `target.expectedQty = target.qty;`);
edit('recv', `expectedQty: exp !== null ? exp : poLine.qty,`, `expectedQty: exp !== null ? exp : qty,`);

/* 6. With a style filter on Tracking, a new invoice no / date changed only the visible styles */
edit('recv', `if (r.voided) throw new HttpError(409, 'A voided entry cannot be edited.');`,
`
    const oldInvoice = String(r.supplierInvoiceNo || '').trim().toUpperCase();`, 'after');
edit('recv', `const by = whoIs(req.currentUser); r.updatedAt = new Date();`,
`if (req.body.wholeInvoice) {
      for (const o of po.receipts) {
        if (o.voided || o.receiptId === r.receiptId || String(o.supplierInvoiceNo || '').trim().toUpperCase() !== oldInvoice) continue;
        for (const k of ['supplierInvoiceNo', 'shipType', 'port', 'awb', 'pkg', 'atd', 'eta']) {
          if (req.body[k] !== undefined) o[k] = r[k];
        }
      }
    }

    `, 'before');
edit('uiTrack', `const payload = { ...changed };`,
`const payload = { ...changed, ...(Object.keys(changed).length ? { wholeInvoice: true } : {}) };`);

/* 7. Editing a stock booking upward created a purchase with no shipping / payment terms */
edit('po', `line.qty = newQ;`,
`if (newQ > EPS && !po.shippingTerm) {
        if (extra) await stock.unreserve(extra.sources, extra.ctx, 'Rollback: not enough free stock');
        throw new HttpError(409, 'Not enough free stock. Make a purchase order for the extra quantity.');
      }

      `, 'before');

/* ---------- apply ---------- */
const BACKUP = '_backup_before_fix_3';
const stop = (msg) => { console.error(`Nothing was changed.\n${msg}`); process.exit(1); };
if (!fs.existsSync('_backup_before_fix_2')) stop('Run apply-fixes.js and apply-fixes-2.js first.');
if (fs.existsSync(BACKUP)) stop(`${BACKUP} already exists, so this was probably applied.`);

const toRegex = (s) => new RegExp(s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'g');
const files = {};
const problems = [];
for (const e of edits) {
  const file = P[e.file];
  if (!files[file]) {
    if (!fs.existsSync(file)) { problems.push(`Missing file: ${file}`); continue; }
    const raw = fs.readFileSync(file, 'utf8');
    files[file] = { eol: raw.includes('\r\n') ? '\r\n' : '\n', text: raw.replace(/\r\n/g, '\n') };
  }
  const f = files[file];
  const count = (f.text.match(toRegex(e.find)) || []).length;
  if (count !== 1) { problems.push(`${file}: expected 1 match, found ${count}: ${e.find.slice(0, 70)}`); continue; }
  f.text = f.text.replace(toRegex(e.find), (m) => (e.mode === 'before' ? e.text + m : e.mode === 'after' ? m + e.text : e.text));
}
if (problems.length) stop(problems.join('\n'));
for (const [file, f] of Object.entries(files)) {
  const copy = path.join(BACKUP, file);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(file, copy);
  fs.writeFileSync(file, f.text.replace(/\n/g, f.eol));
  console.log('fixed', file);
}
console.log(`Done. Originals are in ${BACKUP}/`);