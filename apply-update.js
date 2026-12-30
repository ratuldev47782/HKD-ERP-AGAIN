// Run from the project root (the folder that holds backend/ and frontend/):  node apply-update.js
const fs = require('fs');
const code = (f) => f.toString().match(/\/\*([\s\S]*)\*\//)[1];
const rx = (s) => new RegExp(s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
const out = [];
const problems = [];

function file(path, edits) {
  if (!fs.existsSync(path)) return problems.push(`File not found: ${path}`);
  const raw = fs.readFileSync(path, 'utf8');
  let s = raw.replace(/\r+\n/g, '\n');
  for (const [done, find, make] of edits) {
    if (done && s.includes(done)) continue;
    const re = find instanceof RegExp ? find : rx(find);
    if (!re.test(s)) problems.push(`${path}: could not find "${String(find).trim().slice(0, 60)}"`);
    else s = s.replace(re, make);
  }
  out.push([path, raw, raw.includes('\r\n') ? s.replace(/\n/g, '\r\n') : s]);
}
const after = (add) => (m) => m + add;
const before = (add) => (m) => add + m;

file('backend/models/model.js', [
  ["'Adjust'", "'Receive-in', 'Requisition', 'Issue'", after(", 'Adjust'")],
  ['adjustQty:', 'requisitionUsedQty: num({ min: 0 }),', after('\n    adjustQty: num(),')],
  ['sources: { type: [Schema.Types.Mixed]', 'remainingAfter: num({ min: 0 }),', after('\n  sources: { type: [Schema.Types.Mixed], default: [] },')],
  ["'Reversed'", "enum: ['Pending', 'Approved', 'Rejected']", (m) => m.replace("'Rejected'", "'Rejected', 'Reversed'")],
]);

file('backend/routes/route.js', [
  ['', /router\.(post|patch|delete)\('(\/po|\/receiving|\/stock\/complete-season|\/requisitions\/:id\/(approve|reject))[^']*', authMiddleware, (?!oneAtATime)[\s\S]*$/, (m) =>
    m.replace(/(router\.(?:post|patch|delete)\('(?:\/po|\/receiving|\/stock\/complete-season|\/requisitions\/:id\/(?:approve|reject))[^']*', authMiddleware, )(?!oneAtATime)/g, '$1oneAtATime, ')],
  ['stockController.adjustStock', 'module.exports = router;', before(
    "router.post('/stock/adjust', authMiddleware, oneAtATime, stockController.adjustStock);\n" +
    "router.post('/stock/reopen-season', authMiddleware, oneAtATime, stockController.reopenSeason);\n" +
    "router.post('/requisitions/:id/reverse', authMiddleware, oneAtATime, requisitionController.reverseRequisition);\n\n")],
]);
// The first route edit is not needed when it is already applied.
const i = problems.findIndex((p) => p.startsWith('backend/routes') && p.includes('router\\.(post'));
if (i >= 0) problems.splice(i, 1);

file('frontend/app/(Development-Pages)/stock-management/page.js', [
  ['const adjustStock', 'const setF = (k) =>', before(code(function () {/*const postJson = (url, body) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const act = async (fn) => {
    try {
      await fn();
      await loadRecords(filters);
      if (selected) await loadMaterials(selected, { keepMessage: true });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };
  const adjustStock = (m) => {
    const qty = Number(window.prompt(`${m.articleCode}: quantity to add (+) or remove (-)`));
    const reason = qty && window.prompt('Reason (e.g. Opening stock, Damaged)');
    if (reason) act(() => postJson('/stock/adjust', { ...selected, articleCode: m.articleCode, qty, reason }));
  };
  const reopenSeason = () => act(() => postJson('/stock/reopen-season', selected));
  const reverseReq = () => window.confirm('Return this stock?') && act(async () => {
    await postJson(`/requisitions/${reqDetail.id}/reverse`, {});
    await loadRequisitions();
    await refreshRequisition(reqDetail.id);
  });

  */}))],
  ['adjustStock(m)', "<td className={td}>{m.articleCode || '—'}</td>", () => code(function () {/*<td className={td}>
                          {m.articleCode || '—'}
                          {m.articleCode ? <button type="button" onClick={() => adjustStock(m)} className={`${btnSmall} ml-2`}>On hand {fmtQty(m.onHandQty)} · Adjust</button> : null}
                        </td>*/})],
  ['onClick={reopenSeason}', '<span className="rounded-md border border-zinc-300 px-1.5 py-0.5 text-xs text-zinc-600">Completed</span>', (m) =>
    `<>${m}<button type="button" onClick={reopenSeason} className={btnSmall}>Reopen</button></>`],
  ['onClick={reverseReq}', '<span className={`rounded-md border px-1.5 py-0.5 text-xs ${reqStatusCls(reqDetail.status)}`}>{reqDetail.status}</span>', after(
    "\n                  {reqDetail.status === 'Approved' ? <button type=\"button\" onClick={reverseReq} className={btnSmall}>Reverse</button> : null}")],
  ['const send = (force)', /const d = await call\('\/stock\/complete-season'[\s\S]*?JSON\.stringify\(selected\),\s*\}\);/, () => code(function () {/*const send = (force) => call('/stock/complete-season', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...selected, force }) });
      const d = await send(false).catch((e) => {
        if (e.message.includes('still to receive') && window.confirm(`${e.message} Complete anyway?`)) return send(true);
        throw e;
      });*/})],
]);

file('frontend/app/(Development-Pages)/material-receiving-store/page.js', [
  ['const voidEntry', 'const shown = useMemo(', before(code(function () {/*const voidEntry = async (r) => {
    if (!window.confirm(`Void ${r.poNo} · ${r.materialName}?`)) return;
    try {
      await send(`/receiving/${r.poId}/${r.receiptId}`, 'DELETE', {});
      await reload();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  */}))],
  ['voidEntry(r)', /<Pencil className="h-3 w-3" aria-hidden="true" \/>\s*<\/button>/, after(
    "\n                            <button type=\"button\" onClick={() => voidEntry(r)} className={`${btnIcon} border-red-300 text-red-700`} aria-label=\"Void entry\"><X className=\"h-3 w-3\" aria-hidden=\"true\" /></button>")],
]);

if (problems.length) {
  console.log('Nothing was changed:\n' + problems.join('\n'));
  process.exit(1);
}
for (const [path, raw, next] of out) {
  if (!fs.existsSync(path + '.bak')) fs.writeFileSync(path + '.bak', raw);
  fs.writeFileSync(path, next);
  console.log('Updated', path);
}