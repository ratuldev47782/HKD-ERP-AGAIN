// frontend/app/(CAD-Pages)/cad-tackpack/page.js
'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import AppShell, { API_URL } from '../../components/AppShell';

const inputCls = 'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/25';
const btn = 'rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-teal-700/40 disabled:opacity-60';
const td = 'border-b border-zinc-200 px-3 py-2 align-top';
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

// [status key or null, date key, label, options]
const FIELDS = [
  ['tackpackStatus', 'tackpackDate', 'Tackpack', ['Uploaded', 'New Tackpack Upload']],
  ['patternStatus', 'patternDate', 'Pattern', ['Pending', 'Partially OK', 'OK']],
  ['bomStatus', 'bomDate', 'BOM', ['Pending', 'OK']],
  [null, 'materialDate', 'Material in-house'],
  [null, 'devRequestDate', 'Development request'],
  [null, 'sampleDate', 'Sample submission (planned)'],
  [null, 'actualDate', 'Actual submission'],
];

const latestOf = (s) => Math.max(0, ...s.versions.map((v) => v.version));
const noticesOf = (s) => [
  latestOf(s) > s.seenVersion ? `New Techpack Updated with V-${latestOf(s)}` : null,
  s.materialReadyAt && !s.materialSeen ? 'All Materials Are Now In-house. You Can Proceed with CAD Activities.' : null,
].filter(Boolean);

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
    <div className="space-y-4 bg-zinc-50 p-4">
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
        {FIELDS.map(([statusKey, dateKey, label, options]) => (
          <fieldset key={dateKey} className="space-y-1">
            <legend className="mb-1 text-xs font-medium">{label}</legend>
            {statusKey ? (
              <select aria-label={`${label} status`} value={value(statusKey)} onChange={set(statusKey)} className={inputCls}>
                {options.map((o) => <option key={o}>{o}</option>)}
              </select>
            ) : null}
            <input type="date" aria-label={`${label} date`} value={value(dateKey)} onChange={set(dateKey)} readOnly={dateKey === 'materialDate'} className={inputCls} />
          </fieldset>
        ))}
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

  return (
    <div className="text-[13px] text-zinc-900">
      <h2 className="mb-3 text-2xl font-semibold">CAD Tackpack List</h2>

      {notices.length ? (
        <ul role="status" className="mb-3 max-h-40 overflow-auto rounded-md border border-l-4 border-zinc-300 border-l-amber-600 bg-white">
          {notices.map((n) => (
            <li key={n.style.id + n.text}>
              <button type="button" onClick={() => { setQuery(''); setOpen(n.style.id); }} className="w-full px-3 py-1.5 text-left hover:bg-amber-50">
                <b>{n.style.styleNo} / {n.style.modelCode} / {n.style.season}</b>: {n.text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search" placeholder="Search style, model, season, brand" className={`${inputCls} mb-3 max-w-md`} />
      {error ? <p role="alert" className="mb-2 text-red-700">{error}</p> : null}

      <div className="overflow-auto rounded-md border border-zinc-300 bg-white">
        <table className="w-full min-w-[900px] text-left">
          <thead className="bg-zinc-50 text-zinc-500">
            <tr>{['Style no', 'Model', 'Season', 'Tackpack', 'Pattern', 'BOM', 'Material in-house', ''].map((h) => <th key={h} className={td}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const { style: s, status: st } = r;
              const latest = latestOf(st);
              return (
                <Fragment key={s.id}>
                  <tr>
                    <td className={`${td} font-semibold`}>{s.styleNo}</td>
                    <td className={td}>{s.modelCode}</td>
                    <td className={td}>{s.season}</td>
                    <td className={td}>
                      {!latest ? 'No file' : latest > st.seenVersion ? `New Techpack Updated with V-${latest}` : `${st.tackpackStatus} (V-${latest})`}
                    </td>
                    <td className={td}>{st.patternStatus}</td>
                    <td className={td}>{st.bomStatus}</td>
                    <td className={td}>{st.materialReadyAt ? fmt(st.materialReadyAt) : 'Pending'}</td>
                    <td className={td}>
                      <button type="button" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)} className={btn}>{open === s.id ? 'Close' : 'Update'}</button>
                    </td>
                  </tr>
                  {open === s.id ? <tr><td colSpan={8} className={td}><Editor record={r} call={call} onSaved={load} /></td></tr> : null}
                </Fragment>
              );
            })}
            {!shown.length ? <tr><td colSpan={8} className="px-4 py-10 text-center text-zinc-500">{loading ? 'Loading…' : 'No styles found.'}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function CadTackpackPage() {
  return <AppShell>{({ user }) => <CadTackpack user={user} />}</AppShell>;
}