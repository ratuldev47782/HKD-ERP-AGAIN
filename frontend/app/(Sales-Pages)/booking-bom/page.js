// frontend/app/(Sales-Pages)/booking-bom/page.js

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileDown, ImagePlus, Loader2, Plus, Save, Search, Send, Trash2, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls = 'w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50';
const btn = `rounded-md border px-3 py-1 text-xs font-medium disabled:opacity-60 ${focus}`;
const btnSecondary = `${btn} border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50`;
const btnDanger = `${btn} border-red-300 bg-white text-red-700 hover:bg-red-50`;
const btnPrimary = `${btn} border-teal-800 bg-teal-800 text-white hover:bg-teal-900`;
const th = 'border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-center text-[10px] font-medium text-zinc-600';
const thPrice = 'border border-zinc-300 bg-teal-50 px-1.5 py-0.5 text-center text-[10px] font-medium text-teal-800';
const td = 'border border-zinc-300 p-0';
const cell = 'block h-5 w-full bg-transparent px-1.5 text-[11px] text-zinc-900 outline-none focus:bg-teal-50 focus:ring-2 focus:ring-inset focus:ring-teal-700 disabled:text-zinc-700';
const autoCell = 'block h-5 w-full cursor-default bg-zinc-50 px-1.5 text-[11px] font-medium text-zinc-700 outline-none';
const calcCell = 'border border-zinc-300 bg-zinc-50 px-1.5 text-right text-[11px] tabular-nums';
const roCell = 'border border-zinc-300 bg-zinc-50 px-1.5 text-right text-[11px] tabular-nums text-zinc-700';

const API = `${API_URL}/api`;
const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];
const UNITS = ['Yard', 'Meter', 'Pcs', 'Kg', 'Cone', 'Set', 'Roll', 'Sheet'];

// auto: filled from the selected style, read-only.
// ro: read-only here, the CAD team enters it.
// Excel pastes follow this order. Unit Price is the last editable column, after the calculated ones.
const COLS = [
  { key: 'styleNo', label: 'Style', w: 100, auto: true },
  { key: 'modelCode', label: 'Model', w: 110, auto: true },
  { key: 'materialName', label: 'Material Name', w: 170, required: true },
  { key: 'materialModelCode', label: 'Material Model Code', w: 140 },
  { key: 'materialDescription', label: 'Material Description', w: 220 },
  { key: 'articleCode', label: 'Article Code', w: 110 },
  { key: 'materialColorName', label: 'Material Color Name', w: 140 },
  { key: 'cuttableWidth', label: 'Cuttable Width', w: 110 },
  { key: 'consumption', label: 'Consumption (per pc)', w: 120, ro: true },
  { key: 'wastage', label: 'Wastage %', type: 'number', max: 100, w: 85 },
  { key: 'size', label: 'Size', w: 90 },
  { key: 'unit', label: 'Unit', type: 'select', options: UNITS, w: 85, required: true },
  { key: 'supplier', label: 'Supplier', w: 140 },
  { key: 'countryOrigin', label: 'Country Origin', w: 120 },
];

const PRICE_IDX = COLS.length; // data-cell column index of Unit Price
const keyOf = (c) => (c === PRICE_IDX ? 'unitPrice' : COLS[c]?.key);

const CALC_COLS = ['Required Qty', 'Ordered Qty', 'Remaining Qty'];
const SL_W = 36;
const CALC_W = 96;
const PRICE_W = 100;
const TOTAL_W = 110;
const ACTION_W = 32;

// Stored status -> label shown to the user.
const STATUS_LABEL = { Sales: 'Drafted', CAD: 'Sent to CAD', 'Sales Review': 'CAD Returned' };
const STATUS_ORDER = ['Sales', 'CAD', 'Sales Review'];
const statusLabel = (s) => STATUS_LABEL[s] || s;
const STATUS_CLS = {
  Sales: 'border-zinc-300 bg-zinc-50 text-zinc-700',
  CAD: 'border-amber-300 bg-amber-50 text-amber-800',
  'Sales Review': 'border-indigo-300 bg-indigo-50 text-indigo-800',
};
const lastUpdate = (b) => b.cadCompletedAt || b.sentToCadAt || null;

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const decimalOnly = (v) => {
  const s = String(v).replace(/[^0-9.]/g, '');
  const i = s.indexOf('.');
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '');
};
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtMoney = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const supplyLabel = (s) => (s.supplyMethod === 'Other' ? s.supplyMethodOther || 'Other' : s.supplyMethod || '—');
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });

const emptyRow = (category) => ({
  category,
  ...Object.fromEntries(COLS.filter((c) => !c.auto).map((c) => [c.key, (c.key === 'wastage' || c.key === 'consumption') ? '' : (c.type === 'number' || c.ro ? 0 : '')])),
  unitPrice: 0,
});

/** Total Price = Unit Price x (consumption x BOM qty). Before CAD enters the consumption: Unit Price x BOM qty. */
const priceOf = (row, bomQty) => {
  const consumption = Number(row.consumption) || 0;
  const wastage = Number(row.wastage) || 0;
  const units = consumption > 0 ? consumption * bomQty * (1 + wastage / 100) : bomQty;
  return (Number(row.unitPrice) || 0) * units;
};

// Info card content: groups of label / value rows (style no, model, season and color are shown in the top strip).
const infoGroups = (s) => [
  {
    title: 'Style',
    rows: [
      ['Customer', s.customer],
      ['Brand', s.brandName],
      ['Product type', s.productType],
      ['Supply method', supplyLabel(s)],
    ],
  },
  {
    title: 'Order',
    rows: [
      ['Total order qty', `${fmtQty(s.totalOrderQty)} pcs`],
      ['Selection qty', s.selectionQty ? fmtQty(s.selectionQty) : '—'],
      ['Component stock', s.componentStockQty === null || s.componentStockQty === undefined ? '—' : fmtQty(s.componentStockQty)],
      ['FG stock', s.fgStockQty === null || s.fgStockQty === undefined ? '—' : fmtQty(s.fgStockQty)],
    ],
  },
  {
    title: 'Value',
    rows: [
      ['FOB (per pcs)', fmtMoney(s.fob)],
      ['Total FOB', fmtMoney(s.totalFob)],
      ['By date', fmtDate(s.byDate)],
      ['Registered by', s.registeredBy?.username],
    ],
  },
];

/* ---------- custom horizontal scroller ---------- */
// The native scrollbar is hidden. A styled bar (arrows + draggable thumb) sticks to the bottom of the screen.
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

function InfoCard({ style: s, bom }) {
  const ident = [
    ['Style no', s.styleNo],
    ['Model', s.modelCode],
    ['Season', s.season],
    ['Color', s.colorName],
  ];
  return (
    <section className="mb-2 overflow-hidden rounded-md border border-zinc-300 bg-white">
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
          <p className="text-xs text-teal-800">{bom ? bom.bomNo : 'BOM quantity basis'}</p>
          <p className="text-2xl font-semibold tabular-nums text-teal-900">{bom ? fmtQty(bom.qty) : '—'}</p>
          <p className="text-xs text-zinc-500">pcs, this BOM</p>
        </div>
      </div>

      <div className="grid divide-zinc-200 md:grid-cols-2 md:divide-x xl:grid-cols-3">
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
            {group.title === 'Order' ? (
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

function BookingBom({ user }) {
  const [styles, setStyles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [styleId, setStyleId] = useState(null);
  const [bomId, setBomId] = useState(null);
  const [rows, setRows] = useState([]); // flat list, each row carries its category
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [newQty, setNewQty] = useState('');
  const [newBom, setNewBom] = useState(false);
  const [act, setAct] = useState(null); // cell that shows the fill handle
  const [statusFilter, setStatusFilter] = useState('All');
  const [listQuery, setListQuery] = useState('');
  const [devOpen, setDevOpen] = useState(false); // Development BOM import dialog
  const [devRows, setDevRows] = useState([]);
  const [devPicked, setDevPicked] = useState([]); // keys of the selected Development BOM rows
  const [devLoading, setDevLoading] = useState(false);
  const autoOpened = useRef(false);
  const editorRef = useRef(null);
  const hist = useRef([]); // undo history: one snapshot per change

  const style = useMemo(() => styles.find((s) => s.id === styleId) || null, [styles, styleId]);
  const bom = useMemo(() => style?.boms.find((b) => b.bomId === bomId) || null, [style, bomId]);
  // Editable by Sales while Drafted or CAD Returned. Locked while it is with CAD.
  const canEdit = Boolean(bom) && bom.status !== 'CAD';

  // Every BOM of every style, newest activity first.
  const allBoms = useMemo(
    () =>
      styles
        .flatMap((s) => s.boms.map((b) => ({ s, b })))
        .sort((x, y) => new Date(lastUpdate(y.b) || 0) - new Date(lastUpdate(x.b) || 0)),
    [styles]
  );
  const counts = useMemo(() => {
    const c = { All: allBoms.length };
    STATUS_ORDER.forEach((k) => (c[k] = allBoms.filter((x) => x.b.status === k).length));
    return c;
  }, [allBoms]);
  const lq = listQuery.trim().toLowerCase();
  const listed = allBoms.filter(
    ({ s, b }) =>
      (statusFilter === 'All' || b.status === statusFilter) &&
      (!lq || [b.bomNo, s.styleNo, s.modelCode, s.customer, s.season, s.colorName].some((v) => (v || '').toLowerCase().includes(lq)))
  );
  const bomQty = Number(bom?.qty) || 0;
  const isFirstBom = Boolean(style && bom && style.boms.length > 0 && style.boms[0].bomId === bom.bomId);
  const consumptionEditable = Boolean(canEdit && !isFirstBom);

  const isDup = (row) => Boolean(row.articleCode?.trim()) && rows.some((x) => x !== row && x.articleCode?.trim().toLowerCase() === row.articleCode.trim().toLowerCase());
  const requiredOf = (row) => round3((Number(row.consumption) || 0) * bomQty * (1 + (Number(row.wastage) || 0) / 100));
  const totalPrice = useMemo(() => rows.reduce((n, r) => n + priceOf(r, bomQty), 0), [rows, bomQty]);
  const autoValue = (key) => (key === 'styleNo' ? style?.styleNo : style?.modelCode) || '';

  const tableWidth =
    SL_W + COLS.reduce((n, c) => n + c.w, 0) + CALC_COLS.length * CALC_W + PRICE_W + TOTAL_W + (canEdit ? ACTION_W : 0);

  /* ---------- load ---------- */
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API}/sales/booking`, { headers: authHeaders(user) });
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

  const loadRows = (b) => {
    hist.current = [];
    setRows(b ? b.rows.map((r) => ({ ...r })) : []);
  };

  const confirmDiscard = () => !dirty || window.confirm('You have unsaved BOM changes. Discard them?');

  const chooseStyle = (s) => {
    if (!confirmDiscard()) return;
    const b = s.boms[0] || null;
    setStyleId(s.id);
    setBomId(b ? b.bomId : null);
    loadRows(b);
    setDirty(false);
    setMessage(null);
    setQuery('');
    // The first BOM takes the Total order qty / CPT booked qty of the style.
    setNewBom(!b);
    setNewQty(!b && s.totalOrderQty ? String(s.totalOrderQty) : '');
  };

  // Coming from the Style List (?style=<id>): open that style automatically.
  useEffect(() => {
    if (autoOpened.current || loading || styles.length === 0) return;
    autoOpened.current = true;
    const id = new URLSearchParams(window.location.search).get('style');
    const s = id ? styles.find((x) => x.id === id) : null;
    if (s) chooseStyle(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, styles]);

  const chooseBom = (id) => {
    if (id === bomId || !confirmDiscard()) return;
    const b = style.boms.find((x) => x.bomId === id) || null;
    setBomId(b ? b.bomId : null);
    loadRows(b);
    setDirty(false);
    setMessage(null);
  };

  const q = query.trim().toLowerCase();
  const results = q
    ? styles
        .filter((s) => [s.styleNo, s.modelCode, s.customer, s.brandName, s.season, s.colorName, s.productType].some((v) => (v || '').toLowerCase().includes(q)))
        .slice(0, 8)
    : [];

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
  const addRow = (cat) => edit((rs) => [...rs, emptyRow(cat)]);
  const removeRow = (i) => edit((rs) => rs.filter((_, idx) => idx !== i));
  const revert = () => {
    loadRows(bom);
    setDirty(false);
    setMessage(null);
  };

  /* ---------- Excel fill handle: drag the small square down to copy the cell value ---------- */
  // The whole drag is ONE undo step. Supplier / Unit of rows already on a PO are skipped.
  const startFill = (e, ci, cat, r, c) => {
    e.preventDefault();
    const base = rows;
    const key = keyOf(c);
    const idxs = base.map((x, i) => (x.category === cat ? i : -1)).filter((i) => i >= 0);
    const v = base[idxs[r]][key];
    hist.current = [...hist.current.slice(-99), base];
    const move = (ev) => {
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('td')?.querySelector('[data-cell]');
      const [tc, tr, tk] = (t?.dataset.cell || '').split('-').map(Number);
      if (tc !== ci || tk !== c || !(tr > r)) return;
      setRows(
        base.map((x, i) => {
          const n = idxs.indexOf(i);
          return n > r && n <= tr && !((x.orderedQty > 0 || x.bookedQty > 0) && ['supplier', 'unit', 'articleCode'].includes(key)) ? { ...x, [key]: v } : x;
        })
      );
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

  // Paste a block of cells copied from Excel. Style, Model and Consumption are skipped. Unit Price is only filled when you paste into it.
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
          next.push(emptyRow(cat));
          gi = next.length - 1;
          idxs.push(gi);
        }
        line.forEach((val, dc) => {
          const v = val.trim();
          if (c + dc === PRICE_IDX) {
            next[gi].unitPrice = Math.max(0, Number(v.replace(/[$,]/g, '')) || 0);
            return;
          }
          const col = COLS[c + dc];
          if (!col || col.auto || (col.ro && !(col.key === 'consumption' && !isFirstBom))) return;
          if (col.key === 'consumption') {
            next[gi].consumption = decimalOnly(v);
            return;
          }
          next[gi][col.key] = col.type === 'number' ? Number(v) || 0 : col.type === 'select' ? col.options.find((o) => o.toLowerCase() === v.toLowerCase()) || '' : v;
        });
      });
      return next;
    });
  };

  /* ---------- save the material rows + unit prices ---------- */
  const validate = () => {
    for (const cat of CATEGORIES) {
      const list = rows.filter((r) => r.category === cat);
      for (let n = 0; n < list.length; n++) {
        const missing = COLS.find((c) => c.required && !String(list[n][c.key] ?? '').trim());
        if (missing) return `${cat} row ${n + 1}: ${missing.label} is required.`;
        const w = Number(list[n].wastage);
        if (Number.isNaN(w) || w < 0 || w > 100) return `${cat} row ${n + 1}: Wastage % must be between 0 and 100.`;
        if (isDup(list[n])) return `${cat} row ${n + 1}: Article Code "${list[n].articleCode}" is already used in another row.`;
        if (!(Number(list[n].unitPrice) >= 0)) return `${cat} row ${n + 1}: Unit price cannot be negative.`;
      }
    }
    return null;
  };

  const replaceBom = (updated) => {
    setStyles((prev) =>
      prev.map((s) => (s.id !== style.id ? s : { ...s, boms: s.boms.map((b) => (b.bomId === updated.bomId ? updated : b)) }))
    );
    loadRows(updated);
    setDirty(false);
  };

  const save = async () => {
    if (!bom) return;
    const problem = validate();
    if (problem) return setMessage({ type: 'error', text: problem });
    setSaving(true);
    setMessage(null);
    try {
      const sorted = rows
        .map((r) => ({ ...r, wastage: Number(r.wastage) || 0, consumption: r.consumption === '' ? 0 : Number(r.consumption) || 0, unitPrice: Number(r.unitPrice) || 0 }))
        .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
      const res = await fetch(`${API}/sales/boms/${bom.bomId}`, {
        method: 'PUT',
        headers: { ...authHeaders(user), 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: sorted }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not save the BOM.');
      replaceBom(data.bom);
      setMessage({ type: 'ok', text: `${data.bom.bomNo} saved: ${data.bom.rows.length} material rows, total ${fmtMoney(data.bom.totalPrice)}.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  /* ---------- CAD Proceed ---------- */
  const sendToCad = async () => {
    if (!bom) return;
    if (dirty) return setMessage({ type: 'error', text: 'Save the BOM first, then select CAD Proceed.' });
    if (!rows.length || rows.some(isDup)) return setMessage({ type: 'error', text: rows.length ? 'Remove the duplicate Article Codes before you send the BOM to CAD.' : 'Add at least one material before you send the BOM to CAD.' });
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/sales/boms/${bom.bomId}/cad`, { method: 'PATCH', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not send the BOM to CAD.');
      replaceBom(data.bom);
      setMessage({ type: 'ok', text: `${data.bom.bomNo} sent to CAD. It is now on the CAD page, and this BOM is locked for Sales.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- open any BOM from the list ---------- */
  const openBom = (s, b) => {
    if (b.bomId === bomId) {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (!confirmDiscard()) return;
    setStyleId(s.id);
    setBomId(b.bomId);
    loadRows(b);
    setDirty(false);
    setMessage(null);
    setNewBom(false);
    setTimeout(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  /* ---------- create another BOM for the same style ---------- */
  const createBom = async (e) => {
    e.preventDefault();
    if (!style) return;
    const qty = Number(newQty);
    if (!Number.isFinite(qty) || qty < 1) return setMessage({ type: 'error', text: 'BOM quantity must be at least 1.' });
    if (!confirmDiscard()) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/sales/boms`, {
        method: 'POST',
        headers: { ...authHeaders(user), 'Content-Type': 'application/json' },
        body: JSON.stringify({ styleId: style.id, qty }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not create the BOM.');
      setStyles((prev) => prev.map((s) => (s.id === style.id ? { ...s, boms: [...s.boms, data.bom] } : s)));
      setBomId(data.bom.bomId);
      loadRows(data.bom);
      setDirty(false);
      setNewQty('');
      setNewBom(false);
      setMessage({ type: 'ok', text: `${data.bom.bomNo} created with ${fmtQty(data.bom.qty)} pcs. Add the materials now.` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- delete a BOM ---------- */
  const deleteBom = async () => {
    if (!bom) return;
    if (!window.confirm(`Delete ${bom.bomNo} (${fmtQty(bom.qty)} pcs)?\n\nAll its materials will be removed. This cannot be undone.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${API}/sales/boms/${bom.bomId}`, { method: 'DELETE', headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not delete the BOM.');
      const left = style.boms.filter((b) => b.bomId !== bom.bomId);
      setStyles((prev) => prev.map((s) => (s.id === style.id ? { ...s, boms: left } : s)));
      setBomId(left[0]?.bomId || null);
      loadRows(left[0] || null);
      setDirty(false);
      setMessage({ type: 'ok', text: `${bom.bomNo} deleted.` });
    } catch (err) {
      window.alert(err.message);
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- import the materials of the Development BOM ---------- */
  const openDevBom = async () => {
    if (!style) return;
    setDevOpen(true);
    setDevLoading(true);
    setDevRows([]);
    setDevPicked([]);
    setMessage(null);
    try {
      const qs = new URLSearchParams({ styleNo: style.styleNo, modelCode: style.modelCode, season: style.season });
      const res = await fetch(`${API}/sales/boms/dev-materials?${qs}`, { headers: authHeaders(user) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Could not load the Development BOM.');
      setDevRows(data.materials || []);
      setDevPicked((data.materials || []).map((r) => r.key));
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
      setDevOpen(false);
    } finally {
      setDevLoading(false);
    }
  };

  const toggleDev = (key) => setDevPicked((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const allDevPicked = devRows.length > 0 && devPicked.length === devRows.length;

  const importDev = () => {
    const picked = devRows.filter((r) => devPicked.includes(r.key));
    if (!picked.length) return;
    edit((rs) => [
      ...rs,
      ...picked.map((r) => ({
        category: r.category,
        materialName: r.materialName,
        materialModelCode: r.materialModelCode,
        materialDescription: r.materialDescription,
        articleCode: r.articleCode,
        materialColorName: r.materialColorName,
        cuttableWidth: r.cuttableWidth,
        consumption: '', // the CAD team enters the consumption on the first BOM; editable on later BOMs
        wastage: r.wastage === 0 ? '' : r.wastage,
        size: r.size,
        unit: r.unit,
        supplier: r.supplier,
        countryOrigin: r.countryOrigin,
        unitPrice: 0,
      })),
    ]);
    setDevOpen(false);
    setMessage({
      type: 'ok',
      text: `${picked.length} material row${picked.length === 1 ? '' : 's'} imported from the Development BOM. Enter the unit prices, then Save BOM.`,
    });
  };

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">Booking / BOM Management</h2>

      {/* Search */}
      <div className="relative my-2 max-w-xl">
        <Search className="absolute left-2.5 top-1.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={loading}
          aria-label="Search sales style"
          placeholder={loading ? 'Loading styles…' : 'Search style no, model code, season, color, customer, brand'}
          className={`${inputCls} pl-8`}
        />
        {q ? (
          <ul className="absolute z-30 mt-1 w-full divide-y divide-zinc-200 rounded-md border border-zinc-300 bg-white shadow-sm">
            {results.length === 0 ? (
              <li className="px-3 py-2 text-xs text-zinc-500">No styles match your search.</li>
            ) : (
              results.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => chooseStyle(s)} className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-zinc-50 ${focus}`}>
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

      {/* All BOMs: click one to open its full BOM table */}
      <section className="mb-3 rounded-md border border-zinc-300 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-3 py-2">
          <h3 className="text-sm font-semibold">All BOMs</h3>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter BOMs by status">
            {['All', ...STATUS_ORDER].map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                aria-pressed={statusFilter === k}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium ${focus} ${
                  statusFilter === k ? 'border-teal-700 bg-teal-50 text-teal-800' : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {k === 'All' ? 'All' : statusLabel(k)} <span className="tabular-nums text-zinc-500">({counts[k] ?? 0})</span>
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-1.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
            <input value={listQuery} onChange={(e) => setListQuery(e.target.value)} placeholder="Search BOM no, style, customer" aria-label="Search BOMs" className={`${inputCls} pl-8`} />
          </div>
        </div>
        <div className="max-h-[34vh] overflow-auto">
          <table className="w-full min-w-[1000px] text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1.5 font-medium">BOM no</th>
                <th className="px-2 py-1.5 font-medium">Style / Model</th>
                <th className="px-2 py-1.5 font-medium">Season</th>
                <th className="px-2 py-1.5 font-medium">Customer</th>
                <th className="px-2 py-1.5 text-right font-medium">BOM qty</th>
                <th className="px-2 py-1.5 text-right font-medium">Rows</th>
                <th className="px-2 py-1.5 text-right font-medium">Total price</th>
                <th className="px-2 py-1.5 font-medium">Status</th>
                <th className="px-2 py-1.5 font-medium">Last update</th>
                <th className="px-2 py-1.5 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 tabular-nums">
              {loading ? (
                <tr><td colSpan={10} className="px-3 py-6 text-center text-zinc-500">Loading BOMs…</td></tr>
              ) : listed.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-6 text-center text-zinc-500">
                    {allBoms.length === 0 ? 'No BOM yet. Search a style above and create its first BOM.' : 'No BOM matches this filter.'}
                  </td>
                </tr>
              ) : (
                listed.map(({ s, b }) => (
                  <tr
                    key={b.bomId}
                    onClick={() => openBom(s, b)}
                    className={`cursor-pointer ${b.bomId === bomId ? 'bg-teal-50/60' : 'hover:bg-zinc-50'}`}
                  >
                    <td className="whitespace-nowrap px-2 py-1 font-semibold">{b.bomNo}</td>
                    <td className="whitespace-nowrap px-2 py-1">{s.styleNo} / {s.modelCode}</td>
                    <td className="whitespace-nowrap px-2 py-1">{s.season}</td>
                    <td className="whitespace-nowrap px-2 py-1">{s.customer}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">{fmtQty(b.qty)}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">{b.rows.length}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right font-semibold text-teal-800">{fmtMoney(b.totalPrice)}</td>
                    <td className="whitespace-nowrap px-2 py-1">
                      <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_CLS[b.status] || STATUS_CLS.Sales}`}>{statusLabel(b.status)}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-zinc-600">
                      {fmtDate(lastUpdate(b))}
                      {b.status === 'Sales Review' && b.cadBy?.username ? <span className="text-zinc-400"> · by {b.cadBy.username}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1">
                      <button type="button" onClick={(e) => { e.stopPropagation(); openBom(s, b); }} className={`${btnSecondary} py-0.5`} aria-label={`Open ${b.bomNo}`}>
                        {b.bomId === bomId ? 'Opened' : 'Open BOM'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {!style ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
          {loading
            ? 'Loading styles…'
            : styles.length === 0
              ? 'No styles yet. Register a style in the Style List page first.'
              : 'Search and select a style to start its BOMs.'}
        </div>
      ) : (
        <>
          <div ref={editorRef} className="scroll-mt-2">
            <InfoCard style={style} bom={bom} />
          </div>

          {/* BOMs of this style */}
          <section className="mb-2 rounded-md border border-zinc-300 bg-white p-2">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <h4 className="text-xs font-semibold">BOMs of this style</h4>
              <span className="text-[11px] text-zinc-500">Each BOM has its own number and quantity.</span>
              <button type="button" onClick={() => setNewBom((v) => { const next = !v; if (next && style.boms.length === 0) setNewQty(style.totalOrderQty ? String(style.totalOrderQty) : ''); return next; })} className={`${btnSecondary} ml-auto py-0.5`}>
                <span className="inline-flex items-center gap-1">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" /> New BOM
                </span>
              </button>
            </div>

            {newBom ? (
              <form onSubmit={createBom} className="mb-2 flex flex-wrap items-end gap-2 rounded-md border border-zinc-300 bg-zinc-50 p-2">
                <div>
                  <label className="mb-0.5 block text-[11px] font-medium text-zinc-700">BOM quantity (pcs)</label>
                  <input type="number" min={1} value={newQty} onChange={(e) => setNewQty(e.target.value)} placeholder="e.g. 100000" className={`${inputCls} w-40 tabular-nums`} />
                </div>
                <p className="text-[11px] text-zinc-500">
                  {style.boms.length === 0 ? 'First BOM: quantity is the Total order qty / CPT booked qty from the Style List. ' : ''}
                  Number is automatic: BOM-{style.styleNo}-{String(style.season || '').replace(/\s+/g, '-')}-NN
                </p>
                <div className="ml-auto flex gap-2">
                  <button type="button" onClick={() => setNewBom(false)} className={btnSecondary}>Cancel</button>
                  <button type="submit" disabled={busy} className={btnPrimary}>{busy ? 'Creating…' : 'Create BOM'}</button>
                </div>
              </form>
            ) : null}

            {style.boms.length === 0 ? (
              <p className="rounded-md border border-dashed border-zinc-300 bg-zinc-50 px-3 py-3 text-center text-xs text-zinc-500">
                This style has no BOM yet. Select New BOM to add the first one.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {style.boms.map((b) => (
                  <button
                    key={b.bomId}
                    type="button"
                    onClick={() => chooseBom(b.bomId)}
                    aria-pressed={b.bomId === bomId}
                    className={`rounded-md border px-3 py-1.5 text-left text-xs ${b.bomId === bomId ? 'border-teal-700 bg-teal-50' : 'border-zinc-300 bg-white hover:bg-zinc-50'} ${focus}`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-semibold">{b.bomNo}</span>
                      <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_CLS[b.status] || 'border-zinc-300 bg-zinc-50 text-zinc-600'}`}>{statusLabel(b.status)}</span>
                    </span>
                    <span className="mt-0.5 block tabular-nums text-zinc-600">
                      {fmtQty(b.qty)} pcs · {b.rows.length} rows · {fmtMoney(b.totalPrice)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {!bom ? (
            <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
              Create a BOM above to add the materials.
            </div>
          ) : (
            <>
              {/* Toolbar */}
              <div className="sticky top-0 z-20 mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-300 bg-white px-3 py-1">
                <p className="text-xs text-zinc-500">
                  <span className="font-semibold text-zinc-900">{bom.bomNo}</span> · {fmtQty(bom.qty)} pcs ·{' '}
                  <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_CLS[bom.status]}`}>{statusLabel(bom.status)}</span> ·{' '}
                  <span className="tabular-nums">{rows.length}</span> rows · total{' '}
                  <span className="font-semibold tabular-nums text-teal-800">{fmtMoney(totalPrice)}</span>
                  {rows.some(isDup) ? <b className="text-red-700"> · Duplicate Article Code (red cells)</b> : dirty ? ' · unsaved changes' : ''}
                  {!canEdit ? ' · view only, with CAD' : ' · Enter/↑↓ move, Ctrl+Z undo, drag the corner square to fill, paste from Excel works'}
                </p>
                {canEdit ? (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={openDevBom} disabled={busy || saving} className={btnSecondary} title="Copy the material rows of the Development BOM into this BOM">
                      <span className="inline-flex items-center gap-1.5">
                        <FileDown className="h-3.5 w-3.5" aria-hidden="true" /> From Development BOM
                      </span>
                    </button>
                    <button type="button" onClick={deleteBom} disabled={busy || saving} className={btnDanger}>
                      <span className="inline-flex items-center gap-1.5">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete BOM
                      </span>
                    </button>
                    <button type="button" onClick={revert} disabled={!dirty || saving} className={btnSecondary}>Revert</button>
                    <button type="button" onClick={save} disabled={!dirty || saving || busy} className={btnPrimary}>
                      <span className="inline-flex items-center gap-1.5">
                        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                        {saving ? 'Saving…' : 'Save BOM'}
                      </span>
                    </button>
                    <button type="button" onClick={sendToCad} disabled={saving || busy || !rows.length} className={btnPrimary} title="Send this BOM to the CAD page">
                      <span className="inline-flex items-center gap-1.5">
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                        CAD Proceed
                      </span>
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-amber-800">This BOM is with CAD. It comes back here after CAD proceeds to Sales.</span>
                )}
              </div>

              <p className="mb-1.5 text-[11px] text-zinc-500">
                Required Qty = consumption × BOM qty × (1 + wastage %). Consumption is entered by the CAD team, so Required Qty shows 0 until CAD proceeds.
                Total price = unit price × BOM qty, then unit price × consumption × BOM qty after CAD.
              </p>

              {/* ONE custom scroller for every category. */}
              <HScroll>
                <div id="bom-tables" className="w-max min-w-full">
                  {CATEGORIES.map((cat, ci) => {
                    const items = rows.map((row, i) => ({ row, i })).filter((x) => x.row.category === cat);
                    return (
                      <section key={cat} className={ci > 0 ? 'border-t border-zinc-300' : ''}>
                        <div className="border-b border-zinc-300 bg-zinc-50 py-0.5">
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
                            <col style={{ width: PRICE_W }} />
                            <col style={{ width: TOTAL_W }} />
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
                              {CALC_COLS.map((label) => <th key={label} className={th}>{label}</th>)}
                              <th className={thPrice}>Unit Price ($)</th>
                              <th className={thPrice}>Total Price ($)</th>
                              {canEdit ? <th className={th} /> : null}
                            </tr>
                          </thead>
                          <tbody>
                            {items.length === 0 ? (
                              <tr>
                                <td colSpan={1 + COLS.length + CALC_COLS.length + 2 + (canEdit ? 1 : 0)} className="border border-zinc-300 px-3 py-1 text-xs text-zinc-500">
                                  <span className="sticky left-3">No {cat} rows.{canEdit ? ' Add a row or paste cells from Excel.' : ''}</span>
                                </td>
                              </tr>
                            ) : (
                              items.map(({ row, i }, r) => {
                                const required = requiredOf(row);
                                const ordered = Number(row.orderedQty) || 0;
                                const remaining = round3(required - ordered - (Number(row.bookedQty) || 0));
                                const locked = ordered > 0 || Number(row.bookedQty) > 0; // on a PO or booked from stock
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
                                      if (c.ro && !(c.key === 'consumption' && consumptionEditable)) {
                                        return (
                                          <td key={c.key} className={roCell} title="Entered by the CAD team">
                                            {Number(row[c.key]) > 0 ? fmtQty(row[c.key]) : <span className="text-zinc-400">—</span>}
                                          </td>
                                        );
                                      }
                                      if (c.key === 'consumption' && consumptionEditable) {
                                        return (
                                          <td key={c.key} className={`${td} relative`}>
                                            <input
                                              data-cell={`${ci}-${r}-${k}`}
                                              type="text"
                                              inputMode="decimal"
                                              value={row.consumption === 0 ? '' : (row.consumption ?? '')}
                                              onChange={(e) => setCell(i, 'consumption', decimalOnly(e.target.value))}
                                              onKeyDown={(e) => onKey(e, ci, r, k)}
                                              onFocus={() => setAct(`${ci}-${r}-${k}`)}
                                              onPaste={(e) => onPaste(e, cat, r, k)}
                                              disabled={!canEdit}
                                              aria-label={`Consumption ${cat} row ${r + 1}`}
                                              className={`${cell} text-right tabular-nums`}
                                            />
                                            {canEdit && act === `${ci}-${r}-${k}` ? (
                                              <span onPointerDown={(e) => startFill(e, ci, cat, r, k)} title="Drag down to fill" className="absolute -bottom-0.5 -right-0.5 z-10 h-2 w-2 cursor-crosshair bg-teal-700" />
                                            ) : null}
                                          </td>
                                        );
                                      }
                                      const num = c.type === 'number';
                                      const common = {
                                        'data-cell': `${ci}-${r}-${k}`,
                                        'aria-label': `${c.label} ${cat} row ${r + 1}`,
                                        value: (c.key === 'wastage' && (row[c.key] === 0 || row[c.key] === '0')) ? '' : (row[c.key] ?? ''),
                                        onChange: (e) => setCell(i, c.key, e.target.value),
                                        onKeyDown: (e) => onKey(e, ci, r, k),
                                        onFocus: () => setAct(`${ci}-${r}-${k}`),
                                        // supplier and unit are frozen once the material is on a PO
                                        disabled: !canEdit || (locked && ['supplier', 'unit', 'articleCode'].includes(c.key)),
                                        className: `${cell} ${num ? 'text-right tabular-nums' : ''} ${c.key === 'articleCode' && isDup(row) ? '!bg-red-100 !text-red-700' : ''}`,
                                      };
                                      return (
                                        <td key={c.key} className={`${td} relative`}>
                                          {c.type === 'select' ? (
                                            <select {...common}>
                                              <option value="" />
                                              {c.options.map((o) => <option key={o}>{o}</option>)}
                                            </select>
                                          ) : (
                                            <input {...common} type={num ? 'number' : 'text'} min={num ? 0 : undefined} max={num ? c.max : undefined} step={num ? 'any' : undefined} onPaste={(e) => onPaste(e, cat, r, k)} />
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
                                    <td className={`${td} relative`}>
                                      <input
                                        data-cell={`${ci}-${r}-${PRICE_IDX}`}
                                        type="number"
                                        min={0}
                                        step="0.01"
                                        value={row.unitPrice ?? 0}
                                        onChange={(e) => setCell(i, 'unitPrice', e.target.value)}
                                        onKeyDown={(e) => onKey(e, ci, r, PRICE_IDX)}
                                        onFocus={() => setAct(`${ci}-${r}-${PRICE_IDX}`)}
                                        onPaste={(e) => onPaste(e, cat, r, PRICE_IDX)}
                                        disabled={!canEdit}
                                        aria-label={`Unit price ${cat} row ${r + 1}`}
                                        className={`${cell} text-right tabular-nums`}
                                      />
                                      {canEdit && act === `${ci}-${r}-${PRICE_IDX}` ? (
                                        <span onPointerDown={(e) => startFill(e, ci, cat, r, PRICE_IDX)} title="Drag down to fill" className="absolute -bottom-0.5 -right-0.5 z-10 h-2 w-2 cursor-crosshair bg-teal-700" />
                                      ) : null}
                                    </td>
                                    <td className={`${calcCell} font-semibold text-teal-800`}>{fmtMoney(priceOf(row, bomQty))}</td>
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
            </>
          )}
        </>
      )}

      {devOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="dev-bom-title">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-md border border-zinc-300 bg-white shadow-xl">
            <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5">
              <div>
                <h3 id="dev-bom-title" className="text-sm font-semibold">
                  Materials of the Development BOM
                </h3>
                <p className="text-[11px] text-zinc-500">
                  {style ? `${style.styleNo} / ${style.modelCode} · ${style.season}` : ''} · select the rows to import
                </p>
              </div>
              <button type="button" onClick={() => setDevOpen(false)} aria-label="Close" className={`rounded-md p-1 text-zinc-500 hover:bg-zinc-100 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full min-w-[1100px] text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500">
                  <tr>
                    <th className="px-2 py-1.5">
                      <input
                        type="checkbox"
                        checked={allDevPicked}
                        onChange={() => setDevPicked(allDevPicked ? [] : devRows.map((r) => r.key))}
                        aria-label="Select all materials"
                      />
                    </th>
                    {['Category', 'Material Name', 'Model Code', 'Description', 'Article Code', 'Color', 'Cuttable Width', 'Wastage %', 'Size', 'Unit', 'Supplier', 'Country Origin'].map((h) => (
                      <th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200">
                  {devLoading ? (
                    <tr><td colSpan={13} className="px-3 py-6 text-center text-zinc-500">Loading the Development BOM…</td></tr>
                  ) : devRows.length === 0 ? (
                    <tr><td colSpan={13} className="px-3 py-6 text-center text-zinc-500">This style has no Development BOM materials yet.</td></tr>
                  ) : (
                    devRows.map((r) => (
                      <tr key={r.key} className="hover:bg-zinc-50">
                        <td className="px-2 py-1">
                          <input type="checkbox" checked={devPicked.includes(r.key)} onChange={() => toggleDev(r.key)} aria-label={`Select ${r.materialName}`} />
                        </td>
                        <td className="whitespace-nowrap px-2 py-1">{r.category}</td>
                        <td className="px-2 py-1 font-medium text-zinc-900">{r.materialName}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.materialModelCode || '—'}</td>
                        <td className="min-w-[180px] px-2 py-1">{r.materialDescription || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.articleCode || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.materialColorName || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.cuttableWidth || '—'}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{r.wastage}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.size || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.unit}</td>
                        <td className="px-2 py-1">{r.supplier || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1">{r.countryOrigin || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-2.5">
              <p className="text-[11px] text-zinc-500">
                {devPicked.length} of {devRows.length} rows selected. Consumption stays empty until CAD enters it.
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setDevOpen(false)} className={btnSecondary}>Cancel</button>
                <button type="button" onClick={importDev} disabled={!devPicked.length} className={btnPrimary}>
                  Import {devPicked.length || ''} row{devPicked.length === 1 ? '' : 's'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function BookingBomPage() {
  return <AppShell>{({ user }) => <BookingBom user={user} />}</AppShell>;
}