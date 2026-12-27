// frontend/app/(MC-Pages)/mc-stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Loader2, RefreshCw, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmall = `rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-middle';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';

const API = `${API_URL}/api`;
const EPS = 0.0005;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const recordKey = (r) => `${r.styleNo}|${r.modelCode}|${r.season}`;
const joinUnique = (list) => [...new Set(list.filter(Boolean))].join(', ');

/* One line per article code + unit (rows with the same article code are added together). */
function groupMaterials(materials) {
  const groups = new Map();
  for (const m of materials) {
    const key = m.articleCode ? `${m.articleCode}|${m.unit}` : `row|${m.rowId}`;
    const g = groups.get(key);
    if (g) {
      g.names.push(m.materialName);
      continue;
    }
    groups.set(key, {
      key,
      articleCode: m.articleCode,
      unit: m.unit,
      names: [m.materialName],
      receivedQty: Number(m.receivedQty || 0),
      usedQty: Number(m.reservedQty || 0) + Number(m.releasedUsedQty || 0),
      issuedQty: Number(m.issuedQty || 0),
      availableQty: Number(m.availableQty || 0),
    });
  }
  return [...groups.values()].map((g) => ({ ...g, materialName: joinUnique(g.names) }));
}

function BulkStockManagement({ user }) {
  const [message, setMessage] = useState(null);
  const [allRecords, setAllRecords] = useState([]);
  const [season, setSeason] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null); // { styleNo, modelCode, season }
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [completing, setCompleting] = useState(false);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const d = await call('/bulk/stock/records');
      setAllRecords(d.records || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const seasons = useMemo(() => [...new Set(allRecords.map((r) => r.season).filter(Boolean))].sort().reverse(), [allRecords]);
  const records = useMemo(() => (season ? allRecords.filter((r) => r.season === season) : []), [allRecords, season]);

  const loadMaterials = useCallback(
    async (rec, { keepMessage = false } = {}) => {
      setSelected(rec);
      if (!keepMessage) setMessage(null);
      setDetail(null);
      setDetailLoading(true);
      try {
        const qs = new URLSearchParams({ styleNo: rec.styleNo, modelCode: rec.modelCode, season: rec.season });
        setDetail(await call(`/bulk/stock/materials?${qs}`));
      } catch (err) {
        setMessage({ type: 'error', text: err.message });
      } finally {
        setDetailLoading(false);
      }
    },
    [call]
  );

  const changeSeason = (value) => {
    setSeason(value);
    setSelected(null);
    setDetail(null);
    setMessage(null);
  };

  const endSeason = async (rec) => {
    if (!rec) return;
    if (
      !window.confirm(
        `End season ${rec.season} for ${rec.styleNo} / ${rec.modelCode}?\n\nAll leftover material of this style, model and season becomes free to use in any season. This does not depend on the BOM. Nothing is deleted.\n\nFirst enter "Used in production" for every material. Anything not entered becomes free stock.`
      )
    )
      return;
    setCompleting(true);
    setMessage(null);
    try {
      const d = await call('/bulk/stock/complete-season', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleNo: rec.styleNo, modelCode: rec.modelCode, season: rec.season }),
      });
      setMessage({
        type: 'ok',
        text: `Season ended for ${d.styleNo} / ${d.modelCode} · ${d.season}. ${fmtQty(d.availableQty)} material is now free to use in any season.`,
      });
      await loadRecords();
      if (selected && recordKey(selected) === recordKey(rec)) await loadMaterials(rec, { keepMessage: true });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setCompleting(false);
    }
  };

  const saveIssued = async (e, m) => {
    e.preventDefault();
    const qty = Number(new FormData(e.currentTarget).get('qty'));
    setMessage(null);
    try {
      await call('/bulk/stock/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleNo: selected.styleNo, modelCode: selected.modelCode, season: selected.season, articleCode: m.articleCode, qty }),
      });
      setMessage({ type: 'ok', text: `Used in production saved for ${m.articleCode}.` });
      await loadRecords();
      await loadMaterials(selected, { keepMessage: true });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };
  const heldOf = (m) => Math.max(Math.round((m.receivedQty - m.usedQty - m.issuedQty - m.availableQty) * 1000) / 1000, 0);

  const reopenSeason = async (rec) => {
    if (!window.confirm(`Reopen season ${rec.season} for ${rec.styleNo} / ${rec.modelCode}?`)) return;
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

  const materialGroups = useMemo(() => groupMaterials(detail?.materials || []), [detail]);
  const selectedRecord = selected ? allRecords.find((r) => recordKey(r) === recordKey(selected)) : null;

  return (
    <div className="text-zinc-900">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">MC Stock Management (Bulk)</h2>
          <p className="mt-0.5 text-sm text-zinc-500">
            Bulk stock only, from the MC Material Receiving Store (Bulk). Development stock is separate.
          </p>
        </div>
        <button type="button" onClick={loadRecords} disabled={loading} className={btnSecondary}>
          <span className="inline-flex items-center gap-2">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Refresh
          </span>
        </button>
      </div>

      {/* Plain-word legend for the five numbers */}
      <div className="mb-4 grid gap-2 rounded-md border border-zinc-300 bg-white p-3 text-xs text-zinc-600 sm:grid-cols-2 lg:grid-cols-5">
        <p><span className="font-semibold text-zinc-900">Stock in store</span> — all material received for this style, model and season.</p>
        <p><span className="font-semibold text-zinc-900">Booked by POs</span> — kept for PO lines. A new PO cannot use it.</p>
        <p><span className="font-semibold text-zinc-900">Received for this season PO</span> (not used yet) — material that came for an open PO of this season. That PO still needs it, so a new PO cannot take it. Example: PO orders 1,000, store receives 600 → 600 shows here. When production uses 100, that 100 moves to Used in production.</p>
        <p><span className="font-semibold text-zinc-900">Used in production</span> — quantity you entered as used.</p>
        <p><span className="font-semibold text-zinc-900">Free stock</span> — a new PO can use it now. After the season ends, all leftover stock is free for any season.</p>
      </div>
      <p className="mb-4 rounded-md bg-zinc-100 px-3 py-1.5 text-[11px] tabular-nums text-zinc-600">
        Stock in store = Booked by POs + Received for this season PO (not used yet) + Used in production + Free stock
      </p>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* Step 1: pick a season */}
      <div className="mb-4 rounded-md border border-zinc-300 bg-white px-4 py-3">
        <label className="block max-w-xs text-sm font-medium text-zinc-700">
          1. Select season
          <select
            value={season}
            onChange={(e) => changeSeason(e.target.value)}
            disabled={loading}
            className={`${focus} mt-1 w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 outline-none focus:border-teal-700`}
          >
            <option value="">{loading ? 'Loading…' : 'Select season'}</option>
            {seasons.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        {season ? (
          <p className="mt-2 text-xs text-zinc-500">
            {records.length} style{records.length === 1 ? '' : 's'} in {season}. Select a row to see its material, or end the season to free its stock.
          </p>
        ) : null}
      </div>

      {/* Step 2: one row per style + model + season */}
      {!season ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-sm text-zinc-500">
          Select a season to see its bulk stock.
        </div>
      ) : (
        <section className="mb-4 rounded-md border border-zinc-300 bg-white">
          <div className="overflow-auto">
            <table className="w-full min-w-[820px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Style no</th>
                  <th className={th}>Model</th>
                  <th className={th}>Season</th>
                  <th className={`${th} text-right`} title="Material received in the Bulk Store for this style, model and season">Stock in store</th>
                  <th className={`${th} text-right`} title="Stock a new PO can take now">Free stock</th>
                  <th className={th}>Season status</th>
                  <th className={th}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {loading ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : records.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">No bulk style, model and season in {season}.</td></tr>
                ) : (
                  records.map((r) => {
                    const active = selected && recordKey(selected) === recordKey(r);
                    return (
                      <tr key={recordKey(r)} className={active ? 'bg-teal-50' : 'hover:bg-zinc-50'}>
                        <td className={`${td} font-semibold`}>{r.styleNo}</td>
                        <td className={td}>{r.modelCode}</td>
                        <td className={td}>{r.season}</td>
                        <td className={`${td} text-right`}>{fmtQty(r.receivedQty)}</td>
                        <td className={`${td} text-right font-semibold ${r.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{fmtQty(r.availableQty)}</td>
                        <td className={td}>
                          {r.completed ? (
                            <span className="rounded-md border border-teal-700 bg-teal-50 px-1.5 py-0.5 text-xs text-teal-800" title={r.completedAt ? `Season ended on ${fmtDate(r.completedAt)}` : undefined}>
                              Season ended
                            </span>
                          ) : (
                            <span className="rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-xs text-zinc-600">Open</span>
                          )}
                        </td>
                        <td className={`${td} whitespace-nowrap`}>
                          <button type="button" onClick={() => loadMaterials(r)} className={btnSmall}>View material</button>
                          {r.completed ? (
                            <button type="button" onClick={() => reopenSeason(r)} className={`${btnSmall} ml-2`}>Reopen season</button>
                          ) : null}
                          {!r.completed ? (
                            <button
                              type="button"
                              onClick={() => endSeason(r)}
                              disabled={completing}
                              title="End the season for this style, model and season. Leftover material becomes free for any season."
                              className={`${btnSmall} ml-2 border-teal-800 !text-teal-800 hover:bg-teal-50`}
                            >
                              End season
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Step 3: material of the selected style + model + season */}
      {selected ? (
        <section className="rounded-md border border-zinc-300 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">
                2. Material of {selected.styleNo} / {selected.modelCode} · {selected.season}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                {selectedRecord?.completed
                  ? `Season ended${selectedRecord.completedAt ? ` on ${fmtDate(selectedRecord.completedAt)}` : ''}. Leftover material is free to use in any season.`
                  : 'Season is open. Leftover material is free only after you end the season.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedRecord && !selectedRecord.completed ? (
                <button type="button" onClick={() => endSeason(selectedRecord)} disabled={completing} className={btnPrimary}>
                  <span className="inline-flex items-center gap-2">
                    {completing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                    {completing ? 'Ending…' : 'End season & free stock'}
                  </span>
                </button>
              ) : null}
              <button type="button" onClick={() => { setSelected(null); setDetail(null); }} aria-label="Close material" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[1050px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Material</th>
                  <th className={th}>Article code</th>
                  <th className={th}>Unit</th>
                  <th className={`${th} text-right`} title="Total quantity received in the Bulk Material Receiving Store">Stock in store</th>
                  <th className={`${th} text-right`} title="Quantity kept for PO lines. A new PO cannot use it.">Booked by POs</th>
                  <th className={`${th} text-right`} title="Quantity received for an open PO of this season that the PO has not used yet. Example: PO orders 1,000, store receives 600 → 600 is here. When production uses part of it, that part moves to Used in production.">Received for this season PO (not used yet)</th>
                  <th className={`${th} text-right`} title="Quantity you entered as used in production">Used in production</th>
                  <th className={`${th} text-right`} title="Stock a new PO can take now">Free stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {detailLoading ? (
                  <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : !detail ? (
                  <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-zinc-500">Material could not be loaded. Select “View material” to try again.</td></tr>
                ) : materialGroups.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-zinc-500">No material rows for this style, model and season.</td></tr>
                ) : (
                  materialGroups.map((m) => (
                    <Fragment key={m.key}>
                      <tr className="hover:bg-zinc-50">
                        <td className={`${td} font-medium`}>{m.materialName}</td>
                        <td className={td}>{m.articleCode || '—'}</td>
                        <td className={td}>{m.unit}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.receivedQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.usedQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(heldOf(m)) : '—'}</td>
                        <td className={`${td} text-right`}>
                          {m.articleCode && m.receivedQty > 0 ? (
                            <form key={`${m.key}|${m.issuedQty}`} onSubmit={(e) => saveIssued(e, m)} className="flex justify-end gap-1">
                              <input name="qty" type="number" min={0} step="any" defaultValue={m.issuedQty} aria-label={`Used in production ${m.articleCode}`} className="w-24 rounded-md border border-zinc-300 px-2 py-1 text-right text-xs" />
                              <button type="submit" className={btnSmall}>Save</button>
                            </form>
                          ) : '—'}
                        </td>
                        <td className={`${td} text-right font-semibold ${m.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{m.articleCode ? fmtQty(m.availableQty) : '—'}</td>
                      </tr>
                    </Fragment>
                  ))
                )}
              </tbody>
              {detail && materialGroups.length ? (
                <tfoot className="border-t border-zinc-300 bg-zinc-50 font-semibold">
                  <tr>
                    <td colSpan={3} className={td}>Total</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.receivedQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(Number(detail.totals.reservedQty) + Number(detail.totals.releasedUsedQty))}</td>
                    <td className={`${td} text-right`}>{fmtQty(materialGroups.reduce((n, m) => n + (m.articleCode ? heldOf(m) : 0), 0))}</td>
                    <td className={`${td} text-right`}>{fmtQty(materialGroups.reduce((n, m) => n + (m.articleCode ? m.issuedQty : 0), 0))}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.availableQty)}</td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

export default function BulkStockManagementPage() {
  return <AppShell>{({ user }) => <BulkStockManagement user={user} />}</AppShell>;
}
