// frontend/app/(CAD-Sample-Development)/cad-material-requisition/page.js

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardList, Loader2, Plus, RefreshCw, Send, Trash2, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const btnSmall = `rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnDanger = `rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';

const API = `${API_URL}/api`;
const EPS = 0.0005;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—';
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const today = () => new Date().toISOString().slice(0, 10);
const styleKey = (s) => `${s.styleNo}|${s.modelCode}|${s.season}`;

/** Requested Qty = Pcs x Consumption x (1 + Wastage % / 100). */
const requestedQtyOf = (material, pcs) =>
  round3((Number(pcs) || 0) * (Number(material?.consumption) || 0) * (1 + (Number(material?.wastage) || 0) / 100));

const statusCls = (status) =>
  status === 'Approved'
    ? 'border-teal-700 text-teal-800'
    : status === 'Rejected'
      ? 'border-red-300 text-red-700'
      : 'border-amber-600 text-amber-800';

const emptyLine = () => ({ key: Math.random().toString(36).slice(2), articleCode: '', pcs: '' });

function CadMaterialRequisition({ user }) {
  const [message, setMessage] = useState(null);
  const [options, setOptions] = useState({ buyers: [], seasons: [], styles: [] });
  const [form, setForm] = useState({ date: today(), buyer: '', season: '', key: '' });
  const [materials, setMaterials] = useState([]);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [lines, setLines] = useState([emptyLine()]);
  const [submitting, setSubmitting] = useState(false);

  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const selectedStyle = useMemo(
    () => options.styles.find((s) => styleKey(s) === form.key) || null,
    [options.styles, form.key]
  );

  /* ---------- load dropdown options ---------- */
  const loadOptions = useCallback(async () => {
    try {
      const d = await call('/requisitions/options');
      setOptions({ buyers: d.buyers || [], seasons: d.seasons || [], styles: d.styles || [] });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  }, [call]);

  /* ---------- history ---------- */
  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const d = await call('/requisitions');
      setHistory(d.requisitions || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setHistoryLoading(false);
    }
  }, [call]);

  useEffect(() => {
    loadOptions();
    loadHistory();
  }, [loadOptions, loadHistory]);

  const stylesFor = (buyer, season) =>
    options.styles.filter((s) => (!buyer || s.buyer === buyer) && (!season || s.season === season));

  /* ---------- style selection -> load BOM materials + exact stock ---------- */
  useEffect(() => {
    if (!selectedStyle) {
      setMaterials([]);
      setLines([emptyLine()]);
      return undefined;
    }
    let alive = true;
    setMaterialsLoading(true);
    setMaterials([]);
    setLines([emptyLine()]);
    const qs = new URLSearchParams({
      buyer: selectedStyle.buyer,
      season: selectedStyle.season,
      styleNo: selectedStyle.styleNo,
      modelCode: selectedStyle.modelCode,
    });
    call(`/requisitions/materials?${qs}`)
      .then((d) => {
        if (alive) setMaterials(d.materials || []);
      })
      .catch((err) => {
        if (alive) setMessage({ type: 'error', text: err.message });
      })
      .finally(() => {
        if (alive) setMaterialsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedStyle, call]);

  const setField = (k, v) => {
    if (k === 'buyer') {
      setForm((f) => {
        const stillValid = options.styles.find((s) => styleKey(s) === f.key && (!v || s.buyer === v));
        return { ...f, buyer: v, key: stillValid ? f.key : '' };
      });
      return;
    }
    if (k === 'season') {
      setForm((f) => {
        const stillValid = options.styles.find((s) => styleKey(s) === f.key && (!v || s.season === v));
        return { ...f, season: v, key: stillValid ? f.key : '' };
      });
      return;
    }
    setForm((f) => ({ ...f, [k]: v }));
  };

  const chooseStyle = (key) => {
    const style = options.styles.find((s) => styleKey(s) === key) || null;
    setMessage(null);
    setForm((f) => ({
      ...f,
      key,
      buyer: style ? style.buyer : f.buyer,
      season: style ? style.season : f.season,
    }));
  };

  const buyerStyles = stylesFor(form.buyer, form.season);

  /* ---------- article lines ---------- */
  const materialOf = (articleCode) => materials.find((m) => m.articleCode === articleCode) || null;

  const addLine = () => setLines((ls) => [...ls, emptyLine()]);
  const removeLine = (key) => setLines((ls) => (ls.length === 1 ? ls : ls.filter((l) => l.key !== key)));
  const setLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const usedCodesExcept = (key) => new Set(lines.filter((l) => l.key !== key && l.articleCode).map((l) => l.articleCode));

  const submit = async (e) => {
    e.preventDefault();
    setMessage(null);
    if (!form.date) return setMessage({ type: 'error', text: 'Date is required.' });
    if (!form.buyer) return setMessage({ type: 'error', text: 'Select the buyer.' });
    if (!form.season) return setMessage({ type: 'error', text: 'Select the season.' });
    if (!selectedStyle) return setMessage({ type: 'error', text: 'Select the style.' });

    const chosen = lines.filter((l) => l.articleCode);
    if (!chosen.length) return setMessage({ type: 'error', text: 'Add at least one article code.' });
    for (const l of chosen) {
      const pcs = Number(l.pcs);
      if (!Number.isInteger(pcs) || pcs < 1) {
        return setMessage({ type: 'error', text: `Enter the Pcs of article ${l.articleCode} as a whole number of 1 or more.` });
      }
      const m = materialOf(l.articleCode);
      if (!m || !(m.consumption > 0)) {
        return setMessage({ type: 'error', text: `Consumption of article ${l.articleCode} is 0 in the BOM. Set it on the BOM page first.` });
      }
    }

    setSubmitting(true);
    try {
      const d = await call('/requisitions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: form.date,
          buyer: selectedStyle.buyer,
          season: selectedStyle.season,
          styleNo: selectedStyle.styleNo,
          modelCode: selectedStyle.modelCode,
          items: chosen.map((l) => ({ articleCode: l.articleCode, pcs: Number(l.pcs) })),
        }),
      });
      setMessage({ type: 'ok', text: `Requisition ${d.requisition.requisitionNo} submitted. Status: Pending. It is now in the Development Store Material Requisitions tab.` });
      setLines([emptyLine()]);
      await loadHistory();
      setDetail(null);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (id) => {
    setDetailLoading(true);
    setMessage(null);
    try {
      const d = await call(`/requisitions/${id}`);
      setDetail(d.requisition);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="text-zinc-900">
      <div className="mb-4">
        <h2 className="text-2xl font-semibold">Material Requisition</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          CAD requests material from the Development Store. Stock is checked for the exact buyer, season, style, model and article code. Stock is deducted only after Store approval.
        </p>
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {/* ---------------- FORM ---------------- */}
      <form onSubmit={submit} noValidate className="mb-4 rounded-md border border-zinc-300 bg-white">
        <div className="border-b border-zinc-200 px-4 py-3">
          <h3 className="text-sm font-semibold">Requisition information</h3>
        </div>
        <div className="grid gap-3 px-4 py-3 md:grid-cols-5">
          <div>
            <label className={labelCls} htmlFor="req-date">Date *</label>
            <input id="req-date" type="date" value={form.date} onChange={(e) => setField('date', e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="req-buyer">Buyer *</label>
            <select id="req-buyer" value={form.buyer} onChange={(e) => setField('buyer', e.target.value)} className={inputCls}>
              <option value="">Select buyer</option>
              {options.buyers.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="req-season">Season *</label>
            <select id="req-season" value={form.season} onChange={(e) => setField('season', e.target.value)} className={inputCls}>
              <option value="">Select season</option>
              {options.seasons.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="req-style">Style *</label>
            <select id="req-style" value={form.key} onChange={(e) => chooseStyle(e.target.value)} className={inputCls} disabled={!form.buyer || !form.season}>
              <option value="">{form.buyer && form.season ? 'Select style' : 'Select buyer and season first'}</option>
              {buyerStyles.map((s) => (
                <option key={styleKey(s)} value={styleKey(s)}>
                  {s.styleNo}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="req-model">Model</label>
            <input id="req-model" value={selectedStyle?.modelCode || ''} readOnly placeholder="Auto-filled" className={inputCls} />
          </div>
        </div>

        {/* ---------------- MATERIAL DETAILS ---------------- */}
        <div className="border-t border-zinc-200">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">Material details</h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                Enter only the garment Pcs. Requested Qty = Pcs × Consumption × (1 + Wastage % / 100).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={addLine} disabled={!selectedStyle || materialsLoading} className={btnSecondary}>
                <span className="inline-flex items-center gap-2"><Plus className="h-4 w-4" aria-hidden="true" /> Add More Article Code</span>
              </button>
            </div>
          </div>

          {!selectedStyle ? (
            <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500">
              Select the buyer, season and style to load the BOM materials.
            </p>
          ) : materialsLoading ? (
            <p className="flex items-center justify-center gap-2 border-t border-zinc-200 px-4 py-8 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Loading BOM materials…
            </p>
          ) : materials.length === 0 ? (
            <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500">
              This style has no BOM material with an article code.
            </p>
          ) : (
            <div className="overflow-auto border-t border-zinc-200">
              <table className="w-full min-w-[1250px] text-left text-[13px]">
                <thead className={thead}>
                  <tr>
                    <th className={th}>Article code *</th>
                    <th className={th}>Material name</th>
                    <th className={th}>Color</th>
                    <th className={th}>Unit</th>
                    <th className={`${th} text-right`}>Consumption</th>
                    <th className={`${th} text-right`}>Wastage %</th>
                    <th className={`${th} text-right`}>Pcs *</th>
                    <th className={`${th} text-right`}>Requested qty</th>
                    <th className={`${th} text-right`}>Available stock</th>
                    <th className={`${th} text-right`}>Remaining stock</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                  {lines.map((line, i) => {
                    const m = materialOf(line.articleCode);
                    const used = usedCodesExcept(line.key);
                    const requested = m ? requestedQtyOf(m, line.pcs) : 0;
                    const remaining = m ? round3(m.availableQty - requested) : 0;
                    const short = m && Number(line.pcs) > 0 && remaining < -EPS;
                    return (
                      <tr key={line.key} className={short ? 'bg-red-50/60' : 'hover:bg-zinc-50'}>
                        <td className={td}>
                          <select
                            value={line.articleCode}
                            onChange={(e) => setLine(line.key, { articleCode: e.target.value })}
                            aria-label={`Article code ${i + 1}`}
                            className={`${inputCls} min-w-[160px]`}
                          >
                            <option value="">Select article code</option>
                            {materials.map((opt) => (
                              <option key={opt.articleCode} value={opt.articleCode} disabled={used.has(opt.articleCode)}>
                                {opt.articleCode}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className={td}>{m?.materialName || '—'}</td>
                        <td className={td}>{m?.materialColorName || '—'}</td>
                        <td className={td}>{m?.unit || '—'}</td>
                        <td className={`${td} text-right`}>{m ? fmtQty(m.consumption) : '—'}</td>
                        <td className={`${td} text-right`}>{m ? fmtQty(m.wastage) : '—'}</td>
                        <td className={td}>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={line.pcs}
                            onChange={(e) => setLine(line.key, { pcs: e.target.value })}
                            placeholder="0"
                            aria-label={`Pcs of article ${line.articleCode || i + 1}`}
                            className={`${inputCls} w-24 text-right tabular-nums`}
                            disabled={!m}
                          />
                        </td>
                        <td className={`${td} text-right font-semibold`}>{m && Number(line.pcs) > 0 ? fmtQty(requested) : '—'}</td>
                        <td className={`${td} text-right font-semibold ${m && m.availableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>
                          {m ? fmtQty(m.availableQty) : '—'}
                        </td>
                        <td className={`${td} text-right font-semibold ${short ? 'text-red-700' : 'text-zinc-800'}`}>
                          {m && Number(line.pcs) > 0 ? fmtQty(remaining) : '—'}
                          {short ? <span className="block text-[11px] font-medium text-red-700">Insufficient stock</span> : null}
                        </td>
                        <td className={td}>
                          <button type="button" onClick={() => removeLine(line.key)} disabled={lines.length === 1} aria-label={`Remove article code row ${i + 1}`} className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 ${focus}`}>
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 px-4 py-3">
          <button type="submit" disabled={!selectedStyle || submitting || materialsLoading} className={btnPrimary}>
            <span className="inline-flex items-center gap-2">
              {submitting ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {submitting ? 'Submitting…' : 'Submit requisition'}
            </span>
          </button>
        </div>
      </form>

      {/* ---------------- HISTORY ---------------- */}
      <section className="rounded-md border border-zinc-300 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold">Submitted requisitions</h3>
            <p className="mt-0.5 text-xs text-zinc-500">Status, approved quantities and rejection reasons of every requisition.</p>
          </div>
          <button type="button" onClick={loadHistory} disabled={historyLoading} className={btnSecondary}>
            <span className="inline-flex items-center gap-2">
              <RefreshCw className={`h-4 w-4 ${historyLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Refresh
            </span>
          </button>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[1000px] text-left text-[13px]">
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
              {historyLoading ? (
                <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
              ) : history.length === 0 ? (
                <tr><td colSpan={10} className="px-4 py-12 text-center text-sm text-zinc-500">No requisition submitted yet.</td></tr>
              ) : (
                history.map((r) => (
                  <tr key={r.id} className={detail?.id === r.id ? 'bg-teal-50' : 'hover:bg-zinc-50'}>
                    <td className={`${td} font-semibold`}>{r.requisitionNo}</td>
                    <td className={td}>{fmtDate(r.date)}</td>
                    <td className={td}>{r.buyer}</td>
                    <td className={td}>{r.season}</td>
                    <td className={td}>{r.styleNo}</td>
                    <td className={td}>{r.modelCode}</td>
                    <td className={`${td} text-right`}>{fmtQty(r.totalArticles)}</td>
                    <td className={td}>{r.requestedBy || '—'}</td>
                    <td className={td}>
                      <span className={`rounded-md border px-1.5 py-0.5 text-xs ${statusCls(r.status)}`}>{r.status}</span>
                    </td>
                    <td className={td}>
                      <button type="button" onClick={() => openDetail(r.id)} disabled={detailLoading} className={btnSmall}>
                        <span className="inline-flex items-center gap-1.5">
                          <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" /> View
                        </span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {detail ? (
        <section className="mt-4 rounded-md border border-zinc-300 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">
                {detail.requisitionNo}
                <span className="ml-2 font-normal text-zinc-500">
                  {fmtDate(detail.date)} · {detail.buyer} · {detail.styleNo} / {detail.modelCode} · {detail.season}
                </span>
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                Requested by {detail.requestedBy?.username || '—'}
                {detail.status === 'Approved' && detail.approval?.approvedBy
                  ? ` · Approved by ${detail.approval.approvedBy.username} on ${fmtDate(detail.approval.approvedAt)}`
                  : ''}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className={`rounded-md border px-1.5 py-0.5 text-xs ${statusCls(detail.status)}`}>{detail.status}</span>
              <button type="button" onClick={() => setDetail(null)} aria-label="Close requisition" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {detail.status === 'Rejected' ? (
            <p className="border-b border-zinc-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
              Rejected by {detail.rejection?.rejectedBy?.username || '—'} on {fmtDate(detail.rejection?.rejectedAt)}: {detail.rejection?.reason || '—'}
            </p>
          ) : null}

          <div className="overflow-auto">
            <table className="w-full min-w-[1000px] text-left text-[13px]">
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
                  <th className={`${th} text-right`}>Available stock</th>
                  <th className={`${th} text-right`}>Approved qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {detail.items.map((it) => {
                  const deduction = (detail.approval?.deductions || []).find((d) => d.articleCode === it.articleCode);
                  return (
                    <tr key={it.articleCode}>
                      <td className={`${td} font-semibold`}>{it.articleCode}</td>
                      <td className={td}>{it.materialName}</td>
                      <td className={td}>{it.materialColorName || '—'}</td>
                      <td className={td}>{it.unit}</td>
                      <td className={`${td} text-right`}>{fmtQty(it.pcs)}</td>
                      <td className={`${td} text-right`}>{fmtQty(it.wastage)}</td>
                      <td className={`${td} text-right`}>{fmtQty(it.consumption)}</td>
                      <td className={`${td} text-right font-semibold`}>{fmtQty(it.requestedQty)}</td>
                      <td className={`${td} text-right`}>{fmtQty(it.currentAvailableQty)}</td>
                      <td className={`${td} text-right font-semibold ${detail.status === 'Approved' ? 'text-teal-800' : 'text-zinc-500'}`}>
                        {detail.status === 'Approved' ? fmtQty(deduction?.qty ?? 0) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

export default function CadMaterialRequisitionPage() {
  return <AppShell>{({ user }) => <CadMaterialRequisition user={user} />}</AppShell>;
}
