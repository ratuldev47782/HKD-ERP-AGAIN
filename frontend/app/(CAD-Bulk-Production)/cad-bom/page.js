// frontend/app/(CAD-Bulk-Production)/cad-bom/page.js

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardList, ImagePlus, Loader2, Save, Send } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btn = `rounded-md border px-3 py-1 text-xs font-medium disabled:opacity-60 ${focus}`;
const btnSecondary = `${btn} border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50`;
const btnPrimary = `${btn} border-teal-800 bg-teal-800 text-white hover:bg-teal-900`;
const th = 'border border-zinc-300 bg-zinc-100 px-1.5 py-1 text-left text-[10px] font-medium text-zinc-600 whitespace-nowrap';
const td = 'border border-zinc-300 p-0';
const cell = 'block h-6 w-full bg-transparent px-1.5 text-[11px] text-zinc-900 outline-none focus:bg-amber-50 focus:ring-2 focus:ring-inset focus:ring-teal-700 disabled:text-zinc-600';
const ro = 'border border-zinc-300 bg-zinc-50 px-1.5 py-1 text-[11px] whitespace-nowrap';
const calcCell = 'border border-zinc-300 bg-zinc-50 px-1.5 py-1 text-right text-[11px] tabular-nums whitespace-nowrap';

const API = `${API_URL}/api`;
const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];

const fmtMoney = (n) =>
  `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—';

const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });

const priceOf = (row, qty) =>
  (Number(row.unitPrice) || 0) * (Number(row.consumption) || 0) * qty * (1 + (Number(row.wastage) || 0) / 100);

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

// Consumption accepts digits and one decimal point only.
const decimalOnly = (v) => {
  const s = String(v).replace(/[^0-9.]/g, '');
  const i = s.indexOf('.');
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '');
};

/** Required Qty = Consumption x BOM qty x (1 + Wastage % / 100). */
const requiredOf = (row, qty) => round3((Number(row.consumption) || 0) * qty * (1 + (Number(row.wastage) || 0) / 100));

// Read-only columns before the consumption, and after the wastage.
const READ_COLS = [
  { label: 'Style', w: 100, get: (row, bom) => bom.style.styleNo },
  { label: 'Model', w: 110, get: (row, bom) => bom.style.modelCode },
  { label: 'Material Name', w: 190, get: (row) => row.materialName },
  { label: 'Material Model Code', w: 150, get: (row) => row.materialModelCode },
  { label: 'Material Description', w: 210, get: (row) => row.materialDescription },
  { label: 'Article Code', w: 110, get: (row) => row.articleCode },
  { label: 'Material Color Name', w: 140, get: (row) => row.materialColorName },
  { label: 'Cuttable Width', w: 110, get: (row) => row.cuttableWidth },
];

const AFTER_COLS = [
  { label: 'Size', w: 90, get: (row) => row.size },
  { label: 'Unit', w: 90, get: (row) => row.unit },
  { label: 'Supplier', w: 140, get: (row) => row.supplier },
  { label: 'Country Origin', w: 120, get: (row) => row.countryOrigin },
];

function Field({ label, value }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-zinc-500">{label}</p>
      <p className="truncate text-[13px] font-medium text-zinc-900" title={String(value ?? '')}>
        {value === null || value === undefined || value === '' ? '—' : value}
      </p>
    </div>
  );
}

function CadBom({ user }) {
  const [boms, setBoms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bomId, setBomId] = useState(null);
  const [rows, setRows] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const bom = useMemo(() => boms.find((b) => b.bomId === bomId) || null, [boms, bomId]);
  const qty = Number(bom?.qty) || 0;
  const missing = rows.filter((r) => !(Number(r.consumption) > 0)).length;
  const totalPrice = rows.reduce((n, r) => n + priceOf(r, qty), 0);

  /* ---------- load ---------- */
  const load = useCallback(async (u, keepId = null) => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/cad/boms`, { headers: authHeaders(u) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not load the BOMs.');

      const list = data.boms || [];
      setBoms(list);
      const next = list.find((b) => b.bomId === keepId) || list[0] || null;
      setBomId(next ? next.bomId : null);
      setRows(next ? next.rows.map((r) => ({ ...r })) : []);
      setDirty(false);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(user);
  }, [load, user]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const choose = (id) => {
    if (id === bomId) return;
    if (dirty && !window.confirm('You have unsaved consumption changes. Discard them?')) return;
    const b = boms.find((x) => x.bomId === id) || null;
    setBomId(b ? b.bomId : null);
    setRows(b ? b.rows.map((r) => ({ ...r })) : []);
    setDirty(false);
    setMessage(null);
  };

  const setConsumption = (i, value) => {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, consumption: value } : r)));
    setDirty(true);
  };

  const setWastage = (i, value) => {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, wastage: value } : r)));
    setDirty(true);
  };

  /* ---------- save consumption ---------- */
  const save = async () => {
    if (!bom) return;
    const bad = rows.findIndex((r) => Number.isNaN(Number(r.consumption)) || Number(r.consumption) < 0);
    if (bad >= 0) return setMessage({ type: 'error', text: `Consumption of row ${bad + 1} is not valid.` });

    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/cad/boms/${bom.bomId}`, {
        method: 'PUT',
        headers: { ...authHeaders(user), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: rows.map((r) => ({
            rowId: r.rowId,
            consumption: Number(r.consumption) || 0,
            wastage: Number(r.wastage) || 0,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not save the consumption.');

      setBoms((prev) => prev.map((b) => (b.bomId === data.bom.bomId ? { ...data.bom } : b)));
      setRows(data.bom.rows.map((r) => ({ ...r })));
      setDirty(false);
      setMessage({ type: 'ok', text: `Consumption saved for ${data.bom.bomNo}.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  /* ---------- proceed to Sales ---------- */
  const proceed = async () => {
    if (!bom) return;
    if (dirty) return setMessage({ type: 'error', text: 'Save the consumption changes before you proceed to Sales.' });
    if (missing) {
      return setMessage({ type: 'error', text: `Enter the consumption of all ${rows.length} materials. ${missing} row${missing === 1 ? '' : 's'} still empty.` });
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/cad/boms/${bom.bomId}/proceed`, { method: 'PATCH', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not proceed to Sales.');

      const left = boms.filter((b) => b.bomId !== bom.bomId);
      setBoms(left);
      setBomId(left[0]?.bomId || null);
      setRows(left[0] ? left[0].rows.map((r) => ({ ...r })) : []);
      setDirty(false);
      setMessage({ type: 'ok', text: `${data.bom.bomNo} sent back to the Sales team with the consumption of ${data.bom.rows.length} materials.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const tableWidth =
    40 +
    READ_COLS.reduce((n, c) => n + c.w, 0) +
    120 + // consumption
    90 + // wastage
    AFTER_COLS.reduce((n, c) => n + c.w, 0) +
    330 + // required, ordered, remaining
    110 + // unit price
    110; // total price

  return (
    <div className="text-zinc-900">
      <div className="mb-3">
        <h2 className="text-2xl font-semibold">CAD BOM</h2>
        <p className="mt-0.5 text-sm text-zinc-500">
          Every BOM that Sales sent with CAD Proceed appears here. Enter the consumption of each material, then proceed to Sales.
        </p>
      </div>

      {message ? (
        <div
          role="status"
          className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-3 py-2 text-sm ${
            message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'
          }`}
        >
          {message.text}
        </div>
      ) : null}

      {/* BOMs with CAD */}
      <section className="mb-3 rounded-md border border-zinc-300 bg-white p-3">
        <h3 className="mb-2 text-xs font-semibold text-zinc-900">
          BOMs with CAD {loading ? '' : <span className="font-normal tabular-nums text-zinc-500">({boms.length})</span>}
        </h3>
        {loading ? (
          <p className="text-xs text-zinc-500">Loading BOMs…</p>
        ) : boms.length === 0 ? (
          <p className="rounded-md border border-dashed border-zinc-300 bg-zinc-50 px-3 py-4 text-center text-xs text-zinc-500">
            No BOM with CAD now. Select CAD Proceed on the Booking / BOM Management page.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {boms.map((b) => (
              <button
                key={b.bomId}
                type="button"
                onClick={() => choose(b.bomId)}
                aria-pressed={b.bomId === bomId}
                className={`rounded-md border px-3 py-1.5 text-left text-xs ${
                  b.bomId === bomId ? 'border-teal-700 bg-teal-50' : 'border-zinc-300 bg-white hover:bg-zinc-50'
                } ${focus}`}
              >
                <span className="flex items-center gap-1.5 font-semibold text-zinc-900">
                  <ClipboardList className="h-3.5 w-3.5 text-teal-800" aria-hidden="true" />
                  {b.bomNo}
                </span>
                <span className="mt-0.5 block tabular-nums text-zinc-600">
                  {b.style.styleNo} / {b.style.modelCode} · {b.style.season} · {fmtQty(b.qty)} pcs
                </span>
                <span className="block text-zinc-500">
                  {b.rows.length} materials · sent {fmtDate(b.sentToCadAt)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {!bom ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-10 text-center text-sm text-zinc-500">
          {loading ? 'Loading BOMs…' : 'No BOM selected. Send a BOM from Booking / BOM Management with CAD Proceed.'}
        </div>
      ) : (
        <>
          {/* Style information */}
          <section className="mb-3 rounded-md border border-zinc-300 bg-white">
            <div className="flex flex-wrap items-start gap-4 border-b border-zinc-200 bg-zinc-50 p-3">
              {bom.style.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`${API_URL}${bom.style.image}`} alt={`Style ${bom.style.styleNo}`} className="h-20 w-20 shrink-0 rounded-md border border-zinc-300 bg-white object-contain" />
              ) : (
                <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-zinc-300 bg-zinc-100 text-zinc-400">
                  <ImagePlus className="h-6 w-6" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold">
                  {bom.bomNo} <span className="text-sm font-normal text-zinc-500">· {fmtQty(bom.qty)} pcs</span>
                </p>
                <p className="text-xs text-zinc-600">
                  Style {bom.style.styleNo} / {bom.style.modelCode} · {bom.style.season} · {bom.style.colorName}
                </p>
                {bom.style.description ? <p className="mt-0.5 whitespace-pre-wrap text-xs text-zinc-600">{bom.style.description}</p> : null}
                <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3 lg:grid-cols-5">
                  <Field label="Customer" value={bom.style.customer} />
                  <Field label="Brand" value={bom.style.brandName} />
                  <Field label="Product type" value={bom.style.productType} />
                  <Field label="Supply method" value={bom.style.supplyMethod === 'Other' ? bom.style.supplyMethodOther || 'Other' : bom.style.supplyMethod} />
                  <Field label="By date / release date" value={fmtDate(bom.style.byDate)} />
                  <Field label="Total order qty" value={`${fmtQty(bom.style.totalOrderQty)} pcs`} />
                  <Field label="FOB (per pcs)" value={fmtMoney(bom.style.fob)} />
                  <Field label="Size breakdown" value={bom.style.sizes?.length ? bom.style.sizes.map((z) => `${z.size} x${z.qty}`).join(', ') : '—'} />
                  <Field label="Sent to CAD" value={fmtDate(bom.sentToCadAt)} />
                  <Field label="BOM total price" value={fmtMoney(totalPrice)} />
                </div>
              </div>
            </div>
          </section>

          {/* Toolbar */}
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-300 bg-white px-3 py-1.5">
            <p className="text-xs text-zinc-500">
              <span className="tabular-nums">{rows.length}</span> materials ·{' '}
              <span className={missing ? 'font-semibold text-amber-800' : 'font-semibold text-teal-800'}>
                {missing ? `${missing} consumption missing` : 'all consumption entered'}
              </span>{' '}
              · total <span className="font-semibold tabular-nums text-teal-800">{fmtMoney(totalPrice)}</span>
              {dirty ? ' · unsaved changes' : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={save} disabled={!dirty || saving || busy} className={btnPrimary}>
                <span className="inline-flex items-center gap-1">
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                  {saving ? 'Saving…' : 'Save consumption'}
                </span>
              </button>
              <button
                type="button"
                onClick={proceed}
                disabled={saving || busy || dirty || Boolean(missing)}
                className={btnPrimary}
                title={missing ? 'Enter every consumption first' : dirty ? 'Save the consumption first' : 'Send the BOM back to Sales'}
              >
                <span className="inline-flex items-center gap-1">
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                  Proceed to Sales
                </span>
              </button>
            </div>
          </div>

          <p className="mb-1.5 text-[11px] text-zinc-500">
            The CAD team enters the consumption (per piece) only. The unit price comes from Sales. Total price = unit price × consumption × BOM quantity × (1 + wastage %).
          </p>

          {/* Consumption tables, one section per category */}
          <div className="overflow-auto rounded-md border border-zinc-300 bg-white">
            <div className="w-max min-w-full">
              {CATEGORIES.map((cat, ci) => {
                const items = rows.map((row, i) => ({ row, i })).filter((x) => x.row.category === cat);
                if (!items.length) return null;
                return (
                  <section key={cat} className={ci > 0 ? 'border-t border-zinc-300' : ''}>
                    <div className="border-b border-zinc-300 bg-zinc-50 px-2 py-1">
                      <h4 className="text-xs font-semibold">
                        {cat} <span className="font-normal tabular-nums text-zinc-500">({items.length})</span>
                      </h4>
                    </div>
                    <table className="table-fixed border-collapse" style={{ width: tableWidth }}>
                      <colgroup>
                        <col style={{ width: 40 }} />
                        {READ_COLS.map((c) => (
                          <col key={c.label} style={{ width: c.w }} />
                        ))}
                        <col style={{ width: 120 }} />
                        <col style={{ width: 90 }} />
                        {AFTER_COLS.map((c) => (
                          <col key={c.label} style={{ width: c.w }} />
                        ))}
                        <col style={{ width: 110 }} />
                        <col style={{ width: 110 }} />
                        <col style={{ width: 110 }} />
                        <col style={{ width: 110 }} />
                        <col style={{ width: 110 }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th className={th}>SL</th>
                          {READ_COLS.map((c) => (
                            <th key={c.label} className={th}>
                              {c.label}
                            </th>
                          ))}
                          <th className={`${th} bg-amber-50 text-right text-amber-800`}>Consumption (per pc) *</th>
                          <th className={`${th} bg-amber-50 text-right text-amber-800`}>Wastage %</th>
                          {AFTER_COLS.map((c) => (
                            <th key={c.label} className={th}>
                              {c.label}
                            </th>
                          ))}
                          <th className={`${th} text-right`}>Required Qty</th>
                          <th className={`${th} text-right`}>Ordered Qty</th>
                          <th className={`${th} text-right`}>Remaining Qty</th>
                          <th className={`${th} bg-teal-50 text-right text-teal-800`}>Unit Price ($)</th>
                          <th className={`${th} bg-teal-50 text-right text-teal-800`}>Total Price ($)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map(({ row, i }, r) => {
                          const required = requiredOf(row, qty);
                          const ordered = Number(row.orderedQty) || 0;
                          const remaining = round3(required - ordered - (Number(row.bookedQty) || 0));
                          return (
                            <tr key={row.rowId || `row-${i}`}>
                              <td className="border border-zinc-300 bg-zinc-100 text-center text-[11px] tabular-nums text-zinc-500">{r + 1}</td>
                              {READ_COLS.map((c) => (
                                <td key={c.label} className={ro}>
                                  {c.get(row, bom) || '—'}
                                </td>
                              ))}
                              <td className={`${td} ${Number(row.consumption) > 0 ? '' : 'bg-amber-50'}`}>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={row.consumption ?? ''}
                                  onChange={(e) => setConsumption(i, decimalOnly(e.target.value))}
                                  placeholder="0"
                                  aria-label={`Consumption of ${row.materialName}`}
                                  className={`${cell} text-right tabular-nums`}
                                />
                              </td>
                              <td className={td}>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step="any"
                                  value={row.wastage ?? 0}
                                  onChange={(e) => setWastage(i, e.target.value)}
                                  aria-label={`Wastage % of ${row.materialName}`}
                                  className={`${cell} text-right tabular-nums`}
                                />
                              </td>
                              {AFTER_COLS.map((c) => (
                                <td key={c.label} className={ro}>
                                  {c.get(row, bom) || '—'}
                                </td>
                              ))}
                              <td className={`${calcCell} font-semibold text-zinc-900`}>{fmtQty(required)}</td>
                              <td className={calcCell}>{fmtQty(ordered)}</td>
                              <td className={`${calcCell} font-semibold ${remaining < 0 ? 'text-red-700' : 'text-teal-800'}`}>
                                {fmtQty(remaining)}
                              </td>
                              <td className={`${ro} bg-teal-50 text-right tabular-nums`}>{fmtMoney(row.unitPrice)}</td>
                              <td className={`${calcCell} font-semibold text-teal-800`}>{fmtMoney(priceOf(row, qty))}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </section>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function CadBomPage() {
  return <AppShell>{({ user }) => <CadBom user={user} />}</AppShell>;
}
