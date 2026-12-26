// frontend/app/(MC-Pages)/mc-stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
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
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const recordKey = (r) => `${r.styleNo}|${r.modelCode}|${r.season}`;
const joinUnique = (list) => [...new Set(list.filter(Boolean))].join(', ');

/*
 * One row per article code + unit, and one line per PO under it.
 * Stock and PO totals of an article are shared, so they are taken once (not added up).
 * PO lines with the same PO and article code are added together.
 */
function groupMaterials(materials) {
  const groups = new Map();

  for (const m of materials) {
    const key = m.articleCode ? `${m.articleCode}|${m.unit}` : `row|${m.rowId}`;
    const group = groups.get(key);
    if (group) {
      group.names.push(m.materialName);
      group.categories.push(m.category);
      continue;
    }

    const pos = new Map();
    for (const p of m.previousPos || []) {
      const poKey = `${p.poId}|${p.poNo}|${p.articleCode}`;
      const sum = pos.get(poKey) || { ...p, key: poKey, qty: 0, receivedQty: 0, remainingQty: 0, overQty: 0 };
      for (const field of ['qty', 'receivedQty', 'remainingQty', 'overQty']) sum[field] += Number(p[field] || 0);
      pos.set(poKey, sum);
    }

    groups.set(key, {
      ...m,
      key,
      names: [m.materialName],
      categories: [m.category],
      previousPos: [...pos.values()],
    });
  }

  return [...groups.values()].map((g) => ({
    ...g,
    materialName: joinUnique(g.names),
    category: joinUnique(g.categories),
  }));
}

function BulkStockManagement({ user }) {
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
        const d = await call(`/bulk/stock/records${qs.toString() ? `?${qs}` : ''}`);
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
      const d = await call('/bulk/stock/by-article');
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
    async (rec) => {
      setSelected(rec);
      setDetail(null);
      setDetailLoading(true);
      setMessage(null);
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

  const setF = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  const articleDisplayRows = useMemo(() => {
    const seen = new Set();
    return articleRows.map((r) => {
      const showAvailable = !seen.has(r.poolKey);
      seen.add(r.poolKey);
      return { ...r, showAvailable };
    });
  }, [articleRows]);

  const materialGroups = useMemo(() => groupMaterials(detail?.materials || []), [detail]);

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">MC Stock Management (Bulk)</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Bulk stock only. It comes from the <strong>MC Material Receiving Store (Bulk)</strong> and is separate from Development stock. Stock is the material received for a style, model and season. Received qty of an active Bulk PO stays inside that PO&rsquo;s receiving balance and is not counted as free available stock.
        </p>
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* ---------------- TABS ---------------- */}
      <div role="tablist" aria-label="Bulk stock views" className="mb-4 flex gap-1 border-b border-zinc-300">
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">Bulk material by article code</h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                Available stock is free bulk stock not committed to active Bulk POs. PO qty, received qty and remaining to receive come from active Bulk POs and their non-voided Bulk Store entries. Each PO keeps its own receiving balance.
              </p>
            </div>
            <button type="button" onClick={loadArticles} disabled={articleLoading} className={btnSecondary}>
              <span className="inline-flex items-center gap-2">
                <RefreshCw className={`h-4 w-4 ${articleLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Refresh
              </span>
            </button>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[1050px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Article code</th>
                  <th className={th}>Style / Model / Season</th>
                  <th className={th}>PO no</th>
                  <th className={`${th} text-right`}>Available stock</th>
                  <th className={`${th} text-right`}>PO qty</th>
                  <th className={`${th} text-right`}>Received qty</th>
                  <th className={`${th} text-right`}>Remaining to receive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {articleLoading ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : articleRows.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">No bulk stock or Bulk PO with an article code yet.</td></tr>
                ) : (
                  articleDisplayRows.map((a) => (
                    <tr key={a.key} className="hover:bg-zinc-50">
                      <td className={`${td} font-semibold`}>{a.articleCode}</td>
                      <td className={`${td} text-zinc-600`}>{a.styleNo} / {a.modelCode} / {a.season}</td>
                      <td className={`${td} font-semibold`}>{a.poNo || '—'}</td>
                      <td className={`${td} text-right font-semibold ${a.showAvailable && a.availableStock > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>
                        {a.showAvailable ? fmtQty(a.availableStock) : '—'}
                      </td>
                      <td className={`${td} text-right font-semibold`}>{fmtQty(a.poQty)}</td>
                      <td className={`${td} text-right font-semibold`}>{fmtQty(a.receivedQty)}</td>
                      <td className={`${td} text-right font-semibold ${a.remainingQty > EPS ? 'text-amber-700' : 'text-zinc-500'}`}>
                        {fmtQty(a.remainingQty)}
                        {a.overQty > EPS ? <span className="ml-1 text-xs text-red-700">(+{fmtQty(a.overQty)} over)</span> : null}
                      </td>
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
            <p className="mt-0.5 text-xs text-zinc-500">Select a row to see all its bulk material, its Bulk POs and receiving balances.</p>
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
                  <th className={th}>Materials</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {loading ? (
                  <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : records.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-zinc-500">No bulk style, model and season matches your search.</td></tr>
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
              <p className="mt-0.5 text-xs text-zinc-500">Bulk stock, reserved qty and PO balances of this style, model and season.</p>
            </div>
            <button type="button" onClick={() => { setSelected(null); setDetail(null); }} aria-label="Close materials" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[900px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Category</th>
                  <th className={th}>Material</th>
                  <th className={th}>Article code</th>
                  <th className={th}>Unit</th>
                  <th className={`${th} text-right`}>Stock received</th>
                  <th className={`${th} text-right`}>Reserved by POs</th>
                  <th className={`${th} text-right`}>Available</th>
                  <th className={`${th} text-right`}>PO qty</th>
                  <th className={`${th} text-right`}>PO received</th>
                  <th className={`${th} text-right`}>Remaining to receive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {detailLoading ? (
                  <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : !detail ? (
                  <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">Materials could not be loaded. Select “View materials” to try again.</td></tr>
                ) : materialGroups.length === 0 ? (
                  <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">This style record has no material rows.</td></tr>
                ) : (
                  materialGroups.map((m) => (
                    <Fragment key={m.key}>
                      <tr className="hover:bg-zinc-50">
                        <td className={`${td} text-zinc-600`}>{m.category}</td>
                        <td className={`${td} font-medium`}>{m.materialName}</td>
                        <td className={td}>{m.articleCode || '—'}</td>
                        <td className={td}>{m.unit}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.receivedQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.reservedQty) : '—'}</td>
                        <td className={`${td} text-right font-semibold ${m.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{m.articleCode ? fmtQty(m.availableQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.poQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.poReceivedQty) : '—'}</td>
                        <td className={`${td} text-right font-semibold ${m.remainingToReceiveQty > EPS ? 'text-amber-700' : 'text-zinc-400'}`}>{m.articleCode ? fmtQty(m.remainingToReceiveQty) : '—'}</td>
                      </tr>
                      {m.previousPos.map((p) => (
                        <tr key={p.key} className="bg-zinc-50/40 hover:bg-zinc-50">
                          <td colSpan={4} className={`${td} pl-6 text-xs text-zinc-600`}>
                            <span className="font-semibold text-zinc-700">{p.poNo}</span>
                            <span className="ml-2">· {p.articleCode}</span>
                          </td>
                          <td className={`${td} text-right text-xs text-zinc-400`}>—</td>
                          <td className={`${td} text-right text-xs text-zinc-400`}>—</td>
                          <td className={`${td} text-right text-xs text-zinc-400`}>—</td>
                          <td className={`${td} text-right text-xs`}>{fmtQty(p.qty)}</td>
                          <td className={`${td} text-right text-xs`}>{fmtQty(p.receivedQty)}</td>
                          <td className={`${td} text-right text-xs ${p.remainingQty > EPS ? 'text-amber-700' : 'text-zinc-500'}`}>
                            {fmtQty(p.remainingQty)}
                            {p.overQty > EPS ? <span className="ml-1 text-red-700">(+{fmtQty(p.overQty)} over)</span> : null}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  ))
                )}
              </tbody>
              {detail && materialGroups.length ? (
                <tfoot className="border-t border-zinc-300 bg-zinc-50 font-semibold">
                  <tr>
                    <td colSpan={4} className={td}>Total</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.receivedQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.reservedQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.availableQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.poQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.poReceivedQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(detail.totals.remainingToReceiveQty)}</td>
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