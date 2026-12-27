#!/usr/bin/env node
// Pretends to be the console: sends an Ambient-Weather-protocol upload to the
// server every few seconds so you can try the dashboard without the station.
//   node scripts/simulate.js [http://localhost:8080] [seconds]

const base = process.argv[2] ?? 'http://localhost:8080';
const every = Number(process.argv[3] ?? 4) * 1000;
let t = 0, rain = 0.12, dir = 200;

async function send() {
  t++;
  dir = (dir + (Math.random() - 0.5) * 30 + 360) % 360;
  const wind = Math.max(0, 6 + 4 * Math.sin(t / 7) + Math.random() * 3);
  if (Math.random() < 0.2) rain += 0.01;
  const p = new URLSearchParams({
    PASSKEY: 'AA:BB:CC:DD:EE:FF',
    stationtype: 'AMBWeatherSimulator',
    dateutc: new Date().toISOString().slice(0, 19).replace('T', ' '),
    tempf: (48 + 3 * Math.sin(t / 20) + Math.random() * 0.4).toFixed(1),
    humidity: String(Math.round(72 + 6 * Math.cos(t / 15))),
    tempinf: '70.3', humidityin: '41',
    baromrelin: (30.02 - t * 0.0004).toFixed(3), baromabsin: '29.71',
    winddir: String(Math.round(dir)),
    windspeedmph: wind.toFixed(1), windgustmph: (wind + 2 + Math.random() * 4).toFixed(1), maxdailygust: '17.2',
    hourlyrainin: '0.04', eventrainin: rain.toFixed(2), dailyrainin: rain.toFixed(2),
    weeklyrainin: '0.80', monthlyrainin: '2.13', yearlyrainin: '31.40', totalrainin: '88.02',
    solarradiation: '12.4', uv: '0',
    temp1f: '55.1', humidity1: '60', battout: '1',
    pm25: (9 + 5 * Math.sin(t / 25) + Math.random() * 2).toFixed(1), pm25_in: (4 + Math.random()).toFixed(1),
  });
  // The real console sends the query straight after the configured path.
  const res = await fetch(`${base}/data/?${p}`).catch((e) => ({ ok: false, statusText: e.message }));
  console.log(new Date().toLocaleTimeString(), res.ok ? 'sent' : `failed: ${res.statusText}`);
}

send();
setInterval(send, every);
