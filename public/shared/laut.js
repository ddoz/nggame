// ============================================================
// PERANG LAUT (Battleship) — modul murni, TANPA DOM.
// Dipakai server (authoritative) untuk mode REMOTE & HP-HP.
// Grid 8x8, armada [4,3,3,2] (total 12 sel), 2 pemain, turn-based.
//
// Aksi pemain (lewat pesan WS {type:'action', action, ...}):
//   {action:'place', ships:[[[x,y],...], ...]}  — kirim SELURUH susunan
//        saat ini (boleh parsial selama fase placement, divalidasi server)
//   {action:'ready'}                             — kunci susunan (harus lengkap)
//   {action:'shoot', x, y}                       — tembak 1 sel grid lawan;
//        KENA boleh menembak lagi, meleset giliran pindah.
//
// SANITASI (sanitizeFor): state untuk pemain HANYA berisi grid kapalnya
// sendiri, tembakannya sendiri, tembakan lawan ke dirinya, dan kapal
// lawan yang SUDAH tenggelam. Posisi kapal lawan yang belum tenggelam
// tidak pernah meninggalkan server. Versi penonton (viewerId null /
// bukan pemain) juga tidak memuat posisi kapal yang belum tenggelam.
// ============================================================

export const LAUT_SIZE = 8;
export const LAUT_SIZES = [4, 3, 3, 2];
export const LAUT_TOTAL = LAUT_SIZES.reduce((a, b) => a + b, 0); // 12

const inBounds = (x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < LAUT_SIZE && y >= 0 && y < LAUT_SIZE;
const key = (x, y) => `${x},${y}`;

// Validasi susunan kapal. complete=true -> harus armada lengkap persis.
// Mengembalikan {ok, ships} dengan ships ternormalisasi
// [{cells:[[x,y]...], hits:[bool...]}], atau {ok:false, error}.
export function validatePlacement(rawShips, complete = false) {
  if (!Array.isArray(rawShips)) return { ok: false, error: 'Format kapal salah.' };
  if (complete && rawShips.length !== LAUT_SIZES.length) return { ok: false, error: `Harus tepat ${LAUT_SIZES.length} kapal.` };
  if (rawShips.length > LAUT_SIZES.length) return { ok: false, error: 'Kapal kebanyakan.' };
  const remaining = [...LAUT_SIZES];
  const used = new Set();
  const ships = [];
  for (const raw of rawShips) {
    if (!Array.isArray(raw) || raw.length < 2) return { ok: false, error: 'Kapal minimal panjang 2.' };
    const li = remaining.indexOf(raw.length);
    if (li === -1) return { ok: false, error: `Tidak ada kapal sepanjang ${raw.length} yang tersisa.` };
    remaining.splice(li, 1);
    const cells = [];
    for (const c of raw) {
      if (!Array.isArray(c) || c.length !== 2 || !inBounds(c[0], c[1])) return { ok: false, error: 'Ada sel kapal di luar grid.' };
      const k = key(c[0], c[1]);
      if (used.has(k)) return { ok: false, error: 'Kapal tumpang tindih.' };
      used.add(k);
      cells.push([c[0], c[1]]);
    }
    // Harus garis lurus (horizontal / vertikal) dan rapat (tanpa lompatan).
    const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
    const horiz = ys.every(y => y === ys[0]);
    const vert = xs.every(x => x === xs[0]);
    if (!horiz && !vert) return { ok: false, error: 'Kapal harus lurus (horizontal / vertikal).' };
    const axis = (horiz ? xs : ys).slice().sort((a, b) => a - b);
    for (let i = 1; i < axis.length; i++) if (axis[i] !== axis[i - 1] + 1) return { ok: false, error: 'Sel kapal harus berurutan rapat.' };
    ships.push({ cells, hits: cells.map(() => false) });
  }
  if (complete && remaining.length) return { ok: false, error: 'Armada belum lengkap.' };
  return { ok: true, ships };
}

const shipSunk = (ship) => ship.hits.every(h => h);
const fleetSunk = (ships) => ships.length === LAUT_SIZES.length && ships.every(shipSunk);

export function createLaut(players, opts = {}) {
  const [a, b] = players;
  return {
    game: 'laut', t: 0,
    phase: 'placement', // 'placement' -> 'battle' -> 'done'
    size: LAUT_SIZE, sizes: [...LAUT_SIZES],
    order: [a.id, b.id],
    turn: null,
    fleets: { [a.id]: { ships: [], ready: false }, [b.id]: { ships: [], ready: false } },
    shots: { [a.id]: [], [b.id]: [] }, // tembakan OLEH pemain: {x, y, result, size?}
    playerInfo: Object.fromEntries(players.map(p => [p.id, { name: p.name, color: p.color }])),
    scores: Object.fromEntries(players.map(p => [p.id, 0])),
    finished: false, winnerId: null, label: '',
  };
}

// Perang Laut tidak punya timer — step() no-op (state berubah via aksi).
export function stepLaut(state) { return state; }

const otherId = (state, pid) => state.order.find(id => id !== pid);

// Terapkan satu aksi pemain. Mengembalikan {ok:true} atau {ok:false, error}.
export function applyLautAction(state, playerId, msg) {
  if (!state || state.game !== 'laut' || state.finished) return { ok: false, error: 'Game tidak aktif.' };
  if (!state.fleets[playerId]) return { ok: false, error: 'Bukan pemain di game ini.' };
  const fleet = state.fleets[playerId];

  if (msg.action === 'place') {
    if (state.phase !== 'placement') return { ok: false, error: 'Fase susun kapal sudah lewat.' };
    if (fleet.ready) return { ok: false, error: 'Susunan sudah dikunci (SIAP).' };
    const v = validatePlacement(msg.ships, false);
    if (!v.ok) return v;
    fleet.ships = v.ships;
    return { ok: true };
  }

  if (msg.action === 'ready') {
    if (state.phase !== 'placement') return { ok: false, error: 'Fase susun kapal sudah lewat.' };
    const v = validatePlacement(fleet.ships.map(s => s.cells), true);
    if (!v.ok) return { ok: false, error: 'Susunan belum lengkap: ' + v.error };
    fleet.ready = true;
    const opp = state.fleets[otherId(state, playerId)];
    if (opp.ready) { state.phase = 'battle'; state.turn = state.order[0]; }
    return { ok: true };
  }

  if (msg.action === 'shoot') {
    if (state.phase !== 'battle') return { ok: false, error: 'Belum fase tembak.' };
    if (state.turn !== playerId) return { ok: false, error: 'Bukan giliranmu.' };
    const { x, y } = msg;
    if (!inBounds(x, y)) return { ok: false, error: 'Sel di luar grid.' };
    if (state.shots[playerId].some(s => s.x === x && s.y === y)) return { ok: false, error: 'Sel itu sudah ditembak.' };
    const oppId = otherId(state, playerId);
    const oppFleet = state.fleets[oppId];
    let result = 'miss', sunkSize = 0;
    for (const ship of oppFleet.ships) {
      const ci = ship.cells.findIndex(([cx, cy]) => cx === x && cy === y);
      if (ci !== -1) {
        ship.hits[ci] = true;
        result = shipSunk(ship) ? 'sunk' : 'hit';
        if (result === 'sunk') sunkSize = ship.cells.length;
        break;
      }
    }
    const shot = { x, y, result };
    if (sunkSize) shot.size = sunkSize;
    state.shots[playerId].push(shot);
    if (result === 'miss') state.turn = oppId; // KENA = tembak lagi, giliran tetap
    if (fleetSunk(oppFleet.ships)) {
      state.finished = true; state.phase = 'done'; state.turn = null;
      state.winnerId = playerId;
      const loserHits = state.shots[oppId].filter(s => s.result !== 'miss').length;
      state.scores[playerId] = 300;
      state.scores[oppId] = loserHits * 10;
      state.label = `${state.playerInfo[playerId].name} memenangkan Perang Laut!`;
    }
    return { ok: true };
  }

  return { ok: false, error: 'Aksi tidak dikenal.' };
}

// ---------- Sanitasi per penonton ----------
function publicShip(ship) { return { cells: ship.cells.map(c => [...c]), size: ship.cells.length }; }

export function sanitizeFor(state, viewerId) {
  if (!state || state.game !== 'laut') return state;
  const base = {
    game: 'laut', phase: state.phase, size: state.size, sizes: [...state.sizes],
    turn: state.turn, finished: state.finished, winnerId: state.winnerId,
    label: state.label, scores: { ...state.scores }, playerInfo: state.playerInfo,
    order: [...state.order],
  };
  const isPlayer = viewerId && state.fleets[viewerId];
  if (!isPlayer) {
    // Penonton (layar host / publik): per pemain hanya tembakannya,
    // tembakan yang masuk ke gridnya, dan kapalnya yang SUDAH tenggelam.
    base.view = 'spectator';
    base.boards = state.order.map(pid => {
      const oppId = otherId(state, pid);
      return {
        id: pid,
        ready: state.fleets[pid].ready,
        placed: state.fleets[pid].ships.reduce((n, s) => n + s.cells.length, 0),
        shots: state.shots[pid].map(s => ({ ...s })),
        incoming: state.shots[oppId].map(s => ({ ...s })),
        sunkOwn: state.fleets[pid].ships.filter(shipSunk).map(publicShip),
      };
    });
    return base;
  }
  const oppId = otherId(state, viewerId);
  base.view = 'player';
  base.me = viewerId;
  base.opp = oppId;
  base.myReady = state.fleets[viewerId].ready;
  base.oppReady = state.fleets[oppId].ready;
  base.myShips = state.fleets[viewerId].ships.map(s => ({ cells: s.cells.map(c => [...c]), hits: [...s.hits], sunk: shipSunk(s) }));
  base.myShots = state.shots[viewerId].map(s => ({ ...s }));
  base.incoming = state.shots[oppId].map(s => ({ ...s }));
  base.oppSunk = state.fleets[oppId].ships.filter(shipSunk).map(publicShip);
  return base;
}
