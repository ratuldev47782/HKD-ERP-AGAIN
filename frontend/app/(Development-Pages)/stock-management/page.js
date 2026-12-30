// frontend/app/(Development-Pages)/stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Loader2, RefreshCw, Search, X } from 'lucide-react';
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
const reqStatusCls = (status) =>
  status === 'Approved'
    ? 'border-teal-700 text-teal-800'
    : status === 'Rejected'
      ? 'border-red-300 text-red-700'
      : 'border-amber-600 text-amber-800';

function StockManagement({ user }) {
  const [message, setMessage] = useState(null);
  const [filters, setFilters] = useState({ styleNo: '', modelCode: '', season: '' });
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('seasons'); // 'seasons' | 'articles' | 'requisitions'
  const [articleRows, setArticleRows] = useState([]);
  const [articleLoading, setArticleLoading] = useState(false);

  // CAD material requisitions sent to the Development Store
  const [reqs, setReqs] = useState([]);
  const [reqLoading, setReqLoading] = useState(false);
  const [reqDetail, setReqDetail] = useState(null);
  const [reqDetailLoading, setReqDetailLoading] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [reqBusy, setReqBusy] = useState(false);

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

  const loadRequisitions = useCallback(async () => {
    setReqLoading(true);
    try {
      const d = await call('/requisitions');
      setReqs(d.requisitions || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setReqLoading(false);
    }
  }, [call]);

  useEffect(() => {
    if (tab === 'requisitions') loadRequisitions();
  }, [tab, loadRequisitions]);

  const refreshRequisition = useCallback(
    async (id) => {
      try {
        const d = await call(`/requisitions/${id}`);
        setReqDetail(d.requisition);
      } catch (err) {
        setMessage({ type: 'error', text: err.message });
      }
    },
    [call]
  );

  const openRequisition = async (id) => {
    setReqDetailLoading(true);
    setRejectOpen(false);
    setRejectReason('');
    setMessage(null);
    try {
      const d = await call(`/requisitions/${id}`);
      setReqDetail(d.requisition);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setReqDetailLoading(false);
    }
  };

  const approveRequisition = async () => {
    if (!reqDetail) return;
    if (!window.confirm(`Approve ${reqDetail.requisitionNo} and deduct stock for ${reqDetail.items.length} article code(s)?`)) return;
    setReqBusy(true);
    setMessage(null);
    try {
      const d = await call(`/requisitions/${reqDetail.id}/approve`, { method: 'POST' });
      setMessage({
        type: 'ok',
        text: `${d.requisition.requisitionNo} approved. Stock deducted for ${d.requisition.approval?.deductions?.length || 0} article code(s).`,
      });
      await Promise.all([loadRequisitions(), refreshRequisition(reqDetail.id)]);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
      await refreshRequisition(reqDetail.id);
      await loadRequisitions();
    } finally {
      setReqBusy(false);
    }
  };

  const rejectRequisition = async () => {
    if (!reqDetail) return;
    const reason = rejectReason.trim();
    if (!reason) return setMessage({ type: 'error', text: 'Enter the rejection reason.' });
    setReqBusy(true);
    setMessage(null);
    try {
      const d = await call(`/requisitions/${reqDetail.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      setMessage({ type: 'ok', text: `${d.requisition.requisitionNo} rejected. Stock was not changed.` });
      setRejectOpen(false);
      setRejectReason('');
      await Promise.all([loadRequisitions(), refreshRequisition(reqDetail.id)]);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setReqBusy(false);
    }
  };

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
      const send = (force) => call('/stock/complete-season', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...selected, force }) });
      const d = await send(false).catch((e) => {
        if (e.message.includes('still to receive') && window.confirm(`${e.message} Complete anyway?`)) return send(true);
        throw e;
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

  const postJson = (url, body) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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

  const setF = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  const articleDisplayRows = useMemo(() => {
    const seen = new Set();
    return articleRows.map((r) => {
      const showAvailable = !seen.has(r.poolKey);
      seen.add(r.poolKey);
      return { ...r, showAvailable };
    });
  }, [articleRows]);

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Stock Management</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Stock is the material received for a style, model and season. Received qty of an active PO stays inside that PO&rsquo;s receiving balance and is not counted as free available stock. Complete a season to make all its material free to use in any season.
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
          { key: 'requisitions', label: 'Material Requisitions' },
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
              Available stock is actual usable stock not committed to active POs (stock of completed seasons + open-season surplus). PO qty, received qty and remaining to receive come from valid active POs and their non-voided receiving entries. Each PO keeps its own receiving balance.
            </p>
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
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-zinc-500">No stock or purchase order with an article code yet.</td></tr>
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

      {/* ---------------- MATERIAL REQUISITIONS (CAD -> Store) ---------------- */}
      {tab === 'requisitions' ? (
        <>
          <section className="mb-4 rounded-md border border-zinc-300 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold">Material requisitions</h3>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Requisitions sent by CAD. Open a row to review, approve or reject it. Stock is deducted only on approval, from the exact buyer, season, style, model and article code.
                </p>
              </div>
              <button type="button" onClick={loadRequisitions} disabled={reqLoading} className={btnSecondary}>
                <span className="inline-flex items-center gap-2">
                  <RefreshCw className={`h-4 w-4 ${reqLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Refresh
                </span>
              </button>
            </div>
            <div className="overflow-auto">
              <table className="w-full min-w-[1100px] text-left text-[13px]">
                <thead className={thead}>
                  <tr>
                    <th className={th}>Requisition no</th>
                    <th className={th}>Date</th>
                    <th className={th}>Buyer</th>
                    <th className={th}>Season</th>
                    <th className={th}>Style</th>
                    <th className={th}>Model</th>
                    <th className={`${th} text-right`}>Total article codes</th>
                    <th className={th}>Requested by</th>
                    <th className={th}>Status</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                  {reqLoading ? (
                    <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                  ) : reqs.length === 0 ? (
                    <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">No material requisition from CAD yet.</td></tr>
                  ) : (
                    reqs.map((r) => (
                      <tr key={r.id} className={reqDetail?.id === r.id ? 'bg-teal-50' : 'hover:bg-zinc-50'}>
                        <td className={`${td} font-semibold`}>{r.requisitionNo}</td>
                        <td className={td}>{fmtDate(r.date)}</td>
                        <td className={td}>{r.buyer}</td>
                        <td className={td}>{r.season}</td>
                        <td className={td}>{r.styleNo}</td>
                        <td className={td}>{r.modelCode}</td>
                        <td className={`${td} text-right`}>{fmtQty(r.totalArticles)}</td>
                        <td className={td}>{r.requestedBy || '—'}</td>
                        <td className={td}>
                          <span className={`rounded-md border px-1.5 py-0.5 text-xs ${reqStatusCls(r.status)}`}>{r.status}</span>
                        </td>
                        <td className={td}>
                          <button type="button" onClick={() => openRequisition(r.id)} disabled={reqDetailLoading} className={btnSmall}>
                            {reqDetail?.id === r.id ? 'Refresh' : 'Open'}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {reqDetail ? (
            <section className="rounded-md border border-zinc-300 bg-white">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3">
                <div>
                  <h3 className="text-sm font-semibold">
                    {reqDetail.requisitionNo}
                    <span className="ml-2 font-normal text-zinc-500">
                      {fmtDate(reqDetail.date)} · {reqDetail.buyer} · {reqDetail.styleNo} / {reqDetail.modelCode} · {reqDetail.season}
                    </span>
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Requested by {reqDetail.requestedBy?.username || '—'}
                    {reqDetail.status === 'Approved' && reqDetail.approval?.approvedBy
                      ? ` · Approved by ${reqDetail.approval.approvedBy.username} on ${fmtDate(reqDetail.approval.approvedAt)}`
                      : ''}
                    {reqDetail.status === 'Rejected' && reqDetail.rejection?.rejectedBy
                      ? ` · Rejected by ${reqDetail.rejection.rejectedBy.username} on ${fmtDate(reqDetail.rejection.rejectedAt)}`
                      : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-md border px-1.5 py-0.5 text-xs ${reqStatusCls(reqDetail.status)}`}>{reqDetail.status}</span>
                  {reqDetail.status === 'Approved' ? <button type="button" onClick={reverseReq} className={btnSmall}>Reverse</button> : null}
                  <button type="button" onClick={() => { setReqDetail(null); setRejectOpen(false); setRejectReason(''); }} aria-label="Close requisition" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {reqDetail.status === 'Rejected' ? (
                <p className="border-b border-zinc-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
                  Rejection reason: {reqDetail.rejection?.reason || '—'}
                </p>
              ) : null}

              {reqDetail.status === 'Pending' ? (
                <div className="border-b border-zinc-200 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={approveRequisition} disabled={reqBusy} className={btnPrimary}>
                      <span className="inline-flex items-center gap-2">
                        {reqBusy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                        Approve and deduct stock
                      </span>
                    </button>
                    <button type="button" onClick={() => setRejectOpen((v) => !v)} disabled={reqBusy} className={btnSecondary}>
                      Reject
                    </button>
                    <span className="text-xs text-zinc-500">If one article code has too little stock, the whole approval is stopped and nothing is deducted.</span>
                  </div>
                  {rejectOpen ? (
                    <div className="mt-3 rounded-md border border-zinc-300 bg-zinc-50 p-3">
                      <label className={labelCls} htmlFor="reject-reason">Rejection reason *</label>
                      <textarea
                        id="reject-reason"
                        rows={2}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Write why this requisition is rejected"
                        className={inputCls}
                      />
                      <div className="mt-2 flex gap-2">
                        <button type="button" onClick={rejectRequisition} disabled={reqBusy || !rejectReason.trim()} className={`${btnSecondary} border-red-300 text-red-700 hover:bg-red-50`}>
                          Confirm reject
                        </button>
                        <button type="button" onClick={() => { setRejectOpen(false); setRejectReason(''); }} disabled={reqBusy} className={btnSecondary}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="overflow-auto">
                <table className="w-full min-w-[1250px] text-left text-[13px]">
                  <thead className={thead}>
                    <tr>
                      <th className={th}>Article code</th>
                      <th className={th}>Material</th>
                      <th className={th}>Color</th>
                      <th className={th}>Unit</th>
                      <th className={`${th} text-right`}>Pcs</th>
                      <th className={`${th} text-right`}>Wastage %</th>
                      <th className={`${th} text-right`}>Consumption</th>
                      <th className={`${th} text-right`}>Requested qty</th>
                      <th className={`${th} text-right`}>Available stock now</th>
                      <th className={`${th} text-right`}>Deducted qty</th>
                      <th className={`${th} text-right`}>Remaining after</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                    {reqDetail.items.map((it) => {
                      const deduction = (reqDetail.approval?.deductions || []).find((d) => d.articleCode === it.articleCode);
                      const short = reqDetail.status === 'Pending' && !it.sufficient;
                      return (
                        <tr key={it.articleCode} className={short ? 'bg-red-50/60' : 'hover:bg-zinc-50'}>
                          <td className={`${td} font-semibold`}>{it.articleCode}</td>
                          <td className={td}>{it.materialName}</td>
                          <td className={td}>{it.materialColorName || '—'}</td>
                          <td className={td}>{it.unit}</td>
                          <td className={`${td} text-right`}>{fmtQty(it.pcs)}</td>
                          <td className={`${td} text-right`}>{fmtQty(it.wastage)}</td>
                          <td className={`${td} text-right`}>{fmtQty(it.consumption)}</td>
                          <td className={`${td} text-right font-semibold`}>{fmtQty(it.requestedQty)}</td>
                          <td className={`${td} text-right font-semibold ${short ? 'text-red-700' : it.currentAvailableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>
                            {fmtQty(it.currentAvailableQty)}
                            {short ? <span className="block text-[11px] font-medium text-red-700">Insufficient stock</span> : null}
                          </td>
                          <td className={`${td} text-right font-semibold ${deduction ? 'text-teal-800' : 'text-zinc-500'}`}>
                            {deduction ? fmtQty(deduction.qty) : '—'}
                          </td>
                          <td className={`${td} text-right ${deduction ? '' : 'text-zinc-500'}`}>
                            {deduction ? fmtQty(deduction.remainingAfter) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {(reqDetail.history || []).length ? (
                <div className="border-t border-zinc-200 px-4 py-3">
                  <h4 className="mb-1.5 text-xs font-semibold text-zinc-900">History</h4>
                  <ul className="space-y-1 text-xs text-zinc-600">
                    {reqDetail.history.map((h, i) => (
                      <li key={`${h.at}-${i}`}>
                        <span className="tabular-nums text-zinc-500">{fmtDate(h.at)}</span> · <span className="font-medium text-zinc-800">{h.by || 'system'}</span> · {h.action} — {h.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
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
                <><span className="rounded-md border border-zinc-300 px-1.5 py-0.5 text-xs text-zinc-600">Completed</span><button type="button" onClick={reopenSeason} className={btnSmall}>Reopen</button></>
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
                  <th className={`${th} text-right`}>Stock received</th>
                  <th className={`${th} text-right`}>Reserved by POs</th>
                  <th className={`${th} text-right`}>Available</th>
                  <th className={`${th} text-right`}>PO qty</th>
                  <th className={`${th} text-right`}>PO received</th>
                  <th className={`${th} text-right`}>Remaining to receive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {detailLoading || !detail ? (
                  <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
                ) : detail.materials.length === 0 ? (
                  <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">This style record has no material rows.</td></tr>
                ) : (
                  detail.materials.map((m) => (
                    <Fragment key={m.rowId}>
                      <tr className="hover:bg-zinc-50">
                        <td className={`${td} text-zinc-600`}>{m.category}</td>
                        <td className={`${td} font-medium`}>{m.materialName}</td>
                        <td className={td}>
                          {m.articleCode || '—'}
                          {m.articleCode ? <button type="button" onClick={() => adjustStock(m)} className={`${btnSmall} ml-2`}>On hand {fmtQty(m.onHandQty)} · Adjust</button> : null}
                        </td>
                        <td className={td}>{m.unit}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.receivedQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.reservedQty) : '—'}</td>
                        <td className={`${td} text-right font-semibold ${m.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{m.articleCode ? fmtQty(m.availableQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.poQty) : '—'}</td>
                        <td className={`${td} text-right`}>{m.articleCode ? fmtQty(m.poReceivedQty) : '—'}</td>
                        <td className={`${td} text-right font-semibold ${m.remainingToReceiveQty > EPS ? 'text-amber-700' : 'text-zinc-500'}`}>{m.articleCode ? fmtQty(m.remainingToReceiveQty) : '—'}</td>
                      </tr>
                      {(m.previousPos || []).map((p, i) => (
                        <tr key={`${p.poId}|${p.poNo}|${i}`} className="bg-zinc-50/40 hover:bg-zinc-50">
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
              {detail && detail.materials.length ? (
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

export default function StockManagementPage() {
  return <AppShell>{({ user }) => <StockManagement user={user} />}</AppShell>;
}
