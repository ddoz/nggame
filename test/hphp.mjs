// NGGame — E2E test MODE HP-HP (hostless) + PERANG LAUT
// - Room dibuat TANPA host: bot pertama klaim owner pakai token /api/create.
// - Owner memilih game & mulai ronde dari koneksi pemain.
// - Perang Laut dimainkan 2 bot sampai ada pemenang (placement eksplisit
//   deterministik + tembak row-major; KENA = tembak lagi).
// - Assert SANITASI: payload state ke bot A tidak pernah memuat posisi
//   kapal bot B yang belum tenggelam / belum ditembak.
// - Assert owner pindah saat owner disconnect di lobby, dan owner baru
//   bisa memulai ronde.
// Jalankan: node test/hphp.mjs  (server test di port 3102)
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 3102;
const BASE = `http://localhost:${PORT}`;
let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? '  ✓' : '  ✗ GAGAL'} ${label}`); if (!cond) failures++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; this.states = []; this.latestState = null; }
  connect(url) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.on('open', () => resolve());
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'ping') return;
        this.msgs.push(m);
        if (m.type === 'state') { this.states.push(m.state); this.latestState = m.state; }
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
  close() { try { this.ws.close(); } catch {} }
}

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch {}
    await sleep(200);
  }
  throw new Error('Server test tidak kunjung jalan');
}
async function waitUntil(fn, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(40); }
  throw new Error('Timeout: ' + label);
}

// Ekstrak semua koordinat [x,y] / {x,y} dari payload JSON mana pun.
function extractCoords(node, out = []) {
  if (Array.isArray(node)) {
    if (node.length === 2 && node.every(n => Number.isInteger(n))) { out.push(`${node[0]},${node[1]}`); return out; }
    for (const v of node) extractCoords(v, out);
  } else if (node && typeof node === 'object') {
    if (Number.isInteger(node.x) && Number.isInteger(node.y)) out.push(`${node.x},${node.y}`);
    for (const v of Object.values(node)) extractCoords(v, out);
  }
  return out;
}

// Armada deterministik, sengaja TIDAK tumpang tindih koordinatnya:
// A di baris 6-7, B di baris 0-2. A menembak row-major -> pasti menang.
const FLEET_A = [[[0, 6], [1, 6], [2, 6], [3, 6]], [[0, 7], [1, 7], [2, 7]], [[4, 7], [5, 7], [6, 7]], [[6, 6], [7, 6]]];
const FLEET_B = [[[0, 0], [1, 0], [2, 0], [3, 0]], [[0, 1], [1, 1], [2, 1]], [[4, 1], [5, 1], [6, 1]], [[0, 2], [1, 2]]];
const CELLS_B = new Set(FLEET_B.flat().map(([x, y]) => `${x},${y}`));

const server = spawn('node', ['server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));

let summary = [];
try {
  await waitHealth();
  console.log('Server test jalan di port', PORT);

  // ================= ROOM HP-HP =================
  const { id: roomId, token } = await (await fetch(`${BASE}/api/create`, { method: 'POST' })).json();
  const wsBase = `ws://localhost:${PORT}/ws/${roomId}`;

  const owner = new Client('Owner-A');
  await owner.connect(`${wsBase}?host=0&name=KaptenA&owner=1&token=${token}`);
  const wOwner = await owner.waitType('welcome');
  owner.id = wOwner.id; owner.key = wOwner.key;
  ok(wOwner.owner === true, 'Klaim owner diterima (welcome.owner)');
  ok(wOwner.hostless === true, 'Room terdaftar hostless');

  const p2 = new Client('Pemain-B');
  await p2.connect(`${wsBase}?host=0&name=KaptenB`);
  const w2 = await p2.waitType('welcome');
  p2.id = w2.id; p2.key = w2.key;
  const roster2 = await owner.waitFor(m => m.type === 'roster' && m.players.length === 2, 'roster 2 pemain');
  ok(roster2.ownerId === owner.id, 'Roster memuat ownerId = pemain pertama');
  ok(roster2.hostless === true, 'Roster memuat hostless=true');
  const champBefore = roster2.championship[owner.id] || 0;

  // Owner pilih Perang Laut — minta mode lokal pun harus dipaksa remote.
  owner.send({ type: 'select', game: 'laut', mode: 'lokal' });
  const rosterLaut = await owner.waitFor(m => m.type === 'roster' && m.game === 'laut', 'roster laut');
  ok(rosterLaut.mode === 'remote', `Perang Laut dipaksa server-authoritative (mode=${rosterLaut.mode})`);

  owner.send({ type: 'start', timeScale: 25 });
  await Promise.all([owner.waitType('start', 'start owner'), p2.waitType('start', 'start p2')]);
  ok(true, 'Owner bisa memulai ronde TANPA host sama sekali');

  // ---- Placement ----
  await waitUntil(() => owner.latestState?.game === 'laut' && p2.latestState?.game === 'laut', 'state placement pertama diterima');
  owner.send({ type: 'action', action: 'place', ships: FLEET_A });
  p2.send({ type: 'action', action: 'place', ships: FLEET_B });
  await waitUntil(() => owner.latestState?.myShips?.length === 4, 'placement A tersimpan di server');
  await waitUntil(() => p2.latestState?.myShips?.length === 4, 'placement B tersimpan di server');
  ok(true, 'Placement kedua bot diterima & divalidasi server');

  // SANITASI #1: sebelum SIAP & sebelum ada tembakan, payload A tidak
  // boleh memuat satu pun sel kapal B (belum ada yang sah terungkap).
  {
    const leaks = [];
    for (const st of owner.states) for (const c of extractCoords(st)) if (CELLS_B.has(c)) leaks.push(c);
    ok(leaks.length === 0, `Sanitasi placement: 0 sel kapal B bocor ke A (bocor: ${leaks.join(' ') || '-'})`);
    const raw = owner.states.map(s => JSON.stringify(s)).join('\n');
    ok(!raw.includes('"fleets"') && !raw.includes('oppShips'), 'Payload A tidak memuat field armada lawan (fleets/oppShips)');
  }

  owner.send({ type: 'action', action: 'ready' });
  p2.send({ type: 'action', action: 'ready' });
  await waitUntil(() => owner.latestState?.phase === 'battle', 'fase battle dimulai');
  ok(owner.latestState.turn === owner.id, 'Battle mulai, giliran pertama = pemain pertama (owner)');

  // ---- Battle: tembak row-major, patuh giliran dari state ----
  const driver = setInterval(() => {
    for (const bot of [owner, p2]) {
      const st = bot.latestState;
      if (!st || st.phase !== 'battle' || st.turn !== bot.id || st.finished) continue;
      const shot = new Set((st.myShots || []).map(s => `${s.x},${s.y}`));
      for (let i = 0; i < 64; i++) {
        const x = i % 8, y = Math.floor(i / 8);
        if (!shot.has(`${x},${y}`)) { bot.send({ type: 'action', action: 'shoot', x, y }); break; }
      }
    }
  }, 35);

  const [resA, resB] = await Promise.all([
    owner.waitType('result', 'result A', 45000),
    p2.waitType('result', 'result B', 45000),
  ]);
  clearInterval(driver);
  ok(resA.winnerId === owner.id, `Pemenang deterministik = A/owner (${resA.label || ''})`);
  ok(resB.winnerId === owner.id, 'Kedua pemain menerima result dengan pemenang sama');
  ok((resA.championship[owner.id] || 0) === champBefore + 300, `Skor kejuaraan pemenang +300 (${champBefore} -> ${resA.championship[owner.id]})`);
  summary.push(`HP-HP Perang Laut: LOLOS — ${resA.label} | kejuaraan A=${resA.championship[owner.id]}, B=${resA.championship[p2.id]}`);

  // SANITASI #2: sepanjang game, sel kapal B yang muncul di payload A
  // hanyalah yang sah terungkap: tembakan A sendiri / tembakan masuk / kapal tenggelam.
  {
    let bad = 0;
    for (const st of owner.states) {
      const allowed = new Set([
        ...extractCoords(st.myShots || []),
        ...extractCoords(st.incoming || []),
        ...extractCoords(st.oppSunk || []),
      ]);
      for (const c of extractCoords(st)) if (CELLS_B.has(c) && !allowed.has(c)) bad++;
    }
    ok(bad === 0, `Sanitasi sepanjang game: 0 koordinat kapal B yang belum terungkap bocor ke A`);
    summary.push('SANITASI: LOLOS — posisi kapal lawan yang belum tenggelam tidak pernah terkirim');
  }
  owner.close(); p2.close();

  // ================= OWNER PINDAH =================
  console.log('\n[OWNER PINDAH] owner disconnect di lobby');
  const room2 = await (await fetch(`${BASE}/api/create`, { method: 'POST' })).json();
  const ws2 = `ws://localhost:${PORT}/ws/${room2.id}`;
  const o2 = new Client('Owner2');
  await o2.connect(`${ws2}?host=0&name=OwnerLama&owner=1&token=${room2.token}`);
  const wo2 = await o2.waitType('welcome'); o2.id = wo2.id;
  const p3 = new Client('Pemain-C');
  await p3.connect(`${ws2}?host=0&name=Penerus`);
  const wp3 = await p3.waitType('welcome'); p3.id = wp3.id;
  await p3.waitFor(m => m.type === 'roster' && m.ownerId === o2.id, 'roster owner awal');
  o2.close();
  const rosterPindah = await p3.waitFor(m => m.type === 'roster' && m.ownerId === p3.id, 'roster owner baru', 10000);
  ok(rosterPindah.ownerId === p3.id, 'Owner pindah ke pemain tertua berikutnya setelah owner disconnect');

  // Owner baru benar-benar bisa menjalankan room: ajak pemain ke-2 & mulai Perang Laut.
  const p4 = new Client('Pemain-D');
  await p4.connect(`${ws2}?host=0&name=TemanBaru`);
  await p4.waitType('welcome');
  p3.send({ type: 'select', game: 'laut', mode: 'remote' });
  await p3.waitFor(m => m.type === 'roster' && m.game === 'laut', 'select oleh owner baru');
  p3.send({ type: 'start', timeScale: 25 });
  await p4.waitType('start', 'start oleh owner baru', 10000);
  await waitUntil(() => p4.latestState?.phase === 'placement', 'ronde jalan di bawah owner baru', 10000);
  ok(true, 'Owner baru bisa memilih game & memulai ronde (fase placement tercapai)');
  summary.push('OWNER PINDAH: LOLOS — roster update + owner baru fungsional');
  p3.close(); p4.close();
} catch (err) {
  failures++;
  console.error('\nERROR HP-HP:', err.message);
} finally {
  server.kill();
}

console.log('\n================ RINGKASAN HP-HP ================');
for (const s of summary) console.log(' ✓', s);
console.log(failures === 0 ? 'SEMUA LOLOS ✅' : `ADA ${failures} KEGAGALAN ❌`);
process.exit(failures === 0 ? 0 : 1);
