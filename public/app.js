// Live dashboard: loads saved history, then listens on /events for each new
// reading the console pushes to the server.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ── Units ───────────────────────────────────────────────────────────────────
let metric = localStorage.getItem('metric') === '1';
const UNITS = {
  temp:     { imp: ['°F', 1, (v) => v],              met: ['°C', 1, (v) => (v - 32) * 5 / 9] },
  wind:     { imp: [' mph', 1, (v) => v],            met: [' km/h', 1, (v) => v * 1.609344] },
  rain:     { imp: [' in', 2, (v) => v],             met: [' mm', 1, (v) => v * 25.4] },
  rainrate: { imp: [' in/hr', 2, (v) => v],          met: [' mm/hr', 1, (v) => v * 25.4] },
  press:    { imp: [' inHg', 2, (v) => v],           met: [' hPa', 1, (v) => v * 33.8639] },
  pct:      { imp: ['%', 0, (v) => v],               met: ['%', 0, (v) => v] },
  pm:       { imp: [' µg/m³', 0, (v) => v],          met: [' µg/m³', 0, (v) => v] },
};
const unit = (u) => (u ? UNITS[u][metric ? 'met' : 'imp'] : ['', 1, (v) => v]);
const conv = (u, v) => unit(u)[2](v);
function fmt(u, v, withUnit = true) {
  if (v == null || Number.isNaN(v)) return '--';
  if (!u) return String(v);
  const [suffix, dp, f] = unit(u);
  const s = f(v).toFixed(dp);
  return withUnit ? s + suffix : s;
}

// ── State ───────────────────────────────────────────────────────────────────
let hist = [];
let latest = null;
let connected = false;
let rangeHours = Number(localStorage.getItem('range')) || 6;

// ── Current conditions ──────────────────────────────────────────────────────
const KNOWN = new Set(['ts', 'stationtype', 'stationTime', 'tempf', 'feelsLike', 'humidity', 'dewPoint',
  'windspeedmph', 'windgustmph', 'maxdailygust', 'winddir', 'winddir_avg10m', 'windspdmph_avg10m', 'windgustdir',
  'windChill', 'hourlyrainin', 'dailyrainin', 'eventrainin', 'weeklyrainin', 'monthlyrainin', 'baromrelin',
  'baromabsin', 'uv', 'solarradiation', 'tempinf', 'humidityin', 'dewPointin']);

function renderCurrent(r) {
  for (const el of $$('[data-f]')) {
    const text = fmt(el.dataset.u, r[el.dataset.f]);
    if (el.textContent !== text) {
      el.textContent = text;
      el.classList.remove('updated'); void el.offsetWidth; el.classList.add('updated');
    }
  }

  const dir = r.winddir ?? r.winddir_avg10m;
  if (dir != null) {
    $('#needle').style.transform = `rotate(${dir}deg)`;
    $('#winddir').textContent = `From ${compassName(dir)} (${Math.round(dir)}°)`;
  }

  // Today's high / low from saved readings since local midnight.
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const today = hist.filter((h) => Date.parse(h.ts) >= midnight && h.tempf != null).map((h) => h.tempf);
  $('#hi').textContent = today.length ? fmt('temp', Math.max(...today)) : '--';
  $('#lo').textContent = today.length ? fmt('temp', Math.min(...today)) : '--';

  $('#ptrend').textContent = pressureTrend(r);

  // Anything else the console sends (extra temp/humidity sensors, PM2.5, lightning, soil…).
  const extra = Object.entries(r).filter(([k, v]) =>
    !KNOWN.has(k) && !/^batt|rainin$/.test(k) && typeof v === 'number');
  $('#extra-card').hidden = extra.length === 0;
  $('#extra').innerHTML = extra.map(([k, v]) => {
    const [label, u] = describe(k);
    return `<div><dt>${label}</dt><dd>${fmt(u, v)}</dd></div>`;
  }).join('');

  $('#foot').textContent = `${r.stationtype ? r.stationtype + ' · ' : ''}Last reading ${new Date(r.ts).toLocaleTimeString()}`;
}

function describe(k) {
  let m;
  if ((m = k.match(/^temp(\d+)f$/))) return [`Sensor ${m[1]} temp`, 'temp'];
  if ((m = k.match(/^humidity(\d+)$/))) return [`Sensor ${m[1]} humidity`, 'pct'];
  if ((m = k.match(/^soiltemp(\d+)f?$/))) return [`Soil ${m[1]} temp`, 'temp'];
  if ((m = k.match(/^soilhum(\d+)$/))) return [`Soil ${m[1]} moisture`, 'pct'];
  if ((m = k.match(/^leak(\d+)$/))) return [`Leak sensor ${m[1]}`, null];
  const names = { pm25: 'PM2.5 (µg/m³)', pm25_24h: 'PM2.5 24h avg', pm25_in: 'PM2.5 inside', pm25_in_24h: 'PM2.5 inside 24h',
    co2: 'CO₂ (ppm)', co2_in: 'CO₂ inside (ppm)', lightning_day: 'Lightning today', lightning_hour: 'Lightning last hour',
    lightning_distance: 'Lightning distance', yearlyrainin: 'Rain this year', totalrainin: 'Rain total' };
  return [names[k] ?? k, null];
}

function compassName(deg) {
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return pts[Math.round(((deg % 360) / 22.5)) % 16];
}

function pressureTrend(r) {
  if (r.baromrelin == null) return '--';
  const now = Date.parse(r.ts);
  const past = hist.find((h) => h.baromrelin != null && Date.parse(h.ts) >= now - 3 * 3600e3);
  if (!past || now - Date.parse(past.ts) < 3600e3) return 'Trend shows after an hour of data';
  const hrs = (now - Date.parse(past.ts)) / 3600e3;
  const d = r.baromrelin - past.baromrelin;
  const word = d > 0.03 ? 'Rising' : d < -0.03 ? 'Falling' : 'Steady';
  const sign = d >= 0 ? '+' : '−';
  return `${word} · ${sign}${fmt('press', Math.abs(d))} in ${hrs.toFixed(hrs < 2.9 ? 1 : 0)}h`;
}

// ── Connection status ───────────────────────────────────────────────────────
function typicalInterval() {
  const t = hist.slice(-12).map((h) => Date.parse(h.ts));
  const diffs = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b);
  return diffs.length ? diffs[Math.floor(diffs.length / 2)] : null;
}

function renderStatus() {
  const el = $('#status');
  const text = $('#status-text');
  el.classList.remove('live', 'stale', 'offline');
  if (!connected) { el.classList.add('offline'); text.textContent = 'Server unreachable · retrying'; return; }
  if (!latest) { text.textContent = 'Waiting for the console’s first upload…'; return; }
  const age = (Date.now() - Date.parse(latest.ts)) / 1000;
  const every = typicalInterval();
  if (age > Math.max(120, ((every ?? 0) / 1000) * 4)) {
    el.classList.add('stale');
    text.textContent = `No upload for ${ago(age)} · check the console`;
  } else {
    el.classList.add('live');
    text.textContent = `Live · ${ago(age)} ago` + (every ? ` · every ${Math.round(every / 1000)}s` : '');
  }
}
const ago = (s) => (s < 60 ? `${Math.max(0, Math.round(s))}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

// ── Charts ──────────────────────────────────────────────────────────────────
const SVGNS = 'http://www.w3.org/2000/svg';
const CHARTS = [
  { id: 'c-temp', u: 'temp', series: [{ key: 'tempf', label: 'Temperature', color: 'var(--series-1)' }] },
  { id: 'c-wind', u: 'wind', series: [
    { key: 'windspeedmph', label: 'Speed', color: 'var(--series-1)' },
    { key: 'windgustmph', label: 'Gust', color: 'var(--series-2)', agg: 'max' },
  ] },
  { id: 'c-press', u: 'press', series: [{ key: 'baromrelin', label: 'Pressure', color: 'var(--series-1)' }] },
  // Only shown when the station has a PM2.5 sensor (outdoor WH41/AQIN, indoor AQIN).
  { id: 'c-aq', u: 'pm', optional: true, series: [
    { key: 'pm25', label: 'Outside', color: 'var(--series-1)' },
    { key: 'pm25_in', label: 'Inside', color: 'var(--series-2)' },
  ] },
];

function renderCharts() {
  for (const c of CHARTS) {
    const fig = $('#' + c.id);
    if (c.optional) {
      // Drop series the station never reports, and the whole chart if none are.
      const series = c.series.filter((s) => hist.some((r) => r[s.key] != null));
      fig.hidden = series.length === 0;
      if (fig.hidden) continue;
      lineChart(fig, { ...c, series });
    } else lineChart(fig, c);
  }
}

function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

function niceStep(span, count) {
  const raw = span / count;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

// Averages (or takes the max of) readings into time buckets so 48 h of
// 16-second data stays a few hundred points.
function bucket(rows, series, t0, t1, n) {
  const size = (t1 - t0) / n;
  const out = new Map();
  for (const r of rows) {
    const t = Date.parse(r.ts);
    const b = Math.floor((t - t0) / size);
    let acc = out.get(b);
    if (!acc) out.set(b, (acc = { t: 0, n: 0, v: {} }));
    acc.t += t; acc.n++;
    for (const s of series) {
      const v = r[s.key];
      if (v == null) continue;
      const a = (acc.v[s.key] ??= { sum: 0, n: 0, max: -Infinity });
      a.sum += v; a.n++; a.max = Math.max(a.max, v);
    }
  }
  return [...out.values()].map((a) => {
    const row = { t: a.t / a.n };
    for (const s of series) {
      const v = a.v[s.key];
      row[s.key] = v ? (s.agg === 'max' ? v.max : v.sum / v.n) : null;
    }
    return row;
  });
}

function lineChart(fig, { u, series }) {
  const plot = $('.plot', fig);
  const legend = $('.legend', fig);
  if (legend) legend.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('');

  const W = plot.clientWidth, H = plot.clientHeight;
  const m = { l: 44, r: 52, t: 8, b: 22 };
  const t1 = Date.now(), t0 = t1 - rangeHours * 3600e3;
  const inRange = hist.filter((r) => Date.parse(r.ts) >= t0);
  const rows = bucket(inRange, series, t0, t1, Math.max(60, Math.floor((W - m.l - m.r) / 2)));

  plot.replaceChildren();
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': fig.querySelector('figcaption').textContent }, plot);

  const vals = rows.flatMap((r) => series.map((s) => r[s.key])).filter((v) => v != null).map((v) => conv(u, v));
  if (!vals.length) {
    svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty' }, svg).textContent = 'No readings in this range yet';
    return;
  }

  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (u === 'wind' || u === 'pm') lo = 0;
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const step = niceStep(hi - lo, 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  const dp = step < 0.1 ? 2 : step < 1 ? 1 : 0;

  const axis = svgEl('g', { class: 'axis' }, svg);
  for (let v = lo; v <= hi + step / 2; v += step) {
    svgEl('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: 'gridline' }, axis);
    svgEl('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, axis).textContent = v.toFixed(dp);
  }
  const tickH = { 1: 0.25, 6: 1, 24: 4, 48: 8 }[rangeHours] ?? 1;
  const first = new Date(t0); first.setMinutes(0, 0, 0);
  for (let t = first.getTime(); t <= t1; t += tickH * 3600e3) {
    if (t < t0) continue;
    const d = new Date(t);
    const label = tickH < 1 ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : d.getHours() === 0 && rangeHours > 6 ? d.toLocaleDateString([], { weekday: 'short' })
      : d.toLocaleTimeString([], { hour: 'numeric' });
    svgEl('text', { x: x(t), y: H - 4, 'text-anchor': 'middle' }, axis).textContent = label;
  }

  // Break the line where the console stopped uploading for a while.
  const gap = Math.max(10 * 60e3, (t1 - t0) / 60);
  const ends = [];
  for (const s of series) {
    let d = '', prevT = null;
    for (const r of rows) {
      if (r[s.key] == null) { prevT = null; continue; }
      d += `${prevT == null || r.t - prevT > gap ? 'M' : 'L'}${x(r.t).toFixed(1)},${y(conv(u, r[s.key])).toFixed(1)}`;
      prevT = r.t;
    }
    svgEl('path', { d, class: 'series', stroke: s.color }, svg);
    const last = [...rows].reverse().find((r) => r[s.key] != null);
    if (last) ends.push({ s, yv: y(conv(u, last[s.key])), x: x(last.t), v: last[s.key] });
  }
  // Direct end labels, nudged apart when they'd overlap.
  ends.sort((a, b) => a.yv - b.yv);
  for (let i = 1; i < ends.length; i++) if (ends[i].yv - ends[i - 1].yv < 13) ends[i].yv = ends[i - 1].yv + 13;
  for (const e of ends) svgEl('text', { x: e.x + 6, y: e.yv + 4, class: 'endlabel' }, svg).textContent = fmt(u, e.v, false);

  // Hover: crosshair snaps to the nearest bucket; one tooltip lists every series.
  const hover = svgEl('g', { visibility: 'hidden' }, svg);
  const xh = svgEl('line', { y1: m.t, y2: H - m.b, class: 'crosshair' }, hover);
  const dots = series.map((s) => svgEl('circle', { r: 4.5, fill: s.color, class: 'hoverdot' }, hover));
  const tip = document.createElement('div');
  tip.className = 'tip'; tip.hidden = true; plot.appendChild(tip);
  const hit = svgEl('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent', style: 'touch-action: pan-y' }, svg);

  const move = (ev) => {
    const px = ev.clientX - svg.getBoundingClientRect().left;
    const t = t0 + ((px - m.l) / (W - m.l - m.r)) * (t1 - t0);
    let best = rows[0];
    for (const r of rows) if (Math.abs(r.t - t) < Math.abs(best.t - t)) best = r;
    const bx = x(best.t);
    xh.setAttribute('x1', bx); xh.setAttribute('x2', bx);
    series.forEach((s, i) => {
      const v = best[s.key];
      dots[i].setAttribute('visibility', v == null ? 'hidden' : 'visible');
      if (v != null) { dots[i].setAttribute('cx', bx); dots[i].setAttribute('cy', y(conv(u, v))); }
    });
    hover.setAttribute('visibility', 'visible');
    const when = new Date(best.t).toLocaleString([], { weekday: rangeHours > 24 ? 'short' : undefined, hour: 'numeric', minute: '2-digit' });
    tip.innerHTML = `<div class="t">${when}</div>` + series.map((s) =>
      `<div>${series.length > 1 ? `<i style="background:${s.color}"></i>${s.label} ` : ''}<b>${fmt(u, best[s.key])}</b></div>`).join('');
    tip.hidden = false;
    const left = bx + 12 + tip.offsetWidth > W ? bx - 12 - tip.offsetWidth : bx + 12;
    tip.style.left = `${left}px`; tip.style.top = '4px';
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { hover.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}

// ── Wiring ──────────────────────────────────────────────────────────────────
function onReading(r) {
  if (!hist.length || hist.at(-1).ts !== r.ts) hist.push(r);
  const cutoff = Date.now() - 48 * 3600e3;
  while (hist.length && Date.parse(hist[0].ts) < cutoff) hist.shift();
  latest = r;
  renderCurrent(r);
  renderCharts();
  renderStatus();
  const st = $('#status'); st.classList.add('flash'); setTimeout(() => st.classList.remove('flash'), 200);
}

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { connected = true; renderStatus(); };
  es.onerror = () => { connected = false; renderStatus(); };
  es.addEventListener('reading', (e) => onReading(JSON.parse(e.data)));
}

function setupControls() {
  const ticks = $('.compass .ticks');
  for (let a = 0; a < 360; a += 30) {
    const r = (a * Math.PI) / 180;
    svgEl('line', { x1: 48 * Math.sin(r), y1: -48 * Math.cos(r), x2: 52 * Math.sin(r), y2: -52 * Math.cos(r) }, ticks);
  }
  // Theme: Auto (follow the system) → Light → Dark.
  const ICONS = {
    auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  };
  const NAMES = { auto: 'Auto', light: 'Light', dark: 'Dark' };
  const tb = $('#theme');
  let theme = localStorage.getItem('theme') ?? 'auto';
  const applyTheme = () => {
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    tb.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[theme]}</svg>${NAMES[theme]}`;
    tb.setAttribute('aria-label', `Theme: ${NAMES[theme]}. Click to change.`);
  };
  applyTheme();
  tb.addEventListener('click', () => {
    theme = { auto: 'light', light: 'dark', dark: 'auto' }[theme];
    if (theme === 'auto') localStorage.removeItem('theme'); else localStorage.setItem('theme', theme);
    applyTheme();
  });

  const ub = $('#units');
  const label = () => { ub.textContent = metric ? '°C' : '°F'; };
  label();
  ub.addEventListener('click', () => {
    metric = !metric; localStorage.setItem('metric', metric ? '1' : '0'); label();
    if (latest) renderCurrent(latest);
    renderCharts();
  });
  for (const b of $$('.seg button')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.h) === rangeHours));
    b.addEventListener('click', () => {
      rangeHours = Number(b.dataset.h); localStorage.setItem('range', rangeHours);
      for (const o of $$('.seg button')) o.setAttribute('aria-pressed', String(o === b));
      renderCharts();
    });
  }
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(renderCharts, 100); });
  setInterval(renderStatus, 1000);
  // Phones suspend background tabs; refresh history when the page comes back.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadHistory(); });
}

async function loadHistory() {
  try {
    hist = await (await fetch('/api/history?hours=48')).json();
    latest = hist.at(-1) ?? latest;
    if (latest) renderCurrent(latest);
  } catch { /* the event stream will report the outage */ }
  renderCharts();
  renderStatus();
}

setupControls();
await loadHistory();
connect();
