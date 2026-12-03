# MainBareng — MVP

Platform party game di browser, mirip GameBareng tapi **remote-first**.
Satu layar host (laptop/TV), HP tiap pemain jadi controller lewat QR / kode room 6 karakter. Tanpa install, tanpa akun — cukup nickname. 2–8 pemain.

## Cara jalan

```bash
npm install
npm start          # http://localhost:3100  (override: PORT=8080 npm start)
npm test           # e2e test (server test terpisah di port 3101)
```

Cara main:
1. Di laptop/TV klik **Bikin room** → muncul QR + kode room.
2. Teman scan QR (atau buka link `/?room=KODE`, atau ketik kode) di HP, isi nama panggilan.
3. Host pilih game + mode, klik **Mulai ronde** (aktif kalau ≥2 pemain).
4. Selesai ronde → layar hasil + **skor kejuaraan antar-ronde** (akumulasi poin lintas ronde). Rematch atau balik ke lobby.

## Arsitektur: Hybrid Authority

Pembeda utama dari GameBareng (yang murni host-authoritative):

| | Mode LOKAL | Mode REMOTE |
|---|---|---|
| Simulasi jalan di | Browser host | Server Node |
| Server berperan | Relay saja: teruskan `input`/`pick` HP → host; host kirim `result` sendiri | Simulasi penuh: `stepGame` 40x/detik, broadcast `state` ~20x/detik |
| HP pemain | Cuma controller (lihat layar host) | Controller **+ mini-view canvas** yang me-render state broadcast (jawaban kuis disanitasi server) — pemain jarak jauh bisa main tanpa share screen |
| Cocok untuk | 1 ruangan, latency terkecil, server murah | Beda kota / LDR, latency adil (tidak ada yang diuntungkan jadi host) |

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
    games.js               SDK game bersama: meta, create(), step(), bank soal, sanitizeState()
test/
  e2e.mjs                  Test end-to-end (host + 2 bot pemain, semua game x mode remote, relay lokal, rejoin)
```

## Protokol WebSocket (JSON)

Koneksi: `WS /ws/:roomId?host=1|0&name=&token=&rejoin=`
Buat room: `POST /api/create` → `{ id, token }` · QR: `GET /api/qr/:roomId` (SVG)

| Pesan | Arah | Isi |
|---|---|---|
| `welcome` | server → client | `id`, `key` (rejoin key pemain) / `isHost` |
| `roster` | server → semua | daftar pemain, `phase`, `game`, `mode`, `championship` |
| `select` | host → server | `{game, mode}` pilihan ronde |
| `start` | host → server → semua | mulai ronde (host boleh kirim `timeScale`/`options` — dipakai test) |
| `input` | pemain → (relay ke host / server) | `{x, y, dash, hold}` joystick + tombol |
| `pick` | pemain → (relay ke host / server) | `{value}` pilihan A–D / tap refleks |
| `state` | server → host & HP (remote) | state game penuh (host) / tersanitasi (HP) |
| `result` | server → semua (remote) · host → server → semua (lokal) | `winner`, `label`, `scores`, `championship` |
| `react` | pemain → semua | emoji reaksi |
| `reset` | host → semua | kembali ke lobby |
| `kick` / `close` | host → server | keluarkan pemain / tutup room |
| `ping` | server → semua (tiap 4 dtk) | client watchdog: >10 dtk senyap → reconnect |
| `hostaway` | server → pemain | host putus (room dipertahankan, host bisa resume dari sessionStorage) |

Ketahanan koneksi: pemain reconnect otomatis pakai **rejoin key** (id & skor dipertahankan, entri pemain disimpan 60 detik setelah putus); host reconnect pakai token dari `sessionStorage`. Controller HP mengunci zoom dan meminta **Wake Lock** agar layar tidak tidur.

## Game yang tersedia (3 arketipe)

1. **Dorong-dorongan!** (`push`, Arena) — pulau lingkaran menyusut mulai detik 20, joystick gerak, TAP tombol = dash, TAHAN–lepas = seruduk charge + efek area, tabrakan saling dorong, terakhir berdiri menang (300 poin), 90 detik.
2. **Kuis Cepat** (`quiz`, Adu Otak) — 10 soal umum Indonesia (bank soal di `shared/games.js`), soal di host, HP = tombol A–D, 15 detik/soal, benar +100, bonus tercepat +50.
3. **Jangan Dulu!** (`reaction`, Refleks) — tunggu hijau lalu tap; tap kepagian −150 & terkunci ronde itu; 5 ronde, poin menurun per urutan & waktu reaksi.

## Cara menambah game baru

1. Di `public/shared/games.js`: tulis `createX(players, opts)` dan `stepX(state, inputs, dt)` (murni, state JSON-serializable, set `state.finished`, `state.winnerId`, `state.label`, `state.scores`), lalu daftarkan di array `GAMES` dengan `meta.controller` yang benar (`stick` / `buttons` / `choices` / `hold`).
2. Di `public/draw.js`: tambah fungsi render host + mini (cabang di `drawGame`/`drawMini`).
3. Selesai — picker host, controller HP (digenerate dari `meta.controller`), kedua mode, dan skor kejuaraan bekerja otomatis. Tambahkan kasusnya ke `test/e2e.mjs` bila ingin terverifikasi.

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
rsync -avz --exclude node_modules --exclude server.log . root@IP-VPS:/opt/mainbareng/

# 2. Di VPS (terminal sendiri — SSH dari VM ini ke VPS tidak bisa)
cd /opt/mainbareng
sudo bash deploy/install.sh mainbareng.contoh.id   # ganti dengan subdomain asli
#    tanpa domain: sudo bash deploy/install.sh     (akses via http://IP-VPS:3100)

# 3. Cek
systemctl status mainbareng
curl http://127.0.0.1:3100/api/health
```

Yang disiapkan `deploy/` (sudah dicek sintaksnya): `install.sh` (Node 20 + `npm ci` + systemd + nginx + certbot), `mainbareng.service`, template `nginx-mainbareng.conf` (proxy + header Upgrade WebSocket + timeout 1 jam). Catatan: DNS subdomain harus sudah mengarah ke IP VPS sebelum certbot dijalankan; update kode = rsync ulang + `systemctl restart mainbareng`.
