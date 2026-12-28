// frontend/app/(MC-Pages)/mc-stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import AppShell, { API_URL } from '../../components/AppShell';

const API = `${API_URL}/api`;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const input = `rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm ${focus}`;
const btn = `${input} font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2.5';
const num = 'text-right tabular-nums';

const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const unitLabel = (unit) => {
  const u = String(unit || '').trim().toLowerCase();
  if (['yard', 'yards', 'yd', 'yds'].includes(u)) return 'Yds';
  if (['pc', 'pcs', 'piece', 'pieces'].includes(u)) return 'pcs';
  return unit || '';
};

/* One line per style + model + season + article code.
   BOM rows with the same key share ONE stock record, so numbers are taken once, not added. */
function toLines(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!r.articleCode) continue;
    const key = [r.styleNo, r.modelCode, r.season, r.articleCode].map((v) => String(v).trim().toUpperCase()).join('|');
    const line = map.get(key);
    if (line) {
      if (r.item && !line.items.includes(r.item)) line.items.push(r.item);
      continue;
    }
    const received = Number(r.receivedQty || 0);
    const used = Number(r.issuedQty || 0);
    const free = Number(r.availableQty || 0);
    // Received but not used and not free: reserved for a PO.
    const kept = Math.max(Math.round((received - used - free) * 1000) / 1000, 0);
    map.set(key, { ...r, key, items: r.item ? [r.item] : [], received, used, free, kept });
  }
  return [...map.values()];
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
    const qty = Number(new FormData(e.currentTarget).get('qty'));
    act('/bulk/stock/issue', { ...keyBody(l), articleCode: l.articleCode, qty }, `Used quantity saved for ${l.articleCode}.`);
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
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter(
      (l) =>
        (!season || l.season === season) &&
        (!q || [l.styleNo, l.modelCode, l.articleCode, ...l.items].join(' ').toLowerCase().includes(q))
    );
  }, [lines, search, season]);

  return (
    <div className="text-zinc-900">
      <h2 className="text-2xl font-semibold">MC Stock (Bulk)</h2>
      <p className="mt-1 text-sm text-zinc-500">Received = Used + Reserved for PO + Free to use</p>

      <div className="my-4 flex flex-wrap gap-2">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search style, model or article code" aria-label="Search" className={`${input} w-full sm:w-72`} />
        <select value={season} onChange={(e) => setSeason(e.target.value)} aria-label="Season" className={input}>
          <option value="">All seasons</option>
          {seasons.map((s) => <option key={s}>{s}</option>)}
        </select>
        <button type="button" onClick={load} disabled={loading} className={btn}>Refresh</button>
      </div>

      {message ? (
        <p role="status" className={`mb-3 text-sm ${message.error ? 'text-red-700' : 'text-teal-800'}`}>{message.text}</p>
      ) : null}

      <div className="overflow-x-auto rounded-md border border-zinc-300 bg-white">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="border-b border-zinc-300 bg-zinc-50 text-zinc-500">
            <tr>
              <th className={th}>Style</th>
              <th className={th}>Model</th>
              <th className={th}>Season</th>
              <th className={th}>Article code</th>
              <th className={`${th} text-right`}>Received</th>
              <th className={`${th} text-right`}>Used</th>
              <th className={`${th} text-right`}>Reserved for PO</th>
              <th className={`${th} bg-teal-50 text-right text-teal-900`}>Free to use</th>
              <th className={th}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {loading || !shown.length ? (
              <tr>
                <td colSpan={9} className="px-3 py-10 text-center text-zinc-500">
                  {loading ? 'Loading…' : 'No material found.'}
                </td>
              </tr>
            ) : (
              shown.map((l) => (
                <Fragment key={l.key}>
                  <tr>
                    <td className={`${td} font-semibold`}>{l.styleNo}</td>
                    <td className={td}>{l.modelCode}</td>
                    <td className={td}>
                      {l.season}
                      {l.completed ? <span className="ml-1 text-xs text-teal-800">(ended)</span> : null}
                    </td>
                    <td className={td}>
                      {l.articleCode}
                      <div className="text-xs text-zinc-500">{l.items.join(', ')}</div>
                    </td>
                    <td className={`${td} ${num}`}>{fmt(l.received)} {unitLabel(l.unit)}</td>
                    <td className={`${td} ${num}`}>{fmt(l.used)}</td>
                    <td className={`${td} ${num}`}>{fmt(l.kept)}</td>
                    <td className={`${td} ${num} bg-teal-50 text-base font-semibold ${l.free > 0 ? 'text-teal-800' : 'text-zinc-500'}`}>{fmt(l.free)}</td>
                    <td className={`${td} text-right`}>
                      <button type="button" onClick={() => setOpen(open === l.key ? null : l.key)} aria-expanded={open === l.key} className={btn}>
                        {open === l.key ? 'Close' : 'Update'}
                      </button>
                    </td>
                  </tr>
                  {open === l.key ? (
                    <tr className="bg-zinc-50">
                      <td colSpan={9} className={td}>
                        <div className="flex flex-wrap items-center gap-4">
                          {l.received > 0 ? (
                            <form key={l.used} onSubmit={(e) => saveUsed(e, l)} className="flex items-center gap-2">
                              <label htmlFor={`used-${l.key}`}>Total used so far</label>
                              <input id={`used-${l.key}`} name="qty" type="number" min={0} step="any" defaultValue={l.used} className={`${input} w-28 text-right`} />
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