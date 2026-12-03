# NGGame — MVP

Platform party game di browser, mirip GameBareng tapi **remote-first**.
Satu layar host (laptop/TV), HP tiap pemain jadi controller lewat QR / kode room 6 karakter. Tanpa install, tanpa akun — cukup nickname. 2–8 pemain. Bisa juga **tanpa layar host sama sekali (mode HP-HP)**: semua main dari HP masing-masing, cocok buat main online jarak jauh.

## Cara jalan

```bash
npm install
npm start          # http://localhost:3100  (override: PORT=8080 npm start)
npm test           # e2e (port 3101) + test HP-HP/Perang Laut (port 3102)
```

### Docker (port 3057)

```bash
docker compose up -d --build     # jalan di http://localhost:3057
docker compose logs -f           # lihat log
docker compose down              # berhenti
```

Tanpa compose:

```bash
docker build -t nggame .
docker run -d --name nggame -p 3057:3057 nggame
```

Di dalam container aplikasi mendengarkan port **3057** (`ENV PORT=3057`, `EXPOSE 3057`); di luar Docker default-nya tetap 3100. Healthcheck container memanggil `GET /api/health`. Di belakang reverse proxy (nginx dsb.), arahkan upstream ke `127.0.0.1:3057` dan jangan lupa header Upgrade untuk WebSocket.

Cara main (mode host):
1. Di laptop/TV klik **Bikin room** → muncul QR + kode room.
2. Teman scan QR (atau buka link `/?room=KODE`, atau ketik kode) di HP, isi nama panggilan.
3. Host pilih game + mode, klik **Mulai ronde** (aktif kalau ≥2 pemain).
4. Selesai ronde → layar hasil + **skor kejuaraan antar-ronde** (akumulasi poin lintas ronde). Rematch atau balik ke lobby.

Cara main (mode HP-HP, tanpa host):
1. Di HP klik **Main HP-HP**, isi nama → kamu jadi **owner** room sekaligus pemain.
2. Bagikan kode room / link ke teman; teman gabung dari HP-nya (dari kota mana pun).
3. Owner memilih game & menekan **Mulai ronde** dari panel owner di HP-nya. Semua layar game tampil penuh di HP masing-masing.
4. Owner putus di lobby? Kepemilikan otomatis pindah ke pemain tertua berikutnya. Ronde yang sedang jalan tidak mati — simulasinya di server.

## Arsitektur: Hybrid Authority

Pembeda utama dari GameBareng (yang murni host-authoritative):

| | Mode LOKAL | Mode REMOTE | Mode HP-HP (hostless) |
|---|---|---|---|
| Simulasi jalan di | Browser host | Server Node | Server Node |
| Server berperan | Relay saja: teruskan `input`/`pick` HP → host; host kirim `result` sendiri | Simulasi penuh: `stepGame` 40x/detik, broadcast `state` ~20x/detik | Sama seperti remote, **tanpa koneksi host**; pemain pertama = **owner** (klaim pakai token `POST /api/create` lewat `?owner=1&token=`) |
| Layar game | TV/laptop host | TV host **+ mini-view** di HP | **Render penuh di tiap HP** (canvas untuk game real-time, grid DOM untuk Perang Laut) |
| Yang mulai ronde | Host | Host | Owner (dari HP) |
| Cocok untuk | 1 ruangan, latency terkecil, server murah | Beda kota / LDR dengan layar bersama | Main online jarak jauh murni HP-vs-HP, game turn-based & informasi rahasia |

Logika game dipakai bersama oleh browser dan server (`public/shared/games.js`, murni tanpa DOM), jadi game yang sama bisa jalan di kedua mode tanpa duplikasi.

### Skor kejuaraan
Setiap result ronde (`state.scores`) ditambahkan server ke `championship` per pemain — berlaku di kedua mode (di mode lokal server menerima laporan result dari host). Ditampilkan di lobby dan layar hasil.

## Struktur folder

```
server.js                  HTTP static + API + WebSocket + room manager + loop mode remote
public/
  index.html               Satu halaman: landing, host view, controller HP
  style.css
  app.js                   Client host & controller (koneksi, reconnect, joystick, controller generator)
  draw.js                  Render Canvas host (layar besar) + mini-view HP
  shared/
    games.js               SDK game bersama: meta, create(), step(), bank soal, sanitizeState()/sanitizeStateFor()
    laut.js                Perang Laut: create/step (no-op), applyLautAction(), validatePlacement(), sanitizeFor()
test/
  e2e.mjs                  Test end-to-end (host + 2 bot pemain, semua game x mode remote, relay lokal, rejoin)
  hphp.mjs                 Test mode HP-HP + Perang Laut (owner, sanitasi state, owner pindah)
```

## Protokol WebSocket (JSON)

Koneksi: `WS /ws/:roomId?host=1|0&name=&token=&rejoin=` — untuk owner HP-HP tambahkan `&owner=1&token=<token room>`.
Buat room: `POST /api/create` → `{ id, token }` · QR: `GET /api/qr/:roomId` (SVG)

| Pesan | Arah | Isi |
|---|---|---|
| `welcome` | server → client | `id`, `key` (rejoin key pemain) / `isHost`; untuk owner juga `owner:true, hostless:true` |
| `roster` | server → semua | daftar pemain, `phase`, `game`, `mode`, `championship`, `ownerId`, `hostless` |
| `select` | host / owner → server | `{game, mode}` pilihan ronde (game `serverOnly` & room hostless selalu dipaksa `remote`) |
| `start` | host / owner → server → semua | mulai ronde (boleh kirim `timeScale`/`options` — dipakai test) |
| `input` | pemain → (relay ke host / server) | `{x, y, dash, hold}` joystick + tombol |
| `pick` | pemain → (relay ke host / server) | `{value}` pilihan A–D / tap refleks |
| `action` | pemain → server | aksi game turn-based: Perang Laut `{action:'place'\|'ready'\|'shoot', ...}` |
| `state` | server → host & HP (remote/HP-HP) | state penuh (host, kecuali Perang Laut = versi penonton) / tersanitasi **per pemain** (HP) |
| `result` | server → semua (remote) · host → server → semua (lokal) | `winner`, `label`, `scores`, `championship` |
| `react` | pemain → semua | emoji reaksi |
| `reset` | host / owner → semua | kembali ke lobby |
| `kick` / `close` | host (kick juga owner) → server | keluarkan pemain / tutup room |
| `ping` | server → semua (tiap 4 dtk) | client watchdog: >10 dtk senyap → reconnect |
| `hostaway` | server → pemain | host putus (room dipertahankan, host bisa resume dari sessionStorage) |

Ketahanan koneksi: pemain reconnect otomatis pakai **rejoin key** (id & skor dipertahankan, entri pemain disimpan 60 detik setelah putus); host reconnect pakai token dari `sessionStorage`. Controller HP mengunci zoom dan meminta **Wake Lock** agar layar tidak tidur.

## Game yang tersedia (4)

1. **Dorong-dorongan!** (`push`, Arena) — pulau lingkaran menyusut mulai detik 20, joystick gerak, TAP tombol = dash, TAHAN–lepas = seruduk charge + efek area, tabrakan saling dorong, terakhir berdiri menang (300 poin), 90 detik.
2. **Kuis Cepat** (`quiz`, Adu Otak) — 10 soal umum Indonesia (bank soal di `shared/games.js`), soal di host, HP = tombol A–D, 15 detik/soal, benar +100, bonus tercepat +50.
3. **Jangan Dulu!** (`reaction`, Refleks) — tunggu hijau lalu tap; tap kepagian −150 & terkunci ronde itu; 5 ronde, poin menurun per urutan & waktu reaksi.
4. **Perang Laut** (`laut`, Duel, 2 pemain, **khusus Remote / HP-HP** — wajib server-authoritative) — Battleship grid 8×8, armada 4+3+3+2 (12 sel). Fase *placement*: susun kapal di HP sendiri (pilih ukuran → tap grid, tombol **Putar**, **Acak**, **Reset**, lalu **SIAP**; tap kapal terpasang buat mengangkatnya lagi). Fase *battle*: bergantian menembak 1 sel grid lawan, **KENA = boleh menembak lagi**; kapal tenggelam diumumkan ukurannya. Menang = semua kapal lawan tenggelam, **+300 poin** kejuaraan (kalah dapat 10/tembakan kena). Posisi kapal bersifat **rahasia**: server hanya mengirim ke tiap pemain grid kapalnya sendiri, tembakannya, tembakan lawan ke dirinya, dan kapal lawan yang sudah tenggelam — posisi kapal lawan yang belum tenggelam tidak pernah ada di payload siapa pun (termasuk layar host/penonton). Logika di `public/shared/laut.js` (`applyLautAction` + `sanitizeFor`), terverifikasi oleh assert sanitasi di `test/hphp.mjs`.

## Cara menambah game baru

1. Di `public/shared/games.js`: tulis `createX(players, opts)` dan `stepX(state, inputs, dt)` (murni, state JSON-serializable, set `state.finished`, `state.winnerId`, `state.label`, `state.scores`), lalu daftarkan di array `GAMES` dengan `meta.controller` yang benar (`stick` / `buttons` / `choices` / `hold`).
2. Di `public/draw.js`: tambah fungsi render host + mini (cabang di `drawGame`/`drawMini`).
3. Selesai — picker host, controller HP (digenerate dari `meta.controller`), kedua mode, dan skor kejuaraan bekerja otomatis. Tambahkan kasusnya ke `test/e2e.mjs` bila ingin terverifikasi.
4. Game turn-based / informasi rahasia (pola Perang Laut): taruh logika di modul shared terpisah, beri `serverOnly: true` di meta, sediakan `apply<Name>Action(state, playerId, msg)` + `sanitizeFor(state, viewerId)`, dan route pesan `{type:'action'}` di `server.js`. Wajib ada assert sanitasi di test — state per pemain tidak boleh memuat informasi privat lawan.

## TODO lanjutan

- **MessagePack / protokol biner** untuk pesan `input`/`state` (sekarang JSON — cukup untuk MVP, payload masih kecil).
- **Redis pub/sub + sticky room** untuk scaling multi-instance server (sekarang semua room di memori 1 proses).
- **Host migration penuh**: sekarang host putus = room bertahan & host bisa resume, tapi ronde lokal yang sedang jalan hilang; target: state lobby/ronde diambil alih server atau pemain tertua.
- **Client prediction** untuk joystick di mode remote (sekarang render murni dari broadcast 20 Hz).
- **B2B / event**: room white-label, bank soal custom untuk kuis kantor/sekolah, mode turnamen bracket.
- Rate-limit & moderasi nama panggilan, room cleanup terjadwal, statistik/leaderboard persisten (DB).
- PWA (manifest + service worker) dan dukungan Chromecast untuk layar host.

## Deploy ke VPS (biar bisa dimainkan dari HP)

Server lokal (`localhost:3100`) tidak bisa dibuka dari HP. Deploy ke VPS:

```bash
# 1. Dari Mac, kirim kode ke VPS (ganti IP & path sesuai VPS)
rsync -avz --exclude node_modules --exclude server.log . root@IP-VPS:/opt/nggame/

# 2. Di VPS (terminal sendiri — SSH dari VM ini ke VPS tidak bisa)
cd /opt/nggame
sudo bash deploy/install.sh nggame.contoh.id   # ganti dengan subdomain asli
#    tanpa domain: sudo bash deploy/install.sh     (akses via http://IP-VPS:3100)

# 3. Cek
systemctl status nggame
curl http://127.0.0.1:3100/api/health
```

Yang disiapkan `deploy/` (sudah dicek sintaksnya): `install.sh` (Node 20 + `npm ci` + systemd + nginx + certbot), `nggame.service`, template `nginx-nggame.conf` (proxy + header Upgrade WebSocket + timeout 1 jam). Catatan: DNS subdomain harus sudah mengarah ke IP VPS sebelum certbot dijalankan; update kode = rsync ulang + `systemctl restart nggame`.
