// frontend/app/(MC-Pages)/mc-stock-management/page.js

'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell, { API_URL } from '../../components/AppShell';

const API = `${API_URL}/api`;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const input = `rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs ${focus}`;
const btn = `${input} font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60`;
const btnPrimary = `rounded-md bg-teal-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-900 disabled:opacity-60 ${focus}`;
const th = 'px-2 py-1.5 font-medium align-bottom';
const td = 'px-2 py-1.5 align-top';
const num = 'text-right tabular-nums';
const sub = 'text-[10px] font-normal text-zinc-500';
const thead = 'border-b border-zinc-300 bg-zinc-50 text-zinc-500';
const box = 'overflow-x-auto rounded-md border border-zinc-300 bg-white';

const EPS = 0.0005;
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const round3 = (n) => Math.round(n * 1000) / 1000;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const unitLabel = (unit) => {
  const u = String(unit || '').trim().toLowerCase();
  if (['yard', 'yards', 'yd', 'yds'].includes(u)) return 'Yds';
  if (['pc', 'pcs', 'piece', 'pieces'].includes(u)) return 'PCS';
  return unit || '';
};
const MOVEMENT = { 'Receive-in': 'Received', Reserve: 'Reserved for PO', Unreserve: 'Reservation released', Issue: 'Issued to cutting', Adjust: 'Correction / void', Release: 'Released' };

function StockPage({ user }) {
  const [tab, setTab] = useState('summary');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [search, setSearch] = useState('');
  const [season, setSeason] = useState('');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [open, setOpen] = useState(null);
  const [movements, setMovements] = useState(null);

  const [reqs, setReqs] = useState([]);
  const [reqsLoading, setReqsLoading] = useState(false);
  const [reqDetail, setReqDetail] = useState(null);
  // One request id per item + qty, so retrying after a lost reply cannot issue twice.
  const pending = useRef({});

  const call = useCallback(
    async (url, body) => {
      const res = await fetch(`${API}${url}`, {
        method: body ? 'POST' : 'GET',
        cache: 'no-store',
        headers: { 'x-user-id': user?.id || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || 'Request failed.');
      return data;
    },
    [user]
  );
  const fail = (err) => setMessage({ error: true, text: err.message });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows((await call('/bulk/stock/summary')).rows || []);
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setLoading(false);
    }
  }, [call]);

  const loadReqs = useCallback(async () => {
    setReqsLoading(true);
    try {
      setReqs((await call('/cutting-requisitions')).requisitions || []);
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setReqsLoading(false);
    }
  }, [call]);

  const openReq = async (id) => {
    try {
      setReqDetail((await call(`/cutting-requisitions/${id}`)).requisition);
    } catch (err) {
      fail(err);
    }
  };

  useEffect(() => {
    if (tab === 'summary') load();
    else {
      loadReqs();
      if (reqDetail) openReq(reqDetail.id);
    }
  }, [tab, load, loadReqs]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDetails = async (key) => {
    const next = open === key ? null : key;
    setOpen(next);
    setMovements(null);
    if (!next) return;
    try {
      const d = await call(`/bulk/stock/summary?history=${encodeURIComponent(next)}`);
      setMovements({ key: next, list: d.movements || [] });
    } catch (err) {
      fail(err);
    }
  };

  const toggleSeason = async (g) => {
    const name = `${g.styleNo} / ${g.modelCode} / ${g.season}`;
    const question = g.completed
      ? `Reopen season for ${name}?\n\nReservations released when the season ended are not restored.`
      : `End season for ${name}?\n\nThis applies to ALL article codes of this style, model and season. Unused PO reservations are released and all leftover material becomes Global Free Stock.`;
    if (!window.confirm(question)) return;
    setBusy(true);
    setMessage(null);
    try {
      await call(`/bulk/stock/${g.completed ? 'reopen' : 'complete'}-season`, { styleNo: g.styleNo, modelCode: g.modelCode, season: g.season });
      setMessage({ text: g.completed ? `Season reopened for ${name}.` : `Season ended for ${name}.` });
      setOpen(null);
      await load();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  /* every change of a requisition: issue, void, cancel */
  const act = async (body, okText) => {
    const id = reqDetail.id;
    setBusy(true);
    setMessage(null);
    try {
      setReqDetail((await call(`/cutting-requisitions/${id}/issue`, body)).requisition);
      pending.current = {};
      setMessage({ text: okText });
    } catch (err) {
      fail(err);
    } finally {
      // Reload in every case, so the figures on screen are the saved ones.
      await openReq(id);
      await loadReqs();
      setBusy(false);
    }
  };

  const issueItem = (item, raw) => {
    const qty = round3(Number(raw));
    if (!(qty > 0)) return setMessage({ error: true, text: 'Enter an issue quantity greater than 0.' });
    const k = `${item.itemId}|${qty}|${item.issuedQty}`;
    pending.current[k] = pending.current[k] || newId();
    return act({ itemId: item.itemId, qty, requestId: pending.current[k] }, `${fmt(qty)} ${item.unit} of article ${item.articleCode} issued to Cutting.`);
  };

  const voidIssue = (item, entry) => {
    const reason = window.prompt(`Void the issue of ${fmt(entry.qty)} ${item.unit} of article ${item.articleCode}?\nThe stock goes back to where it came from. Reason:`);
    if (reason === null) return;
    if (!reason.trim()) return setMessage({ error: true, text: 'Enter the reason for voiding.' });
    act({ action: 'void', issueId: entry.issueId, reason: reason.trim() }, 'Issue voided and stock returned.');
  };

  const cancelReq = () => {
    if (window.confirm(`Cancel requisition ${reqDetail.requisitionNo}?`)) act({ action: 'cancel' }, 'Requisition cancelled.');
  };

  const seasons = useMemo(() => [...new Set(rows.map((r) => r.season).filter(Boolean))].sort(), [rows]);
  const problemCount = rows.filter((r) => r.problems?.length).length;
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const r of rows) {
      const text = [r.buyer, r.styleNo, r.modelCode, r.season, r.articleCode, ...(r.items || []), ...(r.allocations || []).map((a) => a.poNo)].join(' ').toLowerCase();
      if ((season && r.season !== season) || (q && !text.includes(q)) || (onlyProblems && !r.problems?.length)) continue;
      const k = `${r.styleNo}|${r.modelCode}|${r.season}`;
      if (!map.has(k)) map.set(k, { key: k, buyer: r.buyer, styleNo: r.styleNo, modelCode: r.modelCode, season: r.season, completed: r.completed, rows: [] });
      map.get(k).rows.push(r);
    }
    return [...map.values()];
  }, [rows, search, season, onlyProblems]);

  const COLS = 8;

  const details = (r) => {
    const u = unitLabel(r.unit);
    const q = (n) => `${fmt(n)} ${u}`;
    return (
      <div className="space-y-3 py-1">
        {r.problems.length ? (
          <ul className="space-y-0.5 text-red-700">
            {r.problems.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
        ) : null}
        <p>
          <b>This stock record:</b> {q(r.record.received)} received − {q(r.record.reserved)} reserved − {q(r.record.consumed)} used from reservations − {q(r.record.issued)} issued = <b>{q(r.record.left)}</b> left
        </p>
        <div>
          <h4 className="font-semibold">Reserved for PO</h4>
          {r.allocations.length ? (
            <table className="mt-1 w-full max-w-3xl text-left">
              <thead className={thead}>
                <tr>
                  <th className={th}>PO</th><th className={th}>Stock taken from</th>
                  <th className={`${th} text-right`}>Allocated</th><th className={`${th} text-right`}>Consumed</th><th className={`${th} text-right`}>Still reserved</th>
                </tr>
              </thead>
              <tbody>
                {r.allocations.map((a) => (
                  <tr key={`${a.poNo}|${a.from}`} className="border-t border-zinc-200">
                    <td className={td}>{a.poNo}</td>
                    <td className={td}>{a.from}{a.own ? ' (own stock)' : ''}</td>
                    <td className={`${td} ${num}`}>{q(a.allocated)}</td>
                    <td className={`${td} ${num}`}>{q(a.consumed)}</td>
                    <td className={`${td} ${num} font-semibold`}>{q(a.remaining)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-zinc-500">No PO has stock reserved for this material.</p>}
        </div>
        {r.givenOut.length ? (
          <div>
            <h4 className="font-semibold">This record&apos;s stock used by other styles</h4>
            {r.givenOut.map((g) => (
              <div key={`${g.ref}|${g.to}`}>{g.ref} ({g.type}) for {g.to}: {q(g.qty)}, consumed {q(g.consumed)}</div>
            ))}
          </div>
        ) : null}
        <div>
          <h4 className="font-semibold">Movement history</h4>
          {movements?.key !== r.key ? <p className="text-zinc-500">Loading…</p> : !movements.list.length ? (
            <p className="text-zinc-500">No movements recorded.</p>
          ) : (
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-left">
                <thead className={thead}>
                  <tr>
                    <th className={th}>Date</th><th className={th}>Movement</th><th className={`${th} text-right`}>Qty</th>
                    <th className={th}>Original stock</th><th className={th}>Used for</th><th className={th}>Reference</th><th className={th}>By</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.list.map((m) => (
                    <tr key={m.entryId} className="border-t border-zinc-200">
                      <td className={td}>{fmtDate(m.at)}</td>
                      <td className={td}>{MOVEMENT[m.type] || m.type}{m.note ? <div className={sub}>{m.note}</div> : null}</td>
                      <td className={`${td} ${num}`}>{q(m.qty)}</td>
                      <td className={td}>{m.source}</td>
                      <td className={td}>{m.usedFor}</td>
                      <td className={td}>{[m.poNo, m.requisitionNo].filter(Boolean).join(', ') || '—'}</td>
                      <td className={td}>{m.by || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="text-zinc-900">
      <h2 className="text-lg font-semibold">MC Stock (Bulk)</h2>
      <p className="mt-1 max-w-3xl text-xs text-zinc-500">
        Material is issued from the style&apos;s own stock first (its PO reservations, then unreserved stock), then from Global Free Stock of ended seasons.
      </p>

      <div className="mt-3 flex flex-wrap gap-1 border-b border-zinc-300" role="tablist">
        {[['summary', 'Stock Summary'], ['requisition', 'Requisition']].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => { setTab(id); setMessage(null); }}
            className={`rounded-t-md border border-b-0 px-3 py-1.5 text-xs font-medium ${focus} ${tab === id ? 'border-zinc-300 bg-white text-teal-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="my-3 flex flex-wrap items-center gap-2">
        {tab === 'summary' ? (
          <>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search style, article code or PO" aria-label="Search" className={`${input} w-full sm:w-64`} />
            <select value={season} onChange={(e) => setSeason(e.target.value)} aria-label="Season" className={input}>
              <option value="">All seasons</option>
              {seasons.map((s) => <option key={s}>{s}</option>)}
            </select>
            <button type="button" onClick={load} disabled={loading} className={btn}>Refresh</button>
            {problemCount ? (
              <label className="flex items-center gap-1 text-xs font-medium text-red-700">
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                {problemCount} material{problemCount === 1 ? ' has' : 's have'} a stock mismatch. Show only these.
              </label>
            ) : null}
          </>
        ) : (
          <button type="button" onClick={() => { loadReqs(); if (reqDetail) openReq(reqDetail.id); }} disabled={reqsLoading} className={btn}>Refresh</button>
        )}
      </div>

      {message ? (
        <p role="status" className={`mb-2 text-xs ${message.error ? 'text-red-700' : 'text-teal-800'}`}>{message.text}</p>
      ) : null}

      {tab === 'summary' ? (
        <div className={box}>
          <table className="w-full min-w-[1100px] text-left text-xs">
            <thead className={thead}>
              <tr>
                <th className={th}>Material</th>
                <th className={`${th} text-right`}>Total received</th>
                <th className={`${th} text-right`}>Total issued</th>
                <th className={`${th} text-right`}>Available from this style</th>
                <th className={`${th} text-right`}>Global free stock<div className={sub}>shared by article code</div></th>
                <th className={`${th} bg-teal-50 text-right text-teal-900`}>Total usable stock</th>
                <th className={`${th} text-right`}>Reserved for PO<div className={sub}>already counted in available</div></th>
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {loading || !groups.length ? (
                <tr><td colSpan={COLS} className="px-2 py-8 text-center text-zinc-500">{loading ? 'Loading…' : 'No material found.'}</td></tr>
              ) : (
                groups.map((g) => (
                  <Fragment key={g.key}>
                    <tr className="border-t border-zinc-300 bg-zinc-100">
                      <td colSpan={COLS} className="px-2 py-1.5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span><span className="text-zinc-500">Style: </span><b>{g.styleNo}</b></span>
                          <span><span className="text-zinc-500">Model: </span><b>{g.modelCode}</b></span>
                          <span><span className="text-zinc-500">Season: </span><b>{g.season}</b>{g.completed ? <span className="ml-1 text-[10px] text-teal-800">(ended)</span> : null}</span>
                          {g.buyer ? <span><span className="text-zinc-500">Buyer: </span><b>{g.buyer}</b></span> : null}
                          <button type="button" onClick={() => toggleSeason(g)} disabled={busy} className={`${btn} ml-auto`}>
                            {g.completed ? 'Reopen season' : 'End season'}
                          </button>
                        </div>
                      </td>
                    </tr>
                    {g.rows.map((r) => {
                      const u = unitLabel(r.unit);
                      return (
                        <Fragment key={r.key}>
                          <tr className="border-t border-zinc-200">
                            <td className={td}>
                              <b>{r.articleCode}</b>
                              <div className={sub}>{r.items.join(', ')}</div>
                              {r.problems.length ? <div className="text-[10px] font-semibold text-red-700">Stock mismatch</div> : null}
                            </td>
                            <td className={`${td} ${num}`}>
                              {fmt(r.totalReceivedQty)} {u}
                              {r.adjustedQty > EPS ? <div className={sub}>{fmt(r.poReceivedQty)} PO received + {fmt(r.adjustedQty)} stock adjusted</div> : null}
                              {r.givenOutQty > EPS ? <div className={sub}>{fmt(r.givenOutQty)} of this stock went to other styles</div> : null}
                            </td>
                            <td className={`${td} ${num}`}>
                              {fmt(r.totalIssuedQty)} {u}
                              {r.otherIssuedQty > EPS ? <div className={sub}>incl. {fmt(r.otherIssuedQty)} older usage</div> : null}
                            </td>
                            <td className={`${td} ${num}`}>
                              {fmt(r.availableQty)} {u}
                              {r.reservedQty > EPS ? <div className={sub}>{fmt(r.ownFreeQty)} free + {fmt(r.reservedQty)} reserved</div> : null}
                            </td>
                            <td className={`${td} ${num}`}>{fmt(r.globalFreeQty)} {u}</td>
                            <td className={`${td} ${num} bg-teal-50 font-semibold ${r.totalUsableQty > EPS ? 'text-teal-800' : 'text-zinc-500'}`}>{fmt(r.totalUsableQty)} {u}</td>
                            <td className={`${td} ${num}`}>
                              {fmt(r.reservedQty)} {u}
                              {r.allocations.map((a) => (
                                <div key={`${a.poNo}|${a.from}`} className={sub}>{a.poNo}: {fmt(a.allocated)} allocated, {fmt(a.consumed)} used, {fmt(a.remaining)} left</div>
                              ))}
                            </td>
                            <td className={`${td} text-right`}>
                              <button type="button" onClick={() => toggleDetails(r.key)} aria-expanded={open === r.key} className={btn}>
                                {open === r.key ? 'Close' : 'Details'}
                              </button>
                            </td>
                          </tr>
                          {open === r.key ? (
                            <tr className="border-t border-zinc-200 bg-zinc-50">
                              <td colSpan={COLS} className={td}>{details(r)}</td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          <div className={box}>
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className={thead}>
                <tr>
                  {['Requisition no', 'Date', 'Style', 'Model', 'Season', 'Article codes', 'Requested by', 'Status'].map((h) => <th key={h} className={th}>{h}</th>)}
                  <th className={th}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {!reqs.length ? (
                  <tr><td colSpan={9} className="px-2 py-8 text-center text-zinc-500">{reqsLoading ? 'Loading…' : 'No cutting requisition submitted yet.'}</td></tr>
                ) : (
                  reqs.map((r) => (
                    <tr key={r.id} className={`border-t border-zinc-200 ${reqDetail?.id === r.id ? 'bg-teal-50' : 'hover:bg-zinc-50'}`}>
                      <td className={`${td} font-semibold`}>{r.requisitionNo}</td>
                      <td className={td}>{fmtDate(r.date)}</td>
                      <td className={td}>{r.styleNo}</td>
                      <td className={td}>{r.modelCode}</td>
                      <td className={td}>{r.season}</td>
                      <td className={td}>{(r.items || []).map((it) => it.articleCode).join(', ')}</td>
                      <td className={td}>{r.requestedBy?.username || '—'}</td>
                      <td className={td}>{r.status}</td>
                      <td className={td}><button type="button" onClick={() => openReq(r.id)} disabled={busy} className={btn}>View / Issue</button></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {reqDetail ? (
            <section className="rounded-md border border-zinc-300 bg-white">
              <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-3 py-2 text-xs">
                <b className="text-sm">{reqDetail.requisitionNo}</b>
                <span className="text-zinc-500">{fmtDate(reqDetail.date)}, style {reqDetail.styleNo}, model {reqDetail.modelCode}, season {reqDetail.season}. {reqDetail.status}</span>
                <span className="ml-auto flex gap-2">
                  {reqDetail.status === 'Pending' ? <button type="button" onClick={cancelReq} disabled={busy} className={`${btn} text-red-700`}>Cancel requisition</button> : null}
                  <button type="button" onClick={() => setReqDetail(null)} className={btn}>Close</button>
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1000px] text-left text-xs">
                  <thead className={thead}>
                    <tr>
                      <th className={th}>Article code</th>
                      <th className={`${th} text-right`}>Required</th>
                      <th className={`${th} text-right`}>Issued</th>
                      <th className={`${th} text-right`}>Remaining</th>
                      <th className={`${th} text-right`}>Can issue now</th>
                      <th className={th}>Issue quantity (full or partial)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(reqDetail.items || []).map((it) => {
                      const avail = Number(it.availableQty || 0);
                      const remaining = round3(Math.max(it.requiredQty - it.issuedQty, 0));
                      const maxNow = round3(Math.max(Math.min(remaining, avail), 0));
                      const off = busy || reqDetail.status === 'Cancelled' || maxNow <= 0;
                      return (
                        <tr key={it.itemId} className="border-t border-zinc-200">
                          <td className={`${td} font-semibold`}>{it.articleCode}</td>
                          <td className={`${td} ${num}`}>{fmt(it.requiredQty)} {it.unit}</td>
                          <td className={`${td} ${num}`}>{fmt(it.issuedQty)} {it.unit}</td>
                          <td className={`${td} ${num} font-semibold`}>{fmt(remaining)} {it.unit}</td>
                          <td className={`${td} ${num} bg-teal-50 font-semibold`}>
                            {fmt(avail)} {it.unit}
                            <div className={sub}>{fmt(it.reservedQty)} reserved for this style</div>
                            <div className={sub}>{fmt(it.ownQty)} own stock</div>
                            <div className={sub}>{fmt(it.globalFreeQty)} global free</div>
                          </td>
                          <td className={td}>
                            {reqDetail.status === 'Cancelled' ? null : remaining <= EPS ? <span className="text-teal-800">Fully issued</span> : (
                              <form
                                onSubmit={(e) => { e.preventDefault(); issueItem(it, new FormData(e.currentTarget).get('qty')); }}
                                className="flex flex-wrap items-center gap-1.5"
                              >
                                <input key={`${it.itemId}-${it.issuedQty}-${avail}`} name="qty" type="number" min={0.001} max={maxNow} step="any" defaultValue={maxNow > 0 ? maxNow : ''} aria-label={`Issue quantity for article ${it.articleCode}`} className={`${input} w-24 text-right`} disabled={off} />
                                <button type="submit" disabled={off} className={btnPrimary}>Issue</button>
                                {avail <= 0 ? <span className="text-red-700">No stock available.</span> : null}
                              </form>
                            )}
                            {(it.issues || []).map((is) => (
                              <div key={is.issueId} className={`mt-1 ${sub} ${is.voided ? 'line-through' : ''}`}>
                                {fmtDate(is.at)}, {is.by}: {fmt(is.qty)} {it.unit} from{' '}
                                {(is.sources || []).map((s) => `${s.styleNo}/${s.modelCode}/${s.season}${s.poNo ? ` (reserved by ${s.poNo})` : s.bucket === 'Released' ? ' (global free)' : ''} ${fmt(s.qty)}`).join(', ')}
                                {is.voided ? ` (voided: ${is.voidReason})` : (
                                  <button type="button" onClick={() => voidIssue(it, is)} disabled={busy} className={`ml-2 text-red-700 underline ${focus}`}>Void</button>
                                )}
                              </div>
                            ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {reqDetail.history?.length ? (
                <div className="border-t border-zinc-200 px-3 py-2 text-[11px] text-zinc-600">
                  <h4 className="mb-1 text-xs font-semibold text-zinc-700">History</h4>
                  {[...reqDetail.history].reverse().map((h, i) => (
                    <div key={i}><b>{fmtDate(h.at)}, {h.by}, {h.action}:</b> {h.text}</div>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function BulkStockManagementPage() {
  return <AppShell>{({ user }) => <StockPage user={user} />}</AppShell>;
}