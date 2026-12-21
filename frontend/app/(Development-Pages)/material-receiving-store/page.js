// frontend/app/(Development-Pages)/material-receiving-store/page.js

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Pencil, Save, Search, Trash2, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmall = `rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmallDanger = `rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';

const API = `${API_URL}/api`;
const EPS = 0.0005;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const toInput = (v) => (v ? String(v).slice(0, 10) : '');
const todayISO = () => new Date().toISOString().slice(0, 10);
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });

function Receiving({ user }) {
  const [pos, setPos] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(null);

  // receiving form
  const [poQuery, setPoQuery] = useState('');
  const [poId, setPoId] = useState('');
  const [invoice, setInvoice] = useState('');
  const [inDate, setInDate] = useState(todayISO());
  const [recv, setRecv] = useState({}); // rowId -> qty text
  const [saving, setSaving] = useState(false);

  // history
  const [histQuery, setHistQuery] = useState('');
  const [showVoided, setShowVoided] = useState(false);
  const [editing, setEditing] = useState(null); // { poId, receiptId, supplierInvoiceNo, inDate, qty, label }
  const [busy, setBusy] = useState(false);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const reload = useCallback(async () => {
    try {
      const [p, r] = await Promise.all([call('/receiving/pos'), call('/receiving?includeVoided=1')]);
      setPos(p.pos || []);
      setReceipts(r.receipts || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    reload();
  }, [reload]);

  const po = useMemo(() => pos.find((p) => p.id === poId) || null, [pos, poId]);

  // Existing receiving entry of the same PO + supplier invoice (created on Order Tracking).
  const matchedEntry = useMemo(() => {
    if (!po || !invoice.trim()) return null;
    const k = invoice.trim().toLowerCase();
    return (po.entries || []).find((e) => String(e.invoiceNo || '').trim().toLowerCase() === k) || null;
  }, [po, invoice]);

  // In Date of a matched entry is the ATA of that entry (auto).
  useEffect(() => {
    if (!matchedEntry) return;
    const d = toInput(matchedEntry.ata || matchedEntry.inDate);
    if (d) setInDate(d);
  }, [matchedEntry]);

  const poMatches = useMemo(() => {
    const t = poQuery.trim().toLowerCase();
    if (!t) return [];
    return pos
      .filter((p) => [p.poNo, p.customer, p.supplier, ...p.lines.flatMap((l) => [l.styleNo, l.modelCode, l.articleCode])].some((v) => (v || '').toLowerCase().includes(t)))
      .slice(0, 8);
  }, [pos, poQuery]);

  const choosePo = (p) => {
    setPoId(p.id);
    setPoQuery('');
    setRecv({});
    setMessage(null);
  };

  const entered = po ? po.lines.filter((l) => Number(recv[l.rowId]) > 0) : [];

  const submit = async (e) => {
    e.preventDefault();
    if (!po) return setMessage({ type: 'error', text: 'Select a purchase order.' });
    if (!invoice.trim()) return setMessage({ type: 'error', text: 'Enter the supplier invoice no.' });
    if (!inDate) return setMessage({ type: 'error', text: 'Enter the in date.' });
    if (!entered.length) return setMessage({ type: 'error', text: 'Enter a received quantity for at least one material.' });
    setSaving(true);
    setMessage(null);
    try {
      await call('/receiving', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          poId: po.id,
          supplierInvoiceNo: invoice.trim(),
          inDate,
          lines: entered.map((l) => ({ rowId: l.rowId, qty: Number(recv[l.rowId]) })),
        }),
      });
      setMessage({ type: 'ok', text: `${entered.length} receiving entr${entered.length === 1 ? 'y' : 'ies'} saved for ${po.poNo}, invoice ${invoice.trim()}.` });
      setRecv({});
      setInvoice('');
      await reload();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await call(`/receiving/${editing.poId}/${editing.receiptId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierInvoiceNo: editing.supplierInvoiceNo,
          inDate: editing.inDate,
          qty: Number(editing.qty),
        }),
      });
      setEditing(null);
      setMessage({ type: 'ok', text: 'Receiving entry updated. Totals and Order Tracking are recalculated.' });
      await reload();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const voidEntry = async (r) => {
    if (!window.confirm(`Void this receiving entry?\n\n${r.poNo} · ${r.materialName} · ${fmtQty(r.qty)} ${r.unit} · invoice ${r.supplierInvoiceNo}\n\nIt stays in the history but is no longer counted as received.`)) return;
    const reason = window.prompt('Reason (optional):', '') ?? '';
    setMessage(null);
    try {
      await call(`/receiving/${r.poId}/${r.receiptId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) });
      setMessage({ type: 'ok', text: 'Entry voided. It is excluded from the received total.' });
      await reload();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const shown = useMemo(() => {
    const t = histQuery.trim().toLowerCase();
    return receipts.filter(
      (r) =>
        (showVoided || !r.voided) &&
        (!t || [r.poNo, r.buyer, r.styleNo, r.modelCode, r.season, r.articleCode, r.materialName, r.supplierInvoiceNo].some((v) => (v || '').toLowerCase().includes(t)))
    );
  }, [receipts, histQuery, showVoided]);

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Material Receiving Store</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Receive material against a purchase order. Each entry stays linked to its PO, style, model, season and article code. Received material is the stock of that style, model and season; complete the season on Stock Management to make it free to use in any season.
        </p>
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* ---------- receive ---------- */}
      <form onSubmit={submit} noValidate className="mb-6 rounded-md border border-zinc-300 bg-white">
        <div className="border-b border-zinc-200 px-4 py-2.5">
          <h3 className="text-sm font-semibold">Receive material</h3>
        </div>
        <div className="space-y-3 px-4 py-3">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="relative">
              <label className={labelCls}>Purchase order<span className="text-red-700"> *</span></label>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                <input
                  value={poQuery}
                  onChange={(e) => setPoQuery(e.target.value)}
                  disabled={loading}
                  placeholder={po ? `${po.poNo} · ${po.customer} · ${po.supplier}` : loading ? 'Loading…' : 'Search PO no, supplier, style, article code'}
                  aria-label="Search purchase order"
                  className={`${inputCls} pl-9`}
                />
              </div>
              {poQuery.trim() ? (
                <ul className="absolute z-30 mt-1 w-full divide-y divide-zinc-200 rounded-md border border-zinc-300 bg-white shadow-sm">
                  {poMatches.length === 0 ? (
                    <li className="px-3 py-2 text-xs text-zinc-500">No active PO matches.</li>
                  ) : (
                    poMatches.map((p) => (
                      <li key={p.id}>
                        <button type="button" onClick={() => choosePo(p)} className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-zinc-50 ${focus}`}>
                          <span className="font-semibold">{p.poNo}</span>
                          <span className="truncate text-zinc-500">{p.customer} · {p.supplier}</span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              ) : null}
            </div>
            <div>
              <label className={labelCls}>Supplier invoice no<span className="text-red-700"> *</span></label>
              <input value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="Invoice no" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>In date<span className="text-red-700"> *</span></label>
              <input type="date" value={inDate} onChange={(e) => setInDate(e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
          </div>

          {po ? (
            <>
              <p className="text-xs text-zinc-600">
                <span className="font-semibold text-zinc-900">{po.poNo}</span> · Buyer {po.customer} · Supplier {po.supplier}. You may receive more than the PO qty; the extra shows in red.
              </p>
              <div className="overflow-auto rounded-md border border-zinc-300">
                <table className="w-full min-w-[1000px] text-left text-[13px]">
                  <thead className={thead}>
                    <tr>
                      <th className={th}>Style</th>
                      <th className={th}>Model</th>
                      <th className={th}>Season</th>
                      <th className={th}>Article code</th>
                      <th className={th}>Material</th>
                      <th className={th}>Unit</th>
                      <th className={`${th} text-right`}>PO qty</th>
                      <th className={`${th} text-right`}>Received so far</th>
                      <th className={`${th} text-right`}>Receive now</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                    {po.lines.map((l) => {
                      const got = po.received[l.rowId] || 0;
                      const now = Number(recv[l.rowId]) || 0;
                      const over = round3(Math.max(got + now - l.qty, 0));
                      return (
                        <tr key={l.rowId} className="hover:bg-zinc-50">
                          <td className={`${td} font-semibold`}>{l.styleNo}</td>
                          <td className={td}>{l.modelCode}</td>
                          <td className={td}>{l.season}</td>
                          <td className={td}>{l.articleCode || '—'}</td>
                          <td className={td}>{l.materialName}</td>
                          <td className={td}>{l.unit}</td>
                          <td className={`${td} text-right`}>{fmtQty(l.qty)}</td>
                          <td className={`${td} text-right ${got > l.qty + EPS ? 'font-semibold text-red-700' : ''}`}>{fmtQty(got)}</td>
                          <td className={`${td} w-44`}>
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={recv[l.rowId] ?? ''}
                              onChange={(e) => setRecv((m) => ({ ...m, [l.rowId]: e.target.value }))}
                              aria-label={`Receive now ${l.materialName}`}
                              placeholder="0"
                              className={`${inputCls} text-right tabular-nums ${over > EPS ? 'border-red-700 text-red-700' : ''}`}
                            />
                            {over > EPS ? <p className="mt-0.5 text-right text-[11px] font-semibold text-red-700">Over-delivery {fmtQty(over)}</p> : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="rounded-md border border-dashed border-zinc-300 px-4 py-6 text-center text-xs text-zinc-500">Search and select a purchase order to receive material.</p>
          )}
        </div>
        <div className="flex justify-end border-t border-zinc-200 px-4 py-3">
          <button type="submit" disabled={saving || !po} className={btnPrimary}>
            <span className="inline-flex items-center gap-2">
              {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {saving ? 'Saving…' : 'Save receiving'}
            </span>
          </button>
        </div>
      </form>

      {/* ---------- history ---------- */}
      <section className="rounded-md border border-zinc-300 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3">
          <h3 className="text-sm font-semibold">Receiving history</h3>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-700">
              <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} className="accent-teal-800" />
              Show voided
            </label>
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
              <input value={histQuery} onChange={(e) => setHistQuery(e.target.value)} placeholder="Search PO, style, article code, invoice" className={`${inputCls} pl-9`} />
            </div>
          </div>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[2000px] text-left text-[13px]">
            <thead className={thead}>
              <tr>
                <th className={th}>PO no</th>
                <th className={th}>Buyer</th>
                <th className={th}>Style</th>
                <th className={th}>Model</th>
                <th className={th}>Season</th>
                <th className={th}>Article code</th>
                <th className={th}>Material</th>
                <th className={th}>Supplier invoice</th>
                <th className={th}>In date</th>
                <th className={`${th} text-right`}>Received</th>
                <th className={`${th} text-right`}>Over-delivery</th>
                <th className={`${th} text-right`}>Total on PO line</th>
                <th className={th}>Status</th>
                <th className={th}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
              {loading ? (
                <tr><td colSpan={14} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
              ) : shown.length === 0 ? (
                <tr><td colSpan={14} className="px-4 py-12 text-center text-sm text-zinc-500">No receiving entries yet.</td></tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.receiptId} className={`hover:bg-zinc-50 ${r.voided ? 'text-zinc-400 line-through' : ''}`} title={r.voided ? `Voided${r.voidReason ? `: ${r.voidReason}` : ''}` : undefined}>
                    <td className={`${td} whitespace-nowrap font-semibold`}>{r.poNo}</td>
                    <td className={td}>{r.buyer}</td>
                    <td className={td}>{r.styleNo}</td>
                    <td className={td}>{r.modelCode}</td>
                    <td className={td}>{r.season}</td>
                    <td className={td}>{r.articleCode}</td>
                    <td className={td}>{r.materialName}</td>
                    <td className={td}>{r.supplierInvoiceNo}</td>
                    <td className={`${td} whitespace-nowrap`}>{fmtDate(r.inDate)}</td>
                    <td className={`${td} text-right`}>{fmtQty(r.qty)} {r.unit}</td>
                    <td className={`${td} text-right ${r.overQty > EPS ? 'font-semibold text-red-700' : ''}`}>{r.overQty > EPS ? `+${fmtQty(r.overQty)}` : '—'}</td>
                    <td className={`${td} text-right ${r.voided ? '' : r.totalReceived > r.poQty + EPS ? 'font-semibold text-red-700' : ''}`}>
                      {r.voided ? '—' : `${fmtQty(r.totalReceived)} / ${fmtQty(r.poQty)}`}
                    </td>
                    <td className={td}>
                      <span className={`rounded-md border px-1.5 py-0.5 text-xs no-underline ${r.voided ? 'border-zinc-300 text-zinc-500' : 'border-teal-700 text-teal-800'}`}>{r.voided ? 'Voided' : 'Valid'}</span>
                    </td>
                    <td className={td}>
                      {r.voided ? (
                        <span className="text-zinc-400">—</span>
                      ) : (
                        <div className="flex gap-1.5">
                          <button type="button" onClick={() => setEditing({ poId: r.poId, receiptId: r.receiptId, supplierInvoiceNo: r.supplierInvoiceNo, inDate: toInput(r.inDate), qty: String(r.qty), label: `${r.poNo} · ${r.materialName}` })} className={btnSmall} aria-label={`Edit entry ${r.materialName}`}>
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button type="button" onClick={() => voidEntry(r)} className={btnSmallDanger} aria-label={`Void entry ${r.materialName}`}>
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------- edit dialog ---------- */}
      {editing ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true" aria-label="Edit receiving entry" onMouseDown={(e) => e.target === e.currentTarget && !busy && setEditing(null)}>
          <div className="w-full max-w-lg rounded-md border border-zinc-300 bg-white">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-2.5">
              <div>
                <h3 className="text-sm font-semibold">Edit receiving entry</h3>
                <p className="mt-0.5 text-xs text-zinc-500">{editing.label}</p>
              </div>
              <button type="button" onClick={() => setEditing(null)} aria-label="Close" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-3 px-4 py-3">
              <div>
                <label className={labelCls}>Supplier invoice no</label>
                <input value={editing.supplierInvoiceNo} onChange={(e) => setEditing((s) => ({ ...s, supplierInvoiceNo: e.target.value }))} className={inputCls} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>In date</label>
                  <input type="date" value={editing.inDate} onChange={(e) => setEditing((s) => ({ ...s, inDate: e.target.value }))} className={`${inputCls} tabular-nums`} />
                </div>
                <div>
                  <label className={labelCls}>Received quantity</label>
                  <input type="number" min={0} step="any" value={editing.qty} onChange={(e) => setEditing((s) => ({ ...s, qty: e.target.value }))} className={`${inputCls} text-right tabular-nums`} />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-200 px-4 py-3">
              <button type="button" onClick={() => setEditing(null)} disabled={busy} className={btnSecondary}>Cancel</button>
              <button type="button" onClick={saveEdit} disabled={busy} className={btnPrimary}>{busy ? 'Saving…' : 'Save changes'}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function MaterialReceivingStorePage() {
  return <AppShell>{({ user }) => <Receiving user={user} />}</AppShell>;
}