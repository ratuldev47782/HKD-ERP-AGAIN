// frontend/app/(Cutting-Pages)/cutting-requisition/page.js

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
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';

const API = `${API_URL}/api`;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—';
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const today = () => new Date().toLocaleDateString('en-CA'); // local date, not UTC
const UNITS = ['Yds', 'PCS'];

const statusCls = (status) =>
  status === 'Cancelled'
    ? 'border-red-300 text-red-700'
    : status === 'Completed'
    ? 'border-teal-700 text-teal-800'
    : status === 'Partially Issued'
      ? 'border-amber-600 text-amber-800'
      : 'border-zinc-400 text-zinc-700';

const emptyLine = () => ({ key: Math.random().toString(36).slice(2), articleCode: '', requiredQty: '', unit: 'Yds' });

function CuttingRequisitionPage({ user }) {
  const [message, setMessage] = useState(null);
  const [options, setOptions] = useState({ styles: [], articleCodes: [] });
  const [form, setForm] = useState({ date: today(), styleNo: '', modelCode: '', season: '' });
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

  const loadOptions = useCallback(async () => {
    try {
      const d = await call('/cutting-requisitions/options');
      setOptions({ styles: d.styles || [], articleCodes: d.articleCodes || [] });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  }, [call]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const d = await call('/cutting-requisitions');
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

  const styleEntries = options.styles || [];
  const styleNos = useMemo(() => [...new Set(styleEntries.map((s) => s.styleNo).filter(Boolean))].sort(), [styleEntries]);
  const modelsForStyle = useCallback(
    (styleNo) => [...new Set(styleEntries.filter((s) => s.styleNo === styleNo).map((s) => s.modelCode).filter(Boolean))].sort(),
    [styleEntries]
  );
  const seasonsFor = useCallback(
    (styleNo, modelCode) =>
      [...new Set(styleEntries.filter((s) => s.styleNo === styleNo && s.modelCode === modelCode).map((s) => s.season).filter(Boolean))].sort(),
    [styleEntries]
  );
  const materialsFor = useCallback(
    (styleNo, modelCode, season) =>
      styleEntries.find((s) => s.styleNo === styleNo && s.modelCode === modelCode && s.season === season)?.materials || [],
    [styleEntries]
  );
  const materials = useMemo(
    () => materialsFor(form.styleNo, form.modelCode, form.season),
    [materialsFor, form.styleNo, form.modelCode, form.season]
  );
  const lineMaterials = useMemo(
    () =>
      materials.length
        ? materials
        : options.articleCodes.map((c) => ({ articleCode: c, unit: 'Yds', availableQty: null })),
    [materials, options.articleCodes]
  );

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const resetLinesFor = useCallback(
    (styleNo, modelCode, season) => {
      const mats = materialsFor(styleNo, modelCode, season);
      setLines(
        mats.length
          ? mats.map((m) => ({
              key: Math.random().toString(36).slice(2),
              articleCode: m.articleCode,
              requiredQty: '',
              unit: UNITS.includes(m.unit) ? m.unit : 'Yds',
            }))
          : [emptyLine()]
      );
    },
    [materialsFor]
  );

  const applyStyle = (styleNo) => {
    const modelCode = modelsForStyle(styleNo)[0] || '';
    const season = seasonsFor(styleNo, modelCode)[0] || '';
    setForm((f) => ({ ...f, styleNo, modelCode, season }));
    resetLinesFor(styleNo, modelCode, season);
  };
  const applyModel = (modelCode) => {
    const season = seasonsFor(form.styleNo, modelCode)[0] || '';
    setForm((f) => ({ ...f, modelCode, season }));
    resetLinesFor(form.styleNo, modelCode, season);
  };
  const applySeason = (season) => {
    setForm((f) => ({ ...f, season }));
    resetLinesFor(form.styleNo, form.modelCode, season);
  };

  const addLine = () => setLines((ls) => [...ls, emptyLine()]);
  const removeLine = (key) => setLines((ls) => (ls.length === 1 ? ls : ls.filter((l) => l.key !== key)));
  const setLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const materialOf = (line) => lineMaterials.find((m) => m.articleCode === line.articleCode) || null;

  const submit = async (e) => {
    e.preventDefault();
    setMessage(null);
    if (!form.date) return setMessage({ type: 'error', text: 'Date is required.' });
    if (!form.styleNo.trim()) return setMessage({ type: 'error', text: 'Style is required.' });
    if (!form.modelCode.trim()) return setMessage({ type: 'error', text: 'Model is required.' });
    if (!form.season.trim()) return setMessage({ type: 'error', text: 'Season is required.' });

    const chosen = lines.filter((l) => l.articleCode.trim());
    if (!chosen.length) return setMessage({ type: 'error', text: 'Add at least one material article code.' });
    const seen = new Set();
    for (const l of chosen) {
      const code = l.articleCode.trim().toUpperCase();
      if (seen.has(code)) return setMessage({ type: 'error', text: `Article code ${code} is added more than once.` });
      seen.add(code);
      const qty = Number(l.requiredQty);
      if (!Number.isFinite(qty) || !(qty > 0)) {
        return setMessage({ type: 'error', text: `Enter the required quantity of article ${code} as a number greater than 0.` });
      }
      if (!UNITS.includes(l.unit)) return setMessage({ type: 'error', text: `Select the unit (Yds or PCS) of article ${code}.` });
    }

    setSubmitting(true);
    try {
      const d = await call('/cutting-requisitions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: form.date,
          styleNo: form.styleNo.trim(),
          modelCode: form.modelCode.trim(),
          season: form.season.trim(),
          items: chosen.map((l) => ({
            articleCode: l.articleCode.trim(),
            requiredQty: Number(l.requiredQty),
            unit: l.unit,
          })),
        }),
      });
      setMessage({
        type: 'ok',
        text: `Requisition ${d.requisition.requisitionNo} submitted. It is now on the MC Stock (Bulk) page for material issue.`,
      });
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
      const d = await call(`/cutting-requisitions/${id}`);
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
        <h2 className="text-2xl font-semibold">Cutting Requisition</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Cutting Department requests material. Submit the requisition to send it to the MC Stock (Bulk) page for material issue.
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
        <div className="grid gap-3 px-4 py-3 md:grid-cols-4">
          <div>
            <label className={labelCls} htmlFor="cut-date">Date *</label>
            <input id="cut-date" type="date" value={form.date} onChange={(e) => setField('date', e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cut-style">Style *</label>
            <select id="cut-style" value={form.styleNo} onChange={(e) => applyStyle(e.target.value)} className={inputCls}>
              <option value="">Select style</option>
              {styleNos.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="cut-model">Model *</label>
            <select id="cut-model" value={form.modelCode} onChange={(e) => applyModel(e.target.value)} disabled={!form.styleNo} className={inputCls}>
              <option value="">Select model</option>
              {modelsForStyle(form.styleNo).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="cut-season">Season *</label>
            <select id="cut-season" value={form.season} onChange={(e) => applySeason(e.target.value)} disabled={!form.modelCode} className={inputCls}>
              <option value="">Select season</option>
              {seasonsFor(form.styleNo, form.modelCode).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>

        <div className="border-t border-zinc-200">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold">Required materials</h3>
              <p className="mt-0.5 text-xs text-zinc-500">Add every Article Code with its required quantity and unit (Yds / PCS).</p>
            </div>
            <button type="button" onClick={addLine} className={btnSecondary}>
              <span className="inline-flex items-center gap-2"><Plus className="h-4 w-4" aria-hidden="true" /> Add More Article Code</span>
            </button>
          </div>
          <div className="overflow-auto border-t border-zinc-200">
            <table className="w-full min-w-[820px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Material article code *</th>
                  <th className={`${th} text-right`}>Available stock</th>
                  <th className={`${th} text-right`}>Required quantity *</th>
                  <th className={th}>Unit *</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {lines.map((line, i) => {
                  const mat = materialOf(line);
                  return (
                  <tr key={line.key} className="hover:bg-zinc-50">
                    <td className={td}>
                      <select
                        value={line.articleCode}
                        onChange={(e) => {
                          const picked = lineMaterials.find((m) => m.articleCode === e.target.value);
                          setLine(line.key, {
                            articleCode: e.target.value,
                            unit: picked && UNITS.includes(picked.unit) ? picked.unit : line.unit,
                          });
                        }}
                        aria-label={`Article code ${i + 1}`}
                        className={`${inputCls} min-w-[180px]`}
                      >
                        <option value="">Select article code</option>
                        {lineMaterials.map((m) => (
                          <option key={m.articleCode} value={m.articleCode}>
                            {m.articleCode}{m.availableQty !== null ? ` — available ${fmtQty(m.availableQty)} ${m.unit}` : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={`${td} text-right font-medium text-teal-800`}>
                      {mat && mat.availableQty !== null ? `${fmtQty(mat.availableQty)} ${mat.unit}` : '—'}
                    </td>
                    <td className={td}>
                      <input
                        type="number"
                        min={0.001}
                        step="any"
                        value={line.requiredQty}
                        onChange={(e) => setLine(line.key, { requiredQty: e.target.value })}
                        placeholder="0"
                        aria-label={`Required quantity of article ${line.articleCode || i + 1}`}
                        className={`${inputCls} w-32 text-right tabular-nums`}
                      />
                    </td>
                    <td className={td}>
                      <select
                        value={line.unit}
                        onChange={(e) => setLine(line.key, { unit: e.target.value })}
                        aria-label={`Unit of article ${line.articleCode || i + 1}`}
                        className={`${inputCls} w-24`}
                      >
                        {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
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
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 px-4 py-3">
          <button type="submit" disabled={submitting} className={btnPrimary}>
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
            <p className="mt-0.5 text-xs text-zinc-500">Status and issued quantities of every requisition.</p>
          </div>
          <button type="button" onClick={loadHistory} disabled={historyLoading} className={btnSecondary}>
            <span className="inline-flex items-center gap-2">
              <RefreshCw className={`h-4 w-4 ${historyLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Refresh
            </span>
          </button>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[900px] text-left text-[13px]">
            <thead className={thead}>
              <tr>
                <th className={th}>Requisition no</th>
                <th className={th}>Date</th>
                <th className={th}>Style</th>
                <th className={th}>Model</th>
                <th className={th}>Season</th>
                <th className={`${th} text-right`}>Materials</th>
                <th className={th}>Requested by</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
              {historyLoading ? (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-sm text-zinc-500">Loading…</td></tr>
              ) : history.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-sm text-zinc-500">No requisition submitted yet.</td></tr>
              ) : (
                history.map((r) => (
                  <tr key={r.id} className={detail?.id === r.id ? 'bg-teal-50' : 'hover:bg-zinc-50'}>
                    <td className={`${td} font-semibold`}>{r.requisitionNo}</td>
                    <td className={td}>{fmtDate(r.date)}</td>
                    <td className={td}>{r.styleNo}</td>
                    <td className={td}>{r.modelCode}</td>
                    <td className={td}>{r.season}</td>
                    <td className={`${td} text-right`}>{r.items?.length || 0}</td>
                    <td className={td}>{r.requestedBy?.username || '—'}</td>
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
                  {fmtDate(detail.date)} · {detail.styleNo} / {detail.modelCode} · {detail.season}
                </span>
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500">Requested by {detail.requestedBy?.username || '—'}</p>
            </div>
            <div className="flex items-center gap-2">
              <span className={`rounded-md border px-1.5 py-0.5 text-xs ${statusCls(detail.status)}`}>{detail.status}</span>
              <button type="button" onClick={() => setDetail(null)} aria-label="Close requisition" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[820px] text-left text-[13px]">
              <thead className={thead}>
                <tr>
                  <th className={th}>Article code</th>
                  <th className={`${th} text-right`}>Required qty</th>
                  <th className={th}>Unit</th>
                  <th className={`${th} text-right`}>Issued qty</th>
                  <th className={`${th} text-right`}>Remaining qty</th>
                  <th className={`${th} text-right`}>Available stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {(detail.items || []).map((it) => (
                  <tr key={it.itemId}>
                    <td className={`${td} font-semibold`}>{it.articleCode}</td>
                    <td className={`${td} text-right font-semibold`}>{fmtQty(it.requiredQty)}</td>
                    <td className={td}>{it.unit}</td>
                    <td className={`${td} text-right ${it.issuedQty > 0 ? 'text-teal-800' : 'text-zinc-500'}`}>{fmtQty(it.issuedQty)}</td>
                    <td className={`${td} text-right font-semibold`}>{fmtQty(it.remainingQty)}</td>
                    <td className={`${td} text-right`}>{fmtQty(it.availableQty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {detail.history?.length ? (
            <div className="border-t border-zinc-200 px-4 py-3">
              <h4 className="mb-1 text-xs font-semibold text-zinc-700">History</h4>
              <ul className="space-y-1 text-xs text-zinc-600">
                {detail.history.map((h, i) => (
                  <li key={i}>
                    <span className="font-medium text-zinc-800">{fmtDate(h.at)} · {h.by} · {h.action}:</span> {h.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export default function CuttingRequisitionPageWrapper() {
  return <AppShell>{({ user }) => <CuttingRequisitionPage user={user} />}</AppShell>;
}