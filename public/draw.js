// NGGame — Rendering Canvas (host layar besar + mini-view di HP)
// Hanya di client. Logika game ada di shared/games.js.
import { COLORS } from './shared/games.js';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(ctx, s, x, y, size, color = '#fff', align = 'center', bold = true) {
  ctx.fillStyle = color;
  ctx.font = `${bold ? '700' : '500'} ${size}px 'Plus Jakarta Sans', system-ui, sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}
function wrap(ctx, s, x, y, maxW, size, color, lineH = 1.25) {
  ctx.font = `700 ${size}px 'Plus Jakarta Sans', system-ui, sans-serif`;
  const words = String(s).split(' '); const lines = []; let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  lines.forEach((l, i) => text(ctx, l, x, y + i * size * lineH, size, color));
  return lines.length;
}

// ---------------- ARENA ----------------
function drawPush(ctx, state, W, H, mini = false) {
  ctx.fillStyle = '#17202b'; ctx.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.44 * state.radius;
  // air
  ctx.fillStyle = '#22364d'; ctx.fillRect(0, 0, W, H);
  // pulau
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fillStyle = '#e8c476'; ctx.fill();
  ctx.lineWidth = mini ? 2 : 5; ctx.strokeStyle = '#b98a3e'; ctx.stroke();
  const scale = R; // koordinat dunia -1..1 relatif ke radius awal: pakai min(W,H)*0.44 sbg skala
  const unit = Math.min(W, H) * 0.44;
  for (const p of state.players) {
    if (!p.alive) continue;
    const x = cx + p.x * unit, y = cy + p.y * unit, r = unit * 0.085;
    if (p.charge > 0.05) { // indikator charge / arah seruduk
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.lineTo(x + p.fx * r * (2 + p.charge * 3), y + p.fy * r * (2 + p.charge * 3));
      ctx.strokeStyle = 'rgba(255,80,80,.85)'; ctx.lineWidth = r * 0.35; ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = p.color; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
    if (!mini) text(ctx, p.name.slice(0, 10), x, y - r - 12, 13, '#fff');
  }
  const left = Math.max(0, Math.ceil(state.duration - state.t));
  text(ctx, `${left}s`, W / 2, mini ? 14 : 26, mini ? 13 : 22, '#fff');
  if (!mini) {
    const alive = state.players.filter(p => p.alive).length;
    text(ctx, `${alive}/${state.players.length} masih berdiri`, W / 2, 52, 15, 'rgba(255,255,255,.75)', 'center', false);
  }
}

// ---------------- KUIS ----------------
function drawQuiz(ctx, state, W, H, mini = false) {
  ctx.fillStyle = '#1d2440'; ctx.fillRect(0, 0, W, H);
  const q = state.questions[state.qIndex];
  const pad = mini ? 10 : 36;
  text(ctx, `Soal ${Math.min(state.qIndex + 1, state.questions.length)}/${state.questions.length}`, W / 2, mini ? 16 : 34, mini ? 13 : 20, '#f4ce6b');
  if (state.phase === 'question' && q) {
    const remain = Math.max(0, state.perQ - state.phaseT);
    // timer bar
    ctx.fillStyle = 'rgba(255,255,255,.15)'; roundRect(ctx, pad, mini ? 30 : 58, W - pad * 2, mini ? 6 : 10, 5); ctx.fill();
    ctx.fillStyle = remain < 5 ? '#e74c3c' : '#2ecc71';
    roundRect(ctx, pad, mini ? 30 : 58, (W - pad * 2) * (remain / state.perQ), mini ? 6 : 10, 5); ctx.fill();
    const lines = wrap(ctx, q.q, W / 2, mini ? 62 : 116, W - pad * 2, mini ? 15 : 30, '#fff');
    const oy = (mini ? 62 : 116) + lines * (mini ? 19 : 38) + (mini ? 14 : 30);
    q.options.forEach((opt, i) => {
      const y = oy + i * (mini ? 24 : 52);
      ctx.fillStyle = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12'][i];
      roundRect(ctx, pad, y - (mini ? 10 : 20), W - pad * 2, mini ? 20 : 40, 8); ctx.fill();
      text(ctx, `${'ABCD'[i]}. ${opt}`, W / 2, y, mini ? 12 : 19, '#fff');
    });
    if (!mini) {
      const answered = Object.keys(state.answers).length;
      text(ctx, `${answered} pemain sudah menjawab`, W / 2, H - 26, 15, 'rgba(255,255,255,.7)', 'center', false);
    }
  } else if (state.phase === 'reveal' && q) {
    wrap(ctx, q.q, W / 2, mini ? 52 : 100, W - pad * 2, mini ? 14 : 26, 'rgba(255,255,255,.85)');
    const correct = state.lastCorrect;
    text(ctx, `Jawaban: ${'ABCD'[correct]}. ${q.options[correct]}`, W / 2, mini ? 96 : 190, mini ? 14 : 26, '#2ecc71');
    // papan skor sementara
    const sorted = Object.entries(state.scores)
      .map(([id, s]) => ({ name: state.playerInfo[id]?.name || '?', color: state.playerInfo[id]?.color || '#fff', s }))
      .sort((a, b) => b.s - a.s).slice(0, mini ? 3 : 8);
    sorted.forEach((r, i) => text(ctx, `${r.name}: ${r.s}`, W / 2, (mini ? 126 : 250) + i * (mini ? 18 : 30), mini ? 12 : 19, r.color));
  } else {
    text(ctx, 'Kuis selesai!', W / 2, H / 2, mini ? 16 : 30, '#fff');
  }
}

// ---------------- REFLEKS ----------------
function drawReaction(ctx, state, W, H, mini = false) {
  const bg = state.phase === 'green' ? '#27ae60' : state.phase === 'wait' ? '#c0392b' : '#34495e';
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  text(ctx, `Ronde ${state.round}/${state.totalRounds}`, W / 2, mini ? 16 : 32, mini ? 13 : 20, 'rgba(255,255,255,.85)');
  if (state.phase === 'wait') {
    text(ctx, 'TUNGGU HIJAU…', W / 2, H / 2 - 10, mini ? 20 : 44, '#fff');
    text(ctx, 'jangan tap dulu!', W / 2, H / 2 + (mini ? 22 : 44), mini ? 12 : 20, 'rgba(255,255,255,.8)', 'center', false);
  } else if (state.phase === 'green') {
    text(ctx, 'TAP SEKARANG!', W / 2, H / 2 - 10, mini ? 22 : 48, '#fff');
  } else {
    text(ctx, 'Hasil ronde', W / 2, mini ? 44 : 90, mini ? 15 : 26, '#fff');
    const rows = Object.keys(state.playerInfo).map(id => ({
      name: state.playerInfo[id].name, color: state.playerInfo[id].color,
      ms: state.taps[id], fs: !!state.falseStart[id], s: state.scores[id],
    })).sort((a, b) => (a.ms ?? 1e9) - (b.ms ?? 1e9));
    rows.slice(0, mini ? 4 : 8).forEach((r, i) => {
      const label = r.fs ? 'kepagian! -150' : r.ms != null ? `${r.ms} ms` : 'tidak tap';
      text(ctx, `${r.name}: ${label}  (total ${r.s})`, W / 2, (mini ? 70 : 140) + i * (mini ? 19 : 32), mini ? 12 : 20, r.color);
    });
  }
}

// ---------------- PERANG LAUT ----------------
// Grid digambar dari state TERSANITASI: sel kapal yang belum tenggelam
// tidak pernah ada di data, jadi renderer tidak bisa membocorkannya.
function lautCellMark(ctx, cx, cy, cell, mark) {
  // mark: 'miss' | 'hit' | 'sunk' | 'ship'
  if (mark === 'ship') { ctx.fillStyle = '#7fd14f'; ctx.fillRect(cx + 2, cy + 2, cell - 4, cell - 4); }
  if (mark === 'sunk') { ctx.fillStyle = '#8e2418'; ctx.fillRect(cx + 1, cy + 1, cell - 2, cell - 2); }
  ctx.fillStyle = mark === 'miss' ? 'rgba(255,255,255,.75)' : '#fff';
  ctx.beginPath();
  if (mark === 'miss') ctx.arc(cx + cell / 2, cy + cell / 2, cell * 0.11, 0, Math.PI * 2);
  else if (mark === 'hit' || mark === 'sunk') {
    ctx.fillRect(cx + cell * 0.32, cy + cell * 0.32, cell * 0.36, cell * 0.36);
    return;
  } else return;
  ctx.fill();
}
// marks: Map "x,y" -> mark. shipCells: Set "x,y" kapal utuh (hanya grid sendiri / yang tenggelam).
function drawLautGrid(ctx, ox, oy, cell, marks, shipCells) {
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const cx = ox + x * cell, cy = oy + y * cell, k = `${x},${y}`;
    ctx.fillStyle = (x + y) % 2 ? '#274b6d' : '#2d557c';
    ctx.fillRect(cx, cy, cell - 1, cell - 1);
    if (shipCells && shipCells.has(k)) lautCellMark(ctx, cx, cy, cell, 'ship');
    const m = marks && marks.get(k);
    if (m) lautCellMark(ctx, cx, cy, cell, m);
  }
}
const marksOf = (shots) => new Map((shots || []).map(s => [`${s.x},${s.y}`, s.result]));
const cellsSet = (ships) => new Set((ships || []).flatMap(s => s.cells.map(([x, y]) => `${x},${y}`)));

function drawLautSpectator(ctx, state, W, H) {
  ctx.fillStyle = '#14232f'; ctx.fillRect(0, 0, W, H);
  const phaseLabel = state.phase === 'placement' ? 'Fase susun kapal…' : state.phase === 'battle' ? 'Fase tembak!' : (state.label || 'Selesai');
  text(ctx, `PERANG LAUT — ${phaseLabel}`, W / 2, 26, 21, '#f4ce6b');
  const boards = state.boards || [];
  const cell = Math.max(14, Math.min(26, Math.floor((H - 190) / 8)));
  const gridW = cell * 8, colW = W / Math.max(1, boards.length);
  boards.forEach((b, i) => {
    const info = state.playerInfo[b.id] || {};
    const ox = i * colW + (colW - gridW) / 2;
    const turnMark = state.turn === b.id ? ' ◀ giliran' : '';
    text(ctx, `${info.name || '?'}${turnMark}`, i * colW + colW / 2, 58, 16, info.color || '#fff');
    text(ctx, 'Grid sendiri', i * colW + colW / 2, 84, 12, 'rgba(255,255,255,.65)', 'center', false);
    drawLautGrid(ctx, ox, 96, cell, marksOf(b.incoming), cellsSet(b.sunkOwn));
    text(ctx, 'Tembakan ke lawan', i * colW + colW / 2, 96 + gridW + 20, 12, 'rgba(255,255,255,.65)', 'center', false);
    drawLautGrid(ctx, ox, 96 + gridW + 32, cell, marksOf(b.shots), null);
    if (state.phase === 'placement') text(ctx, b.ready ? 'SIAP ✓' : `menyusun… ${b.placed}/12 sel`, i * colW + colW / 2, 96 + gridW * 2 + 52, 13, b.ready ? '#2ecc71' : 'rgba(255,255,255,.7)');
  });
}

function drawLautPlayer(ctx, state, W, H) {
  ctx.fillStyle = '#14232f'; ctx.fillRect(0, 0, W, H);
  const myTurn = state.turn === state.me;
  const status = state.phase === 'placement' ? 'Susun armadamu di panel bawah…'
    : state.phase === 'battle' ? (myTurn ? 'Giliranmu — tap grid lawan!' : 'Menunggu lawan menembak…')
    : (state.label || 'Selesai');
  text(ctx, status, W / 2, 24, Math.min(20, W / 26), myTurn && state.phase === 'battle' ? '#bcf96b' : '#fff');
  const cell = Math.max(16, Math.floor(Math.min(W * 0.94 / 8, (H - 130) / 17)));
  const gridW = cell * 8, ox = (W - gridW) / 2;
  text(ctx, 'GRID LAWAN', W / 2, 52, 13, '#f4ce6b');
  const targetMarks = marksOf(state.myShots);
  for (const s of state.oppSunk || []) for (const [x, y] of s.cells) targetMarks.set(`${x},${y}`, 'sunk');
  drawLautGrid(ctx, ox, 64, cell, targetMarks, null);
  const oy2 = 64 + gridW + 34;
  text(ctx, 'GRID KAMU', W / 2, oy2 - 12, 13, '#7fd14f');
  const ownMarks = marksOf(state.incoming);
  const ownShips = new Map();
  for (const s of state.myShips || []) s.cells.forEach(([x, y], ci) => ownShips.set(`${x},${y}`, s.hits[ci] ? (s.sunk ? 'sunk' : 'hit') : 'ship'));
  // kapal sendiri: sel utuh digambar 'ship', yang kena masuk marks
  const shipOnly = new Set([...ownShips.entries()].filter(([, v]) => v === 'ship').map(([k]) => k));
  for (const [k, v] of ownShips) if (v !== 'ship') ownMarks.set(k, v);
  drawLautGrid(ctx, ox, oy2, cell, ownMarks, shipOnly);
}

export function drawGame(ctx, state, W, H) {
  if (!state) return;
  if (state.game === 'push') drawPush(ctx, state, W, H, false);
  else if (state.game === 'quiz') drawQuiz(ctx, state, W, H, false);
  else if (state.game === 'reaction') drawReaction(ctx, state, W, H, false);
  else if (state.game === 'laut') { if (state.view === 'player') drawLautPlayer(ctx, state, W, H); else drawLautSpectator(ctx, state, W, H); }
}

export function drawMini(ctx, state, W, H, ownId = null) {
  if (!state) { ctx.fillStyle = '#17202b'; ctx.fillRect(0, 0, W, H); text(ctx, 'Menunggu ronde…', W / 2, H / 2, 14, 'rgba(255,255,255,.7)', 'center', false); return; }
  if (state.game === 'push') drawPush(ctx, state, W, H, true);
  else if (state.game === 'quiz') drawQuiz(ctx, state, W, H, true);
  else if (state.game === 'reaction') drawReaction(ctx, state, W, H, true);
  else if (state.game === 'laut') drawLautPlayer(ctx, state, W, H);
}

export { COLORS };
