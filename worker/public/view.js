'use strict';

/*
 * Read-only viewer for a shared Time Laps day.
 * Shows the sharer's "today" (in their time zone), midnight to midnight, and refreshes itself.
 * Built with DOM APIs only (no innerHTML), so names from the share can't inject markup.
 */

const DAY_MS = 86400000;
const PX = 1.25;                       // pixels per minute (24h = 1800px)
const REFRESH_MS = 60000;              // re-fetch the share
const TICK_MS = 30000;                 // re-draw "now"

const id = (location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)$/) || [])[1];
const $ = s => document.getElementById(s);
let data = null, updated = 0, firstRender = true, gone = false;

const toWall = (t, z) => t - z * 60000;
const pad2 = n => String(n).padStart(2, '0');
const fmtWall = w => new Date(w).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
function fmtDur(ms) {
  const total = Math.round(ms / 60000), h = Math.floor(total / 60), m = total % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}
function fmtOffset(z) {
  const m = -z, a = Math.abs(m);
  return `UTC${m >= 0 ? '+' : '-'}${Math.floor(a / 60)}${a % 60 ? ':' + pad2(a % 60) : ''}`;
}
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function showMessage(text) {
  $('message').textContent = text;
  $('message').hidden = false;
  $('timeline').hidden = true;
  $('legend').replaceChildren();
  $('now').hidden = true;
}

async function load() {
  if (!id) { showMessage('This link is incomplete.'); $('meta').textContent = ''; return; }
  if (gone) return;
  try {
    const res = await fetch(`/api/shares/${id}`, { cache: 'no-store' });
    if (res.status === 404) {
      gone = true;
      $('title').textContent = 'Link turned off';
      $('meta').textContent = '';
      showMessage('This link was turned off or replaced with a new one. Ask the person who shared it for the current link.');
      return;
    }
    if (!res.ok) throw new Error(res.status);
    const body = await res.json();
    data = body.data; updated = body.updated;
    render();
  } catch (_) {
    if (data) $('meta').textContent = `Couldn't refresh. Showing the version from ${ago(updated)}.`;
    else showMessage("Couldn't load this timeline. Check your connection and reload.");
  }
}

function render() {
  if (!data || gone) return;
  const now = Date.now();
  const names = new Map(data.cats.map(c => [c.slot, c.name]));
  const nowWall = toWall(now, data.z);
  const dayStart = Math.floor(nowWall / DAY_MS) * DAY_MS, dayEnd = dayStart + DAY_MS;
  const ev = data.events;

  // Pieces of tracked time inside the sharer's today.
  const pieces = [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.c === null || !names.has(e.c)) continue;
    const running = i === ev.length - 1;
    const endT = running ? now : ev[i + 1].t;
    const ws = toWall(e.t, e.z), we = toWall(endT, e.z);
    const a = Math.max(ws, dayStart), b = Math.min(we, dayEnd);
    if (a < b) pieces.push({ c: e.c, name: names.get(e.c), a, b, ws, we, dur: endT - e.t, running });
  }

  $('title').textContent = new Date(dayStart).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const tzNote = new Date().getTimezoneOffset() !== data.z ? ` · Times are in the sharer's time zone (${fmtOffset(data.z)})` : '';
  $('meta').textContent = `Updated ${ago(updated)}${tzNote}`;

  // "Now" card.
  const last = ev[ev.length - 1];
  if (last && last.c !== null && names.has(last.c)) {
    const dot = el('i', `c${last.c}`);
    $('now').replaceChildren(dot, el('span', '', `Now: ${names.get(last.c)} · for ${fmtDur(now - last.t)}`));
    $('now').hidden = false;
  } else {
    $('now').replaceChildren(el('span', 'muted', 'Not tracking right now'));
    $('now').hidden = false;
  }

  // Legend with today's totals, in slot order.
  const totals = new Map();
  pieces.forEach(p => totals.set(p.c, (totals.get(p.c) || 0) + (p.b - p.a)));
  $('legend').replaceChildren(...[...totals.keys()].sort((x, y) => x - y).map(c => {
    const s = el('span');
    s.append(el('i', `c${c}`), document.createTextNode(names.get(c) + ' '), el('b', '', fmtDur(totals.get(c))));
    return s;
  }));

  if (!pieces.length && !totals.size) {
    $('message').textContent = 'Nothing tracked yet today.';
    $('message').hidden = false;
  } else {
    $('message').hidden = true;
  }

  // Timeline.
  const body = $('tl-body');
  body.style.height = `${1440 * PX}px`;
  const nodes = [];
  for (let h = 0; h <= 24; h++) {
    const row = el('div', `tl-hour${h % 6 ? '' : ' major'}`);
    row.style.top = `${h * 60 * PX}px`;
    row.append(el('span', '', new Date(Date.UTC(2000, 0, 1, h % 24)).toLocaleTimeString([], { hour: 'numeric', timeZone: 'UTC' })));
    nodes.push(row);
  }
  for (const p of pieces) {
    const height = ((p.b - p.a) / 60000) * PX;
    const size = height >= 38 ? 'two' : height >= 16 ? 'one' : 'tiny';
    const range = `${fmtWall(p.ws)}–${p.running ? 'now' : fmtWall(p.we)}`;
    const blk = el('div', `tl-block ${size} c${p.c}`);
    blk.style.top = `${((p.a - dayStart) / 60000) * PX}px`;
    blk.style.height = `${height}px`;
    blk.dataset.tip = p.name;
    blk.dataset.sub = `${range} · ${fmtDur(p.dur)}`;
    if (size === 'two') blk.append(el('b', '', p.name), el('span', '', `${range} · ${fmtDur(p.dur)}`));
    else if (size === 'one') blk.append(el('b', '', p.name), el('span', '', fmtDur(p.dur)));
    nodes.push(blk);
  }
  const nowLine = el('div', 'tl-now');
  nowLine.style.top = `${((nowWall - dayStart) / 60000) * PX}px`;
  nodes.push(nowLine);
  body.replaceChildren(...nodes);
  $('timeline').hidden = false;

  if (firstRender) {
    firstRender = false;
    const y = nowLine.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3;
    window.scrollTo(0, Math.max(0, y));
  }
}

/* Tooltip: tap (phones) or hover (desktop). */
const tip = $('tooltip');
let hot = null;
function showTip(b, x, y) {
  if (hot) hot.classList.remove('hot');
  hot = b; b.classList.add('hot');
  const sub = el('div', '', b.dataset.sub);
  tip.replaceChildren(document.createTextNode(b.dataset.tip), sub);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(Math.max(8, x - r.width / 2), window.innerWidth - r.width - 8)}px`;
  tip.style.top = `${y - r.height - 14 < 8 ? y + 18 : y - r.height - 14}px`;
}
function hideTip() { tip.hidden = true; if (hot) hot.classList.remove('hot'); hot = null; }
$('tl-body').addEventListener('pointerdown', e => {
  const b = e.target.closest('.tl-block');
  if (b) showTip(b, e.clientX, e.clientY); else hideTip();
});
$('tl-body').addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse') return;
  const b = e.target.closest('.tl-block');
  if (b) showTip(b, e.clientX, e.clientY); else hideTip();
});
$('tl-body').addEventListener('pointerleave', hideTip);
document.addEventListener('scroll', hideTip, { passive: true });

load();
setInterval(load, REFRESH_MS);
setInterval(render, TICK_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
