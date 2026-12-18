'use strict';
/* BRINGAS RENDER — logika murni (port dari ffmpeg_utils.py v1.3.1).
 * Tanpa fs/spawn di sini supaya gampang dites. */

function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* Urutan audio folder: pin dulu persis urutan user menekan Pin,
 * sisanya acak (random ON) atau alfabet (random OFF). */
function orderAudioFiles(files, pins, random, rng = Math.random) {
  const pinSet = new Set(pins);
  const pinned = pins.filter((p) => files.includes(p));
  const rest = files.filter((f) => !pinSet.has(f));
  const orderedRest = random ? shuffle(rest, rng) : rest.slice().sort((a, b) => a.localeCompare(b));
  return [...pinned, ...orderedRest];
}

/* Pilih N lagu acak: pin selalu dipertahankan di depan (pin menang
 * atas jumlah), sisa slot diisi sampel acak dari yang tidak di-pin.
 * count kosong/0/>= total = semua lagu. */
function pickRandomSongs(files, pins, count, rng = Math.random) {
  if (!count || count <= 0 || count >= files.length) return files.slice();
  const pinSet = new Set(pins);
  const pinned = pins.filter((p) => files.includes(p));
  if (count <= pinned.length) return pinned.slice();
  const rest = files.filter((f) => !pinSet.has(f));
  const picked = shuffle(rest, rng).slice(0, count - pinned.length);
  const keep = new Set([...pinned, ...picked]);
  // Pertahankan urutan list asal untuk yang terpilih.
  return files.filter((f) => keep.has(f));
}

/* Gabung daftar file (multi-folder): urutan dipertahankan, duplikat
 * dilewati, file yang dihapus user sesi ini tidak balik lagi. */
function mergeFileLists(existing, incoming, deleted) {
  const seen = new Set(existing);
  const out = existing.slice();
  for (const f of incoming) {
    if (seen.has(f)) continue;
    if (deleted && deleted.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
}

/* Timestamp chapters YouTube: M:SS, atau H:MM:SS kalau >= 1 jam. */
function formatTimestamp(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

function chapterTitle(filename) {
  const base = String(filename).split(/[\\/]/).pop() || '';
  return base.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
}

/* entries: [{file, duration}] urutan render final.
 * offsetSec: geser semua chapters (dipakai saat audio intro dipakai,
 * musik mulai setelah intro). */
function buildChaptersText(entries, offsetSec = 0) {
  const lines = [];
  let t = offsetSec;
  for (const e of entries) {
    lines.push(`${formatTimestamp(t)} ${chapterTitle(e.file)}`);
    t += e.duration || 0;
  }
  return lines.join('\n') + '\n';
}

function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '') || 'Hasil Render';
}

function autoOutputName(videoName, audioName, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  const v = sanitizeFilename(String(videoName || 'video').replace(/\.[^.]+$/, ''));
  const a = sanitizeFilename(String(audioName || 'audio').replace(/\.[^.]+$/, ''));
  return sanitizeFilename(`${v} ${a} ${stamp}`);
}

/* Nama output tidak pernah menimpa: name.mp4, name (1).mp4, dst.
 * exists: fungsi cek keberadaan path (di-inject biar bisa dites). */
function uniqueOutputPath(dir, baseName, ext, exists) {
  const join = (n) => (dir.endsWith('/') || dir.endsWith('\\') ? dir + n : `${dir}/${n}`);
  let candidate = join(`${baseName}${ext}`);
  let i = 1;
  while (exists(candidate)) {
    candidate = join(`${baseName} (${i})${ext}`);
    i++;
  }
  return candidate;
}

/* Pilih klip video folder sampai menutup targetDuration: acak tiap
 * putaran, duplikat kalau stok kurang, berhenti begitu cukup
 * (pemotongan akhir dilakukan ffmpeg -t). Klip yang durasinya tidak
 * terbaca dihitung 1 detik, bukan dilewati. */
function pickVideoClips(clips, targetDuration, rng = Math.random) {
  if (!clips.length || targetDuration <= 0) return [];
  const picked = [];
  let covered = 0;
  let guard = 0;
  while (covered < targetDuration && guard < 100000) {
    for (const clip of shuffle(clips, rng)) {
      picked.push(clip.path);
      covered += clip.duration > 0 ? clip.duration : 1;
      if (covered >= targetDuration) break;
    }
    guard++;
  }
  return picked;
}

/* Estimasi ukuran output (byte) buat tampilan antrean. */
function estimateTaskBytes(durationSec, videoBitrateBps, audioBitrateBps) {
  const v = videoBitrateBps > 0 ? videoBitrateBps : 8000000;
  const a = audioBitrateBps > 0 ? audioBitrateBps : 320000;
  return Math.round(((v + a) / 8) * Math.max(0, durationSec));
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

module.exports = {
  shuffle,
  orderAudioFiles,
  pickRandomSongs,
  mergeFileLists,
  formatTimestamp,
  chapterTitle,
  buildChaptersText,
  sanitizeFilename,
  autoOutputName,
  uniqueOutputPath,
  pickVideoClips,
  estimateTaskBytes,
  formatBytes,
  formatDuration,
};
