'use strict';

/*
 * Time Laps — tap a category to start "lapping" it.
 *
 * How it keeps running when the app is closed: nothing is ever counted in the
 * background. Each tap just saves { time, category } to localStorage. Elapsed
 * time is always computed as (now - time of the last tap), so force-quitting,
 * locking the phone, or rebooting changes nothing.
 *
 * Data model (localStorage key STORE_KEY):
 *   cats:   [{ slot: 0-9, name, archived }]   slot = permanent id + color
 *   events: [{ t: epoch ms, c: slot | null, z: tz offset }] sorted by t; c=null means "stopped".
 *   Event i covers the time from events[i].t until events[i+1].t (or now).
 *
 * Time zones: z is the phone's UTC offset in minutes when the tap happened
 * (Date#getTimezoneOffset, positive west of UTC). Durations only use t, so they
 * are always exact. z is used to sort time into calendar days in the zone where
 * it was logged, so past days keep their shape after you travel.
 */

const STORE_KEY = 'timeLaps.v1';
const MAX_CATS = 10;         // ten colors, checked to stay distinguishable (incl. color-blindness)
const DAY_MS = 86400000;
// Starter categories; the other slots stay empty for the user to fill in later.
// Slot = permanent color, so Sleeping keeps violet regardless of what gets added.
const DEFAULT_CATS = [
  { slot: 0, name: 'Working' },
  { slot: 1, name: 'Break' },
  { slot: 2, name: 'Eating' },
  { slot: 6, name: 'Sleeping' },
];

/* ---------- State ---------- */

function defaultState() {
  return {
    cats: DEFAULT_CATS.map(c => ({ ...c, archived: false })),
    events: [],
  };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.cats) && Array.isArray(s.events)) {
      // Entries from before time zones were recorded get the phone's offset at that
      // moment, saved right away so they stay pinned to it even after travelling.
      let tagged = false;
      for (const e of s.events) if (typeof e.z !== 'number') { e.z = new Date(e.t).getTimezoneOffset(); tagged = true; }
      if (tagged) localStorage.setItem(STORE_KEY, JSON.stringify(s));
      return s;
    }
  } catch (_) { /* fall through */ }
  return defaultState();
}

let state = load();

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
  schedulePush();
}

// Ask the browser not to evict our storage (helps on iOS/Safari).
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/** Sort, drop duplicate consecutive categories, drop leading "stopped" events. */
function normalize() {
  for (const e of state.events) if (typeof e.z !== 'number') e.z = new Date(e.t).getTimezoneOffset(); // imports
  state.events.sort((a, b) => a.t - b.t);
  const out = [];
  for (const e of state.events) {
    const prev = out[out.length - 1];
    if (!prev && e.c === null) continue;
    if (prev && prev.c === e.c) continue;
    out.push(e);
  }
  state.events = out;
}

const catBySlot = slot => state.cats.find(c => c.slot === slot);
const activeCats = () => state.cats.filter(c => !c.archived).sort((a, b) => a.slot - b.slot);
const freeSlots = () => {
  const used = new Set(state.cats.map(c => c.slot));
  return [...Array(MAX_CATS).keys()].filter(i => !used.has(i));
};
function addCategory(slot) {
  if (slot === undefined) slot = freeSlots()[0];
  if (slot === undefined) { alert(`All ${MAX_CATS} slots are in use. Restore a hidden category or delete one with no history.`); return; }
  const name = (prompt('Name for this slot? (e.g. Exercise, Class, Commute)') || '').trim().slice(0, 24);
  if (!name) return;
  state.cats.push({ slot, name, archived: false });
  save(); render();
}
function hasHistory(slot) { return state.events.some(e => e.c === slot); }
/** Remove a category. With history it's only hidden (time stays in Stats/Log); otherwise its slot is freed. */
function removeCategory(slot) {
  const c = catBySlot(slot);
  const cur = current();
  if (cur && cur.c === slot) { alert(`Switch away from ${c.name} before deleting it.`); return false; }
  const msg = hasHistory(slot)
    ? `Delete the ${c.name} button? Its past time stays in your Stats and Log, and you can restore it from Settings.`
    : `Delete ${c.name}? This frees up its slot.`;
  if (!confirm(msg)) return false;
  if (hasHistory(slot)) c.archived = true;
  else state.cats = state.cats.filter(x => x.slot !== slot);
  save(); render();
  return true;
}
const current = () => state.events[state.events.length - 1] || null;
const colorVar = slot => `var(--c${slot})`;
const btnVar = slot => `var(--b${slot})`;

function switchTo(slot) {
  const cur = current();
  if (cur && cur.c === slot) return;
  if (!cur && slot === null) return;
  state.events.push({ t: Date.now(), c: slot, z: new Date().getTimezoneOffset() });
  save();
  render();
  if (navigator.vibrate) navigator.vibrate(15);
  const label = slot === null ? 'Stopped' : `Started ${catBySlot(slot).name}`;
  toast(label, 'Undo', () => {
    // Only undo if nothing else was tapped in between.
    const last = current();
    if (last && last.c === slot) {
      state.events.pop();
      save();
      render();
    }
  });
}

/* ---------- Time helpers ---------- */

const startOfDay = ms => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const addDays = (dayStart, n) => { const d = new Date(dayStart); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); };
const pad2 = n => String(n).padStart(2, '0');
/** Sortable key "YYYY-MM-DD" for a moment, in the phone's current time zone. */
const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

/*
 * "Wall time": the clock reading where an entry was logged, encoded as if it were UTC.
 * wall = t - z minutes. Reading it back with UTC getters/formatting gives the original
 * local date and time, regardless of the phone's current zone.
 */
const toWall = (t, z) => t - z * 60000;
const fromWall = (wall, z) => wall + z * 60000;
const wallKey = wall => { const d = new Date(wall); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; };
const eventKey = e => wallKey(toWall(e.t, e.z));

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
function fmtDur(ms) {
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = ms => new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' });
// Same, but for an event's time as it read on the clock where it was logged.
const fmtEventTime = e => new Date(toWall(e.t, e.z)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const fmtEventDay = e => new Date(toWall(e.t, e.z)).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
function fmtOffset(z) {
  const m = -z, sign = m >= 0 ? '+' : '-', a = Math.abs(m);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? ':' + pad2(a % 60) : ''}`;
}
/** Value for <input type="datetime-local"> showing the event's own wall-clock time. */
const toEventInput = e => new Date(toWall(e.t, e.z)).toISOString().slice(0, 16);
/** Inverse: parse a datetime-local value as wall time in offset z. */
const fromEventInput = (value, z) => fromWall(new Date(value + ':00Z').getTime(), z);

/** Segments [{c, z, start, end}] for tracked (non-stopped) time. */
function segments(now = Date.now()) {
  const ev = state.events, out = [];
  for (let i = 0; i < ev.length; i++) {
    if (ev[i].c === null) continue;
    out.push({ c: ev[i].c, z: ev[i].z, start: ev[i].t, end: i + 1 < ev.length ? ev[i + 1].t : now });
  }
  return out;
}

/**
 * Map "YYYY-MM-DD" -> { slot: ms }. Each segment is split at midnight in the time zone
 * it was started in. Segments that ended before `since` are skipped (pass a little
 * slack, since zones differ by up to ~26h).
 */
function totalsByDay(since = -Infinity, now = Date.now()) {
  const map = new Map();
  for (const s of segments(now)) {
    if (s.end < since) continue;
    let a = toWall(s.start, s.z);
    const b = toWall(s.end, s.z);
    while (a < b) {
      const next = Math.min((Math.floor(a / DAY_MS) + 1) * DAY_MS, b);
      const k = wallKey(a);
      const day = map.get(k) || {};
      day[s.c] = (day[s.c] || 0) + (next - a);
      map.set(k, day);
      a = next;
    }
  }
  return map;
}

function todayTotals(now = Date.now()) {
  return totalsByDay(now - 2 * DAY_MS, now).get(dayKey(now)) || {};
}

/* ---------- Escaping ---------- */
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/* ---------- Track view ---------- */

let editMode = false;

function renderTrack() {
  const el = document.getElementById('view-track');
  const cur = current();
  const running = cur && cur.c !== null;
  const cat = running ? catBySlot(cur.c) : null;
  const totals = todayTotals();

  el.innerHTML = `
    <div class="now-card" style="--now-color:${running ? btnVar(cur.c) : 'var(--line)'}">
      <div class="now-label">${running ? '<span class="pulse"></span> Now' : 'Not tracking'}</div>
      <div class="now-name">${running ? esc(cat.name) : 'Tap a category to start'}</div>
      <div class="now-clock num" data-live="elapsed">${running ? fmtClock(Date.now() - cur.t) : '0:00:00'}</div>
      <div class="muted small">${running ? `since ${fmtTime(cur.t)}` : '&nbsp;'}</div>
    </div>
    ${editMode ? '<p class="edit-hint">Tap a button to rename or delete it.</p>' : ''}
    <div class="cat-grid ${running ? 'dim' : ''} ${editMode ? 'editing' : ''}">
      ${activeCats().map(c => `
        <button class="cat-btn ${running && cur.c === c.slot ? 'current' : ''}" data-slot="${c.slot}" style="--btn:${btnVar(c.slot)}">
          <span class="name">${esc(c.name)}</span>
          <span class="today num" data-live="today-${c.slot}">${fmtDur(totals[c.slot] || 0)} today</span>
        </button>`).join('')}
      ${freeSlots().map(slot => `
        <button class="cat-btn empty-slot" data-empty="${slot}" style="--slot-color:${btnVar(slot)}">
          <span class="name">+ Add</span>
          <span class="today">Empty slot</span>
        </button>`).join('')}
    </div>
    <div class="row-actions">
      <button class="btn" id="edit-btn">${editMode ? 'Done' : 'Edit buttons'}</button>
      <button class="btn danger" id="stop-btn" ${running ? '' : 'disabled'}>Stop tracking</button>
    </div>
  `;
  el.querySelectorAll('.cat-btn[data-slot]').forEach(b => b.addEventListener('click', () => {
    const slot = Number(b.dataset.slot);
    if (editMode) openEditor(slot); else switchTo(slot);
  }));
  el.querySelector('#edit-btn').addEventListener('click', () => { editMode = !editMode; renderTrack(); });
  el.querySelectorAll('.cat-btn[data-empty]').forEach(b => b.addEventListener('click', () => addCategory(Number(b.dataset.empty))));
  el.querySelector('#stop-btn').addEventListener('click', () => switchTo(null));
}

/** Cheap per-second update: only touches text, so taps are never swallowed by a re-render. */
function tick() {
  if (activeView !== 'track') return;
  const cur = current();
  const el = document.querySelector('[data-live="elapsed"]');
  if (el && cur && cur.c !== null) el.textContent = fmtClock(Date.now() - cur.t);
  if (cur && cur.c !== null) {
    const t = todayTotals();
    const span = document.querySelector(`[data-live="today-${cur.c}"]`);
    if (span) span.textContent = `${fmtDur(t[cur.c] || 0)} today`;
  }
}

/* ---------- Rename / delete dialog ---------- */

const editor = document.getElementById('editor');
let editorSlot = null;

function openEditor(slot) {
  const c = catBySlot(slot);
  editorSlot = slot;
  document.getElementById('editor-swatch').style.background = btnVar(slot);
  document.getElementById('editor-name').value = c.name;
  document.getElementById('editor-note').textContent = hasHistory(slot)
    ? 'Deleting hides the button but keeps its past time in Stats and Log.'
    : 'Nothing logged yet, so deleting frees this slot.';
  editor.returnValue = '';
  editor.showModal();
}

editor.addEventListener('close', () => {
  const slot = editorSlot;
  editorSlot = null;
  if (slot === null) return;
  const c = catBySlot(slot);
  if (editor.returnValue === 'save') {
    const v = document.getElementById('editor-name').value.trim().slice(0, 24);
    if (v && v !== c.name) { c.name = v; save(); render(); }
  } else if (editor.returnValue === 'delete') {
    if (removeCategory(slot) && !activeCats().length) editMode = false;
  }
});

/* ---------- Log view ---------- */

let logDay = startOfDay(Date.now());
let logMode = 'list';          // 'list' | 'timeline'
let logScrollPending = false;  // scroll the timeline into view after day/mode changes
const TL_PX = 1.25;            // timeline pixels per minute (24h = 1800px)

/** Pieces of tracked time inside one calendar day (in the zone each piece was logged in). */
function dayPieces(key, now = Date.now()) {
  const [y, m, d] = key.split('-').map(Number);
  const dayStart = Date.UTC(y, m - 1, d), dayEnd = dayStart + DAY_MS;
  const out = [];
  for (const s of segments(now)) {
    const ws = toWall(s.start, s.z), we = toWall(s.end, s.z);
    const a = Math.max(ws, dayStart), b = Math.min(we, dayEnd);
    if (a < b) out.push({ ...s, top: (a - dayStart) / 60000, mins: (b - a) / 60000, ws, we, running: s.end === now && current() && current().c === s.c });
  }
  return { dayStart, pieces: out };
}

const fmtWall = w => new Date(w).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

function timelineHtml(key) {
  const now = Date.now();
  const { dayStart, pieces } = dayPieces(key, now);
  const H = 1440 * TL_PX;
  const hours = Array.from({ length: 25 }, (_, h) => {
    const label = new Date(Date.UTC(2000, 0, 1, h % 24)).toLocaleTimeString([], { hour: 'numeric', timeZone: 'UTC' });
    return `<div class="tl-hour ${h % 6 ? '' : 'major'}" style="top:${h * 60 * TL_PX}px"><span>${label}</span></div>`;
  }).join('');
  const blocks = pieces.map(p => {
    const name = esc(catBySlot(p.c).name);
    const range = `${fmtWall(p.ws)}–${p.running ? 'now' : fmtWall(p.we)}`;
    const dur = fmtDur(p.end - p.start);
    const h = p.mins * TL_PX;
    // Two lines need ~36px, one line ~16px; tinier blocks stay unlabeled (tap for details).
    const size = h >= 38 ? 'two' : h >= 16 ? 'one' : 'tiny';
    const label = size === 'two' ? `<b>${name}</b><span>${range} · ${dur}</span>`
                : size === 'one' ? `<b>${name}</b><span>${dur}</span>` : '';
    return `<div class="tl-block ${size}" style="top:${p.top * TL_PX}px;height:${h}px;background:${btnVar(p.c)}"
      data-tip="${name}" data-sub="${range} · ${dur}">${label}</div>`;
  }).join('');
  let nowLine = '';
  if (key === dayKey(now)) {
    const mins = (toWall(now, new Date().getTimezoneOffset()) - dayStart) / 60000;
    if (mins >= 0 && mins <= 1440) nowLine = `<div class="tl-now" style="top:${mins * TL_PX}px"></div>`;
  }
  // Day summary, in fixed slot order.
  const totals = {};
  pieces.forEach(p => { totals[p.c] = (totals[p.c] || 0) + p.mins * 60000; });
  const summary = Object.keys(totals).map(Number).sort((a, b) => a - b)
    .map(c => `<span><i style="background:${btnVar(c)}"></i>${esc(catBySlot(c).name)} <b class="num">${fmtDur(totals[c])}</b></span>`).join('');
  return `
    ${summary ? `<div class="legend">${summary}</div>` : ''}
    <div class="timeline"><div class="tl-body" id="tl-body" style="height:${H}px">${hours}${blocks}${nowLine}</div></div>
    <p class="muted small">Midnight to midnight, ${TL_PX * 60}px per hour. Tap a block for its times. Switch to List to edit entries.</p>`;
}

function bindTimeline(body) {
  if (!body) return;
  body.addEventListener('pointerdown', e => {
    const b = e.target.closest('.tl-block');
    if (b) showTip(b, e.clientX, e.clientY); else hideTip();
  });
  body.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') return;
    const b = e.target.closest('.tl-block');
    if (b) showTip(b, e.clientX, e.clientY); else hideTip();
  });
  body.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hideTip(); });
}

function renderLog() {
  const el = document.getElementById('view-log');
  const ev = state.events;
  const key = dayKey(logDay);
  const isToday = logDay === startOfDay(Date.now());
  const curZ = new Date().getTimezoneOffset();

  // Entries belong to the day they were logged on, in the zone they were logged in.
  const rows = [];
  ev.forEach((e, i) => { if (eventKey(e) === key) rows.push(i); });

  // Entry that was already running when this day began.
  let carryIdx = rows.length ? rows[0] - 1 : -1;
  if (!rows.length) for (let i = 0; i < ev.length && eventKey(ev[i]) < key; i++) carryIdx = i;
  const carry = carryIdx >= 0 && ev[carryIdx].c !== null ? ev[carryIdx] : null;

  const optionsFor = sel => [
    ...state.cats.slice().sort((a, b) => a.slot - b.slot)
      .filter(c => !c.archived || c.slot === sel)
      .map(c => `<option value="${c.slot}" ${c.slot === sel ? 'selected' : ''}>${esc(c.name)}</option>`),
    `<option value="stop" ${sel === null ? 'selected' : ''}>(stopped)</option>`,
  ].join('');

  const rowHtml = i => {
    const e = ev[i];
    const end = i + 1 < ev.length ? ev[i + 1].t : null;
    const dur = (end ?? Date.now()) - e.t;
    return `
      <div class="log-row" data-i="${i}">
        <span class="swatch" style="background:${e.c === null ? 'var(--line)' : colorVar(e.c)}"></span>
        <select data-act="cat">${optionsFor(e.c)}</select>
        <button class="del" data-act="del">Delete</button>
        <div class="meta">
          <input type="datetime-local" data-act="time" value="${toEventInput(e)}">
          <span class="muted num">${e.c === null ? '' : (end ? fmtDur(dur) : `${fmtDur(dur)} · running`)}${e.z !== curZ ? ` · ${fmtOffset(e.z)}` : ''}</span>
        </div>
      </div>`;
  };

  el.innerHTML = `
    <h2>Log</h2>
    <div class="seg-control">
      <button data-mode="list" class="${logMode === 'list' ? 'active' : ''}">List</button>
      <button data-mode="timeline" class="${logMode === 'timeline' ? 'active' : ''}">Timeline</button>
    </div>
    <div class="day-nav">
      <button id="log-prev" aria-label="Previous day">‹</button>
      <span class="title">${isToday ? 'Today' : fmtDay(logDay)}</span>
      <button id="log-next" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button>
    </div>
    ${logMode === 'timeline' ? timelineHtml(key) : `
    <div class="log-list">
      ${carry ? `<div class="log-row"><span class="swatch" style="background:${colorVar(carry.c)}"></span>
        <span class="muted">${esc(catBySlot(carry.c).name)} — carried over from ${fmtEventDay(carry)} ${fmtEventTime(carry)}</span></div>` : ''}
      ${rows.length ? rows.map(rowHtml).join('') : (carry ? '' : '<div class="empty">Nothing logged this day.</div>')}
    </div>
    <p class="muted small">Tapped the wrong button or forgot to switch? Change a row's category or start time here. Deleting a row makes the previous activity continue through it. Times show as they were on the clock where you logged them; entries from another time zone are labeled with it.</p>`}
  `;

  el.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    logMode = b.dataset.mode; logScrollPending = true; renderLog();
  }));
  if (logMode === 'timeline') {
    const body = el.querySelector('#tl-body');
    bindTimeline(body);
    if (logScrollPending) {
      // Bring "now" (today) or the first block (past days) into view.
      const mark = body.querySelector('.tl-now') || body.querySelector('.tl-block');
      const y = mark ? mark.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3 : 0;
      window.scrollTo(0, Math.max(0, y));
    }
  }
  logScrollPending = false;

  el.querySelector('#log-prev').addEventListener('click', () => { logDay = addDays(logDay, -1); logScrollPending = true; renderLog(); });
  el.querySelector('#log-next').addEventListener('click', () => { logDay = addDays(logDay, 1); logScrollPending = true; renderLog(); });

  el.querySelectorAll('.log-row[data-i]').forEach(row => {
    const i = Number(row.dataset.i);
    row.querySelector('[data-act="cat"]').addEventListener('change', e => {
      state.events[i].c = e.target.value === 'stop' ? null : Number(e.target.value);
      commitEdit();
    });
    row.querySelector('[data-act="del"]').addEventListener('click', () => {
      const e = state.events[i];
      const name = e.c === null ? 'this stop' : catBySlot(e.c).name;
      if (!confirm(`Delete ${name} at ${fmtEventTime(e)}?`)) return;
      state.events.splice(i, 1);
      commitEdit();
    });
    row.querySelector('[data-act="time"]').addEventListener('change', e => {
      const t = fromEventInput(e.target.value, state.events[i].z);
      const lo = i > 0 ? state.events[i - 1].t : -Infinity;
      const hi = i + 1 < state.events.length ? state.events[i + 1].t : Date.now();
      if (!Number.isFinite(t) || t <= lo || t >= hi) {
        alert('That time would overlap the entry before or after it (or is in the future).');
        renderLog();
        return;
      }
      state.events[i].t = t;
      commitEdit();
    });
  });
}

function commitEdit() {
  normalize();
  save();
  render();
}

/* ---------- Stats view ---------- */

let statsRange = 7;

function renderStats() {
  const el = document.getElementById('view-stats');
  const now = Date.now();
  const today = startOfDay(now);
  const from = addDays(today, -(statsRange - 1));
  const map = totalsByDay(from - 2 * DAY_MS, now);

  const days = [];
  for (let d = today; d >= from; d = addDays(d, -1)) days.push({ start: d, totals: map.get(dayKey(d)) || {} });

  // Categories that appear in this range, in fixed slot order (color follows the category).
  const present = new Set();
  days.forEach(d => Object.keys(d.totals).forEach(k => present.add(Number(k))));
  const cats = state.cats.filter(c => present.has(c.slot)).sort((a, b) => a.slot - b.slot);

  // Averages: over days that have tracked time, excluding today (a partial day drags averages down),
  // unless today is the only tracked day.
  let avgDays = days.filter(d => d.start !== today && Object.keys(d.totals).length);
  let includesToday = false;
  if (!avgDays.length) { avgDays = days.filter(d => Object.keys(d.totals).length); includesToday = avgDays.length > 0; }
  const sums = {};
  avgDays.forEach(d => Object.entries(d.totals).forEach(([k, v]) => { sums[k] = (sums[k] || 0) + v; }));
  const rangeTotals = {};
  days.forEach(d => Object.entries(d.totals).forEach(([k, v]) => { rangeTotals[k] = (rangeTotals[k] || 0) + v; }));

  const bar = d => cats.filter(c => d.totals[c.slot]).map(c => {
    const ms = d.totals[c.slot];
    return `<div class="seg" style="width:calc(${(ms / DAY_MS) * 100}% - 2px);background:${colorVar(c.slot)}"
      data-tip="${esc(c.name)}" data-sub="${fmtDur(ms)} · ${fmtDay(d.start)}"></div>`;
  }).join('');

  const dayTotal = d => Object.values(d.totals).reduce((a, b) => a + b, 0);

  el.innerHTML = `
    <h2>Stats</h2>
    <div class="seg-control" role="tablist">
      ${[7, 14, 30].map(n => `<button data-range="${n}" class="${n === statsRange ? 'active' : ''}">${n} days</button>`).join('')}
    </div>

    ${cats.length ? `
      <div class="legend">${cats.map(c => `<span><i style="background:${colorVar(c.slot)}"></i>${esc(c.name)}</span>`).join('')}</div>
      <div class="chart" id="chart">
        <div class="axis"><span></span><div class="ticks"><span style="left:0">0h</span><span style="left:25%">6h</span><span style="left:50%">12h</span><span style="left:75%">18h</span><span style="left:100%">24h</span></div><span></span></div>
        ${days.map(d => `
          <div class="day-row">
            <span class="label">${d.start === today ? '<b>Today</b>' : fmtDay(d.start)}</span>
            <div class="bar-track"><div class="bar">${bar(d)}</div></div>
            <span class="total num">${dayTotal(d) ? fmtDur(dayTotal(d)) : '—'}</span>
          </div>`).join('')}
      </div>
      <p class="muted small">Each bar is one day out of 24 hours. Tap a segment for details.</p>

      <h3>Average per day</h3>
      <table class="avg">
        <thead><tr><th>Activity</th><th class="r">Avg / day</th><th class="r">Total</th></tr></thead>
        <tbody>
          ${cats.map(c => `
            <tr>
              <td><span class="cat"><i style="background:${colorVar(c.slot)}"></i>${esc(c.name)}</span></td>
              <td class="r num">${avgDays.length ? fmtDur((sums[c.slot] || 0) / avgDays.length) : '—'}</td>
              <td class="r num">${fmtDur(rangeTotals[c.slot] || 0)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      <p class="muted small">Averaged over ${avgDays.length} tracked day${avgDays.length === 1 ? '' : 's'} in this range${includesToday ? ' (only today so far, so it is partial)' : ', not counting today since it isn’t over yet'}. Days with nothing logged are skipped.</p>
    ` : '<div class="card"><div class="empty">No time tracked in this range yet. Head to Track and tap a category.</div></div>'}
  `;

  el.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => { statsRange = Number(b.dataset.range); renderStats(); }));
  bindTooltips(el.querySelector('#chart'));
}

/* Tooltip: works with tap (phone) and hover (desktop). */
const tooltip = document.getElementById('tooltip');
let hotSeg = null;
function showTip(seg, x, y) {
  if (hotSeg) hotSeg.classList.remove('hot');
  hotSeg = seg;
  seg.classList.add('hot');
  tooltip.innerHTML = `${seg.dataset.tip}<div class="sub">${seg.dataset.sub}</div>`;
  tooltip.hidden = false;
  const r = tooltip.getBoundingClientRect();
  const left = Math.min(Math.max(8, x - r.width / 2), window.innerWidth - r.width - 8);
  const top = y - r.height - 14 < 8 ? y + 18 : y - r.height - 14;
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}
function hideTip() {
  tooltip.hidden = true;
  if (hotSeg) hotSeg.classList.remove('hot');
  hotSeg = null;
}
function bindTooltips(chart) {
  if (!chart) return;
  // Hit target is the whole row height, not just the thin segment.
  chart.addEventListener('pointermove', e => {
    const seg = segAt(chart, e.clientX, e.clientY);
    if (seg) showTip(seg, e.clientX, e.clientY); else if (e.pointerType === 'mouse') hideTip();
  });
  chart.addEventListener('pointerdown', e => {
    const seg = segAt(chart, e.clientX, e.clientY);
    if (seg) showTip(seg, e.clientX, e.clientY); else hideTip();
  });
  chart.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hideTip(); });
}
function segAt(chart, x, y) {
  for (const row of chart.querySelectorAll('.day-row')) {
    const rr = row.getBoundingClientRect();
    if (y < rr.top || y > rr.bottom) continue;
    for (const seg of row.querySelectorAll('.seg')) {
      const sr = seg.getBoundingClientRect();
      if (x >= sr.left - 1 && x <= sr.right + 1) return seg;
    }
  }
  return null;
}
document.addEventListener('scroll', hideTip, { passive: true });

/* ---------- Sharing today's timeline ---------- */
/*
 * Optional. Uploads today's entries to your own share server (worker/ folder, a
 * Cloudflare Worker) so people with the link can view today's timeline.
 * Stored separately from your data (and left out of exports) because writeKey is
 * what lets this phone update or delete the share.
 *   share = { server, id, writeKey, lastPush, error }
 */
const SHARE_KEY = 'timeLaps.share';
let share = (() => { try { return JSON.parse(localStorage.getItem(SHARE_KEY)) || {}; } catch (_) { return {}; } })();
const saveShare = () => localStorage.setItem(SHARE_KEY, JSON.stringify(share));
const shareLink = () => share.server && share.id ? `${share.server}/s/${share.id}` : '';

/** Today's entries only (plus the one running into today), with just the categories they use. */
function buildSharePayload(now = Date.now()) {
  const key = dayKey(now), ev = state.events, events = [];
  for (let i = 0; i < ev.length; i++) {
    const end = i + 1 < ev.length ? ev[i + 1].t : now;
    if (i === ev.length - 1 || wallKey(toWall(end, ev[i].z)) >= key) events.push({ t: ev[i].t, c: ev[i].c, z: ev[i].z });
  }
  const used = new Set(events.map(e => e.c));
  const cats = state.cats.filter(c => used.has(c.slot)).map(c => ({ slot: c.slot, name: c.name.slice(0, 24) }));
  return { v: 1, z: new Date(now).getTimezoneOffset(), cats, events };
}

async function shareApi(method, path, body, auth) {
  const res = await fetch(share.server + path, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${share.writeKey}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(out.error || `HTTP ${res.status}`); err.status = res.status; throw err; }
  return out;
}

let pushTimer = null, pushing = false, pushAgain = false;
function schedulePush(delay = 1500) {
  if (!share.id) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushShare, delay);
}
async function pushShare() {
  if (!share.id) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  try {
    await shareApi('PUT', `/api/shares/${share.id}`, buildSharePayload(), true);
    share.lastPush = Date.now(); share.error = null;
  } catch (e) {
    if (e.status === 404 || e.status === 403) {
      share.id = null; share.writeKey = null;
      share.error = 'Your share link expired or was removed. Create a new one.';
    } else {
      share.error = navigator.onLine ? `Couldn't update the shared timeline (${e.message}). Will retry.` : 'Offline. The shared timeline will update when you are back online.';
    }
  }
  pushing = false;
  saveShare();
  if (activeView === 'settings') renderSettings();
  if (pushAgain) { pushAgain = false; schedulePush(0); }
}
window.addEventListener('online', () => schedulePush(0));

async function createShare() {
  const out = await shareApi('POST', '/api/shares', buildSharePayload());
  share.id = out.id; share.writeKey = out.writeKey; share.lastPush = Date.now(); share.error = null;
  saveShare();
}
async function deleteShare() {
  if (!share.id) return;
  try { await shareApi('DELETE', `/api/shares/${share.id}`, null, true); }
  catch (e) { if (e.status !== 404) throw e; }   // already gone is fine
  share.id = null; share.writeKey = null; share.lastPush = null; share.error = null;
  saveShare();
}
async function shareAction(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (e) { alert(`That didn't work: ${e.message}. Check your connection and the share server address.`); }
  renderSettings();
}

function shareSectionHtml() {
  if (!share.server) return `
    <div class="card pad">
      <p class="small" style="margin-top:0">Paste the address of your share server (see the README's "Sharing" setup), e.g. <span class="mono">https://time-laps-share.you.workers.dev</span></p>
      <input type="url" id="share-server" placeholder="https://…workers.dev" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button class="btn" id="share-server-save" style="width:100%;margin-top:10px">Save server</button>
    </div>`;
  const status = share.error ? `<p class="small share-error">${esc(share.error)}</p>`
    : share.lastPush ? `<p class="muted small">Last updated ${fmtTime(share.lastPush)}. Updates every time you switch activities.</p>` : '';
  if (!share.id) return `
    <div class="stack">
      ${status}
      <button class="btn" id="share-create">Create share link</button>
      <p class="muted small">Anyone with the link can see today's timeline (activity names and times), and nothing else. Server: <span class="mono">${esc(share.server)}</span> · <button class="linkish" id="share-server-change">change</button></p>
    </div>`;
  return `
    <div class="card pad">
      <div class="share-link mono" id="share-link">${esc(shareLink())}</div>
      <div class="row-actions" style="margin-top:10px">
        <button class="btn" id="share-copy">Copy</button>
        ${navigator.share ? '<button class="btn" id="share-send">Share…</button>' : ''}
      </div>
    </div>
    ${status}
    <div class="stack" style="margin-top:10px">
      <button class="btn" id="share-regen">Regenerate link</button>
      <button class="btn danger" id="share-stop">Stop sharing</button>
    </div>
    <p class="muted small">Regenerating turns the old link off immediately and gives you a new one. Only today's timeline is visible to viewers.</p>`;
}

function bindShareSection(el) {
  const on = (sel, fn) => { const b = el.querySelector(sel); if (b) b.addEventListener('click', fn); };
  on('#share-server-save', () => {
    const v = el.querySelector('#share-server').value.trim().replace(/\/+$/, '');
    let u;
    try { u = new URL(v); } catch (_) { alert('That doesn’t look like a web address.'); return; }
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') { alert('The address should start with https://'); return; }
    share.server = u.origin; saveShare(); renderSettings();
  });
  on('#share-server-change', () => { share = {}; saveShare(); renderSettings(); });
  on('#share-create', () => shareAction(createShare, 'Share link created'));
  on('#share-copy', async () => {
    try { await navigator.clipboard.writeText(shareLink()); toast('Link copied'); }
    catch (_) { getSelection().selectAllChildren(el.querySelector('#share-link')); toast('Select and copy the link'); }
  });
  on('#share-send', () => navigator.share({ title: "My day · Time Laps", url: shareLink() }).catch(() => {}));
  on('#share-regen', () => {
    if (!confirm('Make a new link? The current link stops working right away, so anyone using it will need the new one.')) return;
    shareAction(async () => { await deleteShare(); await createShare(); }, 'New link created; the old one is off');
  });
  on('#share-stop', () => {
    if (!confirm('Stop sharing? The link stops working right away.')) return;
    shareAction(deleteShare, 'Sharing turned off');
  });
}

/* ---------- Settings view ---------- */

function renderSettings() {
  const el = document.getElementById('view-settings');
  const active = activeCats();
  const archived = state.cats.filter(c => c.archived).sort((a, b) => a.slot - b.slot);

  el.innerHTML = `
    <h2>Settings</h2>
    <h3>Categories</h3>
    <div class="card">
      ${active.map(c => `
        <div class="set-row" data-slot="${c.slot}">
          <i style="background:${btnVar(c.slot)}"></i>
          <input type="text" value="${esc(c.name)}" maxlength="24" aria-label="Category name">
          <button class="rm" data-act="rm">Remove</button>
        </div>`).join('')}
    </div>
    <p class="muted small">Up to ${MAX_CATS} categories, one color each. Renaming keeps the history. Removing a category with no history frees its slot. Removing one with history hides its button but keeps it in your stats.</p>
    <div class="stack">
      <button class="btn" id="add-cat" ${freeSlots().length ? '' : 'disabled'}>Add category (${freeSlots().length} empty slot${freeSlots().length === 1 ? '' : 's'} left)</button>
    </div>

    ${archived.length ? `
      <h3>Hidden categories</h3>
      <div class="card">
        ${archived.map(c => `
          <div class="set-row" data-slot="${c.slot}">
            <i style="background:${btnVar(c.slot)}"></i>
            <span style="flex:1">${esc(c.name)}</span>
            <button data-act="restore">Restore</button>
          </div>`).join('')}
      </div>` : ''}

    <h3>Share today's timeline</h3>
    ${shareSectionHtml()}

    <h3>Backup</h3>
    <div class="stack">
      <button class="btn" id="export">Export data (JSON)</button>
      <button class="btn" id="import">Import data</button>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
      <button class="btn danger" id="reset">Erase everything</button>
    </div>
    <p class="muted small">Your data lives on this device${share.id ? ' (plus today\'s timeline on your share server while sharing is on)' : ''}. Export now and then if you want a backup.</p>
  `;
  bindShareSection(el);

  el.querySelectorAll('.set-row input[type=text]').forEach(inp => {
    inp.addEventListener('change', () => {
      const c = catBySlot(Number(inp.closest('.set-row').dataset.slot));
      const v = inp.value.trim();
      if (v) { c.name = v; save(); render(); } else inp.value = c.name;
    });
  });
  el.querySelectorAll('[data-act="rm"]').forEach(b => b.addEventListener('click', () =>
    removeCategory(Number(b.closest('.set-row').dataset.slot))));
  el.querySelectorAll('[data-act="restore"]').forEach(b => b.addEventListener('click', () => {
    catBySlot(Number(b.closest('.set-row').dataset.slot)).archived = false;
    save(); render();
  }));
  el.querySelector('#add-cat').addEventListener('click', () => addCategory());
  el.querySelector('#export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `time-laps-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  const file = el.querySelector('#import-file');
  el.querySelector('#import').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    try {
      const s = JSON.parse(await file.files[0].text());
      if (!Array.isArray(s.cats) || !Array.isArray(s.events)) throw new Error('bad file');
      if (!confirm('Replace all current data with this file?')) return;
      state = s; normalize(); save(); render();
      toast('Imported');
    } catch (_) { alert('That file doesn’t look like a Time Laps export.'); }
  });
  el.querySelector('#reset').addEventListener('click', () => {
    if (!confirm('Erase all categories and history? This cannot be undone.')) return;
    state = defaultState(); save(); render();
  });
}

/* ---------- Toast ---------- */

const toastEl = document.getElementById('toast');
let toastTimer = null;
function toast(msg, actionLabel, action) {
  toastEl.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button>${esc(actionLabel)}</button>` : ''}`;
  toastEl.hidden = false;
  if (actionLabel) toastEl.querySelector('button').addEventListener('click', () => { action(); hideToast(); });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 4000);
}
function hideToast() { toastEl.hidden = true; }

/* ---------- Navigation & boot ---------- */

let activeView = 'track';
const renderers = { track: renderTrack, log: renderLog, stats: renderStats, settings: renderSettings };

function render() {
  hideTip();
  renderers[activeView]();
}

document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  activeView = b.dataset.view;
  if (activeView === 'log') { logDay = startOfDay(Date.now()); logScrollPending = true; }
  if (activeView !== 'track') editMode = false;
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${activeView}`));
  window.scrollTo(0, 0);
  render();
}));

// Another tab/window changed the data, or the app came back to the foreground.
window.addEventListener('storage', e => { if (e.key === STORE_KEY) { state = load(); render(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { state = load(); render(); schedulePush(0); } });

// Re-render at midnight so "today" totals roll over.
let lastDay = dayKey(Date.now());
setInterval(() => {
  const k = dayKey(Date.now());
  if (k !== lastDay) { lastDay = k; render(); schedulePush(0); } else tick();
}, 1000);

normalize();
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
