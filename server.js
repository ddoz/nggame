// ============================================================
// NGGame — Server (Node murni + ws + qrcode saja)
// - HTTP static dari public/
// - POST /api/create -> bikin room {id, token}
// - GET  /api/qr/:roomId -> QR SVG ke link gabung
// - WS   /ws/:roomId?host=1|0&name=&token=&rejoin=
// Hybrid authority:
//   mode 'lokal'  : server HANYA relay input HP -> host, host simulasi
//                   & mengirim result sendiri.
//   mode 'remote' : server simulasi (shared/games.js), broadcast state
//                   ke host (penuh) & ke HP (mini-view, tersanitasi).
// ============================================================
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { GAMES, gameMeta, createGame, stepGame, sanitizeState, sanitizeStateFor, applyLautAction, COLORS } from './public/shared/games.js';

const PORT = process.env.PORT || 3100;
const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const rooms = new Map();
const newRoomId = () => crypto.randomBytes(3).toString('hex').toUpperCase(); // 6 char hex A-F0-9
const newKey = () => crypto.randomBytes(8).toString('hex');

function createRoom() {
  let id; do { id = newRoomId(); } while (rooms.has(id));
  const room = {
    id, token: newKey(), hostWs: null, hostSeen: 0,
    ownerId: null, hostless: false, // mode HP-HP: tanpa host, pemain pertama = owner
    players: new Map(), // playerId -> {id,name,color,key,ws,connected}
    game: 'push', mode: 'lokal', phase: 'lobby',
    championship: {},   // playerId -> total poin lintas ronde
    state: null, inputs: {}, loop: null, countdownTimer: null,
    createdAt: Date.now(),
  };
  rooms.set(id, room);
  return room;
}

const playerList = (room) => [...room.players.values()].filter(p => p.connected || p.ws)
  .map(p => ({ id: p.id, name: p.name, color: p.color, connected: !!p.ws, owner: p.id === room.ownerId, score: room.championship[p.id] || 0 }));
const rosterMsg = (room) => ({ type: 'roster', players: playerList(room), phase: room.phase, game: room.game, mode: room.mode, championship: room.championship, ownerId: room.ownerId, hostless: room.hostless });

function send(ws, msg) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(msg)); } catch {} } }
function broadcast(room, msg, except = null) {
  send(room.hostWs === except ? null : room.hostWs, msg);
  for (const p of room.players.values()) if (p.ws && p.ws !== except) send(p.ws, msg);
}
function broadcastRoster(room) { broadcast(room, rosterMsg(room)); }

// Broadcast state remote: host dapat state penuh — KECUALI Perang Laut,
// host pun hanya dapat versi penonton (tanpa posisi kapal yang utuh).
// Tiap pemain dapat state tersanitasi khusus untuknya.
function broadcastStates(room) {
  if (!room.state) return;
  const hostState = room.state.game === 'laut' ? sanitizeStateFor(room.state, null) : room.state;
  send(room.hostWs, { type: 'state', state: hostState });
  for (const p of room.players.values()) if (p.ws) send(p.ws, { type: 'state', state: sanitizeStateFor(room.state, p.id) });
}

// ---------- Remote mode: simulasi di server ----------
function startRemoteRound(room) {
  const players = [...room.players.values()].filter(p => p.ws).map(p => ({ id: p.id, name: p.name, color: p.color }));
  room.state = createGame(room.game, players, room.gameOpts || {});
  room.inputs = {};
  room.phase = 'playing';
  broadcast(room, { type: 'start', game: room.game, mode: room.mode, players });
  const timeScale = room.timeScale || 1;
  let last = Date.now(), acc = 0;
  clearInterval(room.loop);
  room.loop = setInterval(() => {
    const now = Date.now();
    const dtReal = Math.min(0.1, (now - last) / 1000); last = now;
    const dt = dtReal * timeScale;
    stepGame(room.state, room.inputs, dt);
    // Input sekali pakai dibersihkan setelah dikonsumsi step()
    for (const [pid, inp] of Object.entries(room.inputs)) {
      if (inp) { delete inp.choice; if (inp.tap) inp.tap = false; if (inp.dash) inp.dash = false; }
      if (inp && room.state.game === 'push') { /* x/y/hold bertahan */ }
      else if (inp) { /* quiz/reaction: sisakan objek kosong */ }
      if (pid && room.inputs[pid] && room.state.game !== 'push') room.inputs[pid] = {};
    }
    acc += dtReal;
    // Broadcast state ~20x/detik (host penuh / penonton, HP tersanitasi per pemain)
    if (acc >= 0.05) { acc = 0; broadcastStates(room); }
    if (room.state.finished) finishRemoteRound(room);
  }, 25);
}

function finishRemoteRound(room) {
  if (room.phase === 'results') return; // idempoten: tick ter-queue tidak boleh broadcast 2x
  clearInterval(room.loop); room.loop = null;
  room.phase = 'results';
  const st = room.state;
  for (const [pid, pts] of Object.entries(st.scores || {})) {
    room.championship[pid] = (room.championship[pid] || 0) + pts;
  }
  const winnerP = st.winnerId ? room.players.get(st.winnerId) : null;
  const result = {
    type: 'result',
    winner: winnerP ? { id: winnerP.id, name: winnerP.name } : null,
    winnerId: st.winnerId, label: st.label || '',
    scores: st.scores || {}, championship: room.championship,
    players: playerList(room),
  };
  broadcast(room, result);
  broadcastRoster(room);
}

function stopRound(room) {
  clearInterval(room.loop); room.loop = null;
  clearTimeout(room.countdownTimer);
  room.state = null; room.inputs = {};
}

// Pilih game/mode. Game serverOnly (Perang Laut) selalu dipaksa mode remote;
// room hostless (HP-HP) juga selalu remote (tidak ada host yang mensimulasi).
function doSelect(room, m) {
  if (GAMES.some(g => g.id === m.game)) room.game = m.game;
  if (m.mode === 'lokal' || m.mode === 'remote') room.mode = m.mode;
  if (room.hostless || gameMeta(room.game).serverOnly) room.mode = 'remote';
  broadcastRoster(room);
}

// Mulai ronde. Dipakai host (lokal/remote) maupun owner HP-HP (remote saja).
// Mengembalikan false bila ditolak (pesan error sudah dikirim ke pemanggil).
function doStart(room, callerWs, m) {
  const meta = gameMeta(room.game);
  const count = [...room.players.values()].filter(p => p.ws).length;
  if (count < (meta.players[0] || 2)) { send(callerWs, { type: 'error', message: 'Pemain belum cukup' }); return false; }
  if (count > (meta.players[1] || 8)) { send(callerWs, { type: 'error', message: `Game ini maksimal ${meta.players[1]} pemain` }); return false; }
  if (room.hostless && room.mode !== 'remote') { send(callerWs, { type: 'error', message: 'Mode HP-HP selalu pakai server (remote).' }); return false; }
  stopRound(room);
  room.timeScale = Math.min(50, Math.max(1, Number(m.timeScale) || 1));
  room.gameOpts = (m.options && typeof m.options === 'object') ? m.options : {};
  room.phase = 'playing';
  if (room.mode === 'remote') {
    broadcast(room, { type: 'start', game: room.game, mode: room.mode, players: playerList(room) });
    // Countdown 3 detik (dipersingkat proporsional saat timeScale besar untuk test)
    const cd = Math.round(3000 / room.timeScale);
    room.countdownTimer = setTimeout(() => { if (room.phase === 'playing') startRemoteRound(room); }, cd);
  } else {
    // Mode lokal: host yang simulasi; server cuma umumkan start.
    broadcast(room, { type: 'start', game: room.game, mode: room.mode, players: playerList(room) });
  }
  broadcastRoster(room);
  return true;
}

function doReset(room) {
  stopRound(room); room.phase = 'lobby';
  broadcast(room, { type: 'reset' });
  broadcastRoster(room);
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST' && url.pathname === '/api/create') {
      const room = createRoom();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: room.id, token: room.token }));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/qr/')) {
      const roomId = url.pathname.split('/')[3];
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const joinUrl = `${proto}://${req.headers.host}/?room=${roomId}`;
      const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, width: 260 });
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end(svg);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    // Static
    let path = url.pathname === '/' ? '/index.html' : url.pathname;
    path = normalize(path).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, path);
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
  }
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  const m = url.pathname.match(/^\/ws\/([A-F0-9]{6})$/);
  if (!m) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, m[1], url.searchParams));
});

wss.on('connection', (ws, req, roomId, q) => {
  const room = rooms.get(roomId);
  if (!room) { ws.close(1008, 'Room tidak ditemukan'); return; }
  const isHost = q.get('host') === '1';
  let player = null;

  if (isHost) {
    if (q.get('token') !== room.token) { ws.close(1008, 'Token host salah'); return; }
    if (room.hostWs && room.hostWs !== ws) { try { room.hostWs.close(); } catch {} }
    room.hostWs = ws; room.hostSeen = Date.now();
    send(ws, { type: 'welcome', id: 'host', roomId, isHost: true });
    send(ws, rosterMsg(room));
    if (room.phase === 'playing' && room.mode === 'remote' && room.state) {
      send(ws, { type: 'state', state: room.state.game === 'laut' ? sanitizeStateFor(room.state, null) : room.state });
    }
  } else {
    // Rejoin pakai key
    const rejoin = q.get('rejoin');
    if (rejoin) {
      for (const p of room.players.values()) if (p.key === rejoin) { player = p; break; }
    }
    if (!player) {
      const connected = [...room.players.values()].filter(p => p.ws).length;
      if (connected >= 8) { ws.close(1008, 'Room penuh (8 pemain)'); return; }
      if (room.phase === 'playing') { ws.close(1008, 'Ronde lagi jalan'); return; }
      const name = (q.get('name') || 'Pemain').slice(0, 16).trim() || 'Pemain';
      const idx = room.players.size % COLORS.length;
      player = { id: newKey(), name, color: COLORS[idx], key: newKey(), ws: null, connected: true };
      room.players.set(player.id, player);
      if (!(player.id in room.championship)) room.championship[player.id] = 0;
    }
    // Klaim OWNER (mode HP-HP): koneksi pemain pertama dengan token room
    // dari POST /api/create menjadi owner — bisa pilih game & mulai ronde
    // dari HP, tanpa koneksi host sama sekali.
    const claimsOwner = q.get('owner') === '1' && q.get('token') === room.token;
    if (claimsOwner && !room.ownerId) {
      room.ownerId = player.id; room.hostless = true; room.mode = 'remote';
    }
    if (player.ws && player.ws !== ws) { try { player.ws.close(); } catch {} }
    player.ws = ws; player.connected = true;
    send(ws, { type: 'welcome', id: player.id, key: player.key, roomId, isHost: false, owner: player.id === room.ownerId, hostless: room.hostless, game: room.game, mode: room.mode });
    send(ws, rosterMsg(room));
    if (room.phase === 'playing' && room.mode === 'remote' && room.state) send(ws, { type: 'state', state: sanitizeStateFor(room.state, player.id) });
    broadcastRoster(room);
  }

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || !m.type) return;

    // ---- Pesan dari HOST ----
    if (isHost) {
      if (m.type === 'select') {
        doSelect(room, m);
      } else if (m.type === 'start') {
        doStart(room, ws, m);
      } else if (m.type === 'result' && room.mode === 'lokal') {
        // Host (lokal) melaporkan hasil ronde -> catat skor kejuaraan & broadcast.
        room.phase = 'results';
        const scores = (m.scores && typeof m.scores === 'object') ? m.scores : {};
        for (const [pid, pts] of Object.entries(scores)) room.championship[pid] = (room.championship[pid] || 0) + (Number(pts) || 0);
        broadcast(room, {
          type: 'result', winner: m.winner || null, winnerId: m.winnerId || null,
          label: m.label || '', scores, championship: room.championship, players: playerList(room),
        });
        broadcastRoster(room);
      } else if (m.type === 'reset') {
        doReset(room);
      } else if (m.type === 'kick') {
        const p = room.players.get(m.playerId);
        if (p) { if (p.ws) { send(p.ws, { type: 'closed', reason: 'kicked' }); try { p.ws.close(); } catch {} } room.players.delete(p.id); delete room.championship[p.id]; broadcastRoster(room); }
      } else if (m.type === 'close') {
        stopRound(room);
        broadcast(room, { type: 'closed', reason: 'host' });
        for (const p of room.players.values()) if (p.ws) try { p.ws.close(); } catch {}
        rooms.delete(room.id);
      } else if (m.type === 'state' && room.mode === 'lokal') {
        // Host lokal boleh broadcast state ringan (mis. untuk status HP)
        for (const p of room.players.values()) if (p.ws) send(p.ws, { type: 'state', state: sanitizeState(m.state) });
      }
      return;
    }

    // ---- Pesan dari PEMAIN ----
    if (!player) return;
    const isOwner = room.ownerId && player.id === room.ownerId;
    if (isOwner && m.type === 'select') { doSelect(room, m); return; }
    if (isOwner && m.type === 'start') { doStart(room, ws, m); return; }
    if (isOwner && m.type === 'reset') { doReset(room); return; }
    if (isOwner && m.type === 'kick' && m.playerId !== player.id) {
      const p = room.players.get(m.playerId);
      if (p) { if (p.ws) { send(p.ws, { type: 'closed', reason: 'kicked' }); try { p.ws.close(); } catch {} } room.players.delete(p.id); delete room.championship[p.id]; broadcastRoster(room); }
      return;
    }
    if (m.type === 'action') {
      // Aksi game turn-based (Perang Laut) — hanya server-authoritative.
      if (room.mode === 'remote' && room.state && room.state.game === 'laut' && room.phase === 'playing') {
        const r = applyLautAction(room.state, player.id, m);
        if (!r.ok) { send(ws, { type: 'error', message: r.error || 'Aksi ditolak server.' }); return; }
        broadcastStates(room);
        if (room.state.finished) finishRemoteRound(room);
      }
      return;
    }
    if (m.type === 'input') {
      const inp = { x: Number(m.x) || 0, y: Number(m.y) || 0, dash: !!m.dash, hold: !!m.hold };
      if (room.mode === 'remote' && room.state) {
        room.inputs[player.id] = { ...(room.inputs[player.id] || {}), ...inp };
      } else if (room.mode === 'lokal') {
        send(room.hostWs, { type: 'input', id: player.id, ...inp });
      }
    } else if (m.type === 'pick') {
      const value = String(m.value || '');
      if (room.mode === 'remote' && room.state) {
        if (room.state.game === 'quiz') room.inputs[player.id] = { choice: value };
        else if (room.state.game === 'reaction') room.inputs[player.id] = { tap: true };
        else room.inputs[player.id] = { ...(room.inputs[player.id] || {}), choice: value };
      } else if (room.mode === 'lokal') {
        send(room.hostWs, { type: 'pick', id: player.id, value });
      }
    } else if (m.type === 'react') {
      const emoji = String(m.emoji || '🔥').slice(0, 4);
      broadcast(room, { type: 'react', id: player.id, name: player.name, emoji });
    }
  });

  ws.on('close', () => {
    if (isHost) {
      if (room.hostWs === ws) { room.hostWs = null; room.hostSeen = Date.now(); broadcast(room, { type: 'hostaway' }); }
    } else if (player) {
      if (player.ws === ws) {
        player.ws = null; player.connected = false;
        // Owner HP-HP putus -> kepemilikan pindah ke pemain tertua berikutnya
        // yang masih tersambung. Ronde server-authoritative yang sedang
        // berjalan TIDAK mati (simulasi ada di server, bukan di HP owner).
        if (room.ownerId === player.id) {
          const next = [...room.players.values()].find(p => p.id !== player.id && p.ws);
          if (next) room.ownerId = next.id;
        }
        broadcastRoster(room);
      }
      // Pemain dipertahankan 60 detik untuk rejoin; dibersihkan oleh GC di bawah.
      player.leftAt = Date.now();
    }
  });
});

// Ping berkala (client pakai untuk watchdog) + GC room/pemain yatim
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    send(room.hostWs, { type: 'ping', t: now });
    for (const p of room.players.values()) send(p.ws, { type: 'ping', t: now });
    for (const p of [...room.players.values()]) {
      if (!p.ws && p.leftAt && now - p.leftAt > 60000) { room.players.delete(p.id); }
    }
    if (!room.hostWs && room.players.size === 0 && now - room.createdAt > 3600000) rooms.delete(room.id);
  }
}, 4000);

server.listen(PORT, () => {
  console.log(`NGGame jalan di http://localhost:${PORT}`);
});
