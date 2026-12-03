// MainBareng — Client (host + controller dalam satu halaman)
// Vanilla JS ES Modules + Canvas 2D. Logika game: shared/games.js.
import { GAMES, gameMeta, createGame, stepGame } from './shared/games.js';
import { drawGame, drawMini } from './draw.js';

const $ = (s) => document.querySelector(s);
const show = (s, on = true) => $(s).classList.toggle('hidden', !on);
const CHOICE_COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12'];

let role = null;            // 'host' | 'player'
let socket = null, ownId = null, rejoinKey = null, roomId = null, hostToken = null;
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
  $('#setup-title').textContent = mode === 'host' ? 'Bikin room' : 'Gabung room';
  $('#setup-desc').textContent = mode === 'host'
    ? 'Halaman ini jadi layar host. Enaknya di laptop atau TV.'
    : 'Ketik kode room dari layar host, terus nama lu. Nggak perlu daftar.';
  show('#room-field', mode === 'join' && !fromQR);
  show('#name-field', mode === 'join');
  $('#setup-submit').textContent = mode === 'host' ? 'Bikin room' : 'Gabung room';
  $('#form-error').textContent = '';
  const d = $('#setup'); if (!d.open) d.showModal();
  if (mode === 'host') submitSetup(); // host tidak perlu input apa-apa
}
$('#host-cta').onclick = () => openSetup('host');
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
      token: role === 'host' ? hostToken : '',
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
    if (role === 'host') renderHostLobby();
    if (role === 'player') { buildControls(); updateCtrlStatus(); }
  }
  else if (m.type === 'start') {
    phase = 'playing'; selectedGame = m.game; selectedMode = m.mode;
    remoteState = null; answeredQ = -1;
    if (role === 'host') startHostStage(m);
    else { buildControls(); show('#mini-canvas', selectedMode === 'remote'); $('#ctrl-result').classList.add('hidden'); updateCtrlStatus('Ronde mulai! Lihat layar host.'); }
  }
  else if (m.type === 'state') {
    remoteState = m.state;
    if (role === 'player') {
      const c = $('#mini-canvas');
      if (selectedMode === 'remote' && c) drawMini(c.getContext('2d'), m.state, c.width, c.height);
      updateCtrlFromState(m.state);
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
      updateCtrlStatus('Ronde kelar. Tunggu host mulai lagi.');
      show('#mini-canvas', false);
    }
  }
  else if (m.type === 'reset') {
    phase = 'lobby'; localGame = null; remoteState = null; cancelAnimationFrame(raf);
    if (role === 'host') { show('#stage', false); show('#result', false); show('#lobby'); $('#host-title').textContent = 'Kumpulin temen dulu.'; renderHostLobby(); }
    else { $('#ctrl-result').classList.add('hidden'); show('#mini-canvas', false); updateCtrlStatus('Balik ke lobby. Tunggu host mulai ronde.'); }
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
  if (phase === 'lobby') $('#ctrl-status').textContent = 'Udah masuk. Cek nama lu di layar host.';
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
  cancelAnimationFrame(raf);
  show('#host-view', false); show('#controller', false); show('#home');
  show('#conn-banner', false);
  location.hash = '';
}
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
