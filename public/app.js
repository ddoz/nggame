// NGGame — Client (host + controller dalam satu halaman)
// Vanilla JS ES Modules + Canvas 2D. Logika game: shared/games.js.
import { GAMES, gameMeta, createGame, stepGame } from './shared/games.js';
import { drawGame, drawMini } from './draw.js';

const $ = (s) => document.querySelector(s);
const show = (s, on = true) => $(s).classList.toggle('hidden', !on);
const CHOICE_COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12'];

let role = null;            // 'host' | 'player'
let socket = null, ownId = null, rejoinKey = null, roomId = null, hostToken = null;
let isOwner = false, roomHostless = false, createAsOwner = false; // mode HP-HP
let players = [], phase = 'lobby', selectedGame = 'push', selectedMode = 'lokal';
let championship = {};
let leaving = false, retries = 0, lastSeen = Date.now();
let localGame = null, localInputs = {}, raf = 0, lastFrame = 0;
let remoteState = null;
let inputState = { x: 0, y: 0, dash: false, hold: false };
let answeredQ = -1, wakeLock = null;

function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
const send = (m) => { if (socket && socket.readyState === 1) socket.send(JSON.stringify(m)); };

// ---------------- Landing ----------------
$('#preview-cards').innerHTML = GAMES.map(g => `
  <div class="card"><b>${g.name}</b><p>${g.desc}</p><span class="meta">${g.cat} · ${g.players[0]}–${g.players[1]} pemain</span></div>`).join('');

let setupMode = 'host';
function openSetup(mode, fromQR = false) {
  setupMode = mode;
  $('#setup-title').textContent = mode === 'host' ? 'Bikin room' : mode === 'hphp' ? 'Bikin room HP-HP' : 'Gabung room';
  $('#setup-desc').textContent = mode === 'host'
    ? 'Halaman ini jadi layar host. Enaknya di laptop atau TV.'
    : mode === 'hphp'
      ? 'Room tanpa layar host: kamu jadi owner + pemain. Bagikan kode room ke teman, semua main dari HP masing-masing — bisa jarak jauh.'
      : 'Ketik kode room dari layar host, terus nama lu. Nggak perlu daftar.';
  show('#room-field', mode === 'join' && !fromQR);
  show('#name-field', mode !== 'host');
  $('#setup-submit').textContent = mode === 'host' ? 'Bikin room' : mode === 'hphp' ? 'Bikin room HP-HP' : 'Gabung room';
  $('#form-error').textContent = '';
  const d = $('#setup'); if (!d.open) d.showModal();
  if (mode === 'host') submitSetup(); // host tidak perlu input apa-apa
}
$('#host-cta').onclick = () => openSetup('host');
$('#hphp-cta').onclick = () => openSetup('hphp');
$('#join-cta').onclick = () => openSetup('join');
$('#setup-cancel').onclick = () => $('#setup').close();
$('#setup-form').addEventListener('submit', (e) => { e.preventDefault(); submitSetup(); });

async function submitSetup() {
  const err = $('#form-error');
  try {
    if (setupMode === 'host') {
      role = 'host';
      const r = await fetch('/api/create', { method: 'POST' });
      if (!r.ok) throw new Error('Server gagal bikin room. Coba lagi.');
      const data = await r.json();
      roomId = data.id; hostToken = data.token;
      try { sessionStorage.setItem('mb-host', JSON.stringify({ roomId, token: hostToken })); } catch {}
      await connect();
      enterHost();
    } else if (setupMode === 'hphp') {
      role = 'player';
      const name = $('#name-input').value.trim();
      if (!name) throw new Error('Isi nama panggilan dulu.');
      const r = await fetch('/api/create', { method: 'POST' });
      if (!r.ok) throw new Error('Server gagal bikin room. Coba lagi.');
      const data = await r.json();
      roomId = data.id; hostToken = data.token; createAsOwner = true;
      await connect(name);
      enterController(name);
    } else {
      role = 'player';
      roomId = $('#room-input').value.trim().toUpperCase();
      if (!/^[A-F0-9]{6}$/.test(roomId)) throw new Error('Kode room itu 6 karakter (angka + huruf A–F). Cek di layar host.');
      const name = $('#name-input').value.trim();
      if (!name) throw new Error('Isi nama panggilan dulu.');
      await connect(name);
      enterController(name);
    }
    $('#setup').close();
  } catch (e) { err.textContent = e.message || 'Gagal nyambung.'; }
}

// Resume host dari sessionStorage (mis. tab host ke-refresh)
(async () => {
  const params = new URLSearchParams(location.search);
  if (params.get('room')) {
    $('#room-input').value = params.get('room').toUpperCase();
    openSetup('join', true);
    return;
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem('mb-host') || 'null');
    if (saved && saved.roomId && saved.token) {
      role = 'host'; roomId = saved.roomId; hostToken = saved.token;
      await connect();
      enterHost();
      toast('Room host disambung lagi.');
    }
  } catch { try { sessionStorage.removeItem('mb-host'); } catch {} }
})();

// ---------------- Koneksi WebSocket ----------------
function connect(name = '') {
  return new Promise((resolve, reject) => {
    leaving = false;
    const q = new URLSearchParams({
      host: role === 'host' ? '1' : '0',
      token: (role === 'host' || createAsOwner) ? hostToken : '',
      owner: createAsOwner ? '1' : '0',
      name: name || '', rejoin: rejoinKey || '',
    });
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new WebSocket(`${proto}://${location.host}/ws/${roomId}?${q}`);
    const timeout = setTimeout(() => { try { socket.close(); } catch {} reject(new Error('Nggak nyambung-nyambung. Cek internet, coba lagi.')); }, 10000);
    let welcomed = false;

    socket.onmessage = (e) => {
      lastSeen = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'ping') return;
      if (m.type === 'welcome') {
        welcomed = true; clearTimeout(timeout);
        ownId = m.id; if (m.key) rejoinKey = m.key;
        if (m.owner) isOwner = true;
        if (m.hostless) roomHostless = true;
        retries = 0; show('#conn-banner', false);
        resolve();
      }
      handleMessage(m);
    };
    socket.onclose = (e) => {
      clearTimeout(timeout);
      if (!welcomed) { reject(new Error(e.reason || 'Room tidak ditemukan / penuh / lagi main.')); return; }
      if (leaving) return;
      // Auto-reconnect: pemain pakai rejoin key, host pakai token tersimpan.
      if (retries < 8) {
        retries++;
        show('#conn-banner', role === 'player');
        setTimeout(() => { connect(role === 'player' ? $('#ctrl-name').textContent : '').catch(() => {}); }, 1500);
      } else if (role === 'host') {
        toast('Koneksi host putus total. Refresh halaman buat resume room.');
      }
    };
    socket.onerror = () => {};
  });
}

// Watchdog: server ping tiap 4 detik; kalau >10 detik senyap, paksa reconnect.
setInterval(() => {
  if (socket && socket.readyState === 1 && Date.now() - lastSeen > 10000) { try { socket.close(); } catch {} }
}, 2000);

function handleMessage(m) {
  if (m.type === 'roster') {
    players = m.players; phase = m.phase; championship = m.championship || {};
    if (m.game) selectedGame = m.game;
    if (m.mode) selectedMode = m.mode;
    if (typeof m.hostless === 'boolean') roomHostless = m.hostless;
    if (m.ownerId) isOwner = (m.ownerId === ownId);
    if (role === 'host') renderHostLobby();
    if (role === 'player') { buildControls(); renderOwnerPanel(); updateCtrlStatus(); if (selectedGame === 'laut' && remoteState) renderLautPanel(remoteState); }
  }
  else if (m.type === 'start') {
    phase = 'playing'; selectedGame = m.game; selectedMode = m.mode;
    remoteState = null; answeredQ = -1; lautShips = []; lautReadySent = false;
    if (role === 'host') startHostStage(m);
    else {
      buildControls();
      const fullView = selectedMode === 'remote' || roomHostless;
      show('#mini-canvas', fullView && selectedGame !== 'laut');
      $('#mini-canvas').classList.toggle('full', fullView);
      show('#laut-panel', selectedGame === 'laut');
      $('#ctrl-result').classList.add('hidden');
      updateCtrlStatus(selectedGame === 'laut' ? 'Susun armadamu diam-diam…' : roomHostless ? 'Ronde mulai! Lihat layar HP kamu.' : 'Ronde mulai! Lihat layar host.');
    }
  }
  else if (m.type === 'state') {
    remoteState = m.state;
    if (role === 'player' && m.state) {
      if (m.state.game === 'laut') {
        // Perang Laut: render penuh via panel DOM (grid gampang di-tap).
        show('#mini-canvas', false); show('#laut-panel'); renderLautPanel(m.state);
      } else if (selectedMode === 'remote' || roomHostless) {
        const c = $('#mini-canvas');
        show('#mini-canvas');
        drawMini(c.getContext('2d'), m.state, c.width, c.height, ownId);
        updateCtrlFromState(m.state);
      }
    }
    // host remote: render di loop rAF dari remoteState
  }
  else if (m.type === 'input' && role === 'host' && localGame) {
    localInputs[m.id] = { x: m.x, y: m.y, dash: m.dash, hold: m.hold };
  }
  else if (m.type === 'pick' && role === 'host' && localGame) {
    if (localGame.game === 'quiz') localInputs[m.id] = { choice: m.value };
    else if (localGame.game === 'reaction') localInputs[m.id] = { tap: true };
  }
  else if (m.type === 'result') {
    phase = 'results'; championship = m.championship || championship;
    cancelAnimationFrame(raf); localGame = null;
    if (role === 'host') showResult(m);
    else {
      const win = m.winner && m.winner.id === ownId;
      const el = $('#ctrl-result');
      el.textContent = m.label || (win ? 'LU MENANG! 🎉' : 'Ronde kelar.');
      el.classList.remove('hidden');
      updateCtrlStatus(isOwner ? 'Ronde kelar. Kamu bisa mulai lagi dari panel owner.' : roomHostless ? 'Ronde kelar. Tunggu owner mulai lagi.' : 'Ronde kelar. Tunggu host mulai lagi.');
      show('#mini-canvas', false); show('#laut-panel', false);
      renderOwnerPanel();
    }
  }
  else if (m.type === 'reset') {
    phase = 'lobby'; localGame = null; remoteState = null; cancelAnimationFrame(raf);
    if (role === 'host') { show('#stage', false); show('#result', false); show('#lobby'); $('#host-title').textContent = 'Kumpulin temen dulu.'; renderHostLobby(); }
    else { $('#ctrl-result').classList.add('hidden'); show('#mini-canvas', false); show('#laut-panel', false); renderOwnerPanel(); updateCtrlStatus(roomHostless ? 'Balik ke lobby. Tunggu owner mulai ronde.' : 'Balik ke lobby. Tunggu host mulai ronde.'); }
  }
  else if (m.type === 'react') showReaction(m.emoji);
  else if (m.type === 'hostaway' && role === 'player') updateCtrlStatus('Layar host putus… tunggu dia nyambung lagi.');
  else if (m.type === 'closed') { leaving = true; toast(m.reason === 'kicked' ? 'Lu dikeluarin host dari room.' : 'Room ditutup host.'); backHome(); }
  else if (m.type === 'error') toast(m.message || 'Ada error.');
}

// ---------------- HOST ----------------
function enterHost() {
  show('#home', false); show('#controller', false); show('#host-view');
  $('#room-code').textContent = roomId;
  $('#qr').src = `/api/qr/${roomId}`;
  $('#join-address').textContent = `${location.origin}/?room=${roomId}`;
  buildPicker(); renderHostLobby();
}
function buildPicker() {
  const el = $('#game-picker');
  el.innerHTML = GAMES.map(g => `
    <button class="pick-card ${g.id === selectedGame ? 'sel' : ''}" data-game="${g.id}">
      <b>${g.name}</b><small>${g.cat} · ${g.players[0]}–${g.players[1]} pemain</small>
    </button>`).join('');
  el.querySelectorAll('.pick-card').forEach(b => b.onclick = () => {
    selectedGame = b.dataset.game;
    if (gameMeta(selectedGame).serverOnly) selectedMode = 'remote'; // Perang Laut wajib server-authoritative
    send({ type: 'select', game: selectedGame, mode: selectedMode });
    buildPicker(); renderHostLobby();
  });
  document.querySelectorAll('input[name="mode"]').forEach(r => {
    r.checked = r.value === selectedMode;
    r.onchange = () => { selectedMode = r.value; send({ type: 'select', game: selectedGame, mode: selectedMode }); };
  });
}
function renderHostLobby() {
  if (role !== 'host') return;
  $('#host-game-label').textContent = `${gameMeta(selectedGame).name.toUpperCase()} / ROOM ${roomId} / MODE ${selectedMode.toUpperCase()}`;
  $('#game-rules').textContent = gameMeta(selectedGame).rules;
  $('#player-count').textContent = players.length;
  $('#player-list').innerHTML = players.length
    ? players.map(p => `<span class="chip"><span class="dot" style="background:${p.color}"></span>${escapeHtml(p.name)}<button data-kick="${p.id}" title="Keluarkan">×</button></span>`).join('')
    : '<span class="muted">Belum ada yang masuk…</span>';
  $('#player-list').querySelectorAll('[data-kick]').forEach(b => b.onclick = () => send({ type: 'kick', playerId: b.dataset.kick }));
  const need = gameMeta(selectedGame).players[0] || 2;
  const enough = players.filter(p => p.connected).length >= need;
  $('#start-btn').disabled = !enough || phase === 'playing';
  $('#start-hint').textContent = enough ? 'Siap mulai!' : `Butuh minimal ${need} pemain.`;
  renderChamp($('#championship-lobby'), 'Skor kejuaraan sementara');
  buildPickerSelection();
}
function buildPickerSelection() {
  document.querySelectorAll('.pick-card').forEach(b => b.classList.toggle('sel', b.dataset.game === selectedGame));
  document.querySelectorAll('input[name="mode"]').forEach(r => r.checked = r.value === selectedMode);
}
function renderChamp(el, title) {
  if (!el) return;
  const rows = players.map(p => ({ ...p, total: championship[p.id] || 0 })).sort((a, b) => b.total - a.total);
  el.innerHTML = rows.some(r => r.total > 0)
    ? `<b>${title}:</b> ` + rows.map(r => `${escapeHtml(r.name)} ${r.total}`).join(' · ')
    : '';
}
$('#start-btn').onclick = () => send({ type: 'start' });
$('#rematch-btn').onclick = () => { show('#result', false); send({ type: 'start' }); };
$('#back-lobby-btn').onclick = () => send({ type: 'reset' });
$('#copy-link').onclick = async () => {
  try { await navigator.clipboard.writeText(`${location.origin}/?room=${roomId}`); toast('Link kesalin!'); }
  catch { toast(`${location.origin}/?room=${roomId}`); }
};
$('#leave-host').onclick = () => { leaving = true; send({ type: 'close' }); try { sessionStorage.removeItem('mb-host'); } catch {} setTimeout(backHome, 150); };
$('#fs-btn').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => toast('Browser nolak fullscreen, pencet F11 aja.'));
};

function startHostStage(m) {
  show('#lobby', false); show('#result', false); show('#stage');
  $('#host-title').textContent = gameMeta(selectedGame).name;
  // Countdown 3 detik
  const cd = $('#countdown'); cd.classList.remove('hidden');
  let n = 3; cd.textContent = n;
  const iv = setInterval(() => { n--; if (n <= 0) { clearInterval(iv); cd.classList.add('hidden'); beginHostPlay(); } else cd.textContent = n; }, 1000);
  if (selectedMode === 'remote') {
    // Render loop untuk state dari server (beginHostPlay tidak dipakai)
    clearInterval(iv); cd.classList.add('hidden');
    cancelAnimationFrame(raf);
    const loop = () => { const c = $('#game-canvas'); drawGame(c.getContext('2d'), remoteState, c.width, c.height); if (phase === 'playing') raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
  }
}
function beginHostPlay() {
  if (selectedMode !== 'lokal') return;
  const ps = players.filter(p => p.connected).map(p => ({ id: p.id, name: p.name, color: p.color }));
  localGame = createGame(selectedGame, ps);
  localInputs = {}; lastFrame = performance.now();
  cancelAnimationFrame(raf);
  const loop = (now) => {
    if (!localGame) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000); lastFrame = now;
    stepGame(localGame, localInputs, dt);
    for (const inp of Object.values(localInputs)) { if (inp) { delete inp.choice; inp.tap = false; inp.dash = false; } }
    const c = $('#game-canvas');
    drawGame(c.getContext('2d'), localGame, c.width, c.height);
    if (localGame.finished) {
      const winnerP = players.find(p => p.id === localGame.winnerId) || null;
      send({ type: 'result', winner: winnerP ? { id: winnerP.id, name: winnerP.name } : null, winnerId: localGame.winnerId, label: localGame.label, scores: localGame.scores });
      localGame = null; return;
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}
function showResult(m) {
  show('#stage', false); show('#lobby', false); show('#result');
  $('#host-title').textContent = 'Hasil ronde';
  $('#winner-label').textContent = m.label || (m.winner ? `${m.winner.name} menang!` : 'Seri!');
  const info = Object.fromEntries((m.players || players).map(p => [p.id, p]));
  const rank = (obj) => Object.entries(obj || {}).map(([id, s]) => ({ name: info[id]?.name || '?', color: info[id]?.color || '#999', s })).sort((a, b) => b.s - a.s);
  const rowHtml = (rows) => rows.length ? rows.map(r => `<div class="rank-row"><span><span class="dot" style="background:${r.color}"></span>${escapeHtml(r.name)}</span><b>${r.s}</b></div>`).join('') : '<p class="muted">Belum ada poin.</p>';
  $('#round-ranking').innerHTML = rowHtml(rank(m.scores));
  $('#champ-ranking').innerHTML = rowHtml(rank(m.championship));
}

// ---------------- CONTROLLER (HP) ----------------
async function enterController(name) {
  show('#home', false); show('#host-view', false); show('#controller');
  $('#ctrl-name').textContent = name;
  $('#ctrl-room').textContent = `· Room ${roomId}`;
  const me = players.find(p => p.id === ownId);
  if (me) $('#ctrl-swatch').style.background = me.color;
  buildControls();
  // Wake Lock: layar HP jangan tidur di tengah ronde
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
  });
}
function updateCtrlStatus(txt) {
  if (txt) { $('#ctrl-status').textContent = txt; return; }
  if (phase === 'lobby') $('#ctrl-status').textContent = roomHostless ? 'Udah masuk room HP-HP. Tunggu owner mulai ronde.' : 'Udah masuk. Cek nama lu di layar host.';
}
function updateCtrlFromState(state) {
  if (!state) return;
  if (state.game === 'quiz') {
    const q = state.questions[state.qIndex];
    if (state.phase === 'question') {
      updateCtrlStatus(`Soal ${state.qIndex + 1}: jawab dari tombol di bawah!`);
      // Aktifkan lagi pilihan saat soal baru
      if (answeredQ !== state.qIndex) {
        answeredQ = -2; // penanda soal aktif belum dijawab
        document.querySelectorAll('.choice-btn').forEach(b => b.disabled = false);
      }
    } else updateCtrlStatus(state.phase === 'reveal' ? 'Jawaban dibuka di layar host…' : 'Kuis selesai!');
  } else if (state.game === 'reaction') {
    updateCtrlStatus(state.phase === 'green' ? 'HIJAU! TAP SEKARANG!' : state.phase === 'wait' ? `Ronde ${state.round}: tunggu hijau… jangan tap dulu!` : 'Lihat hasil ronde…');
  } else if (state.game === 'push') {
    const me = state.players.find(p => p.id === ownId);
    updateCtrlStatus(me && !me.alive ? 'Lu jatuh! Tonton sisanya di layar.' : 'Seruduk temen sampai jatuh!');
  }
}
function buildControls() {
  if (role !== 'player') return;
  const meta = gameMeta(selectedGame);
  const c = meta.controller || {};
  // Joystick
  show('#stick-zone', !!c.stick);
  // Tombol aksi
  const az = $('#action-zone'); az.innerHTML = '';
  show('#action-zone', !!(c.buttons && c.buttons.length));
  for (const label of c.buttons || []) {
    const b = document.createElement('button');
    b.className = 'action-btn' + (selectedGame === 'reaction' ? ' tap-btn' : '');
    b.textContent = label;
    if (selectedGame === 'reaction') {
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); send({ type: 'pick', value: 'TAP' }); navigator.vibrate?.(30); });
    } else {
      // DASH: pointerdown = mulai tahan (dash kalau tap cepat, seruduk kalau ditahan — logika di game)
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); inputState.hold = true; sendInput(true); });
      const release = (e) => { e.preventDefault(); inputState.hold = false; sendInput(false); };
      b.addEventListener('pointerup', release);
      b.addEventListener('pointercancel', release);
      b.addEventListener('pointerleave', release);
    }
    az.appendChild(b);
  }
  // Pilihan A-D
  const cz = $('#choice-zone'); cz.innerHTML = '';
  show('#choice-zone', !!(c.choices && c.choices.length));
  for (const [i, label] of (c.choices || []).entries()) {
    const b = document.createElement('button');
    b.className = 'choice-btn'; b.textContent = label; b.style.background = CHOICE_COLORS[i];
    b.onclick = () => {
      send({ type: 'pick', value: label });
      cz.querySelectorAll('.choice-btn').forEach(x => x.disabled = true);
      answeredQ = remoteState && remoteState.game === 'quiz' ? remoteState.qIndex : answeredQ;
      updateCtrlStatus(`Jawaban ${label} kekirim.`);
      navigator.vibrate?.(20);
    };
    cz.appendChild(b);
  }
  const me = players.find(p => p.id === ownId);
  if (me) $('#ctrl-swatch').style.background = me.color;
}
function sendInput(withDash = false) {
  send({ type: 'input', x: inputState.x, y: inputState.y, dash: withDash, hold: inputState.hold });
}

// ---------------- OWNER PANEL (mode HP-HP) ----------------
function renderOwnerPanel() {
  const panel = $('#owner-panel');
  if (!panel) return;
  const mine = role === 'player' && isOwner;
  show('#owner-panel', mine);
  if (!mine) return;
  $('#owner-room-code').textContent = roomId || '';
  $('#owner-join-link').textContent = `${location.origin}/?room=${roomId}`;
  const pk = $('#owner-picker');
  pk.innerHTML = GAMES.map(g => `
    <button class="pick-card ${g.id === selectedGame ? 'sel' : ''}" data-ogame="${g.id}">
      <b>${g.name}</b><small>${g.cat} · ${g.players[0]}–${g.players[1]} pemain${g.serverOnly ? ' · khusus online' : ''}</small>
    </button>`).join('');
  pk.querySelectorAll('[data-ogame]').forEach(b => b.onclick = () => {
    selectedGame = b.dataset.ogame; selectedMode = 'remote';
    send({ type: 'select', game: selectedGame, mode: 'remote' });
    renderOwnerPanel();
  });
  const need = gameMeta(selectedGame).players[0] || 2;
  const max = gameMeta(selectedGame).players[1] || 8;
  const n = players.filter(p => p.connected).length;
  const okCount = n >= need && n <= max;
  $('#owner-start').disabled = !okCount || phase === 'playing';
  $('#owner-start').textContent = phase === 'results' ? 'Main lagi' : 'Mulai ronde';
  $('#owner-hint').textContent = phase === 'playing' ? 'Ronde lagi jalan…' : okCount ? `${n} pemain di room. Siap!` : n < need ? `Butuh minimal ${need} pemain (sekarang ${n}).` : `Game ini maksimal ${max} pemain (sekarang ${n}).`;
}
$('#owner-start').onclick = () => send({ type: 'start' });
$('#owner-reset').onclick = () => send({ type: 'reset' });

// ---------------- PERANG LAUT (panel HP) ----------------
const LAUT_SIZES_CLIENT = [4, 3, 3, 2];
let lautShips = [];          // susunan lokal: [ [[x,y],...], ... ]
let lautOrientH = true;      // true = horizontal
let lautReadySent = false;

const lautKey = (x, y) => `${x},${y}`;
function lautRemaining() {
  const rem = [...LAUT_SIZES_CLIENT];
  for (const s of lautShips) { const i = rem.indexOf(s.length); if (i !== -1) rem.splice(i, 1); }
  return rem;
}
function lautLocalValid(ships) {
  const used = new Set();
  for (const s of ships) for (const [x, y] of s) {
    if (x < 0 || x > 7 || y < 0 || y > 7 || used.has(lautKey(x, y))) return false;
    used.add(lautKey(x, y));
  }
  return true;
}
function lautSendPlace() { send({ type: 'action', action: 'place', ships: lautShips }); }
function lautRandomShips() {
  for (let attempt = 0; attempt < 500; attempt++) {
    const ships = [];
    let okAll = true;
    for (const size of LAUT_SIZES_CLIENT) {
      let placed = false;
      for (let t = 0; t < 200 && !placed; t++) {
        const h = Math.random() < 0.5;
        const x = Math.floor(Math.random() * 8), y = Math.floor(Math.random() * 8);
        const cells = Array.from({ length: size }, (_, i) => h ? [x + i, y] : [x, y + i]);
        if (lautLocalValid([...ships, cells])) { ships.push(cells); placed = true; }
      }
      if (!placed) { okAll = false; break; }
    }
    if (okAll) return ships;
  }
  return [];
}
function lautGridEl(el, cellState, onTap) {
  el.innerHTML = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'lcell ' + (cellState(x, y) || '');
    b.dataset.x = x; b.dataset.y = y;
    const st = cellState(x, y);
    b.textContent = st === 'miss' ? '·' : st === 'hit' ? '✕' : st === 'sunk' ? '💥' : '';
    if (onTap) b.onclick = () => onTap(x, y);
    el.appendChild(b);
  }
}
function renderLautPanel(state) {
  if (!state || state.game !== 'laut') return;
  const inGame = phase === 'playing';
  show('#laut-panel', inGame || phase === 'results');
  if (!inGame) return;
  // Sinkronkan susunan lokal dengan server (selama belum SIAP)
  if (state.phase === 'placement' && !state.myReady) {
    const serverShips = (state.myShips || []).map(s => s.cells);
    if (JSON.stringify(serverShips) !== JSON.stringify(lautShips) && document.activeElement?.classList?.contains('lcell') === false) {
      // Hanya adopsi dari server saat lokal masih kosong (mis. reconnect)
      if (!lautShips.length && serverShips.length) lautShips = serverShips;
    }
  }
  const status = $('#laut-status');
  show('#laut-place-ui', state.phase === 'placement');
  show('#laut-battle-ui', state.phase !== 'placement');
  if (state.phase === 'placement') {
    status.textContent = state.myReady
      ? (state.oppReady ? 'Dua-duanya siap…' : 'Susunanmu terkunci ✓ — menunggu lawan SIAP…')
      : 'Susun armadamu: pilih ukuran kapal, tap grid buat naruh. Lawan TIDAK bisa lihat susunanmu.';
    const rem = lautRemaining();
    $('#laut-ships').innerHTML = LAUT_SIZES_CLIENT.map((sz, i) => {
      const usedCount = LAUT_SIZES_CLIENT.slice(0, i + 1).filter(v => v === sz).length;
      const placedCount = lautShips.filter(s => s.length === sz).length;
      const doneShip = placedCount >= usedCount;
      return `<span class="lship ${doneShip ? 'done' : ''}">${'▮'.repeat(sz)} ${sz}</span>`;
    }).join(' ');
    $('#laut-orient').textContent = lautOrientH ? 'horizontal' : 'vertikal';
    const shipCells = new Map();
    lautShips.forEach(s => s.forEach(([x, y]) => shipCells.set(lautKey(x, y), 'ship')));
    lautGridEl($('#laut-place-grid'), (x, y) => shipCells.get(lautKey(x, y)) || '', (x, y) => {
      if (state.myReady) return;
      // Tap sel kapal yang sudah terpasang -> angkat kapal itu lagi
      const si = lautShips.findIndex(s => s.some(([cx, cy]) => cx === x && cy === y));
      if (si !== -1) { lautShips.splice(si, 1); lautSendPlace(); renderLautPanel(state); return; }
      const size = lautRemaining()[0];
      if (!size) { toast('Semua kapal sudah terpasang. Pencet SIAP!'); return; }
      const cells = Array.from({ length: size }, (_, i) => lautOrientH ? [x + i, y] : [x, y + i]);
      if (!lautLocalValid([...lautShips, cells])) { toast('Nggak muat / nabrak kapal lain di situ.'); return; }
      lautShips.push(cells); lautSendPlace(); renderLautPanel(state);
    });
    $('#laut-ready').disabled = !(lautRemaining().length === 0) || state.myReady;
  } else {
    const myTurn = state.turn === ownId;
    status.textContent = state.phase === 'done'
      ? (state.label || 'Selesai!')
      : myTurn ? '🎯 Giliranmu — tap grid lawan buat nembak! KENA = nembak lagi.' : '⏳ Menunggu lawan menembak…';
    // Grid lawan (target)
    const shotMap = new Map((state.myShots || []).map(s => [lautKey(s.x, s.y), s.result]));
    for (const s of state.oppSunk || []) for (const [x, y] of s.cells) shotMap.set(lautKey(x, y), 'sunk');
    lautGridEl($('#laut-target'), (x, y) => shotMap.get(lautKey(x, y)) || '', (x, y) => {
      if (state.phase !== 'battle' || state.turn !== ownId) return;
      if (shotMap.has(lautKey(x, y))) return;
      send({ type: 'action', action: 'shoot', x, y });
      navigator.vibrate?.(25);
    });
    // Grid sendiri
    const incMap = new Map((state.incoming || []).map(s => [lautKey(s.x, s.y), s.result]));
    const ownMap = new Map();
    for (const s of state.myShips || []) s.cells.forEach(([x, y], ci) => ownMap.set(lautKey(x, y), s.hits[ci] ? (s.sunk ? 'sunk' : 'hit') : 'ship'));
    lautGridEl($('#laut-own'), (x, y) => ownMap.get(lautKey(x, y)) || incMap.get(lautKey(x, y)) || '', null);
  }
}
$('#laut-rotate').onclick = () => { lautOrientH = !lautOrientH; $('#laut-orient').textContent = lautOrientH ? 'horizontal' : 'vertikal'; if (remoteState) renderLautPanel(remoteState); };
$('#laut-random').onclick = () => { lautShips = lautRandomShips(); lautSendPlace(); if (remoteState) renderLautPanel(remoteState); };
$('#laut-clear').onclick = () => { lautShips = []; lautReadySent = false; lautSendPlace(); if (remoteState) renderLautPanel(remoteState); };
$('#laut-ready').onclick = () => { lautReadySent = true; send({ type: 'action', action: 'ready' }); };
// Floating joystick: tempel jempol di mana saja di zona kiri
(() => {
  const zone = $('#stick-zone'), base = $('#stick-base'), knob = $('#stick-knob');
  let pid = null, ox = 0, oy = 0, sendTimer = 0;
  const setKnob = (dx, dy) => { knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`; };
  zone.addEventListener('pointerdown', (e) => {
    pid = e.pointerId; zone.setPointerCapture(pid);
    const r = zone.getBoundingClientRect(); ox = e.clientX - r.left; oy = e.clientY - r.top;
    base.style.left = ox + 'px'; base.style.top = oy + 'px'; base.classList.remove('hidden');
    setKnob(0, 0);
    clearInterval(sendTimer); sendTimer = setInterval(() => sendInput(false), 50);
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    const r = zone.getBoundingClientRect();
    let dx = (e.clientX - r.left) - ox, dy = (e.clientY - r.top) - oy;
    const d = Math.hypot(dx, dy), max = 44;
    if (d > max) { dx = dx / d * max; dy = dy / d * max; }
    setKnob(dx, dy);
    inputState.x = +(dx / max).toFixed(3); inputState.y = +(dy / max).toFixed(3);
  });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    pid = null; inputState.x = 0; inputState.y = 0;
    base.classList.add('hidden'); clearInterval(sendTimer); sendInput(false);
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
})();
// Cegah pinch-zoom saat jadi controller (iOS Safari abaikan user-scalable=no)
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => { if (role === 'player') e.preventDefault(); }, { passive: false });

$('#react-bar').querySelectorAll('button').forEach(b => b.onclick = () => send({ type: 'react', emoji: b.dataset.emoji }));
$('#leave-player').onclick = () => { leaving = true; try { socket.close(); } catch {} backHome(); };

function showReaction(emoji) {
  const layer = role === 'host' ? $('#reactions-host') : $('#reactions-float');
  if (!layer) return;
  const s = document.createElement('span');
  s.textContent = emoji; s.style.display = 'block';
  layer.appendChild(s);
  setTimeout(() => s.remove(), 1800);
}
function backHome() {
  try { socket && socket.close(); } catch {}
  socket = null; role = null; localGame = null; remoteState = null;
  isOwner = false; roomHostless = false; createAsOwner = false; hostToken = null; lautShips = [];
  cancelAnimationFrame(raf);
  show('#host-view', false); show('#controller', false); show('#home');
  show('#conn-banner', false);
  location.hash = '';
}
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
