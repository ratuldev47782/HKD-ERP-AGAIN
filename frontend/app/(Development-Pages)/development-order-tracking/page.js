// frontend/app/(Development-Pages)/development-order-tracking/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import AppShell, { API_URL } from '../../components/AppShell';

const API = `${API_URL}/api`;
const inputCls = 'w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25';
const cellCls = 'block h-7 w-full bg-transparent px-1.5 text-[11px] outline-none focus:bg-teal-50 focus:ring-2 focus:ring-inset focus:ring-teal-700';
const LAB_DIP = ['', 'Validated', 'Not Validated', 'N/A', 'Pending'];
const STATUS = {
  Inhouse: 'bg-teal-100 text-teal-900',
  Stock: 'bg-amber-100 text-amber-900',
  Partial: 'bg-amber-50 text-amber-800',
  'PO Pending': 'text-red-700',
};

// Same column order as the Excel sheet. `edit` marks the cells the user can update.
const COLS = [
  ['Brand', 'brand', 80],
  ['Style', 'styleNo', 70],
  ['Gmt Model & Color', 'gmtColor', 170],
  ['Model', 'modelCode', 70],
  ['Material', 'materialName', 180],
  ['Model Code', 'materialModelCode', 90],
  ['Description', 'materialDescription', 230],
  ['Article Code', 'articleCode', 80],
  ['Material Color', 'materialColorName', 140],
  ['Size', 'size', 60],
  ['Qty', 'qty', 60],
  ['Received Qty', 'received', 75],
  ['Unit', 'unit', 45],
  ['Supplier', 'supplier', 110],
  ['Country', 'countryOrigin', 75],
  ['Responsible', 'responsible', 100, 'text'],
  ['PO No.', 'poNo', 100],
  ['PO Date', 'poDate', 75],
  ['Easy Sample Order', 'easySampleOrder', 110, 'text'],
  ['Lab dip status', 'labDipStatus', 110, 'select'],
  ['ETD', 'etd', 125, 'date'],
  ['ETA', 'eta', 125, 'date'],
  ['AWB', 'awb', 120, 'text'],
  ['Parcel Weight', 'parcelWeight', 90, 'text'],
  ['ATD', 'atd', 125, 'date'],
  ['ATA (received)', 'ata', 125, 'date'],
  ['Data sheet', 'dataSheet', 100, 'text'],
  ['In-house', 'inHouse', 80],
  ['Remarks', 'remarks', 220, 'text'],
];
const WIDTH = COLS.reduce((n, c) => n + c[2], 0);

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }).replace(/ /g, '-') : '');
const uniq = (list) => [...new Set(list)].sort();
// Rows with the same season + style + model stay together.
const groupKey = (r) => [r.season, r.styleNo, r.modelCode].join('|');

function Tracking({ user }) {
  const [records, setRecords] = useState([]);
  const [filter, setFilter] = useState({ season: '', styleNo: '', modelCode: '' });
  const [rows, setRows] = useState([]);
  const [edits, setEdits] = useState({}); // row key -> changed fields
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const dirty = Object.keys(edits).length;

  const call = useCallback(
    async (url, opts = {}) => {
      const res = await fetch(`${API}${url}`, { ...opts, headers: { 'x-user-id': user?.id || '', 'Content-Type': 'application/json' } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || body.message || 'Request failed.');
      return body;
    },
    [user]
  );

  useEffect(() => {
    call('/tracking/options')
      .then((d) => {
        setRecords(d.records || []);
        const p = new URLSearchParams(window.location.search);
        setFilter({
          season: (p.get('season') || '').toUpperCase(),
          styleNo: (p.get('styleNo') || '').toUpperCase(),
          modelCode: (p.get('modelCode') || '').toUpperCase(),
        });
      })
      .catch((err) => setMessage({ error: true, text: err.message }));
  }, [call]);

  const load = useCallback(async () => {
    if (!filter.season) return setRows([]);
    setLoading(true);
    try {
      setRows((await call(`/tracking?${new URLSearchParams(filter)}`)).rows || []);
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call, filter]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const changeFilter = (patch) => {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    setEdits({});
    setRows([]);
    setMessage(null);
    setFilter((f) => ({ ...f, ...patch }));
  };

  const inSeason = useMemo(() => records.filter((r) => r.season === filter.season), [records, filter.season]);
  const seasons = useMemo(() => uniq(records.map((r) => r.season)), [records]);
  const styleNos = uniq(inSeason.map((r) => r.styleNo));
  const models = uniq(inSeason.filter((r) => !filter.styleNo || r.styleNo === filter.styleNo).map((r) => r.modelCode));
  const sortedRows = useMemo(() => [...rows].sort((a, b) => groupKey(a).localeCompare(groupKey(b))), [rows]);

  const setCell = (row, field, value) => {
    setEdits((all) => {
      const next = { ...(all[row.key] || {}), [field]: value };
      if (value === row[field]) delete next[field];
      const out = { ...all, [row.key]: next };
      if (!Object.keys(next).length) delete out[row.key];
      return out;
    });
  };

  const saveAll = async () => {
    setSaving(true);
    setMessage(null);
    const failed = [];
    let saved = 0;
    const left = { ...edits };
    for (const row of rows.filter((r) => edits[r.key])) {
      const v = { ...row, ...edits[row.key] };
      const name = `${row.styleNo} / ${row.materialName}`;
      if (v.atd && ((v.eta && v.eta < v.atd) || (v.ata && v.ata < v.atd))) {
        failed.push(`${name}: ETA and ATA cannot be before ATD.`);
        continue;
      }
      try {
        await call('/tracking/row', { method: 'PUT', body: JSON.stringify({ kind: row.kind, poId: row.poId, rowId: row.rowId, changes: edits[row.key] }) });
        delete left[row.key];
        saved += 1;
      } catch (err) {
        failed.push(`${name}: ${err.message}`);
      }
    }
    await load();
    setEdits(left);
    setMessage(failed.length ? { error: true, text: `${saved} saved, ${failed.length} not saved. ${failed[0]}` } : { text: `${saved} row${saved === 1 ? '' : 's'} saved.` });
    setSaving(false);
  };

  const select = (label, key, options, empty, disabled) => (
    <label className="w-48 text-xs font-medium text-zinc-700">
      {label}
      <select
        value={filter[key]}
        disabled={disabled || saving}
        onChange={(e) => changeFilter(key === 'season' ? { season: e.target.value, styleNo: '', modelCode: '' } : key === 'styleNo' ? { styleNo: e.target.value, modelCode: '' } : { modelCode: e.target.value })}
        className={inputCls}
      >
        <option value="">{empty}</option>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );

  const renderCell = (row, [label, key, , type]) => {
    const changed = edits[row.key]?.[key] !== undefined;
    const value = changed ? edits[row.key][key] : row[key];
    if (!type) {
      if (key === 'inHouse') return <span className={`block h-full px-1.5 py-1.5 font-semibold ${STATUS[value] || ''}`}>{value}</span>;
      const text = key === 'poDate' ? fmtDate(value) : value;
      return (
        <span className="block truncate px-1.5 py-1" title={key === 'poNo' && row.bookedOn ? `Booked from stock on ${row.bookedOn}` : String(text ?? '')}>
          {text}
        </span>
      );
    }
    const props = {
      value: value || '',
      disabled: saving,
      'aria-label': `${label}, ${row.styleNo}, ${row.materialName}`,
      onChange: (e) => setCell(row, key, e.target.value),
      className: `${cellCls} ${changed ? 'bg-amber-50' : ''}`,
    };
    if (type === 'select') return <select {...props}>{LAB_DIP.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    return <input type={type} {...props} />;
  };

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">Development Order Tracking</h2>
      <div className="my-2 flex flex-wrap items-end gap-3">
        {select('Season', 'season', seasons, 'Select season')}
        {select('Style (optional)', 'styleNo', styleNos, 'All styles', !filter.season)}
        {select('Model (optional)', 'modelCode', models, 'All models', !filter.season)}
        <button type="button" onClick={saveAll} disabled={!dirty || saving} className="inline-flex items-center gap-1.5 rounded-md bg-teal-800 px-4 py-1.5 text-xs font-medium text-white hover:bg-teal-900 disabled:opacity-60">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
          {saving ? 'Saving…' : `Save changes${dirty ? ` (${dirty})` : ''}`}
        </button>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-zinc-500" aria-label="Loading" /> : null}
      </div>

      {message ? (
        <p role="status" className={`mb-2 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs ${message.error ? 'text-red-700' : 'text-teal-800'}`}>{message.text}</p>
      ) : null}

      {!rows.length ? (
        <p className="rounded-md border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-xs text-zinc-500">
          {!filter.season ? 'Select a season to see all its styles.' : loading ? 'Loading…' : 'No BOM material found for this selection.'}
        </p>
      ) : (
        <div className="max-h-[75vh] overflow-auto rounded-md border border-zinc-300 bg-white">
          <table className="table-fixed border-collapse text-left text-[11px]" style={{ width: WIDTH }}>
            <colgroup>{COLS.map((c) => <col key={c[1]} style={{ width: c[2] }} />)}</colgroup>
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th key={c[1]} className={`sticky top-0 z-10 border border-zinc-300 px-1.5 py-1.5 font-semibold ${c[3] ? 'bg-teal-100 text-teal-900' : 'bg-zinc-100'}`}>{c[0]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row, i) => (
                <Fragment key={row.key}>
                  {i > 0 && groupKey(row) !== groupKey(sortedRows[i - 1]) ? (
                    <tr aria-hidden="true">
                      <td colSpan={COLS.length} className="h-4 border border-zinc-300 bg-zinc-200 p-0" />
                    </tr>
                  ) : null}
                  <tr>
                    {COLS.map((c) => <td key={c[1]} className="border border-zinc-300 p-0">{renderCell(row, c)}</td>)}
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function DevelopmentOrderTrackingPage() {
  return <AppShell>{({ user }) => <Tracking user={user} />}</AppShell>;
}