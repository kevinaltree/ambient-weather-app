// Turns a raw console upload (Ambient Weather or Wunderground protocol) into
// one canonical reading object, plus a few derived values.

// Wunderground-protocol names -> Ambient-protocol names.
const ALIASES = {
  indoortempf: 'tempinf',
  indoorhumidity: 'humidityin',
  baromin: 'baromrelin',
  absbaromin: 'baromabsin',
  rainin: 'hourlyrainin',
  UV: 'uv',
  dewptf: 'dewPoint',
  windchillf: 'windChill',
  windgustmph_10m: 'maxdailygust',
};

// Fields that identify the station or describe the upload, not weather.
const SECRET = new Set(['PASSKEY', 'ID', 'PASSWORD', 'passkey']);
const META = new Set(['stationtype', 'model', 'freq', 'action', 'realtime', 'rtfreq', 'softwaretype', 'dateutc']);

/** Splits a request target into path and query. The console's Ambient protocol
 *  sometimes appends params with "&" and no "?", so accept either separator. */
export function splitTarget(target) {
  const i = target.search(/[?&]/);
  if (i === -1) return { path: target, query: '' };
  return { path: target.slice(0, i), query: target.slice(i + 1) };
}

export function looksLikeUpload(params) {
  return ['tempf', 'tempinf', 'indoortempf', 'PASSKEY', 'ID', 'humidity', 'baromrelin', 'baromin']
    .some((k) => params.has(k));
}

export function normalize(params, receivedAt = new Date()) {
  const r = { ts: receivedAt.toISOString() };
  const meta = {};

  for (const [rawKey, rawVal] of params) {
    if (SECRET.has(rawKey)) continue;
    if (META.has(rawKey)) { meta[rawKey] = rawVal; continue; }
    const key = ALIASES[rawKey] ?? rawKey;
    const n = Number(rawVal);
    // Consoles report missing sensors as -9999 or blank.
    if (rawVal === '' || !Number.isFinite(n) || n <= -9999) continue;
    r[key] = n;
  }

  if (meta.stationtype) r.stationtype = meta.stationtype;
  if (meta.dateutc && meta.dateutc !== 'now') {
    const d = new Date(meta.dateutc.replace(' ', 'T') + 'Z');
    if (!Number.isNaN(d.getTime())) r.stationTime = d.toISOString();
  }

  if (r.dewPoint == null && r.tempf != null && r.humidity != null) {
    r.dewPoint = round(dewPointF(r.tempf, r.humidity));
  }
  if (r.tempinf != null && r.humidityin != null) {
    r.dewPointin = round(dewPointF(r.tempinf, r.humidityin));
  }
  if (r.tempf != null) {
    r.feelsLike = round(feelsLikeF(r.tempf, r.humidity, r.windspeedmph));
  }
  return r;
}

function round(x) { return Math.round(x * 10) / 10; }

function dewPointF(tf, rh) {
  const tc = (tf - 32) * 5 / 9;
  const a = 17.625, b = 243.04;
  const g = Math.log(Math.max(rh, 1) / 100) + (a * tc) / (b + tc);
  return ((b * g) / (a - g)) * 9 / 5 + 32;
}

// NWS conventions: wind chill at or below 50 °F with wind above 3 mph,
// heat index at or above 80 °F, otherwise air temperature.
function feelsLikeF(t, rh, wind) {
  if (t <= 50 && wind != null && wind > 3) {
    const v = Math.pow(wind, 0.16);
    return 35.74 + 0.6215 * t - 35.75 * v + 0.4275 * t * v;
  }
  if (t >= 80 && rh != null) {
    let hi = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh
      - 0.00683783 * t * t - 0.05481717 * rh * rh + 0.00122874 * t * t * rh
      + 0.00085282 * t * rh * rh - 0.00000199 * t * t * rh * rh;
    if (rh < 13 && t <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(t - 95)) / 17);
    else if (rh > 85 && t <= 87) hi += ((rh - 85) / 10) * ((87 - t) / 5);
    return hi;
  }
  return t;
}
