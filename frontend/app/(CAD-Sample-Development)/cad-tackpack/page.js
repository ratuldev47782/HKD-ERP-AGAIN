// frontend/app/(CAD-Sample-Development)/cad-tackpack/page.js
'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell, { API_URL } from '../../components/AppShell';

const inputCls = 'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25';
const btn = 'rounded border border-zinc-300 bg-white px-1.5 text-[11px] font-medium text-teal-800 hover:bg-teal-50 focus-visible:ring-2 focus-visible:ring-teal-700/40';
const cell = 'border-b border-r border-zinc-300 px-1.5 py-0.5 whitespace-nowrap';
const head = `${cell} sticky top-0 z-10 bg-zinc-100 text-center font-semibold`;
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');

const OK_OPTIONS = ['Ok', 'Not Ok'];
const sampleStatusOf = (st) => (st.actualDate ? 'OK' : 'Pending');

// Editor fields. Status fields are editable, auto dates are read-only.
const FIELDS = [
  { statusKey: 'tackpackStatus', dateKey: 'tackpackDate', label: 'Tackpack', options: ['Uploaded', 'New Tackpack Upload'] },
  { dateKey: 'patternDate', label: 'Pattern Queries Date' },
  { statusKey: 'patternStatus', label: 'Pattern status', options: OK_OPTIONS },
  { statusKey: 'tackpackDiscrepancy', label: 'Tackpack discrepancy', options: OK_OPTIONS },
  { dateKey: 'materialDate', label: 'Material in-house', readOnly: true },
  { dateKey: 'devRequestDate', label: 'Development request (auto when pattern status is Ok)', readOnly: true },
  { dateKey: 'sampleDate', label: 'Sample submission date (auto from R&D style list)', readOnly: true },
  { dateKey: 'actualDate', label: 'Actual submitted date' },
  { autoKey: 'sampleStatus', label: 'Sample status (auto)', value: sampleStatusOf },
];

const HEADERS = ['Model', 'Season', 'Brand', 'Color', 'Developer', 'HKD developer', 'Sample type', 'Description', 'Tackpack', 'TP date', 'File', 'Pattern Queries Date', 'Pattern Status', 'Tackpack Discrepancy', 'Material in-house', 'Development Request', 'Sample Submission Date', 'Actual Submitted (Date)', 'Sample Status', 'Remark'];

const latestOf = (s) => Math.max(0, ...s.versions.map((v) => v.version));
const noticesOf = (s) => [
  latestOf(s) > s.seenVersion ? `New Techpack Updated with V-${latestOf(s)}` : null,
  s.materialReadyAt && !s.materialSeen ? 'All Materials Are Now In-house. You Can Proceed with CAD Activities.' : null,
].filter(Boolean);

const badgeCls = (v) => (v === 'Ok' || v === 'OK'
  ? 'rounded border border-teal-700 bg-teal-50 px-1.5 text-[11px] text-teal-800'
  : 'rounded border border-red-700 bg-red-50 px-1.5 text-[11px] text-red-700');
const Badge = ({ v }) => (v ? <span className={badgeCls(v)}>{v}</span> : '—');

function Editor({ record: { style, status }, call, onSaved }) {
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const value = (k) => form[k] ?? status[k] ?? '';
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const latest = latestOf(status);

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await call(`/cad/status/${style.id}`, { method: 'PUT', body: JSON.stringify({ ...form, seenVersion: latest }) });
      await onSaved();
      setForm({});
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const info = [
    ['Style no', style.styleNo], ['Model', style.modelCode], ['Season', style.season], ['Brand', style.brandName],
    ['Color', style.colorName], ['Developer', style.buyerDeveloper], ['HKD developer', style.hkdDeveloper],
    ['Sample type', style.sampleType], ['Description', style.description],
  ];

  return (
    <div className="space-y-4 p-4">
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
        {info.map(([l, v]) => (
          <div key={l}><dt className="text-[11px] text-zinc-500">{l}</dt><dd className="break-words">{v || '—'}</dd></div>
        ))}
      </dl>

      <div>
        <h4 className="mb-1 text-xs font-semibold">Techpack versions</h4>
        {!status.versions.length ? <p className="text-xs text-zinc-500">No Techpack uploaded yet.</p> : null}
        <ul className="space-y-1">
          {[...status.versions].sort((a, b) => b.version - a.version).map((v) => (
            <li key={v.path}>
              <a href={`${API_URL}${v.path}`} target="_blank" rel="noreferrer" className="font-medium text-teal-800 underline">V-{v.version}: {v.fileName}</a>
              <span className="ml-2 text-xs text-zinc-500">{fmt(v.uploadedAt)}, {v.uploadedBy}</span>
              {v.version === latest ? <span className="ml-2 rounded border border-teal-700 px-1.5 text-[11px] text-teal-800">Latest</span> : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        {FIELDS.map(({ statusKey, dateKey, autoKey, label, options, readOnly, value: autoValue }) => {
          const key = statusKey || dateKey || autoKey;
          const current = autoKey ? autoValue(status) : value(key);
          const opts = options && current && !options.includes(current) ? [current, ...options] : options || [];
          return (
            <fieldset key={key} className="space-y-1">
              <legend className="mb-1 text-xs font-medium">{label}</legend>
              {options ? (
                <select aria-label={`${label} status`} value={current} onChange={set(statusKey)} className={inputCls}>
                  {opts.map((o) => <option key={o} value={o}>{o || '—'}</option>)}
                </select>
              ) : null}
              {dateKey ? (
                <input type="date" aria-label={`${label} date`} value={current} onChange={set(dateKey)} readOnly={readOnly} className={inputCls} />
              ) : null}
              {autoKey ? <p className="text-[13px] font-medium">{current}</p> : null}
            </fieldset>
          );
        })}
      </div>

      <label className="block text-xs font-medium">Remark
        <textarea rows={2} value={value('remark')} onChange={set('remark')} className={inputCls} />
      </label>
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
      <button type="button" onClick={save} disabled={busy} className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {busy ? 'Saving…' : 'Save and mark as reviewed'}
      </button>

      <details className="text-xs">
        <summary className="cursor-pointer text-teal-800">Status history ({status.history.length})</summary>
        <ul className="mt-1 space-y-0.5">
          {[...status.history].reverse().map((h, i) => <li key={i}>{new Date(h.at).toLocaleString('en-GB')} · {h.by}: {h.text}</li>)}
        </ul>
      </details>
    </div>
  );
}

function CadTackpack({ user }) {
  const [records, setRecords] = useState([]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const call = useCallback(async (url, opts = {}) => {
    const res = await fetch(`${API_URL}/api${url}`, { ...opts, headers: { 'x-user-id': user?.id || '', 'Content-Type': 'application/json' } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
    return data;
  }, [user]);

  const load = useCallback(async () => {
    try {
      setRecords((await call('/cad/status')).records || []);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [call]);

  // Checks every minute so new uploads and completed materials appear without a reload.
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = records.filter(({ style: s }) => {
    const text = `${s.styleNo} ${s.modelCode} ${s.season} ${s.brandName}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const notices = records.flatMap((r) => noticesOf(r.status).map((text) => ({ text, style: r.style })));
  const selected = records.find((r) => r.style.id === open);

  return (
    <div className="text-[13px] text-zinc-900">
      <h2 className="mb-3 text-2xl font-semibold">CAD Sample Progress</h2>

      {notices.length ? (
        <ul role="status" className="mb-3 max-h-24 overflow-auto rounded-md border border-l-4 border-zinc-300 border-l-amber-600 bg-white text-xs">
          {notices.map((n) => (
            <li key={n.style.id + n.text}>
              <button type="button" onClick={() => setOpen(n.style.id)} className="w-full px-3 py-1 text-left hover:bg-amber-50">
                <b>{n.style.styleNo} / {n.style.modelCode} / {n.style.season}</b>: {n.text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search" placeholder="Search style, model, season, brand" className={`${inputCls} mb-3 max-w-md`} />
      {error ? <p role="alert" className="mb-2 text-red-700">{error}</p> : null}

      <div className="max-h-[70vh] overflow-auto rounded-md border border-zinc-300 bg-white">
        <table className="w-full min-w-max border-separate border-spacing-0 text-left text-[11px]">
          <thead>
            <tr>
              <th className={`${head} left-0 !z-20`}>Style no</th>
              {HEADERS.map((h) => <th key={h} className={head}>{h}</th>)}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {shown.map(({ style: s, status: st }) => {
              const latest = latestOf(st);
              const file = st.versions.find((v) => v.version === latest);
              const isNew = latest > st.seenVersion;
              const cells = [
                s.modelCode, s.season, s.brandName, s.colorName, s.buyerDeveloper, s.hkdDeveloper, s.sampleType,
                <div key="d" title={s.description} className="max-w-[180px] truncate">{s.description}</div>,
                !latest ? 'No file' : isNew ? <b key="n" className="text-amber-700">New V-{latest}</b> : st.tackpackStatus,
                fmt(st.tackpackDate),
                file ? <a key="f" href={`${API_URL}${file.path}`} target="_blank" rel="noreferrer" className="text-teal-800 underline">V-{latest}</a> : '—',
                fmt(st.patternDate),
                <Badge key="ps" v={st.patternStatus} />,
                <Badge key="td" v={st.tackpackDiscrepancy} />,
                st.materialReadyAt || st.materialDate ? fmt(st.materialReadyAt || st.materialDate) : 'Pending',
                fmt(st.devRequestDate),
                fmt(s.submissionDate || st.sampleDate),
                fmt(st.actualDate),
                <Badge key="ss" v={sampleStatusOf(st)} />,
                <div key="r" title={st.remark} className="max-w-[180px] truncate">{st.remark}</div>,
              ];
              return (
                <tr key={s.id} className="group">
                  <td className={`${cell} sticky left-0 bg-white font-semibold group-hover:bg-teal-50`}>
                    <button type="button" onClick={() => setOpen(s.id)} className={`${btn} mr-2`}>Update</button>
                    {s.styleNo}
                  </td>
                  {cells.map((c, i) => <td key={HEADERS[i]} className={`${cell} group-hover:bg-teal-50`}>{c || '—'}</td>)}
                </tr>
              );
            })}
            {!shown.length ? <tr><td colSpan={HEADERS.length + 1} className="px-4 py-10 text-center text-zinc-500">{loading ? 'Loading…' : 'No styles found.'}</td></tr> : null}
          </tbody>
        </table>
      </div>

      {selected ? (
        <div role="dialog" aria-modal="true" aria-label={`Style ${selected.style.styleNo}`} className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/40 p-4">
          <div className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-md bg-white">
            <div className="flex justify-between border-b border-zinc-200 px-4 py-2">
              <h3 className="font-semibold">{selected.style.styleNo} / {selected.style.modelCode} / {selected.style.season}</h3>
              <button type="button" onClick={() => setOpen(null)} className={btn}>Close</button>
            </div>
            <Editor key={selected.style.id} record={selected} call={call} onSaved={load} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function CadTackpackPage() {
  return <AppShell>{({ user }) => <CadTackpack user={user} />}</AppShell>;
}
