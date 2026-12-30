// frontend/app/(Development-Pages)/material-receiving-store/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Pencil, Save, Search, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnIcon = `rounded border bg-white px-1 py-px disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const th = 'border-b border-r border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-center font-semibold whitespace-nowrap';
const td = 'h-[22px] max-w-[160px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-r border-zinc-300 px-1.5 py-0.5 align-middle';
const thead = 'sticky top-0 z-10 bg-zinc-50 text-zinc-500';
const tableCls = 'w-full border-separate border-spacing-0 text-left text-[11px]';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';
const cellInput = 'h-[19px] w-[80px] border border-zinc-300 bg-white px-1 text-right text-[11px] tabular-nums outline-none focus:border-teal-700';

const API = `${API_URL}/api`;
const EPS = 0.0005;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const toInput = (v) => (v ? String(v).slice(0, 10) : '');
const todayISO = () => new Date().toISOString().slice(0, 10);
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });

/* ---------- group rows by style + model + season ---------- */
const styleKey = (r) => [r.styleNo, r.modelCode, r.season].map((v) => String(v || '').trim().toUpperCase()).join('|');
const sortByStyle = (rows) => {
  const m = new Map();
  rows.forEach((r) => {
    const k = styleKey(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  });
  return [...m.values()].flat();
};
// Blank row between two groups.
const gapRow = (rows, i, span) =>
  i > 0 && styleKey(rows[i - 1]) !== styleKey(rows[i]) ? (
    <tr aria-hidden="true">
      <td colSpan={span} className="h-3 border-b border-zinc-400 bg-white p-0" />
    </tr>
  ) : null;

// Balance still to receive, or how much is over the PO qty.
const receivable = (poQty, got) => (got > poQty + EPS ? `+${fmtQty(got - poQty)} over` : fmtQty(Math.max(round3(poQty - got), 0)));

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
  const [editing, setEditing] = useState(null);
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
  const send = (url, method, body) => call(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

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
    const d = toInput(matchedEntry?.ata || matchedEntry?.inDate);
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
      await send('/receiving', 'POST', {
        poId: po.id,
        supplierInvoiceNo: invoice.trim(),
        inDate,
        lines: entered.map((l) => ({ rowId: l.rowId, qty: Number(recv[l.rowId]) })),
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
      const { poId: id, receiptId, supplierInvoiceNo, inDate: date, qty } = editing;
      await send(`/receiving/${id}/${receiptId}`, 'PATCH', { supplierInvoiceNo, inDate: date, qty: Number(qty) });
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
    if (!window.confirm(`Void ${r.poNo} · ${r.materialName}?`)) return;
    try {
      await send(`/receiving/${r.poId}/${r.receiptId}`, 'DELETE', {});
      await reload();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const shown = useMemo(() => {
    const t = histQuery.trim().toLowerCase();
    return sortByStyle(
      receipts.filter(
        (r) =>
          (showVoided || !r.voided) &&
          (!t || [r.poNo, r.buyer, r.styleNo, r.modelCode, r.season, r.articleCode, r.materialName, r.supplierInvoiceNo].some((v) => (v || '').toLowerCase().includes(t)))
      )
    );
  }, [receipts, histQuery, showVoided]);

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Material Receiving Store</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Receive material against a purchase order. Each PO keeps its own receiving records, linked to its PO no, style, model, season and article code. Receiving against one PO never counts for another PO. Received material is held for that style, model and season; complete the season on Stock Management to make it free to use in any season.
        </p>
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* ---------- receive ---------- */}
      <form onSubmit={submit} noValidate className="mb-6 rounded-md border border-zinc-300 bg-white">
        <h3 className="border-b border-zinc-200 px-4 py-2.5 text-sm font-semibold">Receive material</h3>
        <div className="space-y-3 px-4 py-3">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="relative">
              <label className={labelCls}>Purchase order<span className="text-red-700"> *</span></label>
              <input
                value={poQuery}
                onChange={(e) => setPoQuery(e.target.value)}
                disabled={loading}
                placeholder={po ? `${po.poNo} · ${po.customer} · ${po.supplier}` : loading ? 'Loading…' : 'Search PO no, supplier, style, article code'}
                aria-label="Search purchase order"
                className={inputCls}
              />
              {poQuery.trim() ? (
                <ul className="absolute z-30 mt-1 w-full divide-y divide-zinc-200 rounded-md border border-zinc-300 bg-white shadow-sm">
                  {poMatches.length === 0 ? <li className="px-3 py-2 text-xs text-zinc-500">No active PO matches.</li> : null}
                  {poMatches.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => choosePo(p)} className={`flex w-full justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-zinc-50 ${focus}`}>
                        <span className="font-semibold">{p.poNo}</span>
                        <span className="truncate text-zinc-500">{p.customer} · {p.supplier}</span>
                      </button>
                    </li>
                  ))}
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
              {po.lines.some((l) => Number(recv[l.rowId]) > 0 && round3((po.received[l.rowId] || 0) + Number(recv[l.rowId])) > l.qty + EPS) ? (
                <p className="mt-1 text-xs font-semibold text-red-700">Warning: one or more lines receive more than the PO quantity. The over-delivered part is shown in red.</p>
              ) : null}
              <div className="overflow-auto rounded-md border border-zinc-300">
                <table className={`${tableCls} min-w-[900px]`}>
                  <thead className={thead}>
                    <tr>
                      {['Style', 'Model', 'Season', 'Article code', 'Material', 'Unit', 'PO qty', 'Total received qty', 'Remaining to receive', 'Receive now'].map((h) => (
                        <th key={h} className={th}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="tabular-nums text-zinc-800">
                    {sortByStyle(po.lines).map((l, i, rows) => {
                      const got = po.received[l.rowId] || 0;
                      const total = round3(got + (Number(recv[l.rowId]) || 0));
                      return (
                        <Fragment key={l.rowId}>
                          {gapRow(rows, i, 10)}
                          <tr className="hover:bg-zinc-50">
                            <td className={`${td} font-semibold`}>{l.styleNo}</td>
                            <td className={td}>{l.modelCode}</td>
                            <td className={td}>{l.season}</td>
                            <td className={td}>{l.articleCode || '—'}</td>
                            <td className={td} title={l.materialName}>{l.materialName}</td>
                            <td className={td}>{l.unit}</td>
                            <td className={`${td} text-right`}>{fmtQty(l.qty)}</td>
                            <td className={`${td} text-right`}>{fmtQty(got)}</td>
                            <td className={`${td} text-right font-semibold ${total > l.qty + EPS ? 'text-red-700' : 'text-teal-800'}`}>{receivable(l.qty, total)}</td>
                            <td className={td}>
                              <input type="number" min={0} step="any" value={recv[l.rowId] ?? ''} onChange={(e) => setRecv((m) => ({ ...m, [l.rowId]: e.target.value }))} aria-label={`Receive now ${l.materialName}`} placeholder="0" className={cellInput} />
                            </td>
                          </tr>
                        </Fragment>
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
        <div className="max-h-[65vh] overflow-auto">
          <table className={`${tableCls} min-w-[1200px]`}>
            <thead className={thead}>
              <tr>
                {['PO no', 'Buyer', 'Style', 'Model', 'Season', 'Article code', 'Material', 'Supplier invoice', 'In date', 'PO qty', 'Received qty', 'Remaining to receive', 'Status', 'Actions'].map((h) => (
                  <th key={h} className={th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums text-zinc-800">
              {loading || shown.length === 0 ? (
                <tr><td colSpan={14} className="px-4 py-12 text-center text-sm text-zinc-500">{loading ? 'Loading…' : 'No receiving entries yet.'}</td></tr>
              ) : (
                shown.map((r, i) => (
                  <Fragment key={r.receiptId}>
                    {gapRow(shown, i, 14)}
                    <tr className={`hover:bg-zinc-50 ${r.voided ? 'text-zinc-400 line-through' : ''}`} title={r.voided ? `Voided${r.voidReason ? `: ${r.voidReason}` : ''}` : undefined}>
                      <td className={`${td} font-semibold`}>{r.poNo}</td>
                      <td className={td}>{r.buyer}</td>
                      <td className={td}>{r.styleNo}</td>
                      <td className={td}>{r.modelCode}</td>
                      <td className={td}>{r.season}</td>
                      <td className={td}>{r.articleCode}</td>
                      <td className={td} title={r.materialName}>{r.materialName}</td>
                      <td className={td}>{r.supplierInvoiceNo}</td>
                      <td className={td}>{fmtDate(r.inDate)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.poQty)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.qty)} {r.unit}</td>
                      <td className={`${td} text-right font-semibold ${!r.voided && r.totalReceived > r.poQty + EPS ? 'text-red-700' : ''}`}>
                        {r.voided ? '—' : receivable(r.poQty, r.totalReceived)}
                      </td>
                      <td className={td}>
                        {r.voided ? <span className="rounded-md border border-red-300 bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-700">Voided</span> : <span className="rounded-md border border-teal-300 bg-teal-50 px-1.5 py-0.5 text-xs font-semibold text-teal-800">Valid</span>}
                      </td>
                      <td className={td}>
                        {r.voided ? '—' : (
                          <div className="flex justify-center gap-1">
                            <button type="button" onClick={() => setEditing({ poId: r.poId, receiptId: r.receiptId, supplierInvoiceNo: r.supplierInvoiceNo, inDate: toInput(r.inDate), qty: String(r.qty), label: `${r.poNo} · ${r.materialName}` })} className={`${btnIcon} border-zinc-300 text-zinc-700`} aria-label={`Edit entry ${r.materialName}`}>
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                            </button>
                            <button type="button" onClick={() => voidEntry(r)} className={`${btnIcon} border-red-300 text-red-700`} aria-label="Void entry"><X className="h-3 w-3" aria-hidden="true" /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  </Fragment>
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