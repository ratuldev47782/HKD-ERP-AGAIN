// frontend/app/(Development-Pages)/stock-management/page.js

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RefreshCw, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';
import StockOverview from './StockOverview';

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
const reqStatusCls = (status) =>
  status === 'Approved'
    ? 'border-teal-700 text-teal-800'
    : status === 'Rejected'
      ? 'border-red-300 text-red-700'
      : 'border-amber-600 text-amber-800';

function StockManagement({ user }) {
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('stock'); // 'stock' | 'requisitions'

  // CAD material requisitions sent to the Development Store
  const [reqs, setReqs] = useState([]);
  const [reqLoading, setReqLoading] = useState(false);
  const [reqDetail, setReqDetail] = useState(null);
  const [reqDetailLoading, setReqDetailLoading] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [reqBusy, setReqBusy] = useState(false);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );
  const postJson = (url, body) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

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
    await refreshRequisition(id);
    setReqDetailLoading(false);
  };

  const closeRequisition = () => {
    setReqDetail(null);
    setRejectOpen(false);
    setRejectReason('');
  };

  // Runs one action on the open requisition, then reloads the list and the detail.
  const runReq = async (fn) => {
    setReqBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      await refreshRequisitionAndList();
      setReqBusy(false);
    }
  };
  const refreshRequisitionAndList = () => Promise.all([loadRequisitions(), refreshRequisition(reqDetail.id)]);

  const approveRequisition = () => {
    if (!window.confirm(`Approve ${reqDetail.requisitionNo} and deduct stock for ${reqDetail.items.length} article code(s)?`)) return;
    runReq(async () => {
      const d = await call(`/requisitions/${reqDetail.id}/approve`, { method: 'POST' });
      setMessage({ type: 'ok', text: `${d.requisition.requisitionNo} approved. Stock deducted for ${d.requisition.approval?.deductions?.length || 0} article code(s).` });
    });
  };

  const rejectRequisition = () => {
    const reason = rejectReason.trim();
    if (!reason) return setMessage({ type: 'error', text: 'Enter the rejection reason.' });
    return runReq(async () => {
      const d = await postJson(`/requisitions/${reqDetail.id}/reject`, { reason });
      setMessage({ type: 'ok', text: `${d.requisition.requisitionNo} rejected. Stock was not changed.` });
      setRejectOpen(false);
      setRejectReason('');
    });
  };

  const reverseReq = () => {
    if (window.confirm('Return this stock?')) runReq(() => postJson(`/requisitions/${reqDetail.id}/reverse`, {}));
  };

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Stock Management</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Material received, issued and left for each style. Complete a season to free its unused material for any style.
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
          { key: 'stock', label: 'Stock' },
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

      {tab === 'stock' ? <StockOverview user={user} /> : null}

      {/* ---------------- MATERIAL REQUISITIONS (CAD -> Store) ---------------- */}
      {tab === 'requisitions' ? (
        <>
          <section className="mb-4 rounded-md border border-zinc-300 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold">Material requisitions</h3>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Requisitions sent by CAD. Open a row to approve or reject it. Stock is deducted only on approval: this style&rsquo;s stock first, then free stock of completed seasons.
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
                    {['Requisition no', 'Date', 'Buyer', 'Season', 'Style', 'Model', 'Total article codes', 'Requested by', 'Status', ''].map((h) => (
                      <th key={h} className={th}>{h}</th>
                    ))}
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
                        <td className={td}>{fmtQty(r.totalArticles)}</td>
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
                  {reqDetail.status === 'Approved' ? <button type="button" onClick={reverseReq} disabled={reqBusy} className={btnSmall}>Reverse</button> : null}
                  <button type="button" onClick={closeRequisition} aria-label="Close requisition" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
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
                      {['Article code', 'Material', 'Color', 'Unit', 'Pcs', 'Wastage %', 'Consumption', 'Requested qty', 'Available stock now', 'Deducted qty', 'Remaining after'].map((h) => (
                        <th key={h} className={th}>{h}</th>
                      ))}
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
                          <td className={td}>{fmtQty(it.pcs)}</td>
                          <td className={td}>{fmtQty(it.wastage)}</td>
                          <td className={td}>{fmtQty(it.consumption)}</td>
                          <td className={`${td} font-semibold`}>{fmtQty(it.requestedQty)}</td>
                          <td className={`${td} font-semibold ${short ? 'text-red-700' : it.currentAvailableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>
                            {fmtQty(it.currentAvailableQty)}
                            {short ? <span className="block text-[11px] font-medium text-red-700">Insufficient stock</span> : null}
                          </td>
                          <td className={`${td} font-semibold ${deduction ? 'text-teal-800' : 'text-zinc-500'}`}>{deduction ? fmtQty(deduction.qty) : '—'}</td>
                          <td className={`${td} ${deduction ? '' : 'text-zinc-500'}`}>{deduction ? fmtQty(deduction.remainingAfter) : '—'}</td>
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
                        <span className="tabular-nums text-zinc-500">{fmtDate(h.at)}</span> · <span className="font-medium text-zinc-800">{h.by || 'system'}</span> · {h.action}: {h.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default function StockManagementPage() {
  return <AppShell>{({ user }) => <StockManagement user={user} />}</AppShell>;
}