/**
 * Run AFTER apply-fixes.js, from the project root:
 *     node apply-fixes-2.js
 * Sales and CAD used requirements.orderedByRow(), which skips Bulk POs, so they always
 * showed Ordered Qty 0. If one change does not match, NOTHING is written.
 */
const fs = require('fs');
const path = require('path');

const P = {
  booking: 'backend/controllers/SalesController/bookingBomController.js',
  cad: 'backend/controllers/CadBulkProduction/cadBomController.js',
  po: 'backend/controllers/McControllers/bulkPoController.js',
  uiSales: 'frontend/app/(Sales-Pages)/booking-bom/page.js',
  uiCad: 'frontend/app/(CAD-Bulk-Production)/cad-bom/page.js',
};
const edits = [];
const edit = (file, find, text) => edits.push({ file, find, text });

const bulkRead = `const { orderedByRowBulk, adjustedByRowBulk } = require('../McControllers/bulkPoController');

/** Sales BOM rows are bought on Bulk (MC) POs: rowId -> { qty: PO qty, stock: booked from stock }. */
async function orderedByRow(rowIds) {
  const [qty, stock] = await Promise.all([orderedByRowBulk(rowIds), adjustedByRowBulk(rowIds)]);
  return new Map(rowIds.map((id) => [id, { qty: qty.get(id) || 0, stock: stock.get(id) || 0 }]));
}`;

edit('po', `loadTrackingBom, listCustomers,`, `loadTrackingBom,
  orderedByRowBulk,
  adjustedByRowBulk,
  listCustomers,`);

edit('booking', `const { norm, round3, orderedByRow } = require('../DevelopmentControllers/requirements');`,
`const { norm, round3 } = require('../DevelopmentControllers/requirements');
${bulkRead}`);
edit('cad', `const { round3, orderedByRow } = require('../DevelopmentControllers/requirements');`,
`const { round3 } = require('../DevelopmentControllers/requirements');
${bulkRead}`);

for (const file of ['booking', 'cad']) {
  edit(file, `const orderedQty = ordered.get(r.rowId) || 0;`,
`const orderedQty = ordered.get(r.rowId)?.qty || 0;
    const bookedQty = ordered.get(r.rowId)?.stock || 0;`);
  edit(file, `remainingQty: round3(requiredQty - orderedQty),`,
`bookedQty,
      remainingQty: round3(requiredQty - orderedQty - bookedQty),`);
}
for (const file of ['uiSales', 'uiCad']) {
  edit(file, `const remaining = round3(required - ordered);`,
`const remaining = round3(required - ordered - (Number(row.bookedQty) || 0));`);
}
edit('uiSales', `const locked = ordered > 0; // on a purchase order`,
`const locked = ordered > 0 || Number(row.bookedQty) > 0; // on a PO or booked from stock`);
edit('uiSales', `disabled: !canEdit || (locked && (c.key === 'supplier' || c.key === 'unit')),`,
`disabled: !canEdit || (locked && ['supplier', 'unit', 'articleCode'].includes(c.key)),`);
edit('uiSales', `!(x.orderedQty > 0 && (key === 'supplier' || key === 'unit'))`,
`!((x.orderedQty > 0 || x.bookedQty > 0) && ['supplier', 'unit', 'articleCode'].includes(key))`);

/* ---------- apply ---------- */
const BACKUP = '_backup_before_fix_2';
const stop = (msg) => { console.error(`Nothing was changed.\n${msg}`); process.exit(1); };
if (!fs.existsSync('_backup_before_fix')) stop('Run apply-fixes.js first.');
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
  f.text = f.text.replace(toRegex(e.find), () => e.text);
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