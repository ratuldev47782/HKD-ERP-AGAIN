// frontend/app/(MC-Pages)/mc-order-tracking/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2, Maximize2, Minimize2, Plus, Save, Search, X } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

/* ---------- theme constants (Flat Teal & Zinc) ---------- */
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const inputCls =
  'w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs outline-none placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25 disabled:bg-zinc-50';
const btn = `rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-60 ${focus}`;
const btnSecondary = `${btn} border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50`;
const btnPrimary = `${btn} border-teal-800 bg-teal-800 text-white hover:bg-teal-900`;
// only right and bottom borders: the table uses border-separate so sticky cells keep their lines
const th = 'border-b border-r border-zinc-300 bg-zinc-100 px-1 py-0.5 text-center align-bottom text-[9px] font-bold leading-tight text-zinc-800';
const td = 'border-b border-r border-zinc-300 px-1 py-px align-middle text-[10px] leading-tight';
const num = `${td} text-right tabular-nums`;
// header-block fields of a receiving entry column (compact)
const hIn = 'block h-[17px] w-full min-w-0 rounded border border-zinc-300 bg-white px-0.5 text-[9px] font-normal leading-none text-zinc-900 outline-none focus:border-teal-700 focus:ring-1 focus:ring-teal-700/30 disabled:bg-zinc-50 disabled:text-zinc-500';
const qtyIn = 'block h-[17px] w-full rounded-none border-b border-zinc-200 bg-amber-50/40 px-1 text-right text-[10px] leading-none tabular-nums outline-none focus:bg-amber-50';
// Excel row 13: the sections of the sheet
const BANDS = [
  'bg-zinc-200 text-zinc-800', // 1. Material
  'bg-teal-100 text-teal-900', // 2. Requirement
  'bg-zinc-200 text-zinc-800', // 3. Purchase (PO)
  'bg-teal-100 text-teal-900', // 4. Shipment and receive
  'bg-zinc-200 text-zinc-800', // 5. Store and result
  'bg-amber-100 text-amber-900', // 2b. Stock
];

const API = `${API_URL}/api`;
const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];
const SHIP_MODES = ['', 'FCL', 'LCL', 'Air Freight', 'Courier', 'Sea-Air', 'Air-Sea', 'By Road', 'By Rail', 'Hand Carry', 'Break Bulk', 'Local Delivery'];
const EPS = 0.0005;
const GROUP_H = 24; // height of the sticky BOM row (h-6)

// fixed left columns (can be frozen by clicking the header)
const FREEZE_COLS = [
  { key: 'sl', label: 'SL', w: 26 },
  { key: 'material', label: 'Material', w: 150 },
  { key: 'description', label: 'Description', w: 170 },
  { key: 'article', label: 'Article code', w: 88 },
  { key: 'color', label: 'Color', w: 90 },
  { key: 'supplier', label: 'Supplier', w: 110 },
  { key: 'country', label: 'Country of origin', w: 84 },
  { key: 'unit', label: 'Unit', w: 44 },
  { key: 'cons', label: 'Cons. / pc', w: 54 },
  { key: 'wastage', label: 'Wastage %', w: 54 },
  { key: 'required', label: 'Required Qty', w: 68 },
  { key: 'unitPrice', label: 'Unit Price ($)', w: 62 },
  { key: 'price', label: 'Total Price ($)', w: 70 },
  { key: 'need', label: 'Need to Order', w: 68 },
  { key: 'stock', label: 'Stock Qty', w: 68 },
];
const W_MAT = FREEZE_COLS.slice(0, 8).map((c) => c.w);
const W_REQ = FREEZE_COLS.slice(8, 14).map((c) => c.w);
const W_STOCK = FREEZE_COLS.slice(14).map((c) => c.w);
const W_PONO = 95; // one column per PO number
const W_PO = [62, 70, 76]; // PO qty, Remaining, PO value
const W_RES = [66, 76, 76, 66, 74, 60, 80]; // Total received, Total issued, Last in-house, Balance, In hand, Gmts possible, Status
const W_EXP = 66;
const W_ACT = 66;
const W_ADD = 58;
const DEFAULT_PINS = ['sl', 'material'];
const PIN_KEY = 'bulk-tracking-freeze';

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const fmtQty = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtMoney = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—');
const toInput = (v) => (v ? String(v).slice(0, 10) : ''); // value of <input type="date">
const authHeaders = (user) => ({ 'x-user-id': user?.id || '' });
const uniq = (list) => [...new Set(list.filter(Boolean))].sort();

const STATUS_CLS = {
  Received: 'border-teal-700 bg-teal-50 text-teal-800',
  'In Transit': 'border-zinc-400 bg-white text-zinc-700',
  'PO Pending': 'border-zinc-300 bg-zinc-100 text-zinc-600',
  'From Stock': 'border-zinc-300 bg-white text-zinc-500',
};
const STATUS_HELP = {
  Received: 'All material received',
  'In Transit': 'Material still to come',
  'PO Pending': 'PO is not placed for the full needed qty yet',
  'From Stock': 'Fully covered by stock, nothing to order',
};

// label on the left, field on the right, so the entry header stays short
function HF({ label, title, children }) {
  return (
    <label title={title} className="mt-0.5 grid grid-cols-[34px_minmax(0,1fr)] items-center gap-0.5 text-left text-[9px] font-bold leading-tight text-zinc-700">
      <span className="truncate">{label}</span>
      {children}
    </label>
  );
}

/* ---------- page: select a season, one sheet for every style / model / BOM of it ---------- */
function Tracking({ user }) {
  const [records, setRecords] = useState([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [filter, setFilter] = useState({ season: '', styleNo: '', modelCode: '' });
  const [boms, setBoms] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [message, setMessage] = useState(null);

  // view options: search, status filter, shipment details, full screen
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const [full, setFull] = useState(false);

  // measure the table header so the BOM row can stick right below it
  const [theadEl, setTheadEl] = useState(null);
  const [headH, setHeadH] = useState(0);
  useEffect(() => {
    if (!theadEl) return undefined;
    const ro = new ResizeObserver(() => setHeadH(theadEl.offsetHeight));
    ro.observe(theadEl.closest('table'));
    return () => ro.disconnect();
  }, [theadEl]);

  useEffect(() => {
    if (!full) return undefined;
    const onKey = (ev) => ev.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);

  // frozen columns (click a header to freeze / unfreeze)
  const [pins, setPins] = useState(DEFAULT_PINS);
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(PIN_KEY));
      if (Array.isArray(s)) setPins(s.filter((k) => FREEZE_COLS.some((c) => c.key === k)));
    } catch {}
  }, []);
  const savePins = (next) => {
    setPins(next);
    try {
      localStorage.setItem(PIN_KEY, JSON.stringify(next));
    } catch {}
  };
  const togglePin = (key) => savePins(pins.includes(key) ? pins.filter((k) => k !== key) : [...pins, key]);
  const isPinned = (key) => pins.includes(key);
  const pinLeft = (key) =>
    FREEZE_COLS.slice(0, FREEZE_COLS.findIndex((c) => c.key === key)).reduce((n, c) => n + (pins.includes(c.key) ? c.w : 0), 0);

  // receiving entry edits (shared by all BOMs of the sheet)
  const [drafts, setDrafts] = useState({}); // entryId -> { h: header edits, exp: expected qty edits }
  const [newEntries, setNewEntries] = useState([]); // entries not saved yet
  const [found, setFound] = useState({}); // new entryId -> received info loaded by PO + invoice no
  const [busy, setBusy] = useState(null);

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { ...authHeaders(user), ...(opts.headers || {}) } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || body.message || 'Request failed.');
      return body;
    },
    [user]
  );
  const send = (url, method, body) => call(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  useEffect(() => {
    call('/bulk/tracking/options')
      .then((d) => {
        setRecords(d.records || []);
        const p = new URLSearchParams(window.location.search);
        setFilter({
          season: (p.get('season') || '').toUpperCase(),
          styleNo: (p.get('styleNo') || '').toUpperCase(),
          modelCode: (p.get('modelCode') || '').toUpperCase(),
        });
      })
      .catch((err) => setMessage({ type: 'error', text: err.message }))
      .finally(() => setOptionsLoading(false));
  }, [call]);

  const load = useCallback(async () => {
    if (!filter.season) {
      setBoms([]);
      setLoadedOnce(false);
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const qs = new URLSearchParams();
      qs.set('season', filter.season);
      if (filter.styleNo) qs.set('styleNo', filter.styleNo);
      if (filter.modelCode) qs.set('modelCode', filter.modelCode);
      setBoms((await call(`/bulk/tracking?${qs}`)).boms || []);
      setLoadedOnce(true);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call, filter]);

  useEffect(() => {
    load();
  }, [load]);

  const hasUnsaved = Object.keys(drafts).length > 0 || newEntries.length > 0;
  useEffect(() => {
    if (!hasUnsaved) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsaved]);

  const inSeason = useMemo(() => records.filter((r) => r.season === filter.season), [records, filter.season]);
  const seasons = useMemo(() => uniq(records.map((r) => r.season)), [records]);
  const styleNos = uniq(inSeason.map((r) => r.styleNo));
  const models = uniq(inSeason.filter((r) => !filter.styleNo || r.styleNo === filter.styleNo).map((r) => r.modelCode));

  const changeFilter = (patch) => {
    if (hasUnsaved && !window.confirm('Change the selection? Unsaved receiving entry changes will be lost.')) return;
    setDrafts({});
    setNewEntries([]);
    setBoms([]);
    setLoadedOnce(false);
    setMessage(null);
    setQuery('');
    setStatusFilter('');
    setFilter((f) => ({ ...f, ...patch }));
  };

  /* ---------- merged sheet data: all POs and all receiving entries of the selection ---------- */
  const allPos = useMemo(() => {
    const map = new Map();
    boms.forEach((b) =>
      (b.pos || []).forEach((p) => {
        if (!map.has(p.poId)) map.set(p.poId, p);
      })
    );
    return [...map.values()].sort((a, b) => String(a.poNo).localeCompare(String(b.poNo)));
  }, [boms]);

  const savedEntries = useMemo(() => {
    const map = new Map();
    boms.forEach((b) =>
      (b.entries || []).forEach((e) => {
        const cur = map.get(e.entryId);
        if (!cur) {
          map.set(e.entryId, {
            ...e,
            qtys: { ...(e.qtys || {}) },
            expected: { ...(e.expected || {}) },
            receiptIds: { ...(e.receiptIds || {}) },
          });
          return;
        }
        Object.assign(cur.qtys, e.qtys || {});
        Object.assign(cur.expected, e.expected || {});
        Object.assign(cur.receiptIds, e.receiptIds || {});
      })
    );
    return [...map.values()]
      .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))
      .map((e, i) => ({ ...e, no: i + 1 }));
  }, [boms]);

  const entries = useMemo(
    () => [...savedEntries, ...newEntries.map((n, i) => ({ ...n, no: savedEntries.length + i + 1, isNew: true }))],
    [savedEntries, newEntries]
  );

  // One group = one BOM (style + model + season + BOM no). Rows stay in category order.
  const groups = useMemo(
    () =>
      boms.map((b) => {
        const rows = b.rows || [];
        const ordered = [
          ...CATEGORIES.flatMap((cat) => rows.filter((r) => r.category === cat)),
          ...rows.filter((r) => !CATEGORIES.includes(r.category)),
        ];
        const byCat = CATEGORIES.map((cat) => ({ cat, items: ordered.filter((r) => r.category === cat) })).filter((g) => g.items.length);
        const otherCats = ordered.filter((r) => !CATEGORIES.includes(r.category));
        if (otherCats.length) byCat.push({ cat: 'Other', items: otherCats });
        return { bom: b, rows: ordered, byCat };
      }),
    [boms]
  );

  const allRows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);

  const head = (e) => ({ ...e, ...(drafts[e.entryId]?.h || {}) });

  // expected qty to receive: manual entry (draft first, then saved value)
  const expectedOf = (e, rowId) => {
    const d = drafts[e.entryId]?.exp;
    if (d && rowId in d) return d[rowId];
    const v = e.expected?.[rowId];
    return v === undefined || v === null ? '' : String(v);
  };
  // actual received qty: automatic, from the saved receipts in the Bulk Material Receiving Store
  const actualOf = (e, rowId) => Number(e.qtys?.[rowId] ?? found[e.entryId]?.qtys?.[rowId]) || 0;

  const setHead = (id, key, val) =>
    setDrafts((d) => ({ ...d, [id]: { h: { ...(d[id]?.h || {}), [key]: val }, exp: d[id]?.exp || {} } }));
  const setExp = (id, rowId, val) =>
    setDrafts((d) => ({ ...d, [id]: { h: d[id]?.h || {}, exp: { ...(d[id]?.exp || {}), [rowId]: val } } }));
  const dropDraft = (id) =>
    setDrafts((d) => {
      const next = { ...d };
      delete next[id];
      return next;
    });

  const addEntry = () => {
    const id = `new-${Date.now()}`;
    setNewEntries((n) => [
      ...n,
      { entryId: id, poId: '', poNo: '', invoiceNo: '', shipType: '', port: '', awb: '', pkg: '', atd: '', eta: '', inDate: null, qtys: {}, expected: {} },
    ]);
  };

  // PO + invoice no already received in the Bulk Material Receiving Store? Load that info.
  const lookupInvoice = useCallback(
    async (id, poId, invoiceNo) => {
      const inv = String(invoiceNo || '').trim();
      if (!poId || !inv) return;
      try {
        const d = await call(`/bulk/tracking/invoice?poId=${encodeURIComponent(poId)}&invoiceNo=${encodeURIComponent(inv)}`);
        if (!d.found) return;
        const f = d.entry;
        setFound((cur) => ({ ...cur, [id]: { qtys: f.qtys || {}, expected: f.expected || {} } }));
        setDrafts((cur) => {
          const prev = cur[id] || { h: {}, exp: {} };
          const expPatch = {};
          Object.entries(f.expected || {}).forEach(([rowId, v]) => {
            if (!(rowId in prev.exp)) expPatch[rowId] = String(v);
          });
          return {
            ...cur,
            [id]: {
              h: {
                ...prev.h,
                shipType: f.shipType || '',
                port: f.port || '',
                awb: f.awb || '',
                pkg: f.pkg || '',
                atd: toInput(f.atd),
                eta: toInput(f.eta),
                inDate: f.inDate || null,
              },
              exp: { ...prev.exp, ...expPatch },
            },
          };
        });
        setMessage({ type: 'ok', text: `Received info of invoice ${inv} loaded from the Bulk Material Receiving Store.` });
      } catch {}
    },
    [call]
  );

  // total actual received qty of a BOM row on entries of one PO
  const recvByPo = (row, poId) =>
    entries.reduce((n, e) => (head(e).poId === poId ? n + actualOf(e, row.rowId) : n), 0);

  /* ---------- per material: the right-hand side of the Excel sheet ---------- */
  const calc = (row) => {
    let received = 0;
    let lastIn = '';
    entries.forEach((e) => {
      const qty = actualOf(e, row.rowId);
      if (qty > 0) {
        received += qty;
        const d = toInput(e.inDate);
        if (d && d > lastIn) lastIn = d;
      }
    });
    received = round3(received);
    const balance = round3(Math.max(row.orderedQty - received, 0));
    const issued = round3(row.issuedQty || 0);
    const inHand = round3(received + (Number(row.stockQty) || 0) - issued);
    const price = round3((Number(row.unitPrice) || 0) * (Number(row.requiredQty) || 0));
    const perPc = (Number(row.consumption) || 0) * (1 + (Number(row.wastage) || 0) / 100);
    const gmts = perPc > 0 ? Math.floor((inHand + EPS) / perPc) : null;
    const value = round3(row.pos.reduce((n, p) => n + p.qty * (p.unitPrice || 0), 0));
    let status;
    if (row.orderedQty + EPS < row.needQty) status = 'PO Pending';
    else if (row.needQty <= EPS && row.orderedQty <= EPS) status = 'From Stock';
    else if (balance <= EPS) status = 'Received';
    else status = 'In Transit';
    return { received, issued, lastIn, balance, inHand, price, gmts, value, status };
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const calcs = useMemo(() => new Map(allRows.map((r) => [r.rowId, calc(r)])), [allRows, entries]);

  const totalValue = [...calcs.values()].reduce((n, c) => n + c.value, 0);

  // search and status filter only change which rows are shown, never what is saved or totalled
  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (r) =>
      (!statusFilter || calcs.get(r.rowId)?.status === statusFilter) &&
      (!q ||
        [r.materialName, r.materialDescription, r.articleCode, r.materialColorName, r.supplier].some((v) =>
          String(v || '').toLowerCase().includes(q)
        ));
    return groups
      .map((g) => ({ ...g, byCat: g.byCat.map((c) => ({ ...c, items: c.items.filter(match) })).filter((c) => c.items.length) }))
      .filter((g) => g.byCat.length);
  }, [groups, calcs, query, statusFilter]);

  /* ---------- save / discard a receiving entry ---------- */
  const saveEntry = async (e, no) => {
    const h = head(e);
    if (!h.poId) return setMessage({ type: 'error', text: `Entry ${no}: select the PO of this entry.` });
    const invoiceNo = String(h.invoiceNo || '').trim();
    if (!invoiceNo) return setMessage({ type: 'error', text: `Entry ${no}: enter the supplier invoice no.` });
    const atd = toInput(h.atd);
    const eta = toInput(h.eta);
    if (atd && eta && eta < atd) return setMessage({ type: 'error', text: `Entry ${no}: ETA cannot be before ATD.` });
    if (atd && e.inDate && toInput(e.inDate) < atd) return setMessage({ type: 'error', text: `Entry ${no}: ATA (in date) cannot be before ATD.` });
    const awb = String(h.awb || '').trim();
    const port = String(h.port || '').trim();
    const pkg = String(h.pkg || '').trim();
    const shipType = h.shipType || '';

    const rowsOfPo = allRows.filter((r) => r.pos.some((p) => p.poId === h.poId && p.qty > 0));
    const expNum = (r) => {
      const t = expectedOf(e, r.rowId);
      return t === '' ? 0 : Number(t);
    };
    for (const r of rowsOfPo) {
      const q = expNum(r);
      if (!Number.isFinite(q) || q < 0) return setMessage({ type: 'error', text: `${r.materialName}: enter a valid expected quantity.` });
    }
    const header = { shipType, port, awb, pkg, atd: atd || '', eta: eta || '' };

    setBusy(e.entryId);
    setMessage(null);
    try {
      if (e.isNew) {
        const lines = rowsOfPo.filter((r) => expNum(r) > 0).map((r) => ({ rowId: r.rowId, expectedQty: expNum(r) }));
        await send('/bulk/receiving', 'POST', { poId: h.poId, supplierInvoiceNo: invoiceNo, ...header, lines });
      } else {
        // Update the saved rows of this entry, then add new rows under the same invoice.
        const receiptIds = e.receiptIds || {};
        const changed = {};
        if (String(e.invoiceNo || '') !== invoiceNo) changed.supplierInvoiceNo = invoiceNo;
        if (String(e.shipType || '') !== shipType) changed.shipType = shipType;
        if (String(e.port || '') !== port) changed.port = port;
        if (String(e.awb || '') !== awb) changed.awb = awb;
        if (String(e.pkg || '') !== pkg) changed.pkg = pkg;
        if (toInput(e.atd) !== atd) changed.atd = atd;
        if (toInput(e.eta) !== eta) changed.eta = eta;

        for (const r of rowsOfPo) {
          const receiptId = receiptIds[r.rowId];
          if (!receiptId) continue;
          const payload = { ...changed, ...(Object.keys(changed).length ? { wholeInvoice: true } : {}) };
          const before = String(e.expected?.[r.rowId] ?? '');
          const now = String(expectedOf(e, r.rowId));
          if (before !== now) payload.expectedQty = Number(now) || 0;
          if (Object.keys(payload).length) await send(`/bulk/receiving/${h.poId}/${receiptId}`, 'PATCH', payload);
        }
        const newLines = rowsOfPo.filter((r) => !receiptIds[r.rowId] && expNum(r) > 0).map((r) => ({ rowId: r.rowId, expectedQty: expNum(r) }));
        if (newLines.length) await send('/bulk/receiving', 'POST', { poId: h.poId, supplierInvoiceNo: invoiceNo, ...header, lines: newLines });
      }
      dropDraft(e.entryId);
      if (e.isNew) {
        setNewEntries((n) => n.filter((x) => x.entryId !== e.entryId));
        setFound((f) => {
          const next = { ...f };
          delete next[e.entryId];
          return next;
        });
      }
      await load();
      // set after load(), which clears the message
      setMessage({ type: 'ok', text: `Receiving entry ${no} saved (${allPos.find((p) => p.poId === h.poId)?.poNo || h.poNo}).` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  };

  const removeEntry = (e) => {
    if (!e.isNew) return setMessage({ type: 'error', text: 'Voiding a received entry is not allowed.' });
    setNewEntries((n) => n.filter((x) => x.entryId !== e.entryId));
    dropDraft(e.entryId);
    setFound((f) => {
      const next = { ...f };
      delete next[e.entryId];
      return next;
    });
  };

  // change a header field of a new entry; a matching PO + invoice no loads the received info
  const changeHead = (e, key, val) => {
    const cur = head(e);
    setHead(e.entryId, key, val);
    if (!e.isNew) return;
    const poId = key === 'poId' ? val : cur.poId;
    const inv = key === 'invoiceNo' ? val : cur.invoiceNo;
    if (poId && String(inv || '').trim()) lookupInvoice(e.entryId, poId, inv);
  };

  /* ---------- layout numbers ---------- */
  const poNos = allPos;
  const wFixed = [...FREEZE_COLS.map((c) => c.w), ...W_RES];
  const tableWidth = wFixed.reduce((n, w) => n + w, 0) + W_PO.reduce((n, w) => n + w, 0) + poNos.length * W_PONO + entries.length * (W_EXP + W_ACT) + W_ADD;
  const totalCols = FREEZE_COLS.length + W_PO.length + poNos.length + entries.length * 2 + 1 + W_RES.length;

  const select = (label, key, options, empty, disabled) => (
    <label className="w-48 text-xs font-medium text-zinc-700">
      {label}
      <select
        value={filter[key]}
        disabled={disabled || optionsLoading || loading}
        onChange={(e) =>
          changeFilter(
            key === 'season'
              ? { season: e.target.value, styleNo: '', modelCode: '' }
              : key === 'styleNo'
                ? { styleNo: e.target.value, modelCode: '' }
                : { modelCode: e.target.value }
          )
        }
        className={inputCls}
      >
        <option value="">{empty}</option>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );

  // data cell of a fixed left column (frozen when its header is clicked)
  const fixedTd = (key, inner, cls = '') => {
    const on = isPinned(key);
    return (
      <td key={key} style={on ? { position: 'sticky', left: pinLeft(key) } : undefined} className={`${td} ${on ? 'z-10' : ''} ${cls}`}>
        {inner}
      </td>
    );
  };

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">MC Order Tracking (Bulk)</h2>
      <p className="text-xs text-zinc-500">
        One sheet for the whole season: all styles, models and BOMs of the selected season with purchase orders, receiving entries and stock. Enter the expected qty to receive here; the actual received qty comes automatically from the{' '}
        <Link href="/mc-material-receiving-store" className="text-teal-800 hover:underline">MC Material Receiving Store</Link>. Over-delivery is allowed and shown in red. Voiding is not allowed. Stock and PO quantities are managed on{' '}
        <Link href="/mc-purchase-order" className="text-teal-800 hover:underline">MC Purchase Orders</Link>.
      </p>

      <div className="my-2 flex flex-wrap items-end gap-3">
        {select('Season', 'season', seasons, optionsLoading ? 'Loading seasons…' : 'Select season')}
        {select('Style (optional)', 'styleNo', styleNos, 'All styles', !filter.season)}
        {select('Model (optional)', 'modelCode', models, 'All models', !filter.season)}
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-zinc-500" aria-label="Loading" /> : null}
      </div>

      {message ? (
        <div role="status" className={`mb-2 rounded-md border border-l-4 border-zinc-300 bg-white px-3 py-1.5 text-xs ${message.type === 'ok' ? 'border-l-teal-700' : 'border-l-red-700 text-red-700'}`}>
          {message.text}
        </div>
      ) : null}

      {!filter.season ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
          Select a season to see all its styles, models and BOMs.
        </div>
      ) : !loadedOnce && loading ? (
        <div className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Loading season…
        </div>
      ) : allRows.length === 0 ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
          No BOM material found for this season selection.
        </div>
      ) : (
        <div className={full ? 'fixed inset-0 z-50 flex flex-col bg-white p-2' : ''}>
          {full && message ? (
            <p role="status" className={`mb-1 text-xs ${message.type === 'ok' ? 'text-teal-800' : 'text-red-700'}`}>{message.text}</p>
          ) : null}

          {/* Toolbar */}
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-300 bg-white px-3 py-1">
            <p className="text-xs text-zinc-500">
              <span className="font-semibold text-zinc-900">Tracking</span> · <span className="tabular-nums">{groups.length}</span> BOM{groups.length === 1 ? '' : 's'} · <span className="tabular-nums">{allRows.length}</span> materials · <span className="tabular-nums">{entries.length}</span> receiving entr{entries.length === 1 ? 'y' : 'ies'}
              {hasUnsaved ? ' · unsaved changes (use Save on the entry column)' : ''}
              <span className="block text-[10px]">Click a column header to freeze or unfreeze it. Frozen columns stay visible when you scroll right.</span>
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="relative">
                <Search className="absolute left-1.5 top-1.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                <input value={query} onChange={(ev) => setQuery(ev.target.value)} placeholder="Material, article, color, supplier" aria-label="Search material" className={`${inputCls} !w-60 !pl-7`} />
              </label>
              <select value={statusFilter} onChange={(ev) => setStatusFilter(ev.target.value)} aria-label="Status filter" className={`${inputCls} !w-32`}>
                <option value="">All status</option>
                {Object.keys(STATUS_HELP).map((s) => <option key={s}>{s}</option>)}
              </select>
              <button type="button" onClick={() => setShowDetails((v) => !v)} className={btnSecondary}>
                {showDetails ? 'Hide shipment details' : 'Show shipment details'}
              </button>
              {pins.length !== DEFAULT_PINS.length || pins.some((k) => !DEFAULT_PINS.includes(k)) ? (
                <button type="button" onClick={() => savePins(DEFAULT_PINS)} className={btnSecondary}>
                  Reset freeze
                </button>
              ) : null}
              <button type="button" onClick={addEntry} disabled={poNos.length === 0} title={poNos.length === 0 ? 'No purchase order for this season selection yet' : undefined} className={btnSecondary}>
                <span className="inline-flex items-center gap-1"><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add receiving entry</span>
              </button>
              <button type="button" onClick={() => setFull((v) => !v)} className={btnSecondary} aria-label={full ? 'Exit full screen' : 'Full screen'} title={full ? 'Exit full screen (Esc)' : 'Full screen'}>
                {full ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            </div>
          </div>

          <div
            className={`overflow-auto rounded-md border border-zinc-300 bg-white ${full ? 'min-h-0 flex-1' : 'max-h-[calc(100dvh-170px)] min-h-[320px]'}`}
            style={{ scrollPaddingTop: headH + GROUP_H * 2 }}
          >
            <table className="table-fixed border-separate border-spacing-0 text-left" style={{ width: tableWidth }}>
              <colgroup>
                {FREEZE_COLS.map((c) => <col key={c.key} style={{ width: c.w }} />)}
                {poNos.map((p) => <col key={p.poId} style={{ width: W_PONO }} />)}
                {W_PO.map((w, i) => <col key={`p${i}`} style={{ width: w }} />)}
                {entries.map((e) => (
                  <Fragment key={e.entryId}>
                    <col style={{ width: W_EXP }} />
                    <col style={{ width: W_ACT }} />
                  </Fragment>
                ))}
                <col style={{ width: W_ADD }} />
                {W_RES.map((w, i) => <col key={`r${i}`} style={{ width: w }} />)}
              </colgroup>
              <thead ref={setTheadEl} className="sticky top-0 z-30">
                {/* Excel row 13: the sections */}
                <tr>
                  <th colSpan={W_MAT.length} className={`${th} ${BANDS[0]} !text-[10px]`}>Material</th>
                  <th colSpan={W_REQ.length} className={`${th} ${BANDS[1]} !text-[10px]`}>Requirement</th>
                  <th colSpan={W_STOCK.length} className={`${th} ${BANDS[5]} !text-[10px]`}>Stock</th>
                  <th colSpan={poNos.length + W_PO.length} className={`${th} ${BANDS[2]} !text-[10px]`}>Purchase (PO)</th>
                  <th colSpan={entries.length * 2 + 1} className={`${th} ${BANDS[3]} !text-[10px]`}>Shipment &amp; receive (Exp = expected · Act = actual auto)</th>
                  <th colSpan={W_RES.length} className={`${th} ${BANDS[4]} !text-[10px]`}>Store &amp; result</th>
                </tr>
                <tr>
                  {FREEZE_COLS.map((c) => {
                    const on = isPinned(c.key);
                    return (
                      <th
                        key={c.key}
                        onClick={() => togglePin(c.key)}
                        title="Click to freeze or unfreeze this column"
                        style={on ? { position: 'sticky', left: pinLeft(c.key) } : undefined}
                        className={`${th} cursor-pointer select-none ${on ? 'z-30 !bg-teal-100 !text-teal-900' : ''}`}
                      >
                        {c.label}
                      </th>
                    );
                  })}
                  {poNos.map((p) => <th key={p.poId} className={th} title={`${p.poNo}${p.supplier ? ` · ${p.supplier}` : ''} (order qty)`}>{p.poNo}</th>)}
                  {['PO Qty', 'Remaining to Order', 'PO Value ($)'].map((l) => <th key={l} className={th}>{l}</th>)}

                  {entries.map((e) => {
                    const h = head(e);
                    const id = e.entryId;
                    const dirty = e.isNew || Boolean(drafts[id]);
                    const poLocked = !e.isNew;
                    return (
                      <th key={id} colSpan={2} className={`border-b border-r border-zinc-300 p-1 text-left align-top font-normal ${dirty ? 'bg-amber-50' : 'bg-teal-50'}`}>
                        <div className="flex items-center justify-between gap-1">
                          <span className="whitespace-nowrap text-[10px] font-bold text-teal-900">Entry {e.no}</span>
                          <span className="truncate text-[9px] font-bold text-zinc-600">{h.poId ? poNos.find((p) => p.poId === h.poId)?.poNo || h.poNo : ''}</span>
                        </div>
                        <HF label="PO/Inv">
                          <div className="min-w-0 space-y-0.5">
                            <select value={h.poId || ''} onChange={(ev) => changeHead(e, 'poId', ev.target.value)} disabled={poLocked} aria-label="PO" className={hIn}>
                              <option value="">Select PO</option>
                              {poNos.map((p) => <option key={p.poId} value={p.poId}>{p.poNo} · {p.supplier}</option>)}
                            </select>
                            <input value={h.invoiceNo || ''} onChange={(ev) => changeHead(e, 'invoiceNo', ev.target.value)} aria-label="Invoice no" placeholder="Invoice no" className={hIn} />
                          </div>
                        </HF>
                        {showDetails || e.isNew ? (
                          <>
                            <HF label="Mode" title="Shipment Mode">
                              <select value={h.shipType || ''} onChange={(ev) => setHead(id, 'shipType', ev.target.value)} aria-label="Shipment mode" className={hIn}>
                                {SHIP_MODES.map((o) => <option key={o} value={o}>{o || '—'}</option>)}
                              </select>
                            </HF>
                            <HF label="Port" title="Port">
                              <input value={h.port || ''} onChange={(ev) => setHead(id, 'port', ev.target.value)} aria-label="Port" className={hIn} />
                            </HF>
                            <HF label="AWB" title="BL / AWB No">
                              <input value={h.awb || ''} onChange={(ev) => setHead(id, 'awb', ev.target.value)} aria-label="AWB" className={hIn} />
                            </HF>
                            <HF label="PKG" title="Packages (PKG)">
                              <input value={h.pkg || ''} onChange={(ev) => setHead(id, 'pkg', ev.target.value)} aria-label="PKG" className={hIn} />
                            </HF>
                            <HF label="ATD" title="Actual Time of Departure">
                              <input type="date" value={toInput(h.atd)} onChange={(ev) => setHead(id, 'atd', ev.target.value)} aria-label="ATD" className={`${hIn} tabular-nums`} />
                            </HF>
                            <HF label="ETA" title="Estimated Time of Arrival">
                              <input type="date" value={toInput(h.eta)} onChange={(ev) => setHead(id, 'eta', ev.target.value)} aria-label="ETA" className={`${hIn} tabular-nums`} />
                            </HF>
                            <HF label="ATA" title="ATA (In Date) — automatic: the in date of the receipt saved in MC Material Receiving Store">
                              <input readOnly value={toInput(h.inDate) || 'Auto'} aria-label="ATA (In date, auto)" className={`${hIn} bg-zinc-50 tabular-nums text-zinc-600`} />
                            </HF>
                          </>
                        ) : (
                          <p className="mt-0.5 text-[9px] text-zinc-600">
                            ETA {h.eta ? fmtDate(h.eta) : '—'}
                            <br />
                            ATA {h.inDate ? fmtDate(h.inDate) : '—'}
                          </p>
                        )}
                        <div className="mt-1 flex gap-1">
                          <button type="button" onClick={() => saveEntry(e, e.no)} disabled={!dirty || busy === id} className={`${btnPrimary} flex-1 !py-0.5 !text-[10px] !font-bold`}>
                            <span className="inline-flex items-center gap-1">
                              {busy === id ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save className="h-3 w-3" aria-hidden="true" />}
                              Save
                            </span>
                          </button>
                          {e.isNew ? (
                            <button type="button" onClick={() => removeEntry(e)} disabled={busy === id} aria-label={`Discard entry ${e.no}`} className={`rounded-md border border-red-300 bg-white px-1.5 py-0.5 text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`}>
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                        <div className="mt-0.5 grid grid-cols-2 gap-px border-t border-zinc-300 pt-0.5 text-center text-[9px] font-bold text-zinc-700">
                          <span title="Expected qty to receive — type it here at any time">Expected</span>
                          <span title="Actual received qty — automatic from the Bulk Material Receiving Store">Actual</span>
                        </div>
                      </th>
                    );
                  })}
                  <th className="border-b border-r border-zinc-300 bg-teal-50 p-1 align-top">
                    <button type="button" onClick={addEntry} disabled={poNos.length === 0} className={`${btnSecondary} w-full !px-1 !py-0.5 !text-[10px] !font-bold`}>
                      <span className="inline-flex items-center gap-0.5"><Plus className="h-3 w-3" aria-hidden="true" /> Entry</span>
                    </button>
                  </th>

                  {['Total Received', 'Total Issued in Production', 'Last In-house Date', 'Balance to Receive', 'In Hand (Received + Stock adj. - Issued)', 'Gmts Possible (pcs)', 'Status'].map((l) => <th key={l} className={th}>{l}</th>)}
                </tr>
              </thead>

              <tbody>
                {visibleGroups.length === 0 ? (
                  <tr>
                    <td colSpan={totalCols} className="p-4 text-xs text-zinc-500">No material matches this search or status.</td>
                  </tr>
                ) : null}
                {visibleGroups.map(({ bom: b, rows: bomRows, byCat }) => {
                  const counts = {};
                  bomRows.forEach((r) => {
                    const st = (calcs.get(r.rowId) || calc(r)).status;
                    counts[st] = (counts[st] || 0) + 1;
                  });
                  return (
                    <Fragment key={b.bomId}>
                      {/* Gap + group header: one style + model + season + BOM */}
                      <tr aria-hidden="true">
                        <td colSpan={totalCols} className="h-3 border-b border-zinc-300 bg-zinc-200 p-0" />
                      </tr>
                      <tr>
                        <td colSpan={totalCols} style={{ top: headH }} className="sticky z-20 h-6 border-b border-r border-zinc-300 bg-teal-50 px-2 py-0 align-middle">
                          <div className="sticky left-2 inline-flex items-center gap-x-4 whitespace-nowrap text-[10px]">
                            <span className="text-[11px] font-bold text-teal-900">{b.styleNo} / {b.modelCode} · {b.season}</span>
                            <span className="text-zinc-700"><span className="text-zinc-500">BOM</span> <span className="font-semibold">{b.bomNo}</span></span>
                            <span className="text-zinc-700"><span className="text-zinc-500">Buyer</span> {b.customer || '—'}</span>
                            <span className="text-zinc-700"><span className="text-zinc-500">Color</span> {b.colorName || '—'}</span>
                            <span className="text-zinc-700"><span className="text-zinc-500">Order qty</span> <span className="font-semibold tabular-nums">{fmtQty(b.orderQty)} pcs</span></span>
                            <span className="text-zinc-700"><span className="text-zinc-500">Materials</span> <span className="font-semibold tabular-nums">{bomRows.length}</span></span>
                            <span className="flex gap-1.5">
                              {Object.entries(counts).map(([st, n]) => (
                                <span key={st} title={STATUS_HELP[st]} className={`rounded-md border px-1.5 text-[10px] tabular-nums ${STATUS_CLS[st]}`}>{st} · {n}</span>
                              ))}
                            </span>
                          </div>
                        </td>
                      </tr>
                      {byCat.map(({ cat, items }) => (
                        <Fragment key={`${b.bomId}|${cat}`}>
                          <tr>
                            <td colSpan={totalCols} style={{ top: headH + GROUP_H }} className="sticky z-20 border-b border-r border-zinc-300 bg-zinc-50 py-0.5">
                              <span className="sticky left-2 inline-block px-2 text-[11px] font-semibold">
                                {cat} <span className="font-normal tabular-nums text-zinc-500">({items.length})</span>
                              </span>
                            </td>
                          </tr>
                          {items.map((r) => {
                            const c = calcs.get(r.rowId) || calc(r);
                            const sl = bomRows.indexOf(r) + 1;
                            return (
                              <tr key={r.rowId} className="hover:bg-zinc-50/60">
                                {fixedTd('sl', sl, 'bg-zinc-100 text-center tabular-nums text-zinc-500')}
                                {fixedTd('material', r.materialName, 'bg-white font-medium')}
                                {fixedTd('description', r.materialDescription || '—', 'bg-white whitespace-pre-wrap text-zinc-700')}
                                {fixedTd('article', r.articleCode || '—', 'bg-white')}
                                {fixedTd('color', r.materialColorName || '—', 'bg-white')}
                                {fixedTd('supplier', r.supplier || '—', 'bg-white')}
                                {fixedTd('country', r.countryOrigin || '—', 'bg-white')}
                                {fixedTd('unit', r.unit, 'bg-white')}

                                {fixedTd('cons', fmtQty(r.consumption), 'bg-white text-right tabular-nums')}
                                {fixedTd('wastage', fmtQty(r.wastage), 'bg-white text-right tabular-nums')}
                                {fixedTd('required', fmtQty(r.requiredQty), 'bg-white text-right tabular-nums font-semibold')}
                                {fixedTd('unitPrice', r.unitPrice ? fmtMoney(r.unitPrice) : '—', 'bg-white text-right tabular-nums')}
                                {fixedTd('price', <span title="Unit price × Required qty">{c.price ? fmtMoney(c.price) : '—'}</span>, 'bg-white text-right tabular-nums')}
                                {fixedTd('need', fmtQty(r.needQty), 'bg-white text-right tabular-nums font-semibold')}
                                {fixedTd('stock', <span title="Stock qty reserved from bulk stock on MC Purchase Orders">{fmtQty(r.stockQty)}</span>, 'bg-white text-right tabular-nums font-semibold text-amber-900')}

                                {poNos.map((po) => {
                                  const hit = r.pos.find((p) => p.poId === po.poId);
                                  return hit ? (
                                    <td key={po.poId} className={`${num} font-semibold text-teal-800`} title={`${po.poNo}: ${fmtQty(hit.qty)} ${r.unit || ''}`}>{fmtQty(hit.qty)}</td>
                                  ) : (
                                    <td key={po.poId} className={`${td} bg-zinc-50 text-center text-zinc-300`}>–</td>
                                  );
                                })}
                                <td className={`${num} font-semibold`}>{fmtQty(r.orderedQty)}</td>
                                <td className={`${num} font-semibold ${r.remainingQty > EPS ? 'text-red-700' : 'text-teal-800'}`}>{fmtQty(r.remainingQty)}</td>
                                <td className={num}>{c.value ? fmtMoney(c.value) : '—'}</td>

                                {entries.map((e) => {
                                  const h = head(e);
                                  const poQty = r.pos.find((p) => p.poId === h.poId)?.qty;
                                  if (!h.poId || !(poQty > 0)) {
                                    return (
                                      <Fragment key={e.entryId}>
                                        <td className={`${td} bg-zinc-50 text-center text-zinc-300`}>–</td>
                                        <td className={`${td} bg-zinc-50 text-center text-zinc-300`}>–</td>
                                      </Fragment>
                                    );
                                  }
                                  const total = recvByPo(r, h.poId);
                                  const over = total > poQty + EPS;
                                  const actual = actualOf(e, r.rowId);
                                  return (
                                    <Fragment key={e.entryId}>
                                      <td className={`${td} p-0 align-middle ${over ? 'bg-red-50' : ''}`}>
                                        <input
                                          type="number"
                                          min={0}
                                          step="any"
                                          value={expectedOf(e, r.rowId)}
                                          onChange={(ev) => setExp(e.entryId, r.rowId, ev.target.value)}
                                          aria-label={`Entry ${e.no} expected qty of ${r.materialName}`}
                                          title="Expected qty to receive (manual entry, can be changed at any time)"
                                          placeholder="—"
                                          className={`${qtyIn} h-[20px] border-b-0 border-r border-zinc-300 px-1`}
                                        />
                                      </td>
                                      <td className={`${td} p-0 align-middle ${over ? 'bg-red-50' : ''}`}>
                                        <span
                                          title={`Actual received qty (auto from Bulk Material Receiving Store). PO qty ${fmtQty(poQty)}${over ? ' · over-delivery' : ''}`}
                                          className={`block h-[20px] px-1 text-right text-[10px] font-semibold leading-[20px] tabular-nums ${over ? 'text-red-700' : actual > 0 ? 'text-teal-800' : 'text-zinc-400'}`}
                                        >
                                          {actual > 0 ? fmtQty(actual) : '—'}
                                        </span>
                                        {over ? <span className="block px-1 pb-0.5 text-[9px] font-bold leading-tight text-red-700">Over by {fmtQty(round3(total - poQty))}</span> : null}
                                      </td>
                                    </Fragment>
                                  );
                                })}
                                <td className={`${td} bg-zinc-50`} />

                                <td className={`${num} font-semibold`}>{fmtQty(c.received)}</td>
                                <td className={`${num} font-semibold`} title="Total qty issued in production (from MC Stock)">{fmtQty(c.issued)}</td>
                                <td className={`${td} whitespace-nowrap tabular-nums`}>{c.lastIn ? fmtDate(c.lastIn) : ''}</td>
                                <td className={num}>{fmtQty(c.balance)}</td>
                                <td className={num} title="Received + Stock adjusted - Total issued in production">{fmtQty(c.inHand)}</td>
                                <td className={num}>{c.gmts === null ? '—' : fmtQty(c.gmts)}</td>
                                <td className={td}>
                                  <span title={STATUS_HELP[c.status]} className={`whitespace-nowrap rounded-md border px-1 py-0.5 text-[10px] ${STATUS_CLS[c.status]}`}>{c.status}</span>
                                </td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0 z-20">
                <tr className="bg-zinc-50 font-semibold">
                  <td colSpan={FREEZE_COLS.length + poNos.length + 2} className={`${td} bg-zinc-50 border-t text-right`}>TOTAL PO Value ($)</td>
                  <td className={`${num} bg-zinc-50 border-t`}>{fmtMoney(totalValue)}</td>
                  <td colSpan={totalCols - (FREEZE_COLS.length + poNos.length + 3)} className={`${td} bg-zinc-50 border-t`} />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Status legend (Excel rows 39-44) */}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-600">
            {Object.entries(STATUS_HELP).map(([st, help]) => (
              <span key={st}>
                <span className={`mr-1 rounded-md border px-1 py-0.5 ${STATUS_CLS[st]}`}>{st}</span>
                {help}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function McOrderTrackingPage() {
  return <AppShell>{({ user }) => <Tracking user={user} />}</AppShell>;
}