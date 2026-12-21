// frontend/app/(Development-Pages)/rd-style-list/page.js

'use client';

import { FileDown, ImagePlus, Loader2, Lock, Pencil, Plus, Search, Send, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell, { API_URL, isAdminUser } from '../../components/AppShell';
import TackpackUpload, { fmtSize } from '../../components/TackpackUpload';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmall = `inline-block whitespace-nowrap rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmallDanger = `inline-block whitespace-nowrap rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`;
const btnDanger = `rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
const td = 'px-3 py-2 align-top';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';
const hintCls = 'mt-0.5 text-[11px] text-zinc-500';

/* ---------- config ---------- */
const API = `${API_URL}/api`;
const SEASON_TYPES = ['FW', 'SS', 'AW'];
const PRODUCT_TYPES = ['Jacket', 'Pants', 'Shorts', 'Vest', 'Shirt', 'Base layer', 'Accessory'];
const SAMPLE_TYPES = ['MS', 'SS', 'MS+SS', 'Proto', 'Selection', 'Range Review', 'Color Sample', 'Size Set', 'Master Sample'];
// TODO: replace with data from your API when customers / developers become real records.
const CUSTOMERS = ['DECATHLON (WOVEN)', 'DECATHLON (KNIT)'];
const HKD_DEVELOPERS = ['Developer - 1', 'Developer - 2', 'Developer -3'];
const MAX_IMAGE = 5 * 1024 * 1024;

const thisYear = new Date().getFullYear();
const YEARS = Array.from({ length: 6 }, (_, i) => String(thisYear - 1 + i));
const todayISO = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => {
  const d = new Date(iso);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—';

const emptyForm = () => ({
  customer: '',
  brandName: '',
  seasonType: '',
  year: '',
  buyerDeveloper: '',
  hkdDeveloper: '',
  styleNo: '',
  description: '',
  modelCode: '',
  colorName: '',
  productType: '',
  sampleType: '',
  orderDate: todayISO(),
  submissionDate: '',
  orderQty: 0,
  sizes: [{ size: '', qty: '' }],
});

const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });

// True when the Tackpack file is newer than the last Send to CAD, so CAD has an
// older file. Sending again updates the same CAD record.
const tackpackChanged = (s) =>
  Boolean(
    s.tackpack &&
      s.cad?.status === 'Sent' &&
      s.cad.sentAt &&
      new Date(s.tackpack.uploadedAt).getTime() > new Date(s.cad.sentAt).getTime()
  );

// Links to the other pages. The BOM page selects the style by id, the PO page filters by style no + model + season.
const bomHref = (s) => `/bom-registration?style=${encodeURIComponent(s.id)}`;
const poHref = (s) =>
  `/purchase-order?styleNo=${encodeURIComponent(s.styleNo)}&modelCode=${encodeURIComponent(s.modelCode)}&season=${encodeURIComponent(s.season)}`;

// Why a style cannot be deleted yet (null = it can).
const deleteBlock = (s) => {
  const parts = [];
  if (s.poCount > 0) parts.push(`${s.poCount} purchase order${s.poCount === 1 ? '' : 's'}`);
  if (s.bomRows !== null && s.bomRows !== undefined) parts.push(`a BOM (${s.bomRows} row${s.bomRows === 1 ? '' : 's'})`);
  if (!parts.length) return null;
  return `Cannot delete style ${s.styleNo} / ${s.modelCode} (${s.season}).\n\nIt has ${parts.join(' and ')}.\n\nDelete the PO first, then the BOM, then the style.`;
};

function Field({ label, required, hint, children, className = '' }) {
  return (
    <div className={className}>
      <label className={labelCls}>
        {label}
        {required ? <span className="text-red-700"> *</span> : null}
      </label>
      {children}
      {hint ? <p className={hintCls}>{hint}</p> : null}
    </div>
  );
}

function RdStyleList({ user }) {
  const [styles, setStyles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null); // the style being edited, or null for a new one
  const [existingImage, setExistingImage] = useState(null); // saved image path while editing
  const [form, setForm] = useState(emptyForm);
  const [image, setImage] = useState(null);
  const [preview, setPreview] = useState(null);
  const [styleState, setStyleState] = useState({ status: 'idle', count: 0 }); // idle | checking | new | exists | duplicate
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { type: 'ok' | 'error', text }
  const [query, setQuery] = useState('');
  const [tackpackFor, setTackpackFor] = useState(null); // style whose Tackpack is being uploaded
  const [sendingId, setSendingId] = useState(null); // style that is being sent to CAD
  const fileRef = useRef(null);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const season = form.seasonType && form.year ? `${form.seasonType} ${form.year}` : '';
  const minSubmission = addDays(form.orderDate || todayISO(), 10);
  const sizeTotal = useMemo(() => form.sizes.reduce((n, s) => n + (Number(s.qty) || 0), 0), [form.sizes]);
  // Style no, model code and season are what the BOM and POs point to: locked once either exists.
  const lockKey = Boolean(editing) && (editing.bomRows !== null && editing.bomRows !== undefined ? true : editing.poCount > 0);

  /* ---------- popup: Escape closes ---------- */
  useEffect(() => {
    if (!showForm) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) setShowForm(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showForm, saving]);

  /* ---------- data ---------- */
  const load = useCallback(async (u) => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/styles`, { headers: authHeaders(u) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not load styles.');
      setStyles(data.styles || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(user);
  }, [load, user]);

  /* ---------- style no + model + season check (debounced) ---------- */
  useEffect(() => {
    const no = form.styleNo.trim();
    if (no.length < 2) {
      setStyleState({ status: 'idle', count: 0 });
      return undefined;
    }
    setStyleState({ status: 'checking', count: 0 });
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ styleNo: no, modelCode: form.modelCode.trim(), season, excludeId: editing?.id || '' });
        const res = await fetch(`${API}/styles/check?${qs}`, { headers: authHeaders(user) });
        const data = await res.json();
        setStyleState({ status: data.duplicate ? 'duplicate' : data.count > 0 ? 'exists' : 'new', count: data.count || 0 });
      } catch {
        setStyleState({ status: 'idle', count: 0 });
      }
    }, 400);
    return () => clearTimeout(t);
  }, [form.styleNo, form.modelCode, season, user, editing?.id]);

  /* ---------- image ---------- */
  const pickImage = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) {
      setMessage({ type: 'error', text: 'Image must be JPG, PNG, GIF or WEBP.' });
      return;
    }
    if (file.size > MAX_IMAGE) {
      setMessage({ type: 'error', text: 'Image must be 5MB or smaller.' });
      return;
    }
    setMessage(null);
    setImage(file);
    setPreview(URL.createObjectURL(file));
  };
  const clearImage = () => {
    if (preview) URL.revokeObjectURL(preview);
    setImage(null);
    setPreview(null);
    setExistingImage(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  /* ---------- sizes ---------- */
  const setSize = (i, key, value) =>
    setForm((f) => ({ ...f, sizes: f.sizes.map((s, idx) => (idx === i ? { ...s, [key]: value } : s)) }));
  const addSize = () => setForm((f) => ({ ...f, sizes: [...f.sizes, { size: '', qty: '' }] }));
  const removeSize = (i) =>
    setForm((f) => ({ ...f, sizes: f.sizes.length > 1 ? f.sizes.filter((_, idx) => idx !== i) : f.sizes }));
  const setQty = (n) => setForm((f) => ({ ...f, orderQty: Math.max(0, n) }));

  /* ---------- submit ---------- */
  const reset = () => {
    setForm(emptyForm());
    clearImage();
    setStyleState({ status: 'idle', count: 0 });
  };

  const openNew = () => {
    reset();
    setEditing(null);
    setMessage(null);
    setShowForm(true);
  };

  const openEdit = (s) => {
    reset();
    setEditing(s);
    setExistingImage(s.image || null);
    setForm({
      customer: s.customer || '',
      brandName: s.brandName || '',
      seasonType: s.seasonType || '',
      year: s.year || '',
      buyerDeveloper: s.buyerDeveloper || '',
      hkdDeveloper: s.hkdDeveloper || '',
      styleNo: s.styleNo || '',
      description: s.description || '',
      modelCode: s.modelCode || '',
      colorName: s.colorName || '',
      productType: s.productType || '',
      sampleType: s.sampleType || '',
      orderDate: (s.orderDate || '').slice(0, 10),
      submissionDate: (s.submissionDate || '').slice(0, 10),
      orderQty: s.orderQty || 0,
      sizes: s.sizes?.length ? s.sizes.map((z) => ({ size: z.size, qty: String(z.qty) })) : [{ size: '', qty: '' }],
    });
    setMessage(null);
    setShowForm(true);
  };

  const canEdit = (s) => isAdminUser(user) || String(s.registeredBy?.userId) === String(user?.id);

  const validate = () => {
    const required = [
      ['customer', 'Customer name'],
      ['brandName', 'Brand name'],
      ['seasonType', 'Season type'],
      ['year', 'Year'],
      ['buyerDeveloper', 'Buyer developer name'],
      ['hkdDeveloper', 'HKD developer'],
      ['styleNo', 'Development style no'],
      ['modelCode', 'Model / color code'],
      ['colorName', 'Color name'],
      ['productType', 'Product type'],
      ['sampleType', 'Sample type'],
      ['orderDate', 'Order date'],
      ['submissionDate', 'Submission date'],
    ];
    for (const [key, label] of required) if (!String(form[key]).trim()) return `${label} is required.`;
    if (styleState.status === 'duplicate') return 'This style no + model code + season is already registered. Use a different model code or season.';
    if (form.submissionDate < minSubmission) return 'Submission date must be at least 10 days after the order date.';
    if (!form.orderQty || form.orderQty < 1) return 'Sample order quantity must be at least 1.';
    if (!form.sizes.some((s) => s.size.trim() && Number(s.qty) > 0)) return 'Add at least one size with a quantity.';
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    const problem = validate();
    if (problem) return setMessage({ type: 'error', text: problem });

    setSaving(true);
    setMessage(null);
    try {
      const body = new FormData();
      const payload = {
        ...form,
        season,
        sizes: form.sizes.filter((s) => s.size.trim() && Number(s.qty) > 0).map((s) => ({ size: s.size.trim(), qty: Number(s.qty) })),
        removeImage: Boolean(editing?.image && !existingImage && !image),
      };
      body.append('data', JSON.stringify(payload));
      if (image) body.append('image', image);

      const res = await fetch(editing ? `${API}/styles/${editing.id}` : `${API}/styles`, {
        method: editing ? 'PATCH' : 'POST',
        headers: authHeaders(user),
        body,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not save the style.');

      setMessage({ type: 'ok', text: `Style ${data.style.styleNo} / ${data.style.modelCode} (${data.style.colorName}) ${editing ? 'updated' : 'saved'}.` });
      reset();
      setEditing(null);
      setShowForm(false);
      load(user);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  /* ---------- delete ---------- */
  const removeStyle = async (s) => {
    const blocked = deleteBlock(s);
    if (blocked) {
      window.alert(blocked);
      return;
    }
    if (!window.confirm(`Delete style ${s.styleNo} / ${s.modelCode} (${s.season})?\n\nThis cannot be undone.`)) return;
    setMessage(null);
    try {
      const res = await fetch(`${API}/styles/${s.id}`, { method: 'DELETE', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not delete the style.');
      setMessage({ type: 'ok', text: `Style ${s.styleNo} / ${s.modelCode} (${s.season}) deleted.` });
      load(user);
    } catch (err) {
      window.alert(err.message); // the server re-checks: show its reason too
      setMessage({ type: 'error', text: err.message });
    }
  };

  /* ---------- tackpack ---------- */
  const updateTackpack = (styleId, tackpack) =>
    setStyles((prev) => prev.map((s) => (s.id === styleId ? { ...s, tackpack } : s)));

  const removeTackpack = async (s) => {
    if (!window.confirm(`Remove the Tackpack of style ${s.styleNo} / ${s.modelCode} (${s.season})?\n\nThe file stays in the version history.`)) return;
    setMessage(null);
    try {
      const res = await fetch(`${API}/styles/${s.id}/tackpack`, { method: 'DELETE', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not remove the Tackpack.');
      updateTackpack(s.id, null);
      load(user);
      setMessage({ type: 'ok', text: `Tackpack removed from style ${s.styleNo} / ${s.modelCode} (${s.season}).` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  /* ---------- send to CAD ---------- */
  const sendToCad = async (s) => {
    setSendingId(s.id);
    setMessage(null);
    try {
      const res = await fetch(`${API}/styles/${s.id}/send-to-cad`, { method: 'POST', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not send the style to CAD.');
      setStyles((prev) => prev.map((x) => (x.id === s.id ? { ...x, cad: data.cad } : x)));
      setMessage({
        type: 'ok',
        text: `Style ${s.styleNo} / ${s.modelCode} (${s.season}) sent to CAD${s.tackpack ? ' with its Tackpack' : ' without a Tackpack'}.`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSendingId(null);
    }
  };

  const q = query.toLowerCase();
  const filtered = styles.filter((s) =>
    [s.styleNo, s.customer, s.brandName, s.season, s.colorName, s.modelCode, s.buyerDeveloper, s.hkdDeveloper, ...(s.sizes || []).map((z) => z.size)].some((v) => (v || '').toLowerCase().includes(q))
  );

  const statusDot = { idle: 'bg-zinc-400', checking: 'bg-zinc-400', new: 'bg-teal-700', exists: 'bg-zinc-500', duplicate: 'bg-red-700' }[styleState.status];
  const statusText = {
    idle: 'Enter a style no to check if it already exists.',
    checking: 'Checking…',
    new: 'New style. No record found, so this will be added.',
    exists: `Style no already has ${styleState.count} record${styleState.count === 1 ? '' : 's'}. You can add another one with a different model code or season.`,
    duplicate: 'This style no + model code + season is already registered. Use a different model code or season.',
  }[styleState.status];

  return (
    <div className="text-zinc-900">
      {/* Title */}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-zinc-900">R&amp;D Style List</h2>
          <p className="mt-0.5 text-sm tabular-nums text-zinc-500">
            {loading ? 'Loading…' : `${styles.length} development style${styles.length === 1 ? '' : 's'}`}
          </p>
        </div>
        <button type="button" onClick={openNew} className={btnPrimary}>
          <span className="inline-flex items-center gap-2">
            <Plus className="h-4 w-4" aria-hidden="true" />
            New style
          </span>
        </button>
      </div>

      {message && !showForm ? (
        <div
          role="status"
          className={`mb-4 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'
            }`}
        >
          {message.text}
        </div>
      ) : null}

      {/* Form */}
      {showForm ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-zinc-900/40 p-3 md:items-center md:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-style-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) setShowForm(false);
          }}
        >
          <form onSubmit={submit} className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-md border border-zinc-300 bg-white" noValidate>
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-200 px-4 py-2.5">
              <div>
                <h3 id="new-style-title" className="text-sm font-semibold text-zinc-900">
                  {editing ? `Edit style ${editing.styleNo} / ${editing.modelCode} (${editing.colorName})` : 'New development style'}
                </h3>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Fields marked * are required.{lockKey ? ' Style no, model code and season are locked because this style has a BOM or PO.' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                disabled={saving}
                aria-label="Close form"
                className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 disabled:opacity-60 ${focus}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
              {message ? (
                <div
                  role="alert"
                  className={`rounded-md border border-l-4 border-zinc-300 bg-white px-3 py-2 text-sm ${message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'
                    }`}
                >
                  {message.text}
                </div>
              ) : null}

              {/* Style no / model first: they are the key of a style */}
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Development style no" required hint="Type at least 2 characters to check whether the style already exists.">
                  <div className="relative">
                    <input value={form.styleNo} onChange={set('styleNo')} disabled={lockKey} placeholder="Enter development style no, e.g. 312531" className={`${inputCls} pr-9`} />
                    <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                  </div>
                </Field>
                <Field label="Model / color code" required hint="Style no + model code + season must be unique.">
                  <input value={form.modelCode} onChange={set('modelCode')} disabled={lockKey} placeholder="Enter model code, e.g. 8573837" className={inputCls} />
                </Field>
              </div>

              {/* Season */}
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Season type" required>
                  <select value={form.seasonType} onChange={set('seasonType')} disabled={lockKey} className={inputCls}>
                    <option value="">Select season</option>
                    {SEASON_TYPES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Year" required>
                  <select value={form.year} onChange={set('year')} disabled={lockKey} className={inputCls}>
                    <option value="">Select year</option>
                    {YEARS.map((y) => (
                      <option key={y}>{y}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Season" required hint="Combined from season type and year.">
                  <div className="relative">
                    <input value={season} readOnly placeholder="Select season & year" className={`${inputCls} bg-zinc-50 pr-14 font-medium text-teal-800`} />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] text-zinc-500">
                      Auto
                    </span>
                  </div>
                </Field>
              </div>

              {/* Style status */}
              <div className="flex items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-700">
                {styleState.status === 'checking' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500 motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <span className={`inline-block h-2.5 w-2.5 rounded-full ${statusDot}`} />
                )}
                <span className="font-medium text-zinc-900">Style status:</span>
                <span>{statusText}</span>
              </div>

              {/* Image */}
              <div className="flex items-center gap-3">
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    aria-label="Choose style image"
                    className={`flex h-20 w-20 items-center justify-center overflow-hidden rounded-md border border-dashed border-zinc-300 bg-zinc-50 text-zinc-400 hover:border-teal-700 hover:text-teal-800 ${focus}`}
                  >
                    {preview || existingImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={preview || `${API_URL}${existingImage}`} alt="Style preview" className="h-full w-full object-cover" />
                    ) : (
                      <ImagePlus className="h-6 w-6" aria-hidden="true" />
                    )}
                  </button>
                  {preview || existingImage ? (
                    <button
                      type="button"
                      onClick={clearImage}
                      aria-label="Remove image"
                      className={`absolute -right-2 -top-2 rounded-md border border-red-300 bg-white p-0.5 text-red-700 hover:bg-red-50 ${focus}`}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={pickImage} className="hidden" />
                <div>
                  <p className="text-xs font-medium text-zinc-700">Development style image (for this model)</p>
                  <p className="text-[11px] text-zinc-500">JPG, PNG, GIF or WEBP, max 5MB</p>
                </div>
              </div>

              {/* Customer / brand */}
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Customer name" required>
                  <select value={form.customer} onChange={set('customer')} className={inputCls}>
                    <option value="">Select customer</option>
                    {CUSTOMERS.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Brand name" required>
                  <input value={form.brandName} onChange={set('brandName')} placeholder="Enter brand name, e.g. WEDZE" className={inputCls} />
                </Field>
              </div>

              {/* Developers */}
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Buyer developer name" required>
                  <input value={form.buyerDeveloper} onChange={set('buyerDeveloper')} placeholder="Enter buyer developer name" className={inputCls} />
                </Field>
                <Field label="HKD developer" required>
                  <select value={form.hkdDeveloper} onChange={set('hkdDeveloper')} className={inputCls}>
                    <option value="">Select HKD developer</option>
                    {HKD_DEVELOPERS.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Registered by"
                  hint={
                    <span className="inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" aria-hidden="true" /> Auto-captured
                    </span>
                  }
                >
                  <input value={user?.username || ''} readOnly className={inputCls} />
                </Field>
              </div>

              {/* Description */}
              <Field label="Style / product description">
                <textarea value={form.description} onChange={set('description')} rows={2} placeholder="Type style description" className={`${inputCls} resize-y`} />
              </Field>

              {/* Color / type */}
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Color name" required>
                  <input value={form.colorName} onChange={set('colorName')} placeholder="Enter color name, e.g. DKT-A01A-RED" className={inputCls} />
                </Field>
                <Field label="Product type" required>
                  <select value={form.productType} onChange={set('productType')} className={inputCls}>
                    <option value="">Select type of product</option>
                    {PRODUCT_TYPES.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </Field>
              </div>

              {/* Sample / dates */}
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Sample type" required>
                  <select value={form.sampleType} onChange={set('sampleType')} className={inputCls}>
                    <option value="">Select sample type</option>
                    {SAMPLE_TYPES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Order date / by date" required>
                  <input type="date" value={form.orderDate} onChange={set('orderDate')} className={`${inputCls} tabular-nums`} />
                </Field>
                <Field label="Submission date" required hint="Must be at least 10 days after the order date.">
                  <input type="date" min={minSubmission} value={form.submissionDate} onChange={set('submissionDate')} className={`${inputCls} tabular-nums`} />
                </Field>
              </div>

              {/* Quantity / sizes */}
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Sample order quantity" required>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={form.orderQty}
                    onChange={(e) => setQty(Number(e.target.value.replace(/\D/g, '')) || 0)}
                    className={`${inputCls} w-32 tabular-nums`}
                  />
                </Field>

                <div className="md:col-span-2">
                  <label className={labelCls}>
                    Size breakdown<span className="text-red-700"> *</span>
                  </label>
                  <div className="space-y-2">
                    {form.sizes.map((row, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          value={row.size}
                          onChange={(e) => setSize(i, 'size', e.target.value)}
                          placeholder="Size (e.g. S, M, L, Free Size)"
                          className={inputCls}
                          aria-label={`Size ${i + 1}`}
                        />
                        <input
                          type="number"
                          min={0}
                          value={row.qty}
                          onChange={(e) => setSize(i, 'qty', e.target.value)}
                          placeholder="Qty"
                          className={`${inputCls} w-24 tabular-nums`}
                          aria-label={`Quantity ${i + 1}`}
                        />
                        <button
                          type="button"
                          onClick={() => removeSize(i)}
                          disabled={form.sizes.length === 1}
                          aria-label={`Remove size ${i + 1}`}
                          className={btnDanger}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <button type="button" onClick={addSize} className={`${btnSecondary} py-1.5`}>
                      <span className="inline-flex items-center gap-1.5">
                        <Plus className="h-4 w-4" aria-hidden="true" /> Add size
                      </span>
                    </button>
                    <p className={`text-xs tabular-nums ${sizeTotal === form.orderQty ? 'text-teal-800' : 'text-zinc-500'}`}>
                      Breakdown total {sizeTotal} / {form.orderQty}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-zinc-200 px-4 py-3">
              <button type="button" onClick={() => (editing ? openEdit(editing) : reset())} disabled={saving} className={btnSecondary}>
                {editing ? 'Revert changes' : 'Clear form'}
              </button>
              <button type="submit" disabled={saving} className={btnPrimary}>
                <span className="inline-flex items-center gap-2">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                  {saving ? 'Saving…' : editing ? 'Save changes' : 'Save style'}
                </span>
              </button>
            </div>
          </form>
        </div>
      ) : null}

   {/* List */}
      <section className="rounded-md border border-zinc-300 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-zinc-900">Development styles</h3>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search style, model, season, color, size" className={`${inputCls} pl-9`} />
          </div>
        </div>

        {loading || filtered.length === 0 ? (
          <p className="px-4 py-12 text-center text-sm text-zinc-500">
            {loading ? 'Loading styles…' : styles.length === 0 ? 'No development styles yet. Select New style to add the first one.' : 'No styles match your search.'}
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 text-[13px] tabular-nums text-zinc-800 [overflow-wrap:anywhere]">
            {filtered.map((s) => {
              const hasBom = s.bomRows !== null && s.bomRows !== undefined;
              const changed = tackpackChanged(s);
              const sent = s.cad?.status === 'Sent';
              const details = [
                ['Customer', s.customer], ['Brand', s.brandName], ['Buyer developer', s.buyerDeveloper], ['HKD developer', s.hkdDeveloper],
                ['Product type', s.productType], ['Sample type', s.sampleType], ['Qty', s.orderQty], ['Order date', fmtDate(s.orderDate)],
                ['Submission', fmtDate(s.submissionDate)], ['Registered by', s.registeredBy?.username || '—'], ['Created', fmtDate(s.createdAt)],
              ];
              return (
                <li key={s.id} className="flex flex-wrap items-start gap-3 p-4 hover:bg-zinc-50">
                  {s.image ? (
                    <a href={`${API_URL}${s.image}`} target="_blank" rel="noreferrer" title="Open full image" className="w-full sm:w-56">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`${API_URL}${s.image}`} alt={`Style ${s.styleNo}`} className="h-56 w-full rounded-md border border-zinc-300 bg-white object-contain" />
                    </a>
                  ) : (
                    <div className="flex h-56 w-full items-center justify-center rounded-md border border-zinc-300 bg-zinc-100 text-zinc-400 sm:w-56">
                      <ImagePlus className="h-6 w-6" aria-hidden="true" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 basis-52 space-y-2">
                    <p className="text-sm font-semibold text-zinc-900">
                      {s.styleNo} / {s.modelCode} <span className="font-normal text-zinc-500">{s.season}, {s.colorName}</span>
                    </p>
                    {s.description ? <p className="whitespace-pre-wrap text-zinc-700">{s.description}</p> : null}
                    <dl className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
                      {details.map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-[11px] text-zinc-500">{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="flex flex-wrap gap-1">
                      {(s.sizes || []).map((z, i) => (
                        <span key={`${z.size}-${i}`} className="rounded-md border border-zinc-300 bg-zinc-50 px-1.5 py-0.5 text-xs">
                          {z.size} <span className="text-teal-800">×{z.qty}</span>
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="min-w-0 grow basis-64 space-y-2 xl:grow-0">
                    {(s.techpackVersions?.length ? [...s.techpackVersions].sort((a, b) => b.version - a.version) : s.tackpack ? [s.tackpack] : []).map((v) => (
                      <div key={v.path}>
                        <a href={API_URL + v.path} className="inline-flex items-center gap-1.5 font-medium text-teal-800 hover:underline">
                          <FileDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          V-{v.version || 1}: {v.fileName}
                        </a>
                        <p className="text-[11px] text-zinc-500">
                          {fmtSize(v.size)} · {fmtDate(v.uploadedAt)}
                          {v.uploadedBy ? ' · by ' + v.uploadedBy : ''}
                          {v.path === s.tackpack?.path ? ' · current' : ''}
                        </p>
                      </div>
                    ))}
                    <p className={`text-xs font-medium ${changed ? 'text-amber-800' : sent ? 'text-teal-800' : 'text-zinc-500'}`}>
                      {changed ? 'Tackpack changed. Send again to update CAD.' : sent ? `Sent to CAD ${fmtDate(s.cad.sentAt)}` : 'Not sent to CAD yet'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" onClick={() => setTackpackFor(s)} className={btnSmall}>
                        {s.tackpack || s.techpackVersions?.length ? 'Upload new version' : 'Upload Tackpack'}
                      </button>
                      {s.tackpack ? (
                        <button type="button" onClick={() => removeTackpack(s)} className={btnSmallDanger}>Remove Tackpack</button>
                      ) : null}
                      <button type="button" onClick={() => sendToCad(s)} disabled={sendingId === s.id} className={btnSmall}>
                        <span className="inline-flex items-center gap-1.5">
                          {sendingId === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                          {sendingId === s.id ? 'Sending…' : sent ? 'Send again' : 'Send to CAD'}
                        </span>
                      </button>
                      {canEdit(s) ? (
                        <button type="button" onClick={() => openEdit(s)} className={btnSmall}>
                          <span className="inline-flex items-center gap-1.5"><Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit</span>
                        </button>
                      ) : null}
                      <Link href={bomHref(s)} className={btnSmall}>BOM{hasBom ? ` (${s.bomRows})` : ''}</Link>
                      {s.poCount > 0 ? (
                        <Link href={poHref(s)} className={btnSmall}>PO ({s.poCount})</Link>
                      ) : (
                        <span className={`${btnSmall} cursor-not-allowed opacity-50`} title="No purchase order for this style yet">PO (0)</span>
                      )}
                      {canEdit(s) ? (
                        <button type="button" onClick={() => removeStyle(s)} className={`${btnSmallDanger} ${deleteBlock(s) ? 'opacity-50' : ''}`}>
                          <span className="inline-flex items-center gap-1.5"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {tackpackFor ? (
        <TackpackUpload
          user={user}
          style={tackpackFor}
          onClose={() => setTackpackFor(null)}
          onSaved={(tackpack) => {
            updateTackpack(tackpackFor.id, tackpack);
            setMessage({
              type: 'ok',
              text: `Tackpack ${tackpack.fileName} (${fmtSize(tackpack.size)}) saved for style ${tackpackFor.styleNo} / ${tackpackFor.modelCode} (${tackpackFor.season}).`,
            });
            setTackpackFor(null);
            load(user);
          }}
        />
      ) : null}
    </div>
  );
}

// AppShell (existing) supplies the font, sidebar and signed-in user through a render prop.
export default function RdStyleListPage() {
  return <AppShell>{({ user }) => <RdStyleList user={user} />}</AppShell>;
}