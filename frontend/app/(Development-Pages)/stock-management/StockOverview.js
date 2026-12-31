'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { API_URL } from '../../components/AppShell';

const API = `${API_URL}/api`;
const btn = 'rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60';
const th = 'border-b border-zinc-300 px-3 py-2 font-medium';
const td = 'border-b border-zinc-200 px-3 py-2';
const num = `${td} text-right tabular-nums`;
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const keyOf = (r) => `${r.styleNo}|${r.modelCode}|${r.season}`;
const HEADS = ['Received on PO', 'Issued', 'Booked by other POs', 'Left of this stock', 'Booked from other styles', 'Free from other styles', 'Can issue now'];

export default function StockOverview({ user }) {
  const [records, setRecords] = useState([]);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [open, setOpen] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const call = useCallback(
    async (url, body) => {
      const res = await fetch(`${API}${url}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-user-id': user?.id || '', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const loadRecords = useCallback(
    () => call('/stock/records').then((d) => setRecords(d.records || [])).catch((e) => setError(e.message)),
    [call]
  );
  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const show = async (rec) => {
    setError('');
    try {
      setDetail(await call(`/stock/materials?${new URLSearchParams({ styleNo: rec.styleNo, modelCode: rec.modelCode, season: rec.season })}`));
    } catch (e) {
      setError(e.message);
    }
  };

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await loadRecords();
      await show(detail);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const key = () => ({ styleNo: detail.styleNo, modelCode: detail.modelCode, season: detail.season });
  const free = () => {
    if (!window.confirm(`Complete ${detail.season}? The unused material becomes free for any style, model and season.`)) return;
    run(() =>
      call('/stock/complete-season', key()).catch((e) => {
        if (e.message.includes('still to receive') && window.confirm(`${e.message} Complete anyway?`)) return call('/stock/complete-season', { ...key(), force: true });
        throw e;
      })
    );
  };
  // One line per article code: two BOM rows with the same code share one stock.
  const materials = detail ? [...new Map(detail.materials.map((m) => [m.articleCode || m.rowId, m])).values()] : [];
  const t = search.trim().toLowerCase();
  const shown = records.filter((r) => keyOf(r).toLowerCase().includes(t));

  return (
    <div className="space-y-4">
      {error ? <p role="alert" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm text-red-700">{error}</p> : null}

      <div className="flex flex-wrap items-center gap-3">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search style, model, season" aria-label="Search style" className="w-64 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm" />
        <select
          aria-label="Style, model and season"
          value={detail ? keyOf(detail) : ''}
          onChange={(e) => {
            const rec = records.find((r) => keyOf(r) === e.target.value);
            if (rec) show(rec);
            else setDetail(null);
          }}
          className="min-w-[320px] rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm"
        >
          <option value="">Select style ({shown.length})</option>
          {shown.map((r) => (
            <option key={keyOf(r)} value={keyOf(r)}>
              {r.styleNo} / {r.modelCode} / {r.season}{r.completed ? ' (free)' : ''}
            </option>
          ))}
        </select>
        {detail && !detail.completed ? <button type="button" onClick={free} disabled={busy} className={btn}>Complete season (free the material)</button> : null}
        {detail?.completed ? <button type="button" onClick={() => run(() => call('/stock/reopen-season', key()))} disabled={busy} className={btn}>Reopen season</button> : null}
      </div>

      {detail ? (
        <div className="overflow-auto rounded-md border border-zinc-300 bg-white">
          <p className="border-b border-zinc-300 px-3 py-2 text-sm">
            {detail.completed ? 'Season completed: unused material is free for any PO or requisition.' : 'Season open: this material is kept for this style, model and season.'}
          </p>
          <table className="w-full min-w-[1000px] text-left text-[13px]">
            <thead className="bg-zinc-50 text-zinc-600">
              <tr>
                <th className={th}>Material</th>
                {HEADS.map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {materials.map((m) => (
                <Fragment key={m.rowId}>
                  <tr>
                    <td className={td}>
                      <button type="button" onClick={() => setOpen((o) => ({ ...o, [m.rowId]: !o[m.rowId] }))} aria-expanded={Boolean(open[m.rowId])} disabled={!m.articleCode} className="inline-flex items-center gap-1.5 text-left">
                        {open[m.rowId] ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                        <span>
                          <span className="font-semibold">{m.materialName}</span>
                          <span className="block text-xs text-zinc-500">{m.articleCode || 'No article code in BOM'}, {m.unit}</span>
                        </span>
                      </button>
                    </td>
                    <td className={num}>{fmt(m.receivedQty)}</td>
                    <td className={num}>{fmt(m.issuedQty)}</td>
                    <td className={num}>{fmt(m.otherBookedQty)}</td>
                    <td className={`${num} font-semibold`}>{fmt(m.leftQty)}</td>
                    <td className={num}>{fmt(m.bookedFromOthersQty)}</td>
                    <td className={num}>{fmt(m.freeFromOthersQty)}</td>
                    <td className={`${num} bg-teal-50 font-semibold text-teal-900`}>{fmt(m.canIssueQty)}</td>
                  </tr>
                  {open[m.rowId] ? (
                    <tr>
                      <td colSpan={HEADS.length + 1} className="border-b border-zinc-200 bg-zinc-50 px-10 py-2 text-xs">
                        <p className="mb-1 font-semibold">Who used this stock</p>
                        {(m.usedBy || []).length === 0 ? <p className="text-zinc-500">Nobody has booked or been issued this material yet.</p> : null}
                        {(m.usedBy || []).map((u, i) => (
                          <p key={`${u.type}-${u.no}-${i}`} className="py-0.5 tabular-nums">
                            {u.type === 'PO' ? 'Booked on PO' : 'Issued by requisition'} <span className="font-semibold">{u.no}</span> for {u.styleNo} / {u.modelCode} / {u.season}: {fmt(u.qty)} {m.unit}
                            {u.issuedQty > 0 ? ` (${fmt(u.issuedQty)} of it already issued)` : ''}
                          </p>
                        ))}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-sm text-zinc-500">Select a style to see its material stock.</p>
      )}
    </div>
  );
}