// ============================================================
// NGGame — Shared Game Logic (dipakai browser DAN server)
// Logika murni: TANPA DOM, TANPA Canvas, TANPA WebSocket.
// Tiap game mengekspor meta + create(players, opts) + step(state, inputs, dt).
//
// inputs: objek { [playerId]: input } — bentuknya tergantung controller:
//   - arena : { x, y, dash, hold }   (x/y = vektor joystick -1..1)
//   - kuis  : { choice }             ('A'|'B'|'C'|'D', dikonsumsi sekali)
//   - refleks: { tap: true }         (dikonsumsi sekali)
// step() WAJIB mengembalikan state yang sama (mutasi ok) dan state
// harus JSON-serializable (dikirim lewat WebSocket sebagai pesan state).
// state.finished = true saat ronde selesai; state.scores = poin ronde
// per pemain (dipakai untuk skor kejuaraan antar-ronde).
// ============================================================

import { createLaut, stepLaut, sanitizeFor as lautSanitizeFor } from './laut.js';
export { applyLautAction } from './laut.js';

export const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#fd79a8'];

// ---------------- Bank soal Kuis Cepat ----------------
export const QUESTIONS = [
  { q: 'Apa ibu kota Indonesia?', options: ['Jakarta', 'Bandung', 'Surabaya', 'Medan'], answer: 0 },
  { q: 'Pulau terbesar di Indonesia adalah…', options: ['Jawa', 'Sumatra', 'Kalimantan', 'Sulawesi'], answer: 2 },
  { q: 'Berapa hasil 15 + 27?', options: ['32', '42', '52', '41'], answer: 1 },
  { q: 'Lambang negara Indonesia adalah…', options: ['Elang Jawa', 'Garuda Pancasila', 'Komodo', 'Banteng'], answer: 1 },
  { q: 'Gunung tertinggi di Indonesia adalah…', options: ['Semeru', 'Rinjani', 'Kerinci', 'Puncak Jaya'], answer: 3 },
  { q: 'Sungai terpanjang di Indonesia adalah…', options: ['Kapuas', 'Mahakam', 'Barito', 'Musi'], answer: 0 },
  { q: 'Siapa penulis lagu Indonesia Raya?', options: ['Ismail Marzuki', 'W.R. Soepratman', 'Gesang', 'Kusbini'], answer: 1 },
  { q: 'Berapa provinsi di Indonesia saat ini?', options: ['34', '36', '38', '40'], answer: 2 },
  { q: 'Candi Borobudur terletak di provinsi…', options: ['Jawa Timur', 'DI Yogyakarta', 'Jawa Tengah', 'Bali'], answer: 2 },
  { q: 'Selat yang memisahkan Jawa dan Sumatra adalah…', options: ['Selat Malaka', 'Selat Sunda', 'Selat Bali', 'Selat Makassar'], answer: 1 },
];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const len = (x, y) => Math.hypot(x, y);

// ============================================================
// 1) ARENA — Dorong-dorongan!
// Pulau lingkaran menyusut. Joystick gerak, DASH tap = dash,
// tahan-lepas = SERUDUK (charge). Terakhir berdiri menang. 90 detik.
// ============================================================
function createPush(players, opts = {}) {
  const n = players.length;
  const ps = players.map((p, i) => {
    const a = (i / n) * Math.PI * 2;
    return {
      id: p.id, name: p.name, color: p.color,
      x: Math.cos(a) * 0.45, y: Math.sin(a) * 0.45,
      vx: 0, vy: 0, fx: Math.cos(a + Math.PI), fy: Math.sin(a + Math.PI),
      alive: true, cooldown: 0, charge: 0, prevHold: false, elimAt: 0,
    };
  });
  return {
    game: 'push', t: 0, duration: opts.duration || 90,
    radius: 1, players: ps,
    scores: Object.fromEntries(ps.map(p => [p.id, 0])),
    finished: false, winnerId: null, label: '',
  };
}

function stepPush(state, inputs, dt) {
  if (state.finished) return state;
  state.t += dt;
  const t = state.t;
  // Pulau menyusut mulai detik 20, dari radius 1 -> 0.42 di akhir.
  state.radius = t < 20 ? 1 : Math.max(0.42, 1 - ((t - 20) / (state.duration - 20)) * 0.58);

  for (const p of state.players) {
    if (!p.alive) continue;
    const inp = inputs[p.id] || {};
    const mx = inp.x || 0, my = inp.y || 0;
    const mag = len(mx, my);
    if (mag > 0.12) { p.fx = mx / mag; p.fy = my / mag; }
    p.cooldown = Math.max(0, p.cooldown - dt);

    // Charge: tahan tombol -> charge naik; lepas -> dash / seruduk.
    if (inp.hold) {
      if (!p.prevHold) p.charge = 0.001; // baru mulai menahan
      if (p.charge > 0) p.charge = Math.min(1, p.charge + dt * 1.4);
    } else if (p.prevHold && p.charge > 0) {
      if (p.cooldown <= 0) {
        if (p.charge < 0.28) {
          // TAP -> DASH
          p.vx += p.fx * 2.4; p.vy += p.fy * 2.4; p.cooldown = 0.9;
        } else {
          // TAHAN-Lepas -> SERUDUK: dorongan besar + efek area
          const power = 2.6 + p.charge * 3.2;
          p.vx += p.fx * power * 0.55; p.vy += p.fy * power * 0.55;
          for (const o of state.players) {
            if (o === p || !o.alive) continue;
            const dx = o.x - p.x, dy = o.y - p.y, d = len(dx, dy);
            if (d > 0.001 && d < 0.42) { o.vx += (dx / d) * power; o.vy += (dy / d) * power; }
          }
          p.cooldown = 1.4;
        }
      }
      p.charge = 0;
    }
    p.prevHold = !!inp.hold;

    // Gerak (lebih lambat saat charging)
    const speed = p.charge > 0 ? 0.45 : 1.05;
    p.vx += mx * speed * dt * 6;
    p.vy += my * speed * dt * 6;
    // Gesekan
    const fr = Math.pow(0.02, dt); // ~ damping kuat
    p.vx *= fr; p.vy *= fr;
    p.x += p.vx * dt; p.y += p.vy * dt;

    // Jatuh dari pulau
    if (len(p.x, p.y) > state.radius + 0.06) {
      p.alive = false; p.elimAt = t;
      state.scores[p.id] = Math.floor(t * 2); // poin bertahan hidup
    }
  }

  // Tabrakan antar pemain (saling dorong)
  const ps = state.players;
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j];
    if (!a.alive || !b.alive) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = len(dx, dy), min = 0.17;
    if (d > 0.0001 && d < min) {
      const push = (min - d) / 2, nx = dx / d, ny = dy / d;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
      const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rel < 0) { a.vx += nx * rel * 0.5; a.vy += ny * rel * 0.5; b.vx -= nx * rel * 0.5; b.vy -= ny * rel * 0.5; }
    }
  }

  const alive = ps.filter(p => p.alive);
  if (alive.length <= 1 || t >= state.duration) {
    state.finished = true;
    if (alive.length === 1) {
      state.winnerId = alive[0].id;
      state.scores[alive[0].id] = 300;
      state.label = `${alive[0].name} menang!`;
    } else if (alive.length > 1) {
      // Waktu habis & masih banyak yang berdiri -> yang paling tengah menang.
      alive.sort((a, b) => len(a.x, a.y) - len(b.x, b.y));
      state.winnerId = alive[0].id;
      state.scores[alive[0].id] = 300;
      state.label = `${alive[0].name} menang (paling tengah)!`;
    } else {
      state.winnerId = null;
      state.label = 'Seri! Semua jatuh bareng.';
    }
  }
  return state;
}

// ============================================================
// 2) KUIS — Kuis Cepat
// Soal di layar host, HP = pilihan A-D. 15 detik/soal.
// Benar +100, bonus tercepat +50 (diberikan di akhir soal).
// ============================================================
function createQuiz(players, opts = {}) {
  const questions = (opts.questions || QUESTIONS).slice(0, opts.count || 10);
  return {
    game: 'quiz', t: 0,
    qIndex: 0, phase: 'question', phaseT: 0,
    perQ: opts.perQ || 15, revealTime: opts.revealTime || 3,
    questions,
    answers: {},       // { playerId: { choice, at } } untuk soal aktif
    lastCorrect: null, // info reveal: indeks jawaban benar
    scores: Object.fromEntries(players.map(p => [p.id, 0])),
    playerInfo: Object.fromEntries(players.map(p => [p.id, { name: p.name, color: p.color }])),
    finished: false, winnerId: null, label: '',
  };
}

function stepQuiz(state, inputs, dt) {
  if (state.finished) return state;
  state.t += dt; state.phaseT += dt;
  const q = state.questions[state.qIndex];
  if (!q) { finishQuiz(state); return state; }

  if (state.phase === 'question') {
    for (const [pid, inp] of Object.entries(inputs)) {
      if (inp && inp.choice && !(pid in state.answers) && state.playerInfo[pid]) {
        state.answers[pid] = { choice: inp.choice, at: state.phaseT };
      }
    }
    const answered = Object.keys(state.answers).length;
    const total = Object.keys(state.playerInfo).length;
    if (state.phaseT >= state.perQ || answered >= total) {
      // Nilai soal ini
      let fastest = null;
      for (const [pid, a] of Object.entries(state.answers)) {
        const idx = 'ABCD'.indexOf(a.choice);
        if (idx === q.answer) {
          state.scores[pid] += 100;
          if (!fastest || a.at < fastest.at) fastest = { pid, at: a.at };
        }
      }
      if (fastest) state.scores[fastest.pid] += 50; // bonus tercepat
      state.lastCorrect = q.answer;
      state.phase = 'reveal'; state.phaseT = 0;
    }
  } else if (state.phase === 'reveal') {
    if (state.phaseT >= state.revealTime) {
      state.qIndex++; state.answers = {}; state.lastCorrect = null;
      state.phase = 'question'; state.phaseT = 0;
      if (state.qIndex >= state.questions.length) finishQuiz(state);
    }
  }
  return state;
}

function finishQuiz(state) {
  state.finished = true; state.phase = 'done';
  let best = null;
  for (const [pid, s] of Object.entries(state.scores)) {
    if (!best || s > best.s) best = { pid, s };
  }
  if (best && best.s > 0) {
    state.winnerId = best.pid;
    state.label = `${state.playerInfo[best.pid].name} menang kuis!`;
  } else { state.winnerId = null; state.label = 'Seri! Tidak ada poin.'; }
}

// ============================================================
// 3) REFLEKS — Jangan Dulu!
// Tunggu hijau, lalu tap secepatnya. Tap kepagian = penalti -150
// dan terkunci di ronde itu. 5 ronde. Tercepat +300, berikutnya
// menurun sesuai urutan & waktu reaksi.
// ============================================================
function createReaction(players, opts = {}) {
  return {
    game: 'reaction', t: 0,
    round: 1, totalRounds: opts.rounds || 5,
    phase: 'wait', phaseT: 0,
    waitDur: 1.8 + Math.random() * 2.5,
    greenAt: 0,
    taps: {},        // { playerId: reactionMs }
    falseStart: {},  // { playerId: true }
    scores: Object.fromEntries(players.map(p => [p.id, 0])),
    playerInfo: Object.fromEntries(players.map(p => [p.id, { name: p.name, color: p.color }])),
    finished: false, winnerId: null, label: '',
  };
}

function stepReaction(state, inputs, dt) {
  if (state.finished) return state;
  state.t += dt; state.phaseT += dt;
  const total = Object.keys(state.playerInfo).length;

  // Konsumsi tap dari inputs (sekali pakai — pemanggil menghapusnya)
  const tappedNow = [];
  for (const [pid, inp] of Object.entries(inputs)) {
    if (inp && inp.tap && state.playerInfo[pid] && !(pid in state.taps) && !state.falseStart[pid]) {
      tappedNow.push(pid);
    }
  }

  if (state.phase === 'wait') {
    for (const pid of tappedNow) {
      state.falseStart[pid] = true;
      state.scores[pid] -= 150;
    }
    const locked = Object.keys(state.falseStart).length;
    if (locked >= total) { // semua kepagian -> ronde selesai
      state.phase = 'reveal'; state.phaseT = 0;
    } else if (state.phaseT >= state.waitDur) {
      state.phase = 'green'; state.phaseT = 0; state.greenAt = state.t;
    }
  } else if (state.phase === 'green') {
    for (const pid of tappedNow) {
      state.taps[pid] = Math.round(state.phaseT * 1000);
    }
    const done = Object.keys(state.taps).length + Object.keys(state.falseStart).length;
    if (done >= total || state.phaseT >= 3) {
      // Beri poin berdasarkan urutan tap
      const order = Object.entries(state.taps).sort((a, b) => a[1] - b[1]);
      order.forEach(([pid, ms], i) => {
        state.scores[pid] += Math.max(80, 300 - i * 60 - Math.floor(ms / 20));
      });
      state.phase = 'reveal'; state.phaseT = 0;
    }
  } else if (state.phase === 'reveal') {
    if (state.phaseT >= 2) {
      if (state.round >= state.totalRounds) {
        state.finished = true;
        let best = null;
        for (const [pid, s] of Object.entries(state.scores)) if (!best || s > best.s) best = { pid, s };
        if (best) { state.winnerId = best.pid; state.label = `${state.playerInfo[best.pid].name} refleks tercepat!`; }
      } else {
        state.round++; state.phase = 'wait'; state.phaseT = 0;
        state.waitDur = 1.8 + Math.random() * 2.5;
        state.taps = {}; state.falseStart = {};
      }
    }
  }
  return state;
}

// ============================================================
// Registry + dispatcher (API SDK)
// ============================================================
export const GAMES = [
  {
    id: 'push', name: 'Dorong-dorongan!', cat: 'Arena', players: [2, 8],
    desc: 'Seruduk temen sampai jatuh dari pulau yang menyusut.',
    rules: 'Joystick buat gerak. TAP tombol = DASH. TAHAN lalu lepas = SERUDUK besar. Pulau menyusut mulai detik 20. Terakhir berdiri menang. 90 detik.',
    controller: { stick: true, buttons: ['DASH'], hold: true },
    create: createPush, step: stepPush,
  },
  {
    id: 'quiz', name: 'Kuis Cepat', cat: 'Adu Otak', players: [2, 8],
    desc: '10 soal umum Indonesia. Soal di layar host, jawab dari HP.',
    rules: 'Pilih A/B/C/D di HP sebelum waktu habis (15 detik/soal). Benar +100, jawaban benar tercepat +50 bonus.',
    controller: { choices: ['A', 'B', 'C', 'D'] },
    create: createQuiz, step: stepQuiz,
  },
  {
    id: 'reaction', name: 'Jangan Dulu!', cat: 'Refleks', players: [2, 8],
    desc: 'Tunggu layarnya hijau… lalu tap secepat kilat!',
    rules: 'JANGAN tap sebelum hijau — kepagian kena penalti -150 dan terkunci ronde itu. 5 ronde, refleks tercepat menang.',
    controller: { buttons: ['TAP!'] },
    create: createReaction, step: stepReaction,
  },
  {
    id: 'laut', name: 'Perang Laut', cat: 'Duel', players: [2, 2],
    desc: 'Susun armada diam-diam di HP, lalu tebak & tembak kapal lawan. Khusus mode Remote / HP-HP.',
    rules: 'Grid 8x8, armada 4+3+3+2. Susun kapal di HP sendiri (tap / Putar / Acak), pencet SIAP. Giliran menembak 1 sel; KENA boleh nembak lagi. Tenggelamkan semua kapal lawan buat menang (+300).',
    controller: { board: true },
    serverOnly: true, // wajib server-authoritative (remote / HP-HP), tidak ada mode lokal
    create: createLaut, step: stepLaut,
  },
];

export const gameMeta = (id) => GAMES.find(g => g.id === id) || GAMES[0];

export function createGame(id, players, opts = {}) {
  const g = gameMeta(id);
  return g.create(players, opts);
}

export function stepGame(state, inputs, dt) {
  const g = gameMeta(state.game);
  return g.step(state, inputs, dt);
}

// Salinan state yang aman dikirim ke HP pemain (jawaban kuis disembunyikan
// selama fase soal, ditampilkan saat reveal).
export function sanitizeState(state) {
  if (!state) return state;
  if (state.game === 'laut') return lautSanitizeFor(state, null); // versi penonton: tanpa posisi kapal utuh
  if (state.game !== 'quiz') return state;
  const copy = JSON.parse(JSON.stringify(state));
  // Jawaban benar tidak pernah dikirim ke HP (host menerima state penuh).
  // Jawaban soal aktif saat reveal tersedia lewat copy.lastCorrect.
  copy.questions = copy.questions.map(qq => ({ q: qq.q, options: qq.options }));
  return copy;
}

// Sanitasi per pemain: Perang Laut disaring per pemain (kapal lawan yang
// belum tenggelam tidak pernah terkirim); game lain sama seperti sanitizeState.
export function sanitizeStateFor(state, playerId) {
  if (!state) return state;
  if (state.game === 'laut') return lautSanitizeFor(state, playerId);
  return sanitizeState(state);
}
