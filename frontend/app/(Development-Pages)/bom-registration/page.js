// frontend/app/(Development-Pages)/bom-registration/page.js

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImagePlus, Loader2, Plus, Save, Search, Trash2 } from 'lucide-react';
import AppShell, { API_URL, isAdminUser } from '../../components/AppShell';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls = 'w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50';
const btn = `rounded-md border px-3 py-1 text-xs font-medium disabled:opacity-60 ${focus}`;
const btnSecondary = `${btn} border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50`;
const btnDanger = `${btn} border-red-300 bg-white text-red-700 hover:bg-red-50`;
const btnPrimary = `${btn} border-teal-800 bg-teal-800 text-white hover:bg-teal-900`;
const th = 'border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-center text-[10px] font-medium text-zinc-600';
const thPo = 'border border-zinc-300 bg-teal-50 px-1.5 py-0.5 text-center text-[10px] font-medium text-teal-800';
const td = 'border border-zinc-300 p-0';
const cell = 'block h-5 w-full bg-transparent px-1.5 text-[11px] text-zinc-900 outline-none focus:bg-teal-50 focus:ring-2 focus:ring-inset focus:ring-teal-700 disabled:text-zinc-700';
const autoCell = 'block h-5 w-full cursor-default bg-zinc-50 px-1.5 text-[11px] font-medium text-zinc-700 outline-none';
const calcCell = 'border border-zinc-300 bg-zinc-50 px-1.5 text-right text-[11px] tabular-nums';

const API = `${API_URL}/api`;
const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];
const UNITS = ['Yard', 'Meter', 'Pcs', 'Kg', 'Cone', 'Set', 'Roll', 'Sheet']; // TODO: your real units

// Category is not a column: every category has its own section.
// Consumption sits right before Wastage %, so Excel pastes must follow this order.
// auto: true = filled from the selected style, read-only.
//   styleNo   -> the style no (display only, not stored in the BOM row)
//   gmtsModel -> the style's model code (stored, so the PO page keeps working)
const COLS = [
  { key: 'styleNo', label: 'Style', w: 100, auto: true },
  { key: 'gmtsModel', label: 'Model', w: 110, auto: true },
  { key: 'materialName', label: 'Material Name', w: 170, required: true },
  { key: 'materialModelCode', label: 'Material Model Code', w: 140 },
  { key: 'materialDescription', label: 'Material Description', w: 220 },
  { key: 'articleCode', label: 'Article Code', w: 110 },
  { key: 'materialColorName', label: 'Material Color Name', w: 140 },
  { key: 'cuttableWidth', label: 'Cuttable Width', w: 110 },
  { key: 'consumption', label: 'Consumption (per pc)', type: 'number', w: 120 },
  { key: 'wastage', label: 'Wastage %', type: 'number', max: 100, w: 85 },
  { key: 'unitPrice', label: 'Unit Price ($)', type: 'number', w: 100 },
  { key: 'size', label: 'Size', w: 90 },
  { key: 'unit', label: 'Unit', type: 'select', options: UNITS, w: 85, required: true },
  { key: 'supplier', label: 'Supplier', w: 140 },
  { key: 'countryOrigin', label: 'Country Origin', w: 120 },
];

// Calculated, read-only columns shown after the editable ones.
const CALC_COLS = ['Required Qty', 'Ordered Qty', 'Remaining Qty'];
const SL_W = 36;
const CALC_W = 96;
const PO_W = 120; // width of EACH PO column (one column per PO no)
const ACTION_W = 32;

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
// Keep only digits and one decimal point.
const decimalOnly = (v) => {
  const s = String(v).replace(/[^0-9.]/g, '');
  const i = s.indexOf('.');
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '');
};

// rowId is added by the server when the BOM is saved. gmtsModel (shown as "Model") is always the style's model code.
const emptyRow = (category, modelCode) => ({
  category,
  ...Object.fromEntries(COLS.filter((c) => !c.auto).map((c) => [c.key, c.type === 'number' ? 0 : ''])),
  gmtsModel: modelCode || '',
});
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');

// A BOM belongs to one style record: style no + model code + season.
const bomQuery = (s) => `styleNo=${encodeURIComponent(s.styleNo)}&modelCode=${encodeURIComponent(s.modelCode)}&season=${encodeURIComponent(s.season)}`;

// Info card content: groups of label / value rows (style no, model, season and color are shown in the top strip).
const infoGroups = (s) => [
  {
    title: 'Style',
    rows: [
      ['Customer', s.customer],
      ['Brand', s.brandName],
      ['Product type', s.productType],
      ['Sample type', s.sampleType],
    ],
  },
  {
    title: 'Team',
    rows: [
      ['Buyer developer', s.buyerDeveloper],
      ['HKD developer', s.hkdDeveloper],
      ['Registered by', s.registeredBy?.username],
      ['Created', fmtDate(s.createdAt)],
    ],
  },
  {
    title: 'Schedule',
    rows: [
      ['Order date', fmtDate(s.orderDate)],
      ['Submission date', fmtDate(s.submissionDate)],
    ],
  },
  {
    title: 'Quantity',
    rows: [['Sample qty', `${fmtQty(s.orderQty)} pcs`]],
  },
];

/* ---------- custom horizontal scroller ---------- */
// The native scrollbar is hidden. A styled bar (arrows + draggable thumb) sticks to the bottom of the screen,
// so it can be used without scrolling down to the end of the tables.
function HScroll({ children }) {
  const viewRef = useRef(null);
  const trackRef = useRef(null);
  const drag = useRef(null);
  const [m, setM] = useState({ client: 0, scroll: 0, left: 0, track: 0 });

  const measure = useCallback(() => {
    const v = viewRef.current;
    const t = trackRef.current;
    if (!v || !t) return;
    setM({ client: v.clientWidth, scroll: v.scrollWidth, left: v.scrollLeft, track: t.clientWidth });
  }, []);

  useEffect(() => {
    measure();
    const v = viewRef.current;
    if (!v) return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(v);
    if (v.firstElementChild) ro.observe(v.firstElementChild);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  const maxLeft = Math.max(0, m.scroll - m.client);
  const scrollable = maxLeft > 1;
  const thumbW = scrollable && m.track ? Math.max(40, (m.track * m.client) / m.scroll) : m.track;
  const room = Math.max(1, m.track - thumbW);
  const thumbX = scrollable ? (m.left / maxLeft) * room : 0;

  const scrollTo = (left) => {
    const v = viewRef.current;
    if (v) v.scrollLeft = Math.min(maxLeft, Math.max(0, left));
  };
  const nudge = (dx) => viewRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  const onThumbDown = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, left: viewRef.current.scrollLeft };
  };
  const onThumbMove = (e) => {
    if (!drag.current) return;
    scrollTo(drag.current.left + ((e.clientX - drag.current.x) * maxLeft) / room);
  };
  const onThumbUp = () => {
    drag.current = null;
  };
  const onTrackDown = (e) => {
    if (e.target !== e.currentTarget) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    scrollTo(((x - thumbW / 2) / room) * maxLeft);
  };
  const onThumbKey = (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      nudge(-120);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      nudge(120);
    } else if (e.key === 'Home') {
      e.preventDefault();
      scrollTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      scrollTo(maxLeft);
    }
  };

  const arrow = `flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 disabled:opacity-40 ${focus}`;

  return (
    <div className="rounded-md border border-zinc-300 bg-white">
      <style>{'.bom-no-sb{scrollbar-width:none;-ms-overflow-style:none}.bom-no-sb::-webkit-scrollbar{display:none}'}</style>
      <div ref={viewRef} onScroll={measure} className="bom-no-sb overflow-x-auto">
        {children}
      </div>

      {/* custom scrollbar, always visible at the bottom of the screen */}
      <div
        className={`sticky bottom-0 z-20 flex items-center gap-2 rounded-b-md border-t border-zinc-300 bg-zinc-50 px-2 py-1.5 transition-opacity ${scrollable ? '' : 'pointer-events-none opacity-40'}`}
      >
        <button type="button" onClick={() => nudge(-240)} disabled={!scrollable || m.left <= 0} aria-label="Scroll left" className={arrow}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <div ref={trackRef} onPointerDown={onTrackDown} className="relative h-3 flex-1 cursor-pointer rounded-md bg-zinc-200">
          <div
            role="scrollbar"
            aria-orientation="horizontal"
            aria-controls="bom-tables"
            aria-valuemin={0}
            aria-valuemax={Math.round(maxLeft)}
            aria-valuenow={Math.round(m.left)}
            tabIndex={scrollable ? 0 : -1}
            onPointerDown={onThumbDown}
            onPointerMove={onThumbMove}
            onPointerUp={onThumbUp}
            onPointerCancel={onThumbUp}
            onKeyDown={onThumbKey}
            style={{ width: thumbW, transform: `translateX(${thumbX}px)`, touchAction: 'none' }}
            className={`absolute left-0 top-0 h-3 cursor-grab rounded-md bg-teal-700 hover:bg-teal-800 active:cursor-grabbing ${focus}`}
          />
        </div>
        <button type="button" onClick={() => nudge(240)} disabled={!scrollable || m.left >= maxLeft - 1} aria-label="Scroll right" className={arrow}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function InfoCard({ style: s }) {
  const ident = [
    ['Style no', s.styleNo],
    ['Model', s.modelCode],
    ['Season', s.season],
    ['Color', s.colorName],
  ];
  return (
    <section className="mb-2 overflow-hidden rounded-md border border-zinc-300 bg-white">
      {/* Identity */}
      <div className="flex flex-wrap items-center gap-4 border-b border-zinc-200 bg-zinc-50 p-3">
        {s.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`${API_URL}${s.image}`} alt={`Style ${s.styleNo}`} className="h-20 w-20 shrink-0 rounded-md border border-zinc-300 bg-white object-contain" />
        ) : (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-zinc-300 bg-zinc-100 text-zinc-400">
            <ImagePlus className="h-6 w-6" aria-hidden="true" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {ident.map(([label, value], i) => (
              <div key={label} className={`rounded-md border bg-white px-3 py-1.5 ${i === 0 ? 'border-teal-700' : 'border-zinc-300'}`}>
                <p className="text-[11px] font-medium text-zinc-500">{label}</p>
                <p className={`truncate font-semibold tabular-nums text-zinc-900 ${i === 0 ? 'text-xl' : 'text-base'}`} title={String(value || '')}>
                  {value || '—'}
                </p>
              </div>
            ))}
          </div>
          {s.description ? <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-xs text-zinc-500">{s.description}</p> : null}
        </div>
        <div className="shrink-0 rounded-md border border-teal-700/30 bg-teal-50 px-4 py-2 text-right">
          <p className="text-xs text-teal-800">BOM quantity basis</p>
          <p className="text-2xl font-semibold tabular-nums text-teal-900">{fmtQty(s.orderQty)}</p>
          <p className="text-xs text-zinc-500">pcs, this style record</p>
        </div>
      </div>

      {/* Details */}
      <div className="grid divide-zinc-200 md:grid-cols-2 md:divide-x xl:grid-cols-4">
        {infoGroups(s).map((group) => (
          <div key={group.title} className="px-3 py-2">
            <h4 className="mb-1 text-xs font-semibold text-teal-800">{group.title}</h4>
            <dl className="divide-y divide-zinc-100">
              {group.rows.map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-3 py-1">
                  <dt className="shrink-0 text-xs text-zinc-500">{label}</dt>
                  <dd className="min-w-0 truncate text-right text-[13px] font-medium text-zinc-900" title={String(value ?? '')}>
                    {value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
            {group.title === 'Quantity' ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {(s.sizes || []).map((z, i) => (
                  <span key={`${z.size}-${i}`} className="whitespace-nowrap rounded-md border border-zinc-300 bg-zinc-50 px-1.5 py-0.5 text-xs tabular-nums text-zinc-700">
                    {z.size} <span className="text-teal-800">×{z.qty}</span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function BomRegistration({ user }) {
  const [styles, setStyles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [rows, setRows] = useState([]); // flat list, each row carries its category
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState(null);
  const [bomDoc, setBomDoc] = useState(null);
  const [bomLoading, setBomLoading] = useState(false);
  const autoOpened = useRef(false);
  const hist = useRef([]); // undo history: one snapshot per change
  const [act, setAct] = useState(null); // cell that shows the fill handle

  const selected = useMemo(() => styles.find((s) => s.id === selectedId) || null, [styles, selectedId]);
  const isCreatorOrAdmin = Boolean(bomDoc) && (isAdminUser(user) || String(bomDoc.registeredBy?.userId) === String(user?.id));
  // New BOM: anyone signed in. Existing BOM: its creator or an admin.
  const canEdit = Boolean(selected) && !bomLoading && (!bomDoc || isCreatorOrAdmin);
  const canDelete = Boolean(selected) && !bomLoading && isCreatorOrAdmin;

  // One BOM belongs to one style record (style no + model code + season),
  // so the quantity used for Required Qty is that record's own sample qty.
  const groupQty = selected ? Number(selected.orderQty) || 0 : 0;

  // Required Qty = Consumption x sample qty x (1 + Wastage % / 100), rounded UP to a whole number. Updates while typing.
  const requiredOf = (row) => Math.ceil(round3((Number(row.consumption) || 0) * groupQty * (1 + (Number(row.wastage) || 0) / 100)));

  // Value of a read-only auto column, taken from the selected style.
  const autoValue = (key) => (key === 'styleNo' ? selected?.styleNo : selected?.modelCode) || '';

  // One column per active PO that has at least one material of this BOM. Same list for every category table.
  const poNos = useMemo(() => {
    const set = new Set();
    rows.forEach((r) => (r.pos || []).forEach((p) => set.add(p.poNo)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  // Every category table has the same fixed width, so one scrollbar moves all of them together.
  const tableWidth = SL_W + COLS.reduce((n, c) => n + c.w, 0) + CALC_COLS.length * CALC_W + poNos.length * PO_W + (canEdit ? ACTION_W : 0);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API}/styles`, { headers: authHeaders(user) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || data.message || 'Could not load styles.');
        setStyles(data.styles || []);
      } catch (err) {
        setMessage({ type: 'error', text: err.message });
      } finally {
        setLoading(false);
      }
    })();
  }, [user]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const q = query.trim().toLowerCase();
  // Show the list of styles that already have a created BOM when nothing is selected, so the user can browse and click.
  const results = (q || !selected)
    ? (q
        ? styles.filter((s) => [s.styleNo, s.customer, s.brandName, s.colorName, s.modelCode, s.season].some((v) => (v || '').toLowerCase().includes(q))).slice(0, 8)
        : styles.filter((s) => s.bomRows !== null && s.bomRows !== undefined).slice(0, 50))
    : [];

  // Every row always carries the style's model code (older BOMs had it empty or typed by hand). Also clears the undo history.
  const loadRows = (doc) => {
    hist.current = [];
    setRows((doc?.rows || []).map((r) => ({ ...r, gmtsModel: doc.modelCode || r.gmtsModel || '' })));
  };

  const choose = async (s) => {
    if (dirty && !window.confirm('You have unsaved BOM changes. Discard them?')) return;
    setSelectedId(s.id);
    setRows([]);
    setBomDoc(null);
    setDirty(false);
    setMessage(null);
    setQuery('');
    setBomLoading(true);
    try {
      const res = await fetch(`${API}/bom?${bomQuery(s)}`, { headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not load the BOM.');
      setBomDoc(data.bom);
      loadRows(data.bom);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBomLoading(false);
    }
  };

  // Coming from the R&D Style List (?style=<id>): open that style's BOM automatically.
  useEffect(() => {
    if (autoOpened.current || loading || styles.length === 0) return;
    autoOpened.current = true;
    const id = new URLSearchParams(window.location.search).get('style');
    const s = id ? styles.find((x) => x.id === id) : null;
    if (s) choose(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, styles]);

  /* ---------- rows + undo ---------- */
  // Every change saves a snapshot first, so Ctrl+Z goes back one step at a time (last 100 changes).
  const edit = (fn) => {
    hist.current = [...hist.current.slice(-99), rows];
    setRows(fn);
    setDirty(true);
  };
  const undo = () => {
    const p = hist.current.pop();
    if (p) {
      setRows(p);
      setDirty(true);
    }
  };
  const setCell = (i, key, v) => edit((rs) => rs.map((r, idx) => (idx === i ? { ...r, [key]: v } : r)));
  const addRow = (cat) => edit((rs) => [...rs, emptyRow(cat, selected?.modelCode)]);
  const removeRow = (i) => edit((rs) => rs.filter((_, idx) => idx !== i));
  const revert = () => {
    loadRows(bomDoc);
    setDirty(false);
    setMessage(null);
  };

  /* ---------- Excel fill handle: drag the small square down to copy the cell value ---------- */
  // The whole drag is ONE undo step. Supplier / Unit of rows already on a PO are skipped.
  const startFill = (e, ci, cat, r, c) => {
    e.preventDefault();
    const base = rows;
    const key = COLS[c].key;
    const idxs = base.map((x, i) => (x.category === cat ? i : -1)).filter((i) => i >= 0);
    const v = base[idxs[r]][key];
    hist.current = [...hist.current.slice(-99), base];
    const move = (ev) => {
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('td')?.querySelector('[data-cell]');
      const [tc, tr, tk] = (t?.dataset.cell || '').split('-').map(Number);
      if (tc !== ci || tk !== c || !(tr > r)) return;
      setRows(base.map((x, i) => {
        const n = idxs.indexOf(i);
        return n > r && n <= tr && !((x.orderedQty > 0 || x.stockQty > 0) && (key === 'supplier' || key === 'unit')) ? { ...x, [key]: v } : x;
      }));
      setDirty(true);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ---------- Excel behaviour ---------- */
  const onKey = (e, ci, r, c) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && hist.current.length) {
      e.preventDefault();
      undo();
      return;
    }
    const go = (dr) => {
      const el = document.querySelector(`[data-cell="${ci}-${r + dr}-${c}"]`);
      if (!el) return;
      e.preventDefault();
      el.focus();
      el.select?.();
    };
    if (e.key === 'Enter') go(e.shiftKey ? -1 : 1);
    else if ((e.target.type === 'text' || e.target.type === 'number') && e.key === 'ArrowDown') go(1);
    else if ((e.target.type === 'text' || e.target.type === 'number') && e.key === 'ArrowUp') go(-1);
  };

  // Paste a block of cells copied from Excel. The auto columns (Style, Model) are skipped.
  const onPaste = (e, cat, r, c) => {
    const text = e.clipboardData.getData('text');
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();
    const grid = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
    edit((rs) => {
      const next = rs.map((x) => ({ ...x }));
      const idxs = next.map((x, i) => (x.category === cat ? i : -1)).filter((i) => i >= 0);
      grid.forEach((line, dr) => {
        let gi = idxs[r + dr];
        if (gi === undefined) {
          next.push(emptyRow(cat, selected?.modelCode));
          gi = next.length - 1;
          idxs.push(gi);
        }
        line.forEach((val, dc) => {
          const col = COLS[c + dc];
          if (!col || col.auto) return;
          const v = val.trim();
          next[gi][col.key] = col.type === 'number' ? Number(v) || 0 : col.type === 'select' ? col.options.find((o) => o.toLowerCase() === v.toLowerCase()) || '' : v;
        });
      });
      return next;
    });
  };

  /* ---------- save ---------- */
  const validate = () => {
    for (const cat of CATEGORIES) {
      const list = rows.filter((r) => r.category === cat);
      for (let n = 0; n < list.length; n++) {
        const missing = COLS.find((c) => c.required && !String(list[n][c.key] ?? '').trim());
        if (missing) return `${cat} row ${n + 1}: ${missing.label} is required.`;
        const w = Number(list[n].wastage);
        if (Number.isNaN(w) || w < 0 || w > 100) return `${cat} row ${n + 1}: Wastage % must be between 0 and 100.`;
        const k = Number(list[n].consumption);
        if (Number.isNaN(k) || k < 0) return `${cat} row ${n + 1}: Consumption cannot be negative.`;
        const price = Number(list[n].unitPrice);
        if (Number.isNaN(price) || price < 0) return `${cat} row ${n + 1}: Unit price cannot be negative.`;
      }
    }
    return null;
  };

  const save = async () => {
    const problem = validate();
    if (problem) return setMessage({ type: 'error', text: problem });
    setSaving(true);
    setMessage(null);
    try {
      const sorted = rows
        .map((r) => ({ ...r, gmtsModel: selected.modelCode, wastage: Number(r.wastage) || 0, consumption: Number(r.consumption) || 0, unitPrice: Number(r.unitPrice) || 0 }))
        .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
      const res = await fetch(`${API}/bom`, {
        method: 'PUT',
        headers: { ...authHeaders(user), 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleNo: selected.styleNo, modelCode: selected.modelCode, season: selected.season, rows: sorted }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not save the BOM.');
      setBomDoc(data.bom);
      loadRows(data.bom);
      setDirty(false);
      setMessage({ type: 'ok', text: `BOM saved for style ${data.bom.styleNo} / model ${data.bom.modelCode} / ${data.bom.season}.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  /* ---------- delete the whole BOM ---------- */
  const removeBom = async () => {
    if (!window.confirm(`Delete the whole BOM of style ${selected.styleNo} / ${selected.modelCode} (${selected.season})?\n\nAll its rows will be removed. This cannot be undone.`)) return;
    setDeleting(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/bom?${bomQuery(selected)}`, { method: 'DELETE', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not delete the BOM.');
      setBomDoc(null);
      hist.current = [];
      setRows([]);
      setDirty(false);
      setMessage({ type: 'ok', text: `BOM of style ${selected.styleNo} / ${selected.modelCode} (${selected.season}) deleted. You can delete the style now from the R&D Style List.` });
    } catch (err) {
      window.alert(err.message); // e.g. the style is still on a purchase order
      setMessage({ type: 'error', text: err.message });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">Development BOM Registration</h2>

      {/* Search */}
      <div className="relative my-2 max-w-xl">
        <Search className="absolute left-2.5 top-1.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={loading}
          aria-label="Search development style"
          placeholder={loading ? 'Loading styles…' : 'Search style no, model code, season, color, customer, brand'}
          className={`${inputCls} pl-8`}
        />
        {q ? (
          <ul className="absolute z-30 mt-1 w-full divide-y divide-zinc-200 rounded-md border border-zinc-300 bg-white shadow-sm">
            {results.length === 0 ? (
              <li className="px-3 py-2 text-xs text-zinc-500">{q ? 'No styles match your search.' : 'No BOM is created yet. Search a style to create one.'}</li>
            ) : (
              results.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => choose(s)} className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-zinc-50 ${focus}`}>
                    <span className="font-semibold">
                      {s.styleNo} <span className="font-normal text-zinc-600">/ {s.modelCode} · {s.season} · {s.colorName}</span>
                    </span>
                    <span className="truncate text-zinc-500">{s.customer}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        ) : null}
      </div>

      {message ? (
        <div role="status" className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-3 py-1.5 text-xs ${message.type === 'ok' ? 'border-l-teal-700' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {!selected ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
          {loading ? 'Loading styles…' : 'Search and select a development style to start.'}
        </div>
      ) : (
        <>
          <InfoCard style={selected} />

          {/* Toolbar */}
          <div className="sticky top-0 z-20 mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-300 bg-white px-3 py-1">
            <p className="text-xs text-zinc-500">
              <span className="font-semibold text-zinc-900">BOM</span> · style {selected.styleNo} + model {selected.modelCode} + {selected.season} · <span className="tabular-nums">{rows.length}</span> rows
              {bomDoc?.registeredBy?.username ? ` · by ${bomDoc.registeredBy.username}` : ''}
              {dirty ? ' · unsaved changes' : ''}
              {!canEdit && !bomLoading ? ' · view only' : ''}
              {canEdit ? ' · Enter/↑↓ move, Ctrl+Z undo, drag the corner square to fill, paste from Excel works' : ''}
            </p>
            {canEdit || canDelete ? (
              <div className="flex gap-2">
                {canDelete ? (
                  <button type="button" onClick={removeBom} disabled={saving || deleting} className={btnDanger}>
                    <span className="inline-flex items-center gap-1.5">
                      {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      {deleting ? 'Deleting…' : 'Delete BOM'}
                    </span>
                  </button>
                ) : null}
                {canEdit ? (
                  <>
                    <button type="button" onClick={revert} disabled={!dirty || saving} className={btnSecondary}>Revert</button>
                    <button type="button" onClick={save} disabled={!dirty || saving} className={btnPrimary}>
                      <span className="inline-flex items-center gap-1.5">
                        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                        {saving ? 'Saving…' : 'Save BOM'}
                      </span>
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {bomLoading ? (
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Loading BOM…
            </div>
          ) : (
            // ONE custom scroller for every category.
            <HScroll>
              <div id="bom-tables" className="w-max min-w-full">
                {CATEGORIES.map((cat, ci) => {
                  const items = rows.map((row, i) => ({ row, i })).filter((x) => x.row.category === cat);
                  return (
                    <section key={cat} className={ci > 0 ? 'border-t border-zinc-300' : ''}>
                      <div className="border-b border-zinc-300 bg-zinc-50 py-0.5">
                        {/* sticky: the title and Add row stay in view while the table scrolls sideways */}
                        <div className="sticky left-0 inline-flex items-center gap-3 px-2">
                          <h4 className="text-xs font-semibold">
                            {cat} <span className="font-normal tabular-nums text-zinc-500">({items.length})</span>
                          </h4>
                          {canEdit ? (
                            <button type="button" onClick={() => addRow(cat)} className={`${btnSecondary} py-0.5`}>
                              <span className="inline-flex items-center gap-1"><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add row</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <table className="table-fixed border-collapse text-left" style={{ width: tableWidth }}>
                        <colgroup>
                          <col style={{ width: SL_W }} />
                          {COLS.map((c) => <col key={c.key} style={{ width: c.w }} />)}
                          {CALC_COLS.map((label) => <col key={label} style={{ width: CALC_W }} />)}
                          {poNos.map((po) => <col key={po} style={{ width: PO_W }} />)}
                          {canEdit ? <col style={{ width: ACTION_W }} /> : null}
                        </colgroup>
                        <thead>
                          <tr>
                            <th className={th}>SL</th>
                            {COLS.map((c) => (
                              <th key={c.key} className={th}>
                                {c.label}{c.required ? <span className="text-red-700"> *</span> : null}
                              </th>
                            ))}
                            {CALC_COLS.map((label) => (
                              <th key={label} className={th}>{label}</th>
                            ))}
                            {poNos.map((po) => (
                              <th key={po} className={thPo} title={`Order qty on ${po}`}>{po}</th>
                            ))}
                            {canEdit ? <th className={th} /> : null}
                          </tr>
                        </thead>
                        <tbody>
                          {items.length === 0 ? (
                            <tr>
                              <td colSpan={COLS.length + CALC_COLS.length + 1 + poNos.length + (canEdit ? 1 : 0)} className="border border-zinc-300 px-3 py-1 text-xs text-zinc-500">
                                <span className="sticky left-3">No {cat} rows.{canEdit ? ' Add a row or paste cells from Excel.' : ''}</span>
                              </td>
                            </tr>
                          ) : (
                            items.map(({ row, i }, r) => {
                              const required = requiredOf(row);
                              const ordered = Number(row.orderedQty) || 0;
                              const remaining = round3(required - ordered - (Number(row.stockQty) || 0));
                              const locked = ordered > 0 || Number(row.stockQty) > 0; // on a purchase order
                              return (
                                <tr key={row.rowId || `new-${i}`}>
                                  <td className="border border-zinc-300 bg-zinc-100 text-center text-[11px] tabular-nums text-zinc-500">{r + 1}</td>
                                  {COLS.map((c, k) => {
                                    if (c.auto) {
                                      return (
                                        <td key={c.key} className={td}>
                                          <input
                                            value={autoValue(c.key)}
                                            readOnly
                                            tabIndex={-1}
                                            aria-label={`${c.label} ${cat} row ${r + 1} (from the selected style)`}
                                            title="Filled automatically from the selected style"
                                            className={autoCell}
                                          />
                                        </td>
                                      );
                                    }
                                    const num = c.type === 'number';
                                    const isConsumption = c.key === 'consumption';
                                    const common = {
                                      'data-cell': `${ci}-${r}-${k}`,
                                      'aria-label': `${c.label} ${cat} row ${r + 1}`,
                                      value: row[c.key] ?? '',
                                      onChange: (e) => setCell(i, c.key, isConsumption ? decimalOnly(e.target.value) : e.target.value),
                                      onKeyDown: (e) => onKey(e, ci, r, k),
                                      onFocus: () => setAct(`${ci}-${r}-${k}`),
                                      // supplier and unit are frozen once the material is on a PO
                                      disabled: !canEdit || (locked && (c.key === 'supplier' || c.key === 'unit')),
                                      className: `${cell} ${num ? 'text-right tabular-nums' : ''}`,
                                    };
                                    return (
                                      <td key={c.key} className={`${td} relative`}>
                                        {c.type === 'select' ? (
                                          <select {...common}>
                                            <option value="" />
                                            {c.options.map((o) => <option key={o}>{o}</option>)}
                                          </select>
                                        ) : (
                                          <input {...common} type={isConsumption || !num ? 'text' : 'number'} inputMode={isConsumption ? 'decimal' : undefined} min={!isConsumption && num ? 0 : undefined} max={num ? c.max : undefined} step={!isConsumption && num ? 'any' : undefined} onPaste={(e) => onPaste(e, cat, r, k)} />
                                        )}
                                        {canEdit && act === `${ci}-${r}-${k}` ? (
                                          <span onPointerDown={(e) => startFill(e, ci, cat, r, k)} title="Drag down to fill" className="absolute -bottom-0.5 -right-0.5 z-10 h-2 w-2 cursor-crosshair bg-teal-700" />
                                        ) : null}
                                      </td>
                                    );
                                  })}
                                  <td className={`${calcCell} font-semibold text-zinc-900`}>{fmtQty(required)}</td>
                                  <td className={`${calcCell} text-zinc-700`}>{fmtQty(ordered)}</td>
                                  <td className={`${calcCell} font-semibold ${remaining < 0 ? 'text-red-700' : 'text-teal-800'}`}>{fmtQty(remaining)}</td>
                                  {poNos.map((po) => {
                                    const hit = (row.pos || []).find((p) => p.poNo === po);
                                    return hit ? (
                                      <td key={po} className={`${calcCell} font-semibold text-teal-800`} title={`${po}: ${fmtQty(hit.qty)} ${row.unit || ''}`}>
                                        {fmtQty(hit.qty)}
                                      </td>
                                    ) : (
                                      <td key={po} className={`${calcCell} text-center text-zinc-400`}>-</td>
                                    );
                                  })}
                                  {canEdit ? (
                                    <td className={td}>
                                      <button
                                        type="button"
                                        onClick={() => removeRow(i)}
                                        disabled={locked}
                                        title={locked ? 'On a purchase order. Cancel the PO first.' : undefined}
                                        aria-label={`Delete ${cat} row ${r + 1}`}
                                        className={`h-5 w-full text-red-700 hover:bg-red-50 disabled:opacity-30 disabled:hover:bg-transparent ${focus}`}
                                      >
                                        <Trash2 className="mx-auto h-3.5 w-3.5" aria-hidden="true" />
                                      </button>
                                    </td>
                                  ) : null}
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </section>
                  );
                })}
              </div>
            </HScroll>
          )}
        </>
      )}
    </div>
  );
}

export default function BomRegistrationPage() {
  return <AppShell>{({ user }) => <BomRegistration user={user} />}</AppShell>;
}