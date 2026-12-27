/**
 * Run from the project root (the folder that holds /backend and /frontend):
 *     node apply-fixes.js
 * It checks every change first. If one does not match, NOTHING is written.
 * Originals are copied to ./_backup_before_fix before any file is changed.
 */
const fs = require('fs');
const path = require('path');

const P = {
  booking: 'backend/controllers/SalesController/bookingBomController.js',
  cad: 'backend/controllers/CadBulkProduction/cadBomController.js',
  po: 'backend/controllers/McControllers/bulkPoController.js',
  recv: 'backend/controllers/McControllers/bulkReceivingController.js',
  stock: 'backend/controllers/McControllers/bulkStockController.js',
  model: 'backend/models/model.js',
  route: 'backend/routes/route.js',
  uiPo: 'frontend/app/(MC-Pages)/mc-purchase-order/page.js',
  uiStock: 'frontend/app/(MC-Pages)/mc-stock-management/page.js',
  uiCad: 'frontend/app/(CAD-Bulk-Production)/cad-bom/page.js',
  uiSales: 'frontend/app/(Sales-Pages)/booking-bom/page.js',
};

const edits = [];
/** mode: 'replace' | 'before' | 'after'. all = change every match. */
const edit = (file, find, text, mode = 'replace', all = false) => edits.push({ file, find, text, mode, all });

/* ===== FIX 1: rows fully covered by stock were silently not booked on "Save purchase order" ===== */
edit('uiPo', `const sending = stockOnly ? stockLines : orderedLines;`,
`const sending = stockOnly ? stockLines : selected.filter(({ it }) => Number(qtys[it.rowId]) > 0 || adjNum(it) > 0);`);

/* ===== FIX 2: material used in production was freed again at season end ===== */
edit('model', `releasedUsedQty: num({ min: 0 }), // reserved by POs of any season`,
`issuedQty: num({ min: 0 }), // used in production, never free again
    `, 'before');
edit('model', `'Receive-in', 'Requisition'],`, `'Receive-in', 'Requisition', 'Issue'],`);

edit('stock', `const leftOf = (d) => round3((d.receivedQty || 0) - (d.reservedQty || 0) - (d.releasedUsedQty || 0));`,
`const leftOf = (d) => round3((d.receivedQty || 0) - (d.reservedQty || 0) - (d.releasedUsedQty || 0) - (d.issuedQty || 0));`);
edit('stock', `const committedReceivedOf = (totals, key) => Math.min(totals.poQty.get(key) || 0, totals.received.get(key) || 0);`,
`const committedReceivedOf = (totals, key, issued = 0) =>
  Math.max(Math.min(totals.poQty.get(key) || 0, totals.received.get(key) || 0) - (Number(issued) || 0), 0);`);
edit('stock', `committedReceivedOf(poTotals, poolKeyOf(doc))`, `committedReceivedOf(poTotals, poolKeyOf(doc), doc.issuedQty)`);
edit('stock', `committedReceivedOf(poTotals, pk), 0)) : 0;`, `committedReceivedOf(poTotals, pk, own.issuedQty), 0)) : 0;`);
edit('stock', `committed = committedReceivedOf(await activePoTotals(), poolKeyOf(k));`,
`committed = committedReceivedOf(await activePoTotals(), poolKeyOf(k), target.issuedQty);`);
edit('stock', `round3(bucket === 'Own' ? committed || 0 : 0),`,
`{ $add: [round3(bucket === 'Own' ? committed || 0 : 0), { $ifNull: ['$issuedQty', 0] }] },`);
edit('stock', `releasedUsedQty: round3(d?.releasedUsedQty || 0),`,
`
        issuedQty: round3(d?.issuedQty || 0),`, 'after');
edit('stock', `module.exports = {`,
`/** POST /bulk/stock/issue  body: { styleNo, modelCode, season, articleCode, qty }  (qty = TOTAL used so far) */
async function issueStock(req, res, next) {
  try {
    const k = normalizeKey(req.body);
    const qty = round3(Number(req.body.qty));
    if (!k.styleNo || !k.modelCode || !k.season || !k.articleCode) throw new HttpError(400, 'Style, model, season and article code are required.');
    if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'Used quantity must be 0 or more.');

    await syncStockFromReceipts();
    const doc = await BulkMaterialStock.findOne(k).select('-ledger').lean();
    if (!doc) throw new HttpError(404, 'No received stock for this material.');

    const ok = await BulkMaterialStock.findOneAndUpdate(
      {
        _id: doc._id,
        $expr: {
          $gte: [
            { $subtract: [{ $subtract: [{ $ifNull: ['$receivedQty', 0] }, { $ifNull: ['$reservedQty', 0] }] }, { $ifNull: ['$releasedUsedQty', 0] }] },
            round3(qty - EPS),
          ],
        },
      },
      {
        $set: { issuedQty: qty },
        $push: {
          ledger: ledgerEntry('Issue', 'Own', round3(qty - (doc.issuedQty || 0)), {
            by: whoIs(req.currentUser), ...k, note: \`Used in production set to \${qty}\`,
          }),
        },
      },
      { new: true }
    ).lean();
    if (!ok) throw new HttpError(409, 'Used quantity is more than the stock in store that is not booked by a PO.');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

`, 'before');
edit('stock', `completeSeason, };`, `completeSeason,
  issueStock,
};`);
edit('route', `router.post('/bulk/stock/complete-season', authMiddleware, bulkStock.completeSeason);`,
`
router.post('/bulk/stock/issue', authMiddleware, bulkStock.issueStock);`, 'after');

edit('uiStock', `usedQty: Number(m.reservedQty || 0) + Number(m.releasedUsedQty || 0),`,
`
      issuedQty: Number(m.issuedQty || 0),`, 'after');
edit('uiStock', `const materialGroups = useMemo(`,
`const saveIssued = async (e, m) => {
    e.preventDefault();
    const qty = Number(new FormData(e.currentTarget).get('qty'));
    setMessage(null);
    try {
      await call('/bulk/stock/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleNo: selected.styleNo, modelCode: selected.modelCode, season: selected.season, articleCode: m.articleCode, qty }),
      });
      setMessage({ type: 'ok', text: \`Used in production saved for \${m.articleCode}.\` });
      await loadRecords();
      await loadMaterials(selected, { keepMessage: true });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };
  const heldOf = (m) => Math.max(Math.round((m.receivedQty - m.usedQty - m.issuedQty - m.availableQty) * 1000) / 1000, 0);

  `, 'before');
edit('uiStock', `Nothing is deleted.`, `Nothing is deleted.\\n\\nFirst enter "Used in production" for every material. Anything not entered becomes free stock.`);
edit('uiStock', `min-w-[720px]`, `min-w-[1050px]`);
edit('uiStock', `colSpan={6}`, `colSpan={8}`, 'replace', true);
edit('uiStock', `<th className={\`\${th} text-right\`}>Used by POs</th>`,
`
                  <th className={\`\${th} text-right\`}>Held for this season PO</th>
                  <th className={\`\${th} text-right\`}>Used in production</th>`, 'after');
edit('uiStock', `<td className={\`\${td} text-right\`}>{m.articleCode ? fmtQty(m.usedQty) : '—'}</td>`,
`
                        <td className={\`\${td} text-right\`}>{m.articleCode ? fmtQty(heldOf(m)) : '—'}</td>
                        <td className={\`\${td} text-right\`}>
                          {m.articleCode && m.receivedQty > 0 ? (
                            <form key={\`\${m.key}|\${m.issuedQty}\`} onSubmit={(e) => saveIssued(e, m)} className="flex justify-end gap-1">
                              <input name="qty" type="number" min={0} step="any" defaultValue={m.issuedQty} aria-label={\`Used in production \${m.articleCode}\`} className="w-24 rounded-md border border-zinc-300 px-2 py-1 text-right text-xs" />
                              <button type="submit" className={btnSmall}>Save</button>
                            </form>
                          ) : '—'}
                        </td>`, 'after');
edit('uiStock', `<td className={\`\${td} text-right\`}>{fmtQty(Number(detail.totals.reservedQty) + Number(detail.totals.releasedUsedQty))}</td>`,
`
                    <td className={\`\${td} text-right\`}>{fmtQty(materialGroups.reduce((n, m) => n + (m.articleCode ? heldOf(m) : 0), 0))}</td>
                    <td className={\`\${td} text-right\`}>{fmtQty(materialGroups.reduce((n, m) => n + (m.articleCode ? m.issuedQty : 0), 0))}</td>`, 'after');

/* ===== FIX 3 + 7: protect BOM rows that are on a PO, one article code = one unit ===== */
edit('booking', `const { SalesStyle, DevelopmentBom } = require('../../models/model');`,
`const { SalesStyle, DevelopmentBom, DevelopmentPurchaseOrder } = require('../../models/model');`);
edit('booking', `async function saveBom(req, res, next) {`,
`async function rowsOnPo(rowIds) {
  const pos = await DevelopmentPurchaseOrder.find({ orderType: 'Bulk', status: 'Active', 'lines.rowId': { $in: rowIds } })
    .select('poNo lines.rowId')
    .lean();
  const out = new Map();
  pos.forEach((po) => po.lines.forEach((l) => rowIds.includes(l.rowId) && out.set(l.rowId, po.poNo)));
  return out;
}

async function checkBomChange(before, after) {
  const used = await rowsOnPo(before.map((r) => r.rowId));
  for (const old of before) {
    const poNo = used.get(old.rowId);
    if (!poNo) continue;
    const now = after.find((r) => r.rowId === old.rowId);
    if (!now) throw new HttpError(409, \`"\${old.materialName}" is on \${poNo}. Cancel or delete that PO before you remove this row.\`);
    if (['articleCode', 'unit', 'supplier'].some((k) => norm(now[k]) !== norm(old[k]))) {
      throw new HttpError(409, \`"\${old.materialName}" is on \${poNo}. Its article code, unit and supplier cannot be changed.\`);
    }
  }

  const changed = after.filter((r) => {
    const old = before.find((o) => o.rowId === r.rowId);
    return norm(r.articleCode) && (!old || norm(old.articleCode) !== norm(r.articleCode) || norm(old.unit) !== norm(r.unit));
  });
  if (!changed.length) return;
  const exact = (v) => new RegExp(\`^\${String(v).trim().replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')}$\`, 'i');
  const styles = await SalesStyle.find({ 'boms.rows.articleCode': { $in: changed.map((r) => exact(r.articleCode)) } })
    .select('boms.rows.rowId boms.rows.articleCode boms.rows.unit')
    .lean();
  const mine = new Set(before.map((r) => r.rowId));
  const others = styles.flatMap((s) => s.boms.flatMap((b) => b.rows)).filter((r) => !mine.has(r.rowId));
  for (const r of changed) {
    const clash = [...others, ...after].find((o) => norm(o.articleCode) === norm(r.articleCode) && norm(o.unit) !== norm(r.unit));
    if (clash) throw new HttpError(400, \`Article code \${r.articleCode} is already used with unit \${clash.unit}. Use the same unit.\`);
  }
}

`, 'before');
edit('booking', `bom.rows = readRows(req.body || {}, bom.rows, !isFirstBom);`,
`const before = bom.rows.map((r) => r.toObject());
    const after = readRows(req.body || {}, bom.rows, !isFirstBom);
    await checkBomChange(before, after);
    bom.rows = after;`);
edit('booking', `await bom.deleteOne();`,
`const used = await rowsOnPo(bom.rows.map((r) => r.rowId));
    if (used.size) {
      throw new HttpError(409, \`This BOM has materials on \${[...new Set(used.values())].join(', ')}. Cancel or delete the PO first.\`);
    }

    `, 'before');

/* ===== FIX 4: a receipt cannot be reduced below stock already booked or used ===== */
edit('recv', `const { DevelopmentPurchaseOrder } = require('../../models/model');`,
`const { DevelopmentPurchaseOrder, BulkMaterialStock } = require('../../models/model');`);
edit('recv', `if (req.body.qty !== undefined) r.qty = validQty(req.body.qty);`,
`if (req.body.qty !== undefined) {
      const newQty = validQty(req.body.qty);
      const less = round3((Number(r.qty) || 0) - newQty);
      if (less > EPS) {
        const key = (v) => String(v || '').trim().toUpperCase();
        await bulkStock.syncStockFromReceipts();
        const d = await BulkMaterialStock.findOne({
          styleNo: key(r.styleNo), modelCode: key(r.modelCode), season: key(r.season), articleCode: key(r.articleCode),
        }).select('-ledger').lean();
        if (d && bulkStock.leftOf(d) - less < -EPS) {
          throw new HttpError(409, \`Cannot reduce by \${less}: only \${Math.max(bulkStock.leftOf(d), 0)} of this stock is not yet booked or used.\`);
        }
      }
      r.qty = newQty;
    }`);
/* POs older than the newest 300 could not be received */
edit('recv', `.limit(300)`, ``);

/* ===== FIX 5: PO qty cannot go below the qty already received ===== */
edit('po', `line.qty = newQ;`,
`const got = round3(validReceipts(po).filter((r) => r.rowId === rowId).reduce((n, r) => n + r.qty, 0));
      if (newQ < Q - EPS && newQ < got - EPS) {
        throw new HttpError(409, \`\${line.materialName}: \${got} is already received, so the PO qty cannot be less than that.\`);
      }

      `, 'before');

/* ===== FIX 6: CAD total price ignored wastage, so CAD and Sales showed different totals ===== */
edit('cad', `totalPrice: round3(unitPrice * consumption * qty),`, `totalPrice: round3(unitPrice * consumption * qty * (1 + wastage / 100)),`);
edit('uiCad', `const priceOf = (row, qty) => (Number(row.unitPrice) || 0) * (Number(row.consumption) || 0) * qty;`,
`const priceOf = (row, qty) =>
  (Number(row.unitPrice) || 0) * (Number(row.consumption) || 0) * qty * (1 + (Number(row.wastage) || 0) / 100);`);
edit('uiCad', `consumption × BOM quantity.`, `consumption × BOM quantity × (1 + wastage %).`);

/* ===== FIX 8: CAD Proceed could throw away unsaved rows ===== */
edit('uiSales', `if (!bom || !confirmDiscard()) return;`,
`if (!bom) return;
    if (dirty) return setMessage({ type: 'error', text: 'Save the BOM first, then select CAD Proceed.' });`);

/* ---------- apply ---------- */
const BACKUP = '_backup_before_fix';
if (fs.existsSync(BACKUP)) {
  console.error(`${BACKUP} already exists, so the fixes were probably applied. Nothing changed.`);
  process.exit(1);
}
const toRegex = (s, all) => new RegExp(s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), all ? 'g' : '');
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
  const count = (f.text.match(toRegex(e.find, true)) || []).length;
  if (!count || (!e.all && count !== 1)) {
    problems.push(`${file}: expected 1 match, found ${count}: ${e.find.slice(0, 70)}`);
    continue;
  }
  f.text = f.text.replace(toRegex(e.find, e.all), (m) => (e.mode === 'before' ? e.text + m : e.mode === 'after' ? m + e.text : e.text));
}
if (problems.length) {
  console.error('Nothing was changed.\n' + problems.join('\n'));
  process.exit(1);
}
for (const [file, f] of Object.entries(files)) {
  const copy = path.join(BACKUP, file);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(file, copy);
  fs.writeFileSync(file, f.text.replace(/\n/g, f.eol));
  console.log('fixed', file);
}
console.log(`Done: ${Object.keys(files).length} files. Originals are in ${BACKUP}/`);