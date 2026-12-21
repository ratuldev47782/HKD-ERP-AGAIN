// frontend/app/(Development-Pages)/stock-management/page.js

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const btnSmall = `rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';

const API = `${API_URL}/api`;
const EPS = 0.0005;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const recordKey = (r) => `${r.styleNo}|${r.modelCode}|${r.season}`;

function StockManagement({ user }) {
  const [message, setMessage] = useState(null);
  const [filters, setFilters] = useState({ styleNo: '', modelCode: '', season: '' });
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('seasons'); // 'seasons' | 'articles'
  const [articleRows, setArticleRows] = useState([]);
  const [articleLoading, setArticleLoading] = useState(false);

  // materials of the selected style record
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

  const loadRecords = useCallback(
    async (f = filters) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams();
        if (f.styleNo.trim()) qs.set('styleNo', f.styleNo.trim());
        if (f.modelCode.trim()) qs.set('modelCode', f.modelCode.trim());
        if (f.season.trim()) qs.set('season', f.season.trim());
        const d = await call(`/stock/records${qs.toString() ? `?${qs}` : ''}`);
        setRecords(d.records || []);
      } catch (err) {
        setMessage({ type: 'error', text: err.message });
      } finally {
        setLoading(false);
      }
    },
    [call, filters]
  );

  useEffect(() => {
    loadRecords({ styleNo: '', modelCode: '', season: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadArticles = useCallback(async () => {
    setArticleLoading(true);
    setMessage(null);
    try {
      const d = await call('/stock/by-article');
      setArticleRows(d.rows || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setArticleLoading(false);
    }
  }, [call]);

  useEffect(() => {
    if (tab === 'articles') loadArticles();
  }, [tab, loadArticles]);

  const loadMaterials = useCallback(
    async (rec, { keepMessage = false } = {}) => {
      setSelected(rec);
      setDetail(null);
      setDetailLoading(true);
      if (!keepMessage) setMessage(null);
      try {
        const qs = new URLSearchParams({ styleNo: rec.styleNo, modelCode: rec.modelCode, season: rec.season });
        setDetail(await call(`/stock/materials?${qs}`));
      } catch (err) {
        setMessage({ type: 'error', text: err.message });
      } finally {
        setDetailLoading(false);
      }
    },
    [call]
  );

  const search = async (e) => {
    e.preventDefault();
    setSelected(null);
    setDetail(null);
    setMessage(null);
    await loadRecords(filters);
  };

  const clearSearch = async () => {
    const empty = { styleNo: '', modelCode: '', season: '' };
    setFilters(empty);
    setSelected(null);
    setDetail(null);
    setMessage(null);
    await loadRecords(empty);
  };

  const completeSeason = async () => {
    if (!selected) return;
    if (
      !window.confirm(
        `Complete ${selected.season} of ${selected.styleNo} / ${selected.modelCode}?\n\nAll its material becomes free to use in any season. Nothing is deleted.`
      )
    )
      return;
    setCompleting(true);
    setMessage(null);
    try {
      const d = await call('/stock/complete-season', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selected),
      });
      setMessage({
        type: 'ok',
        text: `${d.styleNo} / ${d.modelCode} · ${d.season} is completed. ${fmtQty(d.availableQty)} material is now free to use in any season.`,
      });
      await loadMaterials(selected, { keepMessage: true });
      await loadRecords(filters);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setCompleting(false);
    }
  };

  const setF = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Stock Management</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Stock is the material received for a style, model and season. Complete a season to make all its material free to use in any season.
        </p>
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* ---------------- TABS ---------------- */}
      <div role="tablist" aria-label="Stock views" className="mb-4 flex gap-1 border-b border-zinc-300">
        {[
          { key: 'seasons', label: 'Style, model and season' },
          { key: 'articles', label: 'By article code' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === t.key ? 'border-teal-800 text-teal-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'} ${focus}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'articles' ? (
        <section className="rounded-md border border-zinc-300 bg-white">
          <div className="border-b border-zinc-200 px-4 py-3">
            <h3 className="text-sm font-semibold">Material by article code</h3>
            <p className="mt-0.5 text-xs text-zinc-500">
              Allocated for season is material of open seasons. Free stock is material of completed seasons that is free to use in any season.
            </p>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[700px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Article code</th>
                  <th className={`${th} text-right`}>Allocated for season qty</th>
                  <th className={`${th} text-right`}>Free stock qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {articleLoading ? (
                  <tr><td colSpan={3} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : articleRows.length === 0 ? (
                  <tr><td colSpan={3} className="px-4 py-12 text-center text-sm text-zinc-500">No stock with an article code yet.</td></tr>
                ) : (
                  articleRows.map((a) => (
                    <tr key={a.articleCode} className="hover:bg-zinc-50">
                      <td className={`${td} font-semibold`}>{a.articleCode}</td>
                      <td className={`${td} text-right`}>{fmtQty(a.allocatedQty)}</td>
                      <td className={`${td} text-right font-semibold ${a.freeQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{fmtQty(a.freeQty)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------- SEARCH ---------------- */}
      {tab === 'seasons' ? (
      <form onSubmit={search} noValidate className="mb-4 rounded-md border border-zinc-300 bg-white">
        <div className="grid gap-3 px-4 py-3 md:grid-cols-4">
          <div>
            <label className={labelCls}>Style no</label>
            <input value={filters.styleNo} onChange={setF('styleNo')} placeholder="e.g. HKD123" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Model</label>
            <input value={filters.modelCode} onChange={setF('modelCode')} placeholder="e.g. 8500001" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Season</label>
            <input value={filters.season} onChange={setF('season')} placeholder="e.g. SS 2026" className={inputCls} />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" className={btnPrimary}>
              <span className="inline-flex items-center gap-2"><Search className="h-4 w-4" aria-hidden="true" /> Search</span>
            </button>
            <button type="button" onClick={clearSearch} className={btnSecondary}>Clear</button>
          </div>
        </div>
      </form>
      ) : null}

      {/* ---------------- STYLE RECORDS ---------------- */}
      {tab === 'seasons' ? (
      <section className="mb-4 rounded-md border border-zinc-300 bg-white">
        <div className="border-b border-zinc-200 px-4 py-3">
          <h3 className="text-sm font-semibold">Style, model and season</h3>
          <p className="mt-0.5 text-xs text-zinc-500">Select a row to see all its material.</p>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[900px] text-left text-[13px]">
            <thead className={thead}>
              <tr>
                <th className={th}>Style no</th>
                <th className={th}>Model</th>
                <th className={th}>Season</th>
                <th className={`${th} text-right`}>Materials</th>
                <th className={`${th} text-right`}>Received</th>
                <th className={`${th} text-right`}>Reserved by POs</th>
                <th className={`${th} text-right`}>Available</th>
                <th className={th}>Status</th>
                <th className={th}>Materials</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
              {loading ? (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
              ) : records.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-sm text-zinc-500">No style, model and season matches your search.</td></tr>
              ) : (
                records.map((r) => {
                  const active = selected && recordKey(selected) === recordKey(r);
                  return (
                    <tr key={recordKey(r)} className={active ? 'bg-teal-50' : 'hover:bg-zinc-50'}>
                      <td className={`${td} font-semibold`}>{r.styleNo}</td>
                      <td className={td}>{r.modelCode}</td>
                      <td className={td}>{r.season}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.materialCount)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.receivedQty)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.reservedQty)}</td>
                      <td className={`${td} text-right font-semibold ${r.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{fmtQty(r.availableQty)}</td>
                      <td className={td}>
                        <span className={`rounded-md border px-1.5 py-0.5 text-xs ${r.completed ? 'border-zinc-300 text-zinc-500' : 'border-teal-700 text-teal-800'}`}>
                          {r.completed ? 'Completed' : 'Open'}
                        </span>
                      </td>
                      <td className={td}>
                        <button type="button" onClick={() => loadMaterials(r)} className={btnSmall}>View materials</button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      ) : null}

      {/* ---------------- MATERIALS OF SELECTED STYLE RECORD ---------------- */}
      {tab === 'seasons' && selected ? (
        <section className="rounded-md border border-zinc-300 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">
                {selected.styleNo} / {selected.modelCode} · {selected.season}
                {detail?.bomNo ? <span className="ml-2 font-normal text-zinc-500">{detail.bomNo}</span> : null}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                {detail?.completed
                  ? `Season completed${detail.completedAt ? ` on ${fmtDate(detail.completedAt)}` : ''}. All this material is free to use in any season.`
                  : 'Complete the season to make all this material free to use in any season.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {detail?.completed ? (
                <span className="rounded-md border border-zinc-300 px-1.5 py-0.5 text-xs text-zinc-600">Completed</span>
              ) : (
                <button type="button" onClick={completeSeason} disabled={!detail || completing} className={btnPrimary}>
                  <span className="inline-flex items-center gap-2">
                    {completing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                    {completing ? 'Completing…' : 'Complete season'}
                  </span>
                </button>
              )}
              <button type="button" onClick={() => { setSelected(null); setDetail(null); }} aria-label="Close materials" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[900px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Category</th>
                  <th className={th}>Material</th>
                  <th className={th}>Article code</th>
                  <th className={th}>Unit</th>
                  <th className={`${th} text-right`}>Received</th>
                  <th className={`${th} text-right`}>Reserved by POs</th>
                  <th className={`${th} text-right`}>Available</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {detailLoading || !detail ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : detail.materials.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">This style record has no material rows.</td></tr>
                ) : (
                  detail.materials.map((m) => (
                    <tr key={m.rowId} className="hover:bg-zinc-50">
                      <td className={`${td} text-zinc-600`}>{m.category}</td>
                      <td className={`${td} font-medium`}>{m.materialName}</td>
                      <td className={td}>{m.articleCode || '—'}</td>
                      <td className={td}>{m.unit}</td>
                      <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.receivedQty) : '—'}</td>
                      <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.reservedQty) : '—'}</td>
                      <td className={`${td} text-right font-semibold ${m.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{m.articleCode ? fmtQty(m.availableQty) : '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
              {detail && detail.materials.length ? (
                <tfoot className="border-t border-zinc-300 bg-zinc-50 font-semibold">
                  <tr>
                    <td colSpan={4} className={td}>Total</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.receivedQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.reservedQty)}</td>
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

export default function StockManagementPage() {
  return <AppShell>{({ user }) => <StockManagement user={user} />}</AppShell>;
}
