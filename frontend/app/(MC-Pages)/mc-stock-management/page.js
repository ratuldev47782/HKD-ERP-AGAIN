// frontend/app/(MC-Pages)/mc-stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import AppShell, { API_URL } from '../../components/AppShell';

const API = `${API_URL}/api`;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const input = `rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs ${focus}`;
const btn = `${input} font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60`;
const th = 'px-2 py-1.5 font-medium whitespace-nowrap';
const td = 'px-2 py-1.5';
const num = 'text-right tabular-nums';

const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const round3 = (n) => Math.round(n * 1000) / 1000;
const unitLabel = (unit) => {
  const u = String(unit || '').trim().toLowerCase();
  if (['yard', 'yards', 'yd', 'yds'].includes(u)) return 'Yds';
  if (['pc', 'pcs', 'piece', 'pieces'].includes(u)) return 'pcs';
  return unit || '';
};

/* One line per style + model + season + article code.
   BOM rows with the same key share ONE stock record, so numbers are taken once, not added.
   Each BOM keeps its own consumption and wastage, because BOMs can differ. */
function toLines(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!r.articleCode) continue;
    const key = [r.styleNo, r.modelCode, r.season, r.articleCode].map((v) => String(v).trim().toUpperCase()).join('|');
    const bomRow = { bomNo: r.bomNo || '-', item: r.item || '', consumption: Number(r.consumption || 0), wastage: Number(r.wastage || 0), unit: r.unit || '' };
    const line = map.get(key);
    if (line) {
      if (r.item && !line.items.includes(r.item)) line.items.push(r.item);
      if (!line.bomRows.some((b) => b.bomNo === bomRow.bomNo)) line.bomRows.push(bomRow);
      for (const po of r.reservedBy || []) {
        if (!line.reservedBy.some((x) => x.poNo === po.poNo && x.bucket === po.bucket && x.stockId === po.stockId)) line.reservedBy.push(po);
      }
      continue;
    }
    const received = Number(r.receivedQty || 0);
    const ownUsed = Number(r.issuedQty || 0);
    const used = round3(ownUsed + Number(r.bookedUsedQty || 0) + Number(r.poolUsedQty || 0));
    const usedByOthers = Number(r.usedByOthersQty || 0);
    const free = Number(r.availableQty || 0);
    // Received but not used and not free: reserved for a PO.
    const kept = Math.max(round3(received - used - usedByOthers - free), 0);
    // What this style can still use, and the highest total that can be entered as used.
    const canUse = Math.max(round3(received - used - usedByOthers), 0);
    const maxUsed = Math.max(round3(received - usedByOthers), 0);
    map.set(key, { ...r, key, items: r.item ? [r.item] : [], bomRows: [bomRow], reservedBy: [...(r.reservedBy || [])], received, ownReceived: Number(r.ownReceivedQty || 0), poolQty: Number(r.poolQty || 0), used, usedByOthers, ownUsed, free, kept, canUse, maxUsed });
  }
  // One line per PO. Own stock and free pool stay split inside the line.
  return [...map.values()].map((l) => {
    const poMap = new Map();
    for (const p of l.reservedBy) {
      const qty = Number(p.qty || 0);
      const usedQty = Number(p.usedQty || 0);
      if (!(qty > 0) && !(usedQty > 0)) continue;
      const m = poMap.get(p.poNo) || { poNo: p.poNo, qty: 0, usedQty: 0, parts: [] };
      m.qty = round3(m.qty + qty);
      m.usedQty = round3(m.usedQty + usedQty);
      m.parts.push({ qty, usedQty, from: p.pool ? 'free pool' : 'own' });
      poMap.set(p.poNo, m);
    }
    return { ...l, poLines: [...poMap.values()] };
  });
}

function StockPage({ user }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [search, setSearch] = useState('');
  const [season, setSeason] = useState('');
  const [open, setOpen] = useState(null);

  const call = useCallback(
    async (url, body) => {
      const res = await fetch(`${API}${url}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-user-id': user?.id || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows((await call('/bulk/stock/summary')).rows || []);
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (url, body, okText) => {
    setBusy(true);
    setMessage(null);
    try {
      await call(url, body);
      setMessage({ text: okText });
      await load();
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const keyBody = (l) => ({ styleNo: l.styleNo, modelCode: l.modelCode, season: l.season });

  const saveUsed = (e, l) => {
    e.preventDefault();
    const qty = new FormData(e.currentTarget).get('qty');
    act('/bulk/stock/issue-total', { ...keyBody(l), articleCode: l.articleCode, qty }, `Used quantity saved for ${l.articleCode}.`);
  };

  const toggleSeason = (l) => {
    const name = `${l.styleNo} / ${l.modelCode} / ${l.season}`;
    const question = l.completed
      ? `Reopen season for ${name}?`
      : `End season for ${name}?\n\nThis applies to ALL article codes of this style, model and season. Enter the used quantity first. All leftover material becomes free for any season.`;
    if (!window.confirm(question)) return;
    act(`/bulk/stock/${l.completed ? 'reopen' : 'complete'}-season`, keyBody(l), l.completed ? 'Season reopened.' : 'Season ended.');
  };

  const lines = useMemo(() => toLines(rows), [rows]);
  const seasons = useMemo(() => [...new Set(lines.map((l) => l.season).filter(Boolean))].sort(), [lines]);
  // One group per style + model + season. All its BOMs and materials stay together.
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const l of lines) {
      const text = [l.buyer, l.styleNo, l.modelCode, l.season, l.articleCode, l.category, l.color, l.details, l.supplier, ...l.items].join(' ').toLowerCase();
      if ((season && l.season !== season) || (q && !text.includes(q))) continue;
      const gk = [l.styleNo, l.modelCode, l.season].map((v) => String(v).trim().toUpperCase()).join('|');
      const g = map.get(gk) || { key: gk, buyer: l.buyer, styleNo: l.styleNo, modelCode: l.modelCode, season: l.season, completed: l.completed, lines: [] };
      g.lines.push(l);
      map.set(gk, g);
    }
    return [...map.values()];
  }, [lines, search, season]);
  const COLS = 14;

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">MC Stock (Bulk)</h2>
      <p className="mt-1 text-xs text-zinc-500">Can use now = Reserved for PO + Avail = Received − Used − Used by other styles.</p>

      <div className="my-3 flex flex-wrap gap-2">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search style, model or article code" aria-label="Search" className={`${input} w-full sm:w-64`} />
        <select value={season} onChange={(e) => setSeason(e.target.value)} aria-label="Season" className={input}>
          <option value="">All seasons</option>
          {seasons.map((s) => <option key={s}>{s}</option>)}
        </select>
        <button type="button" onClick={load} disabled={loading} className={btn}>Refresh</button>
      </div>

      {message ? (
        <p role="status" className={`mb-2 text-xs ${message.error ? 'text-red-700' : 'text-teal-800'}`}>{message.text}</p>
      ) : null}

      <div className="overflow-x-auto rounded-md border border-zinc-300 bg-white">
        <table className="w-full min-w-[1400px] text-left text-xs">
          <thead className="border-b border-zinc-300 bg-zinc-50 text-zinc-500">
            <tr>
              <th className={th}>Category</th>
              <th className={th}>Item</th>
              <th className={th}>Article code</th>
              <th className={th}>Color</th>
              <th className={th}>Details</th>
              <th className={th}>Supplier</th>
              <th className={`${th} text-right`}>Consumption</th>
              <th className={`${th} text-right`}>Wastage %</th>
              <th className={`${th} text-right`}>Received</th>
              <th className={`${th} text-right`}>Used</th>
              <th className={`${th} text-right`}>Reserved for PO</th>
              <th className={`${th} text-right`}>Can use now</th>
              <th className={`${th} bg-teal-50 text-right text-teal-900`}>Avail</th>
              <th className={th}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {loading || !groups.length ? (
              <tr>
                <td colSpan={COLS} className="px-2 py-8 text-center text-zinc-500">
                  {loading ? 'Loading…' : 'No material found.'}
                </td>
              </tr>
            ) : (
              groups.map((g) => (
                <Fragment key={g.key}>
                  <tr className="border-t border-zinc-300 bg-zinc-100">
                    <td colSpan={COLS} className="px-2 py-1.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        <span><span className="text-zinc-500">Buyer: </span><b>{g.buyer || '-'}</b></span>
                        <span><span className="text-zinc-500">Style: </span><b>{g.styleNo}</b></span>
                        <span><span className="text-zinc-500">Model: </span><b>{g.modelCode}</b></span>
                        <span><span className="text-zinc-500">Season: </span><b>{g.season}</b>{g.completed ? <span className="ml-1 text-[10px] text-teal-800">(ended)</span> : null}</span>
                        <span className="text-[10px] text-zinc-500">{g.lines.length} material{g.lines.length === 1 ? '' : 's'}</span>
                      </div>
                    </td>
                  </tr>
                  {g.lines.map((l) => (
                    <Fragment key={l.key}>
                      <tr className="border-t border-zinc-200">
                        <td className={`${td} whitespace-nowrap`}>{l.category || '-'}</td>
                        <td className={td}>{l.items.join(', ') || '-'}</td>
                        <td className={`${td} font-medium`}>{l.articleCode || '-'}</td>
                        <td className={td}>{l.color || '-'}</td>
                        <td className={td}>{l.details || '-'}</td>
                        <td className={td}>{l.supplier || '-'}</td>
                        <td className={`${td} ${num}`}>
                          {l.bomRows.length > 1 ? (
                            <div className="space-y-0.5">
                              {l.bomRows.map((b) => (
                                <div key={b.bomNo}><span className="text-[10px] text-zinc-500">{b.bomNo}: </span>{fmt(b.consumption)}</div>
                              ))}
                            </div>
                          ) : (
                            fmt(l.consumption)
                          )}
                        </td>
                        <td className={`${td} ${num}`}>
                          {l.bomRows.length > 1 ? (
                            <div className="space-y-0.5">
                              {l.bomRows.map((b) => (
                                <div key={b.bomNo}><span className="text-[10px] text-zinc-500">{b.bomNo}: </span>{fmt(b.wastage)}</div>
                              ))}
                            </div>
                          ) : (
                            fmt(l.wastage)
                          )}
                        </td>
                        <td className={`${td} ${num}`}>
                          {fmt(l.received)} {unitLabel(l.unit)}
                          {l.poolQty > 0 ? (
                            <div className="text-[10px] font-normal text-zinc-500">
                              {fmt(l.ownReceived)} own + {fmt(l.poolQty)} free pool
                            </div>
                          ) : null}
                        </td>
                        <td className={`${td} ${num}`}>
                          {fmt(l.used)}
                          {l.usedByOthers > 0 ? (
                            <div className="text-[10px] text-zinc-500">+ {fmt(l.usedByOthers)} by other styles</div>
                          ) : null}
                        </td>
                        <td className={`${td} ${num}`}>
                          {fmt(l.kept)} {unitLabel(l.unit)}
                          {l.poLines.length ? (
                            <div className="mt-0.5 text-left text-[10px] font-normal text-zinc-500">
                              {l.poLines.map((po) => (
                                <div key={po.poNo}>
                                  {po.poNo}: {po.parts.map((p, i) => `${i ? ' + ' : ''}${fmt(p.qty)} (${p.from})`).join('')}{' '}
                                  {unitLabel(l.unit)}{po.usedQty > 0 ? ` (used ${fmt(po.usedQty)})` : ''}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </td>
                        <td className={`${td} ${num} font-semibold`}>{fmt(l.canUse)} {unitLabel(l.unit)}</td>
                        <td className={`${td} ${num} bg-teal-50 font-semibold ${l.free > 0 ? 'text-teal-800' : 'text-zinc-500'}`}>{fmt(l.free)} {unitLabel(l.unit)}</td>
                        <td className={`${td} text-right`}>
                          <button type="button" onClick={() => setOpen(open === l.key ? null : l.key)} aria-expanded={open === l.key} className={btn}>
                            {open === l.key ? 'Close' : 'Update'}
                          </button>
                        </td>
                      </tr>
                      {open === l.key ? (
                        <tr className="border-t border-zinc-200 bg-zinc-50">
                          <td colSpan={COLS} className={td}>
                            <div className="flex flex-wrap items-center gap-3">
                              {l.received > 0 ? (
                                <form key={l.used} onSubmit={(e) => saveUsed(e, l)} className="flex items-center gap-1.5">
                                  <label htmlFor={`used-${l.key}`}>Used in production (total)</label>
                                  <input id={`used-${l.key}`} name="qty" type="number" min={0} max={l.maxUsed} step="any" required defaultValue={l.used} className={`${input} w-24 text-right`} />
                                  <span className="text-zinc-500">max {fmt(l.maxUsed)} {unitLabel(l.unit)} ({fmt(l.canUse)} more)</span>
                                  <button type="submit" disabled={busy} className={btn}>Save</button>
                                </form>
                              ) : (
                                <span className="text-zinc-500">Nothing received yet.</span>
                              )}
                              <button type="button" onClick={() => toggleSeason(l)} disabled={busy} className={btn}>
                                {l.completed ? 'Reopen season' : 'End season'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function BulkStockManagementPage() {
  return <AppShell>{({ user }) => <StockPage user={user} />}</AppShell>;
}