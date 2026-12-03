// MainBareng — Rendering Canvas (host layar besar + mini-view di HP)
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

export function drawGame(ctx, state, W, H) {
  if (!state) return;
  if (state.game === 'push') drawPush(ctx, state, W, H, false);
  else if (state.game === 'quiz') drawQuiz(ctx, state, W, H, false);
  else if (state.game === 'reaction') drawReaction(ctx, state, W, H, false);
}

export function drawMini(ctx, state, W, H) {
  if (!state) { ctx.fillStyle = '#17202b'; ctx.fillRect(0, 0, W, H); text(ctx, 'Menunggu ronde…', W / 2, H / 2, 14, 'rgba(255,255,255,.7)', 'center', false); return; }
  if (state.game === 'push') drawPush(ctx, state, W, H, true);
  else if (state.game === 'quiz') drawQuiz(ctx, state, W, H, true);
  else if (state.game === 'reaction') drawReaction(ctx, state, W, H, true);
}

export { COLORS };
