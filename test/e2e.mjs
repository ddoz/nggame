// MainBareng — E2E test (Node + ws)
// Simulasi: host bikin room, 2 pemain join, lalu SETIAP game dimainkan
// di mode REMOTE (server-authoritative) sampai pesan result diterima,
// dan mode LOKAL diuji relay input -> host + result dari host.
// Jalankan: npm test   (server test di port 3101, terpisah dari 3100)
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 3101;
const BASE = `http://localhost:${PORT}`;
let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? '  ✓' : '  ✗ GAGAL'} ${label}`); if (!cond) failures++; };

class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; }
  connect(url) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.on('open', () => resolve());
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'ping') return;
        this.msgs.push(m);
        this.waiters = this.waiters.filter(w => {
          if (w.pred(m)) { clearTimeout(w.timer); w.resolve(m); return false; }
          return true;
        });
        if (this.onMsg) this.onMsg(m);
      });
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  waitFor(pred, label = 'pesan', timeout = 30000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout menunggu ${label} di client ${this.name}`)), timeout);
      this.waiters.push({ pred, resolve, timer });
    });
  }
  waitType(type, label, timeout) { return this.waitFor(m => m.type === type, label || type, timeout); }
  clear() { this.msgs = []; }
  close() { try { this.ws.close(); } catch {} }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch {}
    await sleep(200);
  }
  throw new Error('Server test tidak kunjung jalan');
}

const server = spawn('node', ['server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));

let summary = [];
try {
  await waitHealth();
  console.log('Server test jalan di port', PORT);

  // --- HTTP: halaman utama & file JS ---
  const home = await fetch(`${BASE}/`);
  ok(home.status === 200, 'GET / -> 200');
  const appJs = await fetch(`${BASE}/app.js`);
  ok(appJs.status === 200, 'GET /app.js -> 200');
  const sharedJs = await fetch(`${BASE}/shared/games.js`);
  ok(sharedJs.status === 200, 'GET /shared/games.js -> 200');

  // --- Bikin room ---
  const createRes = await fetch(`${BASE}/api/create`, { method: 'POST' });
  const { id: roomId, token } = await createRes.json();
  ok(/^[A-F0-9]{6}$/.test(roomId), `Room id format 6 char hex: ${roomId}`);
  ok(!!token, 'Token host diterbitkan');
  const qr = await fetch(`${BASE}/api/qr/${roomId}`);
  ok(qr.status === 200 && (await qr.text()).includes('<svg'), 'Endpoint QR menghasilkan SVG');

  const wsBase = `ws://localhost:${PORT}/ws/${roomId}`;
  const host = new Client('HOST');
  await host.connect(`${wsBase}?host=1&token=${token}`);
  const hostWelcome = await host.waitType('welcome');
  ok(hostWelcome.isHost === true, 'Host terhubung (welcome)');

  const mkPlayer = async (nama) => {
    const c = new Client(nama);
    await c.connect(`${wsBase}?host=0&name=${encodeURIComponent(nama)}`);
    const w = await c.waitType('welcome');
    c.id = w.id; c.key = w.key;
    return c;
  };
  const p1 = await mkPlayer('BotSatu');
  const p2 = await mkPlayer('BotDua');
  ok(!!p1.id && !!p1.key, 'Pemain 1 join + dapat rejoin key');
  const roster = await host.waitFor(m => m.type === 'roster' && m.players.length === 2, 'roster 2 pemain');
  ok(roster.players.length === 2, 'Host melihat 2 pemain di roster');

  const TIME_SCALE = 25;

  // ================= MODE REMOTE: 3 game =================
  for (const game of ['push', 'quiz', 'reaction']) {
    console.log(`\n[REMOTE] ${game}`);
    host.clear(); p1.clear(); p2.clear();
    host.send({ type: 'select', game, mode: 'remote' });
    await host.waitFor(m => m.type === 'roster' && m.game === game && m.mode === 'remote', 'roster select');
    host.send({ type: 'start', timeScale: TIME_SCALE });

    const bots = [];
    if (game === 'push') {
      for (const p of [p1, p2]) {
        const iv = setInterval(() => p.send({ type: 'input', x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, dash: Math.random() < 0.2, hold: Math.random() < 0.4 }), 120);
        bots.push(iv);
      }
    } else if (game === 'quiz') {
      for (const p of [p1, p2]) {
        const iv = setInterval(() => p.send({ type: 'pick', value: 'ABCD'[Math.floor(Math.random() * 4)] }), 350);
        bots.push(iv);
      }
    } else if (game === 'reaction') {
      for (const p of [p1, p2]) {
        let tappedRound = 0;
        p.onMsg = (m) => {
          if (m.type === 'state' && m.state.game === 'reaction' && m.state.phase === 'green' && m.state.round !== tappedRound) {
            tappedRound = m.state.round;
            setTimeout(() => p.send({ type: 'pick', value: 'TAP' }), 30 + Math.random() * 120);
          }
        };
        bots.push('listener');
      }
    }

    const [r1, rHost] = await Promise.all([
      p1.waitType('result', 'result pemain 1', 60000),
      host.waitType('result', 'result host', 60000),
    ]);
    bots.forEach(b => { if (typeof b !== 'string') clearInterval(b); });
    p1.onMsg = p2.onMsg = null;
    ok(!!r1, `${game}: pemain menerima result`);
    ok(rHost.scores && Object.keys(rHost.scores).length >= 1, `${game}: result punya skor ronde`);
    ok(rHost.championship && Object.values(rHost.championship).some(v => v !== 0), `${game}: skor kejuaraan terakumulasi (${JSON.stringify(rHost.championship)})`);
    ok('winnerId' in rHost, `${game}: result punya winnerId (${rHost.label || ''})`);
    summary.push(`REMOTE ${game}: LOLOS — ${rHost.label || 'selesai'} | skor ronde ${JSON.stringify(rHost.scores)}`);

    host.send({ type: 'reset' });
    await host.waitFor(m => m.type === 'roster' && m.phase === 'lobby', 'kembali lobby');
  }

  // ================= MODE LOKAL: relay + result host =================
  console.log('\n[LOKAL] push — relay input & result dari host');
  host.clear(); p1.clear(); p2.clear();
  host.send({ type: 'select', game: 'push', mode: 'lokal' });
  await host.waitFor(m => m.type === 'roster' && m.mode === 'lokal', 'roster lokal');
  host.send({ type: 'start' });
  const startMsg = await p1.waitType('start', 'start lokal di pemain');
  ok(startMsg.mode === 'lokal', 'Pemain menerima start mode lokal');

  p1.send({ type: 'input', x: 0.5, y: -0.25, dash: true, hold: false });
  const relayed = await host.waitFor(m => m.type === 'input' && m.id === p1.id, 'input ter-relay ke host', 10000);
  ok(relayed.x === 0.5 && relayed.dash === true, `Host menerima input relay (x=${relayed.x}, dash=${relayed.dash})`);

  p2.send({ type: 'react', emoji: '🔥' });
  const react = await host.waitFor(m => m.type === 'react' && m.id === p2.id, 'reaksi sampai host', 10000);
  ok(react.emoji === '🔥', 'Host menerima reaksi emoji pemain');

  const before = (await host.waitType('roster').catch(() => null))?.championship?.[p1.id] || 0;
  host.send({ type: 'result', winner: { id: p1.id, name: 'BotSatu' }, winnerId: p1.id, label: 'BotSatu menang (lokal)!', scores: { [p1.id]: 300, [p2.id]: 50 } });
  const localResult = await p2.waitFor(m => m.type === 'result' && (m.label || '').includes('lokal'), 'result lokal spesifik di pemain', 10000);
  ok(localResult.label.includes('lokal'), 'Pemain menerima result yang dikirim host lokal');
  ok(localResult.championship[p1.id] >= before + 300, `Skor kejuaraan lokal tercatat (${before} -> ${localResult.championship[p1.id]})`);
  summary.push(`LOKAL push: LOLOS — relay input OK, result host ter-broadcast, kejuaraan +300`);

  // --- Rejoin pemain pakai key ---
  console.log('\n[REJOIN] pemain putus lalu sambung lagi');
  const oldId = p2.id, oldKey = p2.key;
  p2.close(); await sleep(400);
  const p2b = new Client('BotDua-rejoin');
  await p2b.connect(`${wsBase}?host=0&name=BotDua&rejoin=${oldKey}`);
  const w2 = await p2b.waitType('welcome');
  ok(w2.id === oldId, 'Rejoin pakai key mengembalikan id pemain yang sama');
  summary.push('REJOIN: LOLOS — id pemain dipertahankan');

  host.close(); p1.close(); p2b.close();
} catch (err) {
  failures++;
  console.error('\nERROR E2E:', err.message);
} finally {
  server.kill();
}

console.log('\n================ RINGKASAN E2E ================');
for (const s of summary) console.log(' ✓', s);
console.log(failures === 0 ? 'SEMUA LOLOS ✅' : `ADA ${failures} KEGAGALAN ❌`);
process.exit(failures === 0 ? 0 : 1);
