// frontend/app/(MC-Pages)/mc-purchase-order/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Plus, Save, Search, X } from 'lucide-react';
import AppShell, { API_URL, isAdminUser } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50 disabled:text-zinc-500';
const btnSecondary = `rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnSmall = `rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus}`;
const btnDanger = `rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`;
const btnPrimary = `rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const th = 'border-b border-r border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-center font-semibold whitespace-nowrap';
const td = 'h-[22px] max-w-[160px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-r border-zinc-300 px-1.5 py-0.5 align-middle';
const thead = 'sticky top-0 z-10 border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const labelCls = 'mb-0.5 block text-xs font-medium text-zinc-700';
const cellInput = 'h-[19px] w-[72px] border border-zinc-300 bg-white px-1 text-right text-[11px] tabular-nums outline-none focus:border-teal-700 disabled:bg-zinc-50 disabled:text-zinc-500';

const API = `${API_URL}/api`;

const SHIPPING_TERMS = ['EXW', 'FOB', 'CFR', 'CIF', 'CPT', 'C&F'];
const PAYMENT_TERMS = ['BP', 'FOC', 'Cancel', 'LC 30', 'LC 45', 'LC 60', 'LC 90', 'LC Sight', 'SC 15', 'SC 30', 'SC 45', 'SC 60', 'SC 90', 'TT 120', 'TT 30', 'TT 60', 'TT 90', 'TT AD'];

const EPS = 0.0005;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—';
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtMoney = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const decimalOnly = (v) => {
  const s = String(v).replace(/[^0-9.]/g, '');
  const i = s.indexOf('.');
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '');
};
const groupKey = (g) => `${g.styleNo}|${g.modelCode}|${g.season}|${g.bomId || ''}`;
const poolKey = (g, it) => `${String(g.styleNo || '').trim().toUpperCase()}|${String(g.modelCode || '').trim().toUpperCase()}|${String(g.season || '').trim().toUpperCase()}|${String(it.articleCode || '').trim().toUpperCase()}`;
const eq = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
// Received = valid (not voided) receipts of the Material Receiving Store.
const receivedOf = (po, rowId) => round3((po.receipts || []).reduce((n, r) => (r.rowId === rowId && !r.voided ? n + r.qty : n), 0));

// Enter / ArrowDown = next row, ArrowUp = previous row (also stops Enter from submitting the PO)
const moveRow = (e) => {
  if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const list = [...document.querySelectorAll(`input[data-nav="${e.target.dataset.nav}"]:not(:disabled)`)];
  list[list.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus();
};

/* ---------- group rows by style + model + season + BOM ---------- */
const clean = (v) => String(v || '').trim().toUpperCase();
const styleKey = (r) => [r.styleNo, r.modelCode, r.season].map(clean).join('|');
const bomKey = (r) => styleKey(r) + '|' + clean(r.bomId || r.bomNo);

// Same style stays together; inside it, each BOM stays together.
const sortByGroup = (rows, get = (r) => r) => {
  const styles = new Map();
  rows.forEach((x) => {
    const s = styleKey(get(x));
    const b = bomKey(get(x));
    if (!styles.has(s)) styles.set(s, new Map());
    const boms = styles.get(s);
    if (!boms.has(b)) boms.set(b, []);
    boms.get(b).push(x);
  });
  return [...styles.values()].flatMap((boms) => [...boms.values()].flat());
};

// Gap + title row before every new style/model/season/BOM group.
const gapRow = (rows, i, span) => {
  const r = rows[i];
  if (i > 0 && bomKey(rows[i - 1]) === bomKey(r)) return null;
  return (
    <>
      {i > 0 ? (
        <tr aria-hidden="true">
          <td colSpan={span} className="h-4 border-b border-zinc-400 bg-white p-0" />
        </tr>
      ) : null}
      <tr>
        <td colSpan={span} className="border-b border-zinc-300 bg-teal-50 py-1 text-[11px] font-semibold text-teal-900">
          <span className="sticky left-2 inline-block px-2">
            {[r.bomNo, r.styleNo && 'Style ' + r.styleNo, r.modelCode && 'Model ' + r.modelCode, r.season].filter(Boolean).join('  ·  ')}
          </span>
        </td>
      </tr>
    </>
  );
};

/* ---------- every BOM field, shown the same way in the form and in expanded POs ---------- */
const MAT_COLS = [
  { key: 'bomNo', label: 'BOM no', cls: 'whitespace-nowrap font-semibold' },
  { key: 'styleNo', label: 'Style no', cls: 'whitespace-nowrap font-semibold' },
  { key: 'modelCode', label: 'Model no', cls: 'whitespace-nowrap' },
  { key: 'season', label: 'Season', cls: 'whitespace-nowrap' },
  { key: 'category', label: 'Category', cls: 'whitespace-nowrap' },
  { key: 'gmtsModel', label: 'GMTS model' },
  { key: 'materialName', label: 'Material name' },
  { key: 'materialModelCode', label: 'Material model code' },
  { key: 'materialDescription', label: 'Material description' },
  { key: 'articleCode', label: 'Article code', cls: 'whitespace-nowrap font-semibold' },
  { key: 'materialColorName', label: 'Material color' },
  { key: 'cuttableWidth', label: 'Cuttable width' },
  { key: 'size', label: 'Size' },
  { key: 'unit', label: 'Unit' },
  { key: 'consumption', label: 'Consumption', num: true },
  { key: 'wastage', label: 'Wastage %', num: true },
  { key: 'supplier', label: 'Supplier' },
  { key: 'countryOrigin', label: 'Country origin' },
];

const matValue = (col, row) => {
  const v = row[col.key];
  if (col.num) return v === null || v === undefined ? '—' : fmtQty(v);
  return v || '—';
};

/* ---------- fields: show / freeze ---------- */
const COL_W = 110;
const DEFAULT_COLS = { show: ['styleNo', 'materialName', 'materialColorName', 'size', 'unit'], pin: ['styleNo', 'materialName'] };
const ALL_VIEW = { list: MAT_COLS, cols: { pin: [] } };

function useCols() {
  const [cols, setCols] = useState(DEFAULT_COLS);
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem('po-cols'));
      if (s?.show && s?.pin) setCols(s);
    } catch {}
  }, []);
  const update = (next) => {
    setCols(next);
    try { localStorage.setItem('po-cols', JSON.stringify(next)); } catch {}
  };
  const toggle = (kind, key) => {
    const has = cols[kind].includes(key);
    const next = { ...cols, [kind]: has ? cols[kind].filter((k) => k !== key) : [...cols[kind], key] };
    if (kind === 'pin' && !has && !next.show.includes(key)) next.show = [...next.show, key];
    if (kind === 'show' && has) next.pin = next.pin.filter((k) => k !== key);
    update(next);
  };
  const list = [
    ...cols.pin.map((k) => MAT_COLS.find((c) => c.key === k)).filter(Boolean),
    ...MAT_COLS.filter((c) => cols.show.includes(c.key) && !cols.pin.includes(c.key)),
  ];
  return { cols, list, toggle, reset: () => update(DEFAULT_COLS) };
}

const pinStyle = (i, start) => ({ position: 'sticky', left: start + i * COL_W, width: COL_W, minWidth: COL_W, maxWidth: COL_W });

const MatHead = ({ view = ALL_VIEW, start = 0 }) =>
  view.list.map((c, i) => {
    const pinned = view.cols.pin.includes(c.key);
    return (
      <th key={c.key} style={pinned ? pinStyle(i, start) : undefined} className={`${th} ${c.num ? 'text-right' : ''} ${pinned ? 'z-20 bg-zinc-100' : ''}`}>
        {c.label}
      </th>
    );
  });

const MatCells = ({ row, view = ALL_VIEW, start = 0, bg = 'bg-white' }) =>
  view.list.map((c, i) => {
    const pinned = view.cols.pin.includes(c.key);
    return (
      <td key={c.key} title={String(matValue(c, row))} style={pinned ? pinStyle(i, start) : undefined} className={`${td} ${c.num ? 'text-right' : ''} ${pinned ? `z-[1] break-words border-r border-zinc-200 ${bg}` : c.cls || ''}`}>
        {matValue(c, row)}
      </td>
    );
  });

function FieldPicker({ view }) {
  return (
    <details className="rounded-md border border-zinc-300 bg-white text-xs">
      <summary className="cursor-pointer px-3 py-1.5 font-medium text-teal-800">Fields o freeze ({view.list.length} dekhacche, {view.cols.pin.length} frozen)</summary>
      <div className="grid gap-x-6 gap-y-1 border-t border-zinc-200 px-3 py-2 sm:grid-cols-2 lg:grid-cols-3">
        {MAT_COLS.map((c) => (
          <div key={c.key} className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={view.cols.show.includes(c.key)} onChange={() => view.toggle('show', c.key)} className="accent-teal-800" />
              {c.label}
            </label>
            <button type="button" onClick={() => view.toggle('pin', c.key)} aria-pressed={view.cols.pin.includes(c.key)} className={`rounded border px-2 py-0.5 ${view.cols.pin.includes(c.key) ? 'border-teal-800 bg-teal-800 text-white' : 'border-zinc-300 text-zinc-600'}`}>
              Freeze
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={view.reset} className="px-3 pb-2 text-zinc-600 underline">Reset</button>
    </details>
  );
}

/* ---------- PO search ---------- */
const KIND_ORDER = ['PO no', 'Style no', 'Model no', 'Buyer', 'Supplier', 'Material', 'Material code', 'Article code'];

function buildIndex(pos) {
  const haystacks = new Map();
  const sugg = new Map();
  const add = (kind, value, link) => {
    const v = String(value || '').trim();
    if (!v) return;
    const k = `${kind}|${v.toLowerCase()}`;
    const s = sugg.get(k) || { kind, value: v, links: new Set() };
    if (link) s.links.add(link);
    sugg.set(k, s);
  };

  pos.forEach((po) => {
    const parts = [po.poNo, po.customer, po.supplier, po.status, po.shippingTerm, po.paymentTerms, po.registeredBy?.username];
    add('PO no', po.poNo, po.supplier);
    add('Buyer', po.customer);
    add('Supplier', po.supplier);
    (po.lines || []).forEach((l) => {
      parts.push(l.styleNo, l.modelCode, l.season, l.gmtsModel, l.materialName, l.materialModelCode, l.articleCode, l.materialColorName, l.category);
      add('Style no', l.styleNo, l.modelCode);
      add('Model no', l.modelCode, l.styleNo);
      add('Material', l.materialName);
      add('Material code', l.materialModelCode);
      add('Article code', l.articleCode);
    });
    haystacks.set(po.id, parts.filter(Boolean).join(' ').toLowerCase());
  });
  return { haystacks, suggestions: [...sugg.values()] };
}

const PO_VIEW = {
  list: ['styleNo', 'modelCode', 'supplier', 'season', 'articleCode', 'category', 'materialName', 'materialColorName', 'unit', 'countryOrigin'].map((k) => MAT_COLS.find((c) => c.key === k)),
  cols: { pin: [] },
};

function useClickFreeze() {
  const [pins, setPins] = useState([]);
  useEffect(() => {
    try { setPins(JSON.parse(localStorage.getItem('po-click-pins')) || []); } catch {}
  }, []);

  useEffect(() => {
    const toggle = (label) => {
      const next = pins.includes(label) ? pins.filter((p) => p !== label) : [...pins, label];
      setPins(next);
      try { localStorage.setItem('po-click-pins', JSON.stringify(next)); } catch {}
    };
    document.querySelectorAll('table[data-freeze]').forEach((table) => {
      const head = table.tHead.rows[0];
      const count = head.cells.length;
      const rows = [...table.rows].filter((row) => row.cells.length === count);
      rows.forEach((row) => [...row.cells].forEach((c, i) => { if (c.dataset.col === undefined) c.dataset.col = i; }));

      const names = [];
      [...head.cells].forEach((c) => { names[c.dataset.col] = c.textContent.trim(); });
      const rank = (c) => (names[c.dataset.col] === 'Select' ? 0 : pins.includes(names[c.dataset.col]) ? 1 : 2);

      rows.forEach((row) => {
        const current = [...row.cells];
        const sorted = [...current].sort((a, b) => rank(a) - rank(b) || a.dataset.col - b.dataset.col);
        // move cells only when the order really changed, so a focused input stays focused
        if (sorted.some((c, i) => c !== current[i])) sorted.forEach((c) => row.appendChild(c));
      });

      const lefts = [];
      let left = 0;
      [...head.cells].forEach((c) => {
        if (rank(c) < 2) { lefts[c.dataset.col] = left; left += c.offsetWidth; }
      });

      rows.forEach((row) => [...row.cells].forEach((cell) => {
        const name = names[cell.dataset.col];
        const isHead = cell.tagName === 'TH';
        const on = rank(cell) < 2;
        if (isHead && name !== 'Select') {
          cell.style.cursor = 'pointer';
          cell.onclick = () => toggle(name);
        }
        cell.style.position = on ? 'sticky' : '';
        cell.style.left = on ? `${lefts[cell.dataset.col]}px` : '';
        cell.style.zIndex = on ? (isHead ? '20' : '1') : '';
        cell.style.backgroundColor = rank(cell) === 1 ? (isHead ? '#99f6e4' : '#f0fdfa') : '';
      }));
    });
  });
}

function PurchaseOrders({ user }) {
  const [pos, setPos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const view = PO_VIEW;
  useClickFreeze();

  const [expanded, setExpanded] = useState({});
  const [showCancelled, setShowCancelled] = useState(false);
  const [lineEdits, setLineEdits] = useState({}); // `${poId}|${rowId}` -> new line total (stock + PO qty)
  const [savingLine, setSavingLine] = useState(null);

  const [styleFocus, setStyleFocus] = useState(null);
  const focusApplied = useRef(false);

  const [query, setQuery] = useState('');
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [active, setActive] = useState(-1);

  // new PO form
  const [showForm, setShowForm] = useState(false);
  const [customers, setCustomers] = useState([]);
  const [customer, setCustomer] = useState('');
  const [suppliers, setSuppliers] = useState([]);
  const [supplier, setSupplier] = useState('');
  const [groups, setGroups] = useState([]);
  const [picked, setPicked] = useState({});
  const [adj, setAdj] = useState({}); // rowId -> stock adjustment (string)
  const [qtys, setQtys] = useState({}); // rowId -> NEW PO qty (string)
  const [off, setOff] = useState({}); // rowId -> true when unselected
  const [matLoading, setMatLoading] = useState(false);
  const [seasons, setSeasons] = useState([]);
  const [season, setSeason] = useState('');
  const [shippingTerm, setShippingTerm] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [bomView, setBomView] = useState(null);
  const [saving, setSaving] = useState(false);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );

  const loadPos = useCallback(async () => {
    setLoading(true);
    try {
      setPos((await call('/bulk/po')).pos || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    loadPos();
    call('/bulk/po/customers')
      .then((d) => setCustomers(d.customers || []))
      .catch((err) => setMessage({ type: 'error', text: err.message }));
  }, [loadPos, call]);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const styleNo = p.get('styleNo');
    if (!styleNo) return;
    setStyleFocus({ styleNo, modelCode: p.get('modelCode') || '', season: p.get('season') || '' });
    setShowCancelled(true);
    setShowHistory(true);
  }, []);

  const isFocusLine = useCallback(
    (l) => Boolean(styleFocus) && eq(l.styleNo, styleFocus.styleNo) && (!styleFocus.modelCode || eq(l.modelCode, styleFocus.modelCode)) && (!styleFocus.season || eq(l.season, styleFocus.season)),
    [styleFocus]
  );

  const clearFocus = () => {
    setStyleFocus(null);
    setExpanded({});
    window.history.replaceState(null, '', window.location.pathname);
  };

  /* ---------- search ---------- */
  const cancelledCount = useMemo(() => pos.filter((p) => p.status === 'Cancelled').length, [pos]);
  const visiblePos = useMemo(() => {
    const list = showCancelled ? pos : pos.filter((p) => p.status !== 'Cancelled');
    return styleFocus ? list.filter((p) => p.lines.some(isFocusLine)) : list;
  }, [pos, showCancelled, styleFocus, isFocusLine]);

  useEffect(() => {
    if (!styleFocus || loading || focusApplied.current) return;
    focusApplied.current = true;
    setExpanded(Object.fromEntries(pos.filter((p) => p.lines.some(isFocusLine)).map((p) => [p.id, true])));
    setTimeout(() => document.querySelector('[data-hl="true"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 200);
  }, [styleFocus, loading, pos, isFocusLine]);

  const index = useMemo(() => buildIndex(visiblePos), [visiblePos]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return visiblePos;
    return visiblePos.filter((po) => {
      const hay = index.haystacks.get(po.id) || '';
      return tokens.every((t) => hay.includes(t));
    });
  }, [visiblePos, index, query]);

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits = index.suggestions
      .filter((s) => s.value.toLowerCase().includes(q))
      .sort((a, b) => {
        const as = a.value.toLowerCase().startsWith(q) ? 0 : 1;
        const bs = b.value.toLowerCase().startsWith(q) ? 0 : 1;
        return as - bs || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.value.localeCompare(b.value);
      });
    const perKind = {};
    return hits
      .filter((s) => {
        perKind[s.kind] = (perKind[s.kind] || 0) + 1;
        return perKind[s.kind] <= 3;
      })
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
      .slice(0, 14);
  }, [index, query]);

  const applySuggestion = (s) => {
    setQuery(s.value);
    setSuggestOpen(false);
    setActive(-1);
  };

  const onSearchKey = (e) => {
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setSuggestOpen(true);
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setActive((a) => (a <= 0 ? suggestions.length - 1 : a - 1));
    } else if (e.key === 'Enter') {
      if (suggestOpen && active >= 0 && suggestions[active]) {
        e.preventDefault();
        applySuggestion(suggestions[active]);
      } else {
        setSuggestOpen(false);
      }
    } else if (e.key === 'Escape') {
      setSuggestOpen(false);
      setActive(-1);
    }
  };

  const toggle = (id) => setExpanded((m) => ({ ...m, [id]: !m[id] }));
  const expandAll = () => setExpanded(Object.fromEntries(filtered.map((p) => [p.id, true])));
  const collapseAll = () => setExpanded({});
  const openCount = filtered.filter((p) => expanded[p.id]).length;

  /* ---------- new PO form ---------- */
  const resetForm = () => {
    setCustomer('');
    setSuppliers([]);
    setSupplier('');
    setSeasons([]);
    setSeason('');
    setGroups([]);
    setPicked({});
    setAdj({});
    setQtys({});
    setOff({});
    setShippingTerm('');
    setPaymentTerms('');
    setBomView(null);
  };

  const openNew = () => {
    resetForm();
    setMessage(null);
    setShowForm(true);
  };

  const clearMaterials = () => {
    setGroups([]);
    setPicked({});
    setAdj({});
    setQtys({});
  };

  /**
   * Default split of every row: take as much stock as the pool has (own material + material of completed
   * seasons of the same article code, free to use in any season), buy the rest. The server checks again when the PO is saved.
   */
  const allocate = (list, pickedMap) => {
    const left = new Map();
    const a = {};
    const q = {};
    list
      .filter((g) => pickedMap[groupKey(g)])
      .forEach((g) =>
        g.items.forEach((it) => {
          const k = poolKey(g, it);
          const s = `all|${String(it.articleCode || '').toUpperCase()}`;
          if (!left.has(k)) left.set(k, it.pool?.ownAvailable || 0);
          if (!left.has(s)) left.set(s, it.pool?.releasedAvailable || 0);
          const rem = Math.max(it.remainingQty, 0);
          const take = it.articleCode ? round3(Math.min(rem, left.get(k) + left.get(s))) : 0;
          const own = Math.min(take, left.get(k));
          left.set(k, round3(left.get(k) - own));
          left.set(s, round3(left.get(s) - (take - own)));
          a[it.rowId] = take > 0 ? String(take) : '';
          q[it.rowId] = round3(rem - take) > 0 ? String(round3(rem - take)) : '';
        })
      );
    setAdj(a);
    setQtys(q);
  };

  const pickCustomer = async (c) => {
    setCustomer(c);
    setSupplier('');
    setSuppliers([]);
    setSeasons([]);
    setSeason('');
    clearMaterials();
    if (!c) return;
    try {
      setSuppliers((await call(`/bulk/po/suppliers?customer=${encodeURIComponent(c)}`)).suppliers || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const pickSupplier = async (s) => {
    setSupplier(s);
    setSeasons([]);
    setSeason('');
    clearMaterials();
    if (!s) return;
    try {
      setSeasons((await call(`/bulk/po/seasons?customer=${encodeURIComponent(customer)}&supplier=${encodeURIComponent(s)}`)).seasons || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const pickSeason = async (sea) => {
    setSeason(sea);
    clearMaterials();
    if (!sea) return;
    setMatLoading(true);
    try {
      const list = (await call(`/bulk/po/materials?customer=${encodeURIComponent(customer)}&supplier=${encodeURIComponent(supplier)}&season=${encodeURIComponent(sea)}`)).groups || [];
      const all = Object.fromEntries(list.map((g) => [groupKey(g), true]));
      setGroups(list);
      setPicked(all);
      allocate(list, all);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setMatLoading(false);
    }
  };

  const setAllPicked = (value) => {
    const next = Object.fromEntries(groups.map((g) => [groupKey(g), value]));
    setPicked(next);
    allocate(groups, next);
  };
  const togglePicked = (g, checked) => {
    const next = { ...picked, [groupKey(g)]: checked };
    setPicked(next);
    allocate(groups, next);
  };

  const lines = useMemo(
    () =>
      sortByGroup(
        groups
          .filter((g) => picked[groupKey(g)])
          .flatMap((g) => g.items.map((it) => ({ g, it, row: { ...it, bomId: g.bomId, bomNo: g.bomNo, styleNo: g.styleNo, modelCode: g.modelCode, season: g.season } }))),
        (l) => l.row
      ),
    [groups, picked]
  );
  const formRows = lines.map((l) => l.row);

  const adjNum = (it) => Number(adj[it.rowId]) || 0;
  // Stock is only reserved on lines that have a new PO qty.
  const effAdj = (it) => (off[it.rowId] ? 0 : adjNum(it));

  const selected = lines.filter(({ it }) => !off[it.rowId]);
  const orderedLines = selected.filter(({ it }) => Number(qtys[it.rowId]) > 0);
  const stockLines = selected.filter(({ it }) => adjNum(it) > 0);

  // How much of a row's pool is left for it, after the OTHER rows of the same pool.
  const maxAdjFor = (g, it) => {
    const k = poolKey(g, it);
    let same = 0;
    const used = new Map(); // other styles using the same article
    lines.forEach((l) => {
      if (l.it.rowId === it.rowId || off[l.it.rowId] || !eq(l.it.articleCode, it.articleCode)) return;
      const lk = poolKey(l.g, l.it);
      if (lk === k) same += adjNum(l.it);
      else used.set(lk, { n: (used.get(lk)?.n || 0) + adjNum(l.it), own: l.it.pool?.ownAvailable || 0 });
    });
    const shared = [...used.values()].reduce((n, u) => n + Math.max(u.n - u.own, 0), 0);
    const free = (it.pool?.ownAvailable || 0) + Math.max((it.pool?.releasedAvailable || 0) - shared, 0) - same;
    return Math.max(round3(Math.min(Math.max(it.remainingQty, 0), free)), 0);
  };

  const onAdj = (g, it, raw) => {
    let v = decimalOnly(raw);
    const max = maxAdjFor(g, it);
    if (Number(v) > max + EPS) v = String(max);
    setAdj((m) => ({ ...m, [it.rowId]: v }));
    const rem = Math.max(it.remainingQty, 0);
    const left = round3(rem - (Number(v) || 0));
    setQtys((q) => ({ ...q, [it.rowId]: left > 0 ? String(left) : '' }));
  };

  // One summary per shared stock pool in this form.
  const pools = useMemo(() => {
    const m = new Map();
    lines.forEach(({ g, it }) => {
      if (!it.articleCode || !it.pool) return;
      const k = it.pool.ownAvailable > EPS ? poolKey(g, it) : String(it.articleCode).toUpperCase();
      const p = m.get(k) || { key: k, articleCode: it.articleCode.toUpperCase(), season: g.season, ...it.pool, adjusting: 0 };
      p.adjusting = round3(p.adjusting + effAdj(it));
      m.set(k, p);
    });
    return [...m.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, adj, qtys, off]);

  const unitTotals = useMemo(() => {
    const m = new Map();
    orderedLines.forEach(({ it }) => m.set(it.unit, (m.get(it.unit) || 0) + Number(qtys[it.rowId])));
    return [...m.entries()];
  }, [orderedLines, qtys]);
  const poValue = orderedLines.reduce((n, { it }) => n + Number(qtys[it.rowId]) * (Number(it.unitPrice) || 0), 0);

  const submit = async (e, stockOnly = false) => {
    e.preventDefault();
    const sending = stockOnly ? stockLines : selected.filter(({ it }) => Number(qtys[it.rowId]) > 0 || adjNum(it) > 0);
    if (!customer) return setMessage({ type: 'error', text: 'Select a buyer.' });
    if (!supplier) return setMessage({ type: 'error', text: 'Select a supplier.' });
    if (!season) return setMessage({ type: 'error', text: 'Select a season.' });
    if (!stockOnly && !shippingTerm) return setMessage({ type: 'error', text: 'Select a shipping term.' });
    if (!stockOnly && !paymentTerms) return setMessage({ type: 'error', text: 'Select payment terms.' });
    if (sending.length === 0) return setMessage({ type: 'error', text: stockOnly ? 'Select a material with a stock quantity.' : 'Select a material with a new PO quantity.' });
    const noArticle = sending.find(({ it }) => !it.articleCode);
    if (noArticle) return setMessage({ type: 'error', text: `${noArticle.g.styleNo} / ${noArticle.it.materialName}: the BOM row has no Article Code. Add it in the BOM first.` });
    const over = sending.find(({ it }) => (stockOnly ? 0 : Number(qtys[it.rowId])) + adjNum(it) > Math.max(it.remainingQty, 0) + EPS);
    if (over) return setMessage({ type: 'error', text: `${over.g.styleNo} / ${over.it.materialName}: stock + PO qty is more than the remaining ${fmtQty(over.it.remainingQty)}.` });

    setSaving(true);
    setMessage(null);
    try {
      const data = await call('/bulk/po', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer,
          supplier,
          season,
          shippingTerm,
          paymentTerms,
          lines: sending.map(({ it }) => ({ rowId: it.rowId, qty: stockOnly ? 0 : Number(qtys[it.rowId]), stockQty: adjNum(it) })),
        }),
      });
      const used = data.po.lines.reduce((n, l) => n + (l.stockQty || 0), 0);
      setMessage({ type: 'ok', text: `${stockOnly ? 'Stock booking' : 'Purchase order'} ${data.po.poNo} saved with ${data.po.lines.length} material line${data.po.lines.length === 1 ? '' : 's'}${used > 0 ? `, ${fmtQty(used)} taken from stock` : ''}.` });
      await pickSeason(season); // form stays open for the remaining materials
      setOff({});
      loadPos();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  /* ---------- edit the line total of a saved PO line ---------- */
  const saveLine = async (po, l) => {
    const k = `${po.id}|${l.rowId}`;
    const total = Number(lineEdits[k]);
    if (!(total > 0)) return setMessage({ type: 'error', text: 'Quantity must be greater than 0.' });
    setSavingLine(k);
    setMessage(null);
    try {
      await call(`/bulk/po/${po.id}/line`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rowId: l.rowId, totalQty: total }) });
      setLineEdits((m) => {
        const next = { ...m };
        delete next[k];
        return next;
      });
      setMessage({ type: 'ok', text: `${po.poNo}: ${l.materialName} changed to ${fmtQty(total)}. Stock reservation recalculated.` });
      loadPos();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingLine(null);
    }
  };

  /* ---------- cancel / delete ---------- */
  const canManage = (po) => isAdminUser(user) || String(po.registeredBy?.userId) === String(user?.id);
  const canCancel = (po) => po.status === 'Active' && canManage(po);

  const cancelPo = async (po) => {
    if (!window.confirm(`Cancel ${po.poNo}? Its quantities and its reserved stock become available again.`)) return;
    try {
      await call(`/bulk/po/${po.id}/cancel`, { method: 'PATCH' });
      setMessage({ type: 'ok', text: `${po.poNo} cancelled. Reserved stock returned to the pool.` });
      loadPos();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const deletePo = async (po) => {
    const styleCount = new Set(po.lines.map((l) => `${l.styleNo}|${l.modelCode}|${l.season}`)).size;
    const text =
      `Delete ${po.poNo} permanently?\n\n` +
      `${po.lines.length} material line${po.lines.length === 1 ? '' : 's'} from ${styleCount} style${styleCount === 1 ? '' : 's'} will be removed.` +
      (styleCount > 1 ? ' This includes the materials of the other styles in this PO.' : '') +
      '\n\nReserved stock goes back to the pool. This cannot be undone.';
    if (!window.confirm(text)) return;
    try {
      await call(`/bulk/po/${po.id}`, { method: 'DELETE' });
      setExpanded((m) => {
        const next = { ...m };
        delete next[po.id];
        return next;
      });
      setMessage({ type: 'ok', text: `${po.poNo} deleted.` });
      loadPos();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const banner = message ? (
    <div
      role={showForm ? 'alert' : 'status'}
      className={`mb-3 rounded-md border border-l-4 border-zinc-300 bg-white px-4 py-2.5 text-sm ${
        message.type === 'ok' ? 'border-l-teal-700 text-zinc-800' : 'border-l-red-700 text-red-700'
      }`}
    >
      {message.text}
    </div>
  ) : null;

  const listColSpan = 12;

  return (
    <div className="text-zinc-900">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-zinc-900">MC Purchase Orders (Bulk)</h2>
          <p className="mt-0.5 text-sm tabular-nums text-zinc-500">
            {loading
              ? 'Loading…'
              : `${pos.length - cancelledCount} active purchase order${pos.length - cancelledCount === 1 ? '' : 's'}${cancelledCount ? `, ${cancelledCount} cancelled` : ''}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setShowHistory((v) => !v)} className={btnSecondary}>
            {showHistory ? 'Back' : 'Purchase history'}
          </button>
          {!showForm || showHistory ? (
            <button type="button" onClick={showForm ? () => setShowHistory(false) : openNew} className={btnPrimary}>
              <span className="inline-flex items-center gap-2">
                <Plus className="h-4 w-4" aria-hidden="true" />
                New purchase order
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {banner}

      {styleFocus ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-teal-700/30 bg-teal-50 px-4 py-2.5 text-sm text-zinc-800">
          <p>
            Showing purchase orders of style <span className="font-semibold">{styleFocus.styleNo}</span>
            {styleFocus.modelCode ? <> / model <span className="font-semibold">{styleFocus.modelCode}</span></> : null}
            {styleFocus.season ? <> / <span className="font-semibold">{styleFocus.season}</span></> : null}
            . Highlighted rows are this style&rsquo;s materials; other rows belong to other styles in the same PO.
          </p>
          <button type="button" onClick={clearFocus} className={btnSmall}>Show all purchase orders</button>
        </div>
      ) : null}

      {/* ---------- New PO ---------- */}
      {showForm && !showHistory ? (
        <form onSubmit={submit} className="mb-6 rounded-md border border-zinc-300 bg-white" noValidate>
          <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-2.5">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">New purchase order</h3>
              <p className="mt-0.5 text-xs text-zinc-500">One PO is for one buyer and one supplier. Materials can come from many styles, models and seasons.</p>
            </div>
            <button type="button" onClick={() => setShowForm(false)} disabled={saving} aria-label="Close form" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 disabled:opacity-60 ${focus}`}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-3 px-4 py-3">
            <div className="grid gap-3 md:grid-cols-3">
              <div>
                <label className={labelCls}>Buyer<span className="text-red-700"> *</span></label>
                <select value={customer} onChange={(e) => pickCustomer(e.target.value)} className={inputCls}>
                  <option value="">Select buyer</option>
                  {customers.map((c) => <option key={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Supplier<span className="text-red-700"> *</span></label>
                <select value={supplier} onChange={(e) => pickSupplier(e.target.value)} disabled={!customer} className={inputCls}>
                  <option value="">{customer ? (suppliers.length ? 'Select supplier' : 'No suppliers in this buyer\u2019s BOMs') : 'Select buyer first'}</option>
                  {suppliers.map((s) => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Season<span className="text-red-700"> *</span></label>
                <select value={season} onChange={(e) => pickSeason(e.target.value)} disabled={!supplier} className={inputCls}>
                  <option value="">{!supplier ? 'Select supplier first' : seasons.length ? 'Select season' : 'No seasons for this supplier'}</option>
                  {seasons.map((s) => <option key={s}>{s}</option>)}
                </select>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className={labelCls}>Shipping term<span className="text-red-700"> *</span></label>
                <select value={shippingTerm} onChange={(e) => setShippingTerm(e.target.value)} className={inputCls}>
                  <option value="">Select term</option>
                  {SHIPPING_TERMS.map((t) => <option key={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Payment terms<span className="text-red-700"> *</span></label>
                <select value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} className={inputCls}>
                  <option value="">Select terms</option>
                  {PAYMENT_TERMS.map((t) => <option key={t}>{t}</option>)}
                </select>
              </div>
            </div>

            {matLoading ? (
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Loading BOM materials…
              </div>
            ) : null}

            {supplier && season && !matLoading && groups.length === 0 ? (
              <p className="rounded-md border border-dashed border-zinc-300 px-4 py-6 text-center text-xs text-zinc-500">
                No BOM material of this buyer is assigned to {supplier}.
              </p>
            ) : null}

            {groups.length > 0 ? (
              <>
                {/* BOM list stays closed until opened */}
                <details className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-zinc-700">
                    BOMs <span className="font-normal tabular-nums text-zinc-500">({groups.filter((g) => picked[groupKey(g)]).length} of {groups.length} selected)</span>
                  </summary>
                  <div className="my-1.5 flex gap-3 text-xs">
                    <button type="button" onClick={() => setAllPicked(true)} className={`text-teal-800 hover:underline ${focus}`}>Select all</button>
                    <button type="button" onClick={() => setAllPicked(false)} className={`text-zinc-600 hover:underline ${focus}`}>Clear</button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {groups.map((g) => {
                      const k = groupKey(g);
                      return (
                        <div key={k} className={`inline-flex items-center gap-2 rounded-md border bg-white px-2.5 py-1 text-xs ${picked[k] ? 'border-teal-700 text-zinc-900' : 'border-zinc-300 text-zinc-500'}`}>
                          <label className="inline-flex cursor-pointer items-center gap-2">
                            <input type="checkbox" checked={Boolean(picked[k])} onChange={(e) => togglePicked(g, e.target.checked)} className="accent-teal-800" />
                            <span className="font-semibold">{g.bomNo}</span>
                            <span>Style <span className="font-semibold">{g.styleNo}</span></span>
                            <span>Model <span className="font-semibold">{g.modelCode}</span></span>
                            <span className="tabular-nums text-zinc-500">{fmtQty(g.orderQty)} pcs</span>
                          </label>
                          <button type="button" onClick={() => setBomView(g)} className={`rounded-md border border-zinc-300 px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-50 ${focus}`}>
                            View full BOM
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </details>

                {/* Free stock only: completed seasons + open-season surplus not committed to active POs */}
                {pools.length > 0 ? (
                  <details className="rounded-md border border-zinc-200">
                    <summary className="cursor-pointer bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-700">
                      Actual available stock <span className="font-normal text-zinc-500">· free stock only: material of completed seasons + open-season surplus not committed to active POs. Received qty of an active PO is already inside that PO&rsquo;s ordered qty and is not counted again here.</span>
                    </summary>
                    <div className="overflow-auto">
                      <table className="w-full min-w-[760px] text-left border-separate border-spacing-0 text-[11px]">
                        <thead className="border-b border-zinc-200 text-zinc-500">
                          <tr>
                            <th className={th}>Article code</th>
                            <th className={th}>Season</th>
                            <th className={`${th} text-right`}>Total received stock</th>
                            <th className={`${th} text-right`}>In active POs / used</th>
                            <th className={`${th} text-right`}>Available</th>
                            <th className={`${th} text-right`}>Adjusting in this PO</th>
                            <th className={`${th} text-right`}>Left after this PO</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 tabular-nums">
                          {pools.map((p) => (
                            <tr key={p.key}>
                              <td className={`${td} font-semibold`}>{p.articleCode}</td>
                              <td className={td}>{p.season}</td>
                              <td className={`${td} text-right`} title={p.releasedAvailable > 0 ? `Includes ${fmtQty(p.releasedAvailable)} material of completed seasons (free to use in any season)` : undefined}>{fmtQty(p.poolTotal)}</td>
                              <td className={`${td} text-right`}>{fmtQty(p.previouslyAdjusted)}</td>
                              <td className={`${td} text-right font-semibold ${p.available > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{fmtQty(p.available)}</td>
                              <td className={`${td} text-right`}>{fmtQty(p.adjusting)}</td>
                              <td className={`${td} text-right`}>{fmtQty(round3(p.available - p.adjusting))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                ) : null}

                <p className="text-[11px] text-zinc-500">
                  Stock adjustment is taken only from actual free stock and reserved for this PO when you save. Received qty of active POs is shown as Previous PO received and is not treated as available stock. <span className="font-medium text-zinc-700">New PO qty</span> is the remaining purchase requirement after the stock adjustment. Stock + new PO qty cannot be more than the remaining BOM requirement. Press Enter or the arrow keys to move between rows.
                </p>
                <div className="max-h-[65vh] overflow-auto rounded-md border border-zinc-300">
                  <table data-freeze="form" className="w-full min-w-max text-left border-separate border-spacing-0 text-[11px]">
                    <thead className={thead}>
                      <tr>
                        <th className={`${th} sticky left-0 z-20 bg-zinc-100`} style={{ width: 48, minWidth: 48 }}>Select</th>
                        <MatHead view={view} start={48} />
                        <th className={`${th} text-right`}>BOM required</th>
                        <th className={`${th} text-right`} title="Actual usable stock in store that is not committed to active POs">Actual available stock</th>
                        <th className={th} title="PO no · ordered qty / received qty / remaining to receive">Previous POs (ordered / received / pending)</th>
                        <th className={`${th} text-right`}>Previous PO qty</th>
                        <th className={`${th} text-right`}>Previous PO received</th>
                        <th className={`${th} text-right`}>Previous PO remaining</th>
                        <th className={`${th} text-right`}>Stock adjustment</th>
                        <th className={`${th} text-right`}>Already adjusted</th>
                        <th className={`${th} text-right`}>Already ordered</th>
                        <th className={`${th} text-right`}>Remaining purchase</th>
                        <th className={`${th} text-right`}>New PO qty</th>
                        <th className={`${th} text-right`}>Unit price ($)</th>
                        <th className={`${th} text-right`}>Value ($)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                      {lines.length === 0 ? (
                        <tr>
                          <td colSpan={MAT_COLS.length + 14} className="px-4 py-8 text-center text-sm text-zinc-500">Select at least one style and model above.</td>
                        </tr>
                      ) : (
                        lines.map(({ g, it, row }, i) => {
                          const v = qtys[it.rowId] ?? '';
                          const remaining = Math.max(it.remainingQty, 0);
                          const none = remaining <= 0;
                          const over = Number(v) + adjNum(it) > remaining + EPS;
                          const noArticle = !it.articleCode;
                          return (
                            <Fragment key={it.rowId}>
                              {gapRow(formRows, i, view.list.length + 14)}
                              <tr className="hover:bg-zinc-50">
                                <td className={`${td} sticky left-0 z-[1] bg-white`}>
                                  <input type="checkbox" checked={!off[it.rowId]} onChange={(e) => setOff((m) => ({ ...m, [it.rowId]: !e.target.checked }))} aria-label={`Select ${g.styleNo} ${it.materialName}`} className="accent-teal-800" />
                                </td>
                                <MatCells row={row} view={view} start={48} />
                                <td className={`${td} text-right`} title={it.consumption ? undefined : 'Enter the consumption in the BOM first'}>{fmtQty(it.requiredQty)}</td>
                                <td className={`${td} text-right ${noArticle ? 'text-red-700' : ''}`} title={noArticle ? 'This BOM row has no Article Code' : it.pool ? `Free stock ${fmtQty(it.pool.available)} · total received stock ${fmtQty(it.pool.poolTotal)} · committed/used ${fmtQty(it.pool.previouslyAdjusted)}` : undefined}>
                                  {noArticle ? 'No code' : fmtQty(it.pool?.available || 0)}
                                </td>
                                <td className={`${td} text-left text-[10px] leading-tight`} style={{ maxWidth: 'none' }}>
                                  {it.previousPos?.length ? (
                                    it.previousPos.map((p) => (
                                      <span
                                        key={`${p.poId}|${p.poNo}`}
                                        className="block whitespace-nowrap"
                                        title={`${p.poNo} · stock ${fmtQty(p.stockQty)} · ordered ${fmtQty(p.qty)} · received ${fmtQty(p.receivedQty)} · pending ${fmtQty(p.remainingQty)}`}
                                      >
                                        <span className="font-semibold">{p.poNo}</span>
                                        {p.qty > EPS ? ` · ${fmtQty(p.qty)} / ${fmtQty(p.receivedQty)} / ${fmtQty(p.remainingQty)}` : ''}
                                        {p.stockQty > EPS ? <span className="text-teal-800"> · Stock {fmtQty(p.stockQty)}</span> : null}
                                      </span>
                                    ))
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className={`${td} text-right`}>{fmtQty(it.orderedQty)}</td>
                                <td className={`${td} text-right`}>{fmtQty(it.receivedQty)}</td>
                                <td className={`${td} text-right font-semibold ${it.remainingToReceiveQty > EPS ? 'text-amber-700' : 'text-zinc-500'}`}>{fmtQty(it.remainingToReceiveQty)}</td>
                                <td className={td}>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={adj[it.rowId] ?? ''}
                                    disabled={none || noArticle || !(it.pool?.available > EPS)}
                                    onChange={(e) => onAdj(g, it, e.target.value)}
                                    data-nav="adj"
                                    onKeyDown={moveRow}
                                    onFocus={(e) => e.target.select()}
                                    aria-label={`Stock adjustment ${g.styleNo} ${it.materialName}`}
                                    placeholder="0"
                                    className={`${cellInput} ${adjNum(it) > 0 ? 'border-teal-700 bg-teal-50' : ''}`}
                                  />
                                </td>
                                <td className={`${td} text-right`}>{fmtQty(it.stockQty)}</td>
                                <td className={`${td} text-right`}>{fmtQty(it.orderedQty)}</td>
                                <td className={`${td} text-right font-semibold ${none ? 'text-zinc-500' : 'text-teal-800'}`}>{fmtQty(remaining)}</td>
                                <td className={td}>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={v}
                                    disabled={none}
                                    onChange={(e) => setQtys((q) => ({ ...q, [it.rowId]: decimalOnly(e.target.value) }))}
                                    data-nav="qty"
                                    onKeyDown={moveRow}
                                    onFocus={(e) => e.target.select()}
                                    aria-label={`New PO qty ${g.styleNo} ${it.materialName}`}
                                    placeholder={none ? 'Fully covered' : '0'}
                                    className={`${cellInput} ${over ? 'border-red-700 text-red-700' : ''}`}
                                  />
                                </td>
                                <td className={`${td} text-right`} title="Unit price copied from the BOM row">{fmtMoney(it.unitPrice)}</td>
                                <td className={`${td} text-right`}>{fmtMoney((Number(v) || 0) * (Number(it.unitPrice) || 0))}</td>
                              </tr>
                            </Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <p className="text-xs tabular-nums text-zinc-600">
                  <span className="font-medium text-zinc-900">{orderedLines.length}</span> line{orderedLines.length === 1 ? '' : 's'} to order
                  {unitTotals.length ? ' · ' : ''}
                  {unitTotals.map(([unit, total]) => `${fmtQty(total)} ${unit}`).join(', ')}
                  {poValue > 0 ? ` · PO value $${fmtMoney(poValue)}` : ''}
                  {pools.reduce((n, p) => n + p.adjusting, 0) > 0 ? ` · ${fmtQty(pools.reduce((n, p) => n + p.adjusting, 0))} taken from stock` : ''}
                </p>
              </>
            ) : null}
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 px-4 py-3">
            <button type="button" onClick={() => setShowForm(false)} disabled={saving} className={btnSecondary}>Cancel</button>
            <button type="button" onClick={(e) => submit(e, true)} disabled={saving || stockLines.length === 0} className={btnSecondary}>
              Book from stock ({stockLines.length})
            </button>
            <button type="submit" disabled={saving || orderedLines.length === 0} className={btnPrimary}>
              <span className="inline-flex items-center gap-2">
                {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                {saving ? 'Saving…' : `Save purchase order (${orderedLines.length})`}
              </span>
            </button>
          </div>
        </form>
      ) : null}

      {/* ---------- PO list ---------- */}
      {showHistory ? (
        <section className="rounded-md border border-zinc-300 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">Purchase orders</h3>
              {query.trim() ? <p className="mt-0.5 text-xs tabular-nums text-zinc-500">{filtered.length} of {visiblePos.length} match</p> : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-700">
                <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} className="accent-teal-800" />
                Show cancelled{cancelledCount ? ` (${cancelledCount})` : ''}
              </label>
              <button type="button" onClick={expandAll} disabled={filtered.length === 0} className={btnSmall}>Expand all</button>
              <button type="button" onClick={collapseAll} disabled={openCount === 0} className={btnSmall}>Collapse all</button>

              <div className="relative w-full sm:w-80">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                <input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSuggestOpen(true);
                    setActive(-1);
                  }}
                  onFocus={() => setSuggestOpen(true)}
                  onBlur={() => setSuggestOpen(false)}
                  onKeyDown={onSearchKey}
                  role="combobox"
                  aria-expanded={suggestOpen && suggestions.length > 0}
                  aria-controls="po-suggestions"
                  aria-autocomplete="list"
                  aria-label="Search purchase orders"
                  placeholder="Search PO no, style no, model no, supplier"
                  className={`${inputCls} pl-9 pr-8`}
                />
                {query ? (
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setQuery(''); setActive(-1); }} aria-label="Clear search" className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-zinc-500 hover:bg-zinc-100 ${focus}`}>
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}

                {suggestOpen && query.trim() && suggestions.length > 0 ? (
                  <ul id="po-suggestions" role="listbox" onMouseDown={(e) => e.preventDefault()} className="absolute right-0 z-30 mt-1 max-h-80 w-full min-w-[20rem] overflow-auto rounded-md border border-zinc-300 bg-white shadow-sm">
                    {suggestions.map((s, i) => (
                      <li key={`${s.kind}|${s.value}`} role="option" aria-selected={i === active}>
                        <button type="button" onClick={() => applySuggestion(s)} className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs ${i === active ? 'bg-teal-50' : 'hover:bg-zinc-50'} ${focus}`}>
                          <span className="min-w-0 truncate">
                            <span className="font-semibold text-zinc-900">{s.value}</span>
                            {s.links.size > 0 && (s.kind === 'Model no' || s.kind === 'Style no') ? (
                              <span className="ml-2 text-zinc-500">
                                {s.kind === 'Model no' ? 'Style' : 'Model'} {[...s.links].slice(0, 3).join(', ')}
                                {s.links.size > 3 ? ` +${s.links.size - 3}` : ''}
                              </span>
                            ) : null}
                          </span>
                          <span className="shrink-0 rounded-md border border-zinc-300 bg-zinc-50 px-1.5 py-0.5 text-[11px] text-zinc-600">{s.kind}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </div>

          <div className="overflow-auto">
            <table className="w-full min-w-[1200px] text-left border-separate border-spacing-0 text-[11px]">
              <thead className={thead}>
                <tr>
                  <th className={`${th} w-8`} />
                  <th className={th}>PO no</th>
                  <th className={th}>Buyer</th>
                  <th className={th}>Supplier</th>
                  <th className={th}>Shipping</th>
                  <th className={th}>Payment</th>
                  <th className={th}>Order date</th>
                  <th className={`${th} text-right`}>Lines</th>
                  <th className={th}>Status</th>
                  <th className={th}>Registered by</th>
                  <th className={th}>Created</th>
                  <th className={th}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                {loading ? (
                  <tr><td colSpan={listColSpan} className="px-4 py-12 text-center text-sm text-zinc-500">Loading purchase orders…</td></tr>
                ) : visiblePos.length === 0 ? (
                  <tr>
                    <td colSpan={listColSpan} className="px-4 py-12 text-center text-sm text-zinc-500">
                      {styleFocus
                        ? 'No purchase orders for this style.'
                        : pos.length === 0
                          ? 'No purchase orders yet. Select New purchase order to create the first one.'
                          : 'No active purchase orders. Tick Show cancelled to see the cancelled ones.'}
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={listColSpan} className="px-4 py-12 text-center text-sm text-zinc-500">No purchase orders match your search.</td></tr>
                ) : (
                  filtered.map((po) => {
                    const open = Boolean(expanded[po.id]);
                    const hlCount = styleFocus ? po.lines.filter(isFocusLine).length : 0;
                    const editable = po.status === 'Active' && canManage(po);
                    const shipCount = (po.shipments || []).length;
                    const history = [...(po.stockAdjustments || [])].sort((a, b) => new Date(a.at) - new Date(b.at));
                    return (
                      <Fragment key={po.id}>
                        <tr className={`hover:bg-zinc-50 ${po.status === 'Cancelled' ? 'text-zinc-400' : ''}`}>
                          <td className={td}>
                            <button type="button" onClick={() => toggle(po.id)} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} lines of ${po.poNo}`} className={`rounded-md p-0.5 text-zinc-500 hover:bg-zinc-100 ${focus}`}>
                              {open ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                            </button>
                          </td>
                          <td className={`${td} whitespace-nowrap font-semibold`}>{po.poNo}</td>
                          <td className={td}>{po.customer}</td>
                          <td className={td}>{po.supplier}</td>
                          <td className={`${td} whitespace-nowrap`}>{po.shippingTerm || '—'}</td>
                          <td className={`${td} whitespace-nowrap`}>{po.paymentTerms || '—'}</td>
                          <td className={`${td} whitespace-nowrap`}>{fmtDate(po.orderDate)}</td>
                          <td className={`${td} text-right`}>
                            {po.lines.length}
                            {styleFocus ? <span className="block text-[11px] font-normal text-teal-800">{hlCount} of this style</span> : null}
                          </td>
                          <td className={td}>
                            <span className={`rounded-md border px-1.5 py-0.5 text-xs ${po.status === 'Active' ? 'border-teal-700 text-teal-800' : 'border-zinc-300 text-zinc-500'}`}>{po.status}</span>
                          </td>
                          <td className={td}>{po.registeredBy?.username || '—'}</td>
                          <td className={`${td} whitespace-nowrap`}>{fmtDate(po.createdAt)}</td>
                          <td className={td}>
                            {canManage(po) ? (
                              <div className="flex flex-wrap gap-1.5">
                                {canCancel(po) ? <button type="button" onClick={() => cancelPo(po)} className={btnDanger}>Cancel PO</button> : null}
                                <button type="button" onClick={() => deletePo(po)} className={btnDanger} aria-label={`Delete ${po.poNo}`}>Delete</button>
                              </div>
                            ) : (
                              <span className="text-zinc-400">—</span>
                            )}
                          </td>
                        </tr>
                        {open ? (
                          <tr>
                            <td colSpan={listColSpan} className="space-y-3 bg-zinc-50 px-4 py-3">
                              <p className="text-xs text-zinc-600">
                                {shipCount ? `${shipCount} shipment${shipCount === 1 ? '' : 's'} (see MC Order Tracking) · ` : ''}
                                {po.remarks ? `Remarks: ${po.remarks} · ` : ''}
                                {editable ? 'Line total = stock adjusted + PO qty. Changing it recalculates the stock reservation.' : 'View only.'}
                              </p>
                              <div className="overflow-auto rounded-md border border-zinc-300 bg-white">
                                <table data-freeze="list" className="w-full min-w-max text-left border-separate border-spacing-0 text-[11px]">
                                  <thead className="border-b border-zinc-300 bg-zinc-50 text-zinc-500">
                                    <tr>
                                      <MatHead view={view} />
                                      <th className={`${th} text-right`}>BOM required</th>
                                      <th className={`${th} text-right`}>Stock adjusted</th>
                                      <th className={`${th} text-right`}>PO qty</th>
                                      <th className={`${th} text-right`}>Line total</th>
                                      <th className={`${th} text-right`}>Received</th>
                                      <th className={`${th} text-right`}>Remaining to receive</th>
                                      <th className={`${th} text-right`}>Unit price ($)</th>
                                      <th className={`${th} text-right`}>Value ($)</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                                    {sortByGroup(po.lines).map((l, i, rows) => {
                                      const hl = isFocusLine(l);
                                      const k = `${po.id}|${l.rowId}`;
                                      const lineTotal = round3((l.stockQty || 0) + l.qty);
                                      const val = lineEdits[k] ?? String(lineTotal);
                                      const changed = val !== String(lineTotal);
                                      const got = receivedOf(po, l.rowId);
                                      const over = round3(Math.max(got - l.qty, 0));
                                      const remToReceive = round3(Math.max(l.qty - got, 0));
                                      return (
                                        <Fragment key={l.rowId}>
                                          {gapRow(rows, i, view.list.length + 8)}
                                          <tr data-hl={hl ? 'true' : undefined} className={hl ? 'bg-teal-50' : ''}>
                                            <MatCells row={{ ...l, supplier: l.supplier || po.supplier }} view={view} bg={hl ? 'bg-teal-50' : 'bg-white'} />
                                            <td className={`${td} text-right`}>{fmtQty(l.requiredQty)}</td>
                                            <td className={`${td} text-right`}>{fmtQty(l.stockQty)}</td>
                                            <td className={`${td} text-right font-semibold`}>{fmtQty(l.qty)}</td>
                                            <td className={td}>
                                              {editable ? (
                                                <div className="flex items-center gap-1.5">
                                                  <input
                                                    type="number"
                                                    min={0}
                                                    step="any"
                                                    value={val}
                                                    onChange={(e) => setLineEdits((m) => ({ ...m, [k]: e.target.value }))}
                                                    aria-label={`Line total ${po.poNo} ${l.materialName}`}
                                                    className={`${cellInput} ${changed ? 'border-teal-700 bg-teal-50' : ''}`}
                                                  />
                                                  {changed ? (
                                                    <button type="button" onClick={() => saveLine(po, l)} disabled={savingLine === k} className={btnSmall}>
                                                      {savingLine === k ? '…' : 'Save'}
                                                    </button>
                                                  ) : null}
                                                </div>
                                              ) : (
                                                <span className="block text-right font-semibold">{fmtQty(lineTotal)}</span>
                                              )}
                                            </td>
                                            <td className={`${td} text-right ${over > EPS ? 'font-semibold text-red-700' : ''}`} title={over > EPS ? `Over-delivery ${fmtQty(over)}` : undefined}>
                                              {fmtQty(got)}
                                              {over > EPS ? <span className="block text-[11px]">+{fmtQty(over)} over</span> : null}
                                            </td>
                                            <td className={`${td} text-right font-semibold ${remToReceive > EPS ? 'text-amber-700' : 'text-zinc-500'}`}>{fmtQty(remToReceive)}</td>
                                            <td className={`${td} text-right`}>{fmtMoney(l.unitPrice)}</td>
                                            <td className={`${td} text-right`}>{fmtMoney((Number(l.unitPrice) || 0) * (Number(l.qty) || 0))}</td>
                                          </tr>
                                        </Fragment>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>

                              {/* PO-wise stock adjustment history */}
                              <details className="rounded-md border border-zinc-300 bg-white">
                                <summary className="cursor-pointer bg-zinc-50 px-3 py-1.5 text-xs font-medium text-teal-800">Stock adjustment history dekhun ({history.length})</summary>
                                {history.length === 0 ? (
                                  <p className="px-3 py-3 text-xs text-zinc-500">No stock adjustment history.</p>
                                ) : (
                                  <div className="overflow-auto">
                                    <table className="w-full min-w-[1400px] text-left border-separate border-spacing-0 text-[11px]">
                                      <thead className="border-b border-zinc-200 text-zinc-500">
                                        <tr>
                                          <th className={th}>Date</th>
                                          <th className={th}>Action</th>
                                          <th className={th}>Buyer</th>
                                          <th className={th}>Article code</th>
                                          <th className={th}>Season</th>
                                          <th className={th}>Style / model</th>
                                          <th className={`${th} text-right`}>Total required</th>
                                          <th className={`${th} text-right`}>Available at creation</th>
                                          <th className={`${th} text-right`}>Previously adjusted</th>
                                          <th className={`${th} text-right`}>Adjusted (this PO)</th>
                                          <th className={`${th} text-right`}>Remaining available</th>
                                          <th className={`${th} text-right`}>New PO qty</th>
                                          <th className={th}>By</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                                        {history.map((h) => (
                                          <tr key={h.adjId}>
                                            <td className={`${td} whitespace-nowrap`}>{fmtDate(h.at)}</td>
                                            <td className={td}>{h.kind === 'Create' ? 'PO created' : h.kind === 'Update' ? 'Qty changed' : 'PO cancelled'}</td>
                                            <td className={td}>{h.buyer}</td>
                                            <td className={`${td} font-semibold`}>{h.articleCode}</td>
                                            <td className={td}>{h.season}</td>
                                            <td className={td}>{h.styleNo} / {h.modelCode}</td>
                                            <td className={`${td} text-right`}>{fmtQty(h.requiredQty)}</td>
                                            <td className={`${td} text-right`}>{fmtQty(h.availableAtCreation)}</td>
                                            <td className={`${td} text-right`}>{fmtQty(h.previouslyAdjusted)}</td>
                                            <td className={`${td} text-right font-semibold`}>{h.adjustedQty > 0 ? '+' : ''}{fmtQty(h.adjustedQty)}</td>
                                            <td className={`${td} text-right`}>{fmtQty(h.remainingAvailable)}</td>
                                            <td className={`${td} text-right`}>{fmtQty(h.newPoQty)}</td>
                                            <td className={td}>{h.by}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </details>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------- Full BOM (read-only) ---------- */}
      {bomView ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4" role="dialog" aria-modal="true" aria-label={`BOM ${bomView.bomNo}`} onClick={() => setBomView(null)}>
          <div className="flex max-h-[85vh] w-full max-w-6xl flex-col overflow-hidden rounded-md border border-zinc-300 bg-white" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-2.5">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900">{bomView.bomNo}</h3>
                <p className="mt-0.5 text-xs text-zinc-600">
                  Style <span className="font-semibold">{bomView.styleNo}</span> · Model <span className="font-semibold">{bomView.modelCode}</span> · {bomView.season} · <span className="tabular-nums">{fmtQty(bomView.orderQty)} pcs</span>
                </p>
                <p className="mt-0.5 text-[11px] text-zinc-500">View only. The BOM cannot be edited here.</p>
              </div>
              <button type="button" onClick={() => setBomView(null)} aria-label="Close BOM" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 ${focus}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="overflow-auto">
              <table className="w-full min-w-[2700px] text-left border-separate border-spacing-0 text-[11px]">
                <thead className={thead}>
                  <tr>
                    <MatHead />
                    <th className={`${th} text-right`}>BOM required</th>
                    <th className={`${th} text-right`}>Stock adjusted</th>
                    <th className={`${th} text-right`}>Already ordered</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 tabular-nums text-zinc-800">
                  {(bomView.bomRows || []).map((r, i) => (
                    <tr key={r.rowId || `bom-row-${i}`}>
                      <MatCells row={{ ...r, bomNo: bomView.bomNo, styleNo: bomView.styleNo, modelCode: bomView.modelCode, season: bomView.season }} />
                      <td className={`${td} text-right`}>{fmtQty(r.requiredQty)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.stockQty)}</td>
                      <td className={`${td} text-right`}>{fmtQty(r.orderedQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function PurchaseOrdersPage() {
  return <AppShell>{({ user }) => <PurchaseOrders user={user} />}</AppShell>;
}