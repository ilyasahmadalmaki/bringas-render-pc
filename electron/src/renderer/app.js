'use strict';
/* BRINGAS RENDER v2 — renderer.
 * Standar: pesanan Apple. Rapi, bersih, mewah, profesional.
 * Form tidak pernah kekunci selagi render jalan: user bisa setting
 * projek berikutnya dan menambahkannya ke antrean kapan saja. */

/* ---------- api (fallback mock untuk QC di browser biasa) ---------- */
const api = window.api || {
  info: async () => ({ version: '2.0.0', ffmpegReady: true }),
  pick: async () => [],
  listAudio: async () => [],
  listVideo: async () => ({ count: 0, totalDuration: 0, files: [] }),
  probe: async () => ({ duration: 0, video: null, audio: null, formatBitrate: 0 }),
  isDirectory: async () => false,
  queueAdd: async () => ({ id: 'mock', outputPath: '' }),
  queueStart: async () => true, queueCancelCurrent: async () => true,
  queueRemove: async () => true, queueMove: async () => true,
  queueClearWaiting: async () => true, queueClearFinished: async () => true,
  queueSetAutoShutdown: async () => true,
  queueSnapshot: async () => ({ running: false, autoShutdown: false, tasks: [], totalEstimateBytes: 0 }),
  shutdownCancel: async () => true,
  openPath: async () => '', showItem: async () => true,
  getPathForFile: (f) => f.path || f.name,
  onQueueUpdate: () => {}, onLog: () => {}, onShutdownCountdown: () => {},
};

/* ---------- helper murni (selaras lib/logic.js) ---------- */
const $ = (id) => document.getElementById(id);
const basename = (p) => String(p || '').split(/[\\/]/).pop() || '';
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function formatDuration(sec) {
  const t = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${mb.toFixed(mb < 10 ? 1 : 0)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

/* ---------- state ---------- */
const state = {
  videoMode: 'file', videoPath: '', videoInfo: '',
  introPath: '', introDur: 0,
  audioMode: 'folder', audioPath: '', audioDur: 0,
  audioFiles: [],           // [{path, name, duration}]
  pins: [],                 // path, urutan pin
  deleted: new Set(),       // dihapus dari list sesi ini
  folders: [],              // folder audio yang pernah ditambah
  selected: new Set(),      // path terpilih di list
  outputDir: '',
};

/* ---------- tema + glass ---------- */
function applySettings() {
  const theme = localStorage.getItem('br-theme') || 'dark';
  const alphaPct = Number(localStorage.getItem('br-glass-transparency') ?? 75);
  const blur = Number(localStorage.getItem('br-glass-blur') ?? 20);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty('--glass-alpha', String(1 - alphaPct / 100));
  document.documentElement.style.setProperty('--glass-blur', `${blur}px`);
  $('glass-alpha').value = alphaPct;
  $('glass-alpha-val').textContent = `${alphaPct}%`;
  $('glass-blur').value = blur;
  $('glass-blur-val').textContent = `${blur}px`;
  $('theme-light').checked = theme === 'light';
}
$('glass-alpha').addEventListener('input', (e) => {
  localStorage.setItem('br-glass-transparency', e.target.value);
  applySettings();
});
$('glass-blur').addEventListener('input', (e) => {
  localStorage.setItem('br-glass-blur', e.target.value);
  applySettings();
});
$('theme-light').addEventListener('change', (e) => {
  localStorage.setItem('br-theme', e.target.checked ? 'light' : 'dark');
  applySettings();
});
$('theme-btn').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme;
  localStorage.setItem('br-theme', cur === 'dark' ? 'light' : 'dark');
  applySettings();
});

/* ---------- tab ---------- */
document.querySelectorAll('#menu .menu-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#menu .menu-item').forEach((b) => b.classList.toggle('is-active', b === btn));
    document.querySelectorAll('.view').forEach((v) =>
      v.classList.toggle('is-active', v.id === `view-${btn.dataset.view}`));
  });
});
function gotoView(name) {
  document.querySelector(`#menu .menu-item[data-view="${name}"]`).click();
}

/* ---------- segmented ---------- */
function segmented(id, onChange) {
  const el = $(id);
  el.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === btn));
      onChange(btn.dataset.mode);
    });
  });
}
segmented('video-mode', (mode) => {
  state.videoMode = mode;
  state.videoPath = '';
  $('video-path').value = '';
  $('video-drop-text').textContent = mode === 'file'
    ? 'Seret file video ke sini, atau klik untuk pilih'
    : 'Seret folder video ke sini, atau klik untuk pilih';
  $('video-drop-sub').textContent = mode === 'file'
    ? 'Video seamless loop, mode copy, tidak di-re-encode'
    : 'Semua klip diambil, diacak, di-loop mengikuti audio';
});
segmented('audio-mode', (mode) => {
  state.audioMode = mode;
  $('audio-file-pane').hidden = mode !== 'file';
  $('audio-folder-pane').hidden = mode !== 'folder';
});

/* ---------- dropzone ---------- */
function dropzone(id, onPaths) {
  const el = $(id);
  el.addEventListener('click', () => onPaths(null)); // null = browse
  ['dragenter', 'dragover'].forEach((ev) => el.addEventListener(ev, (e) => {
    e.preventDefault(); el.classList.add('is-drag');
  }));
  ['dragleave', 'drop'].forEach((ev) => el.addEventListener(ev, (e) => {
    e.preventDefault(); el.classList.remove('is-drag');
  }));
  el.addEventListener('drop', (e) => {
    const paths = [...e.dataTransfer.files].map((f) => api.getPathForFile(f)).filter(Boolean);
    if (paths.length) onPaths(paths);
  });
}
const VIDEO_FILTER = [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] }];
const AUDIO_FILTER = [{ name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'] }];

async function setVideo(paths) {
  if (!paths) {
    paths = await api.pick(state.videoMode === 'folder'
      ? { folder: true } : { filters: VIDEO_FILTER });
  }
  if (!paths || !paths.length) return;
  const p = paths[0];
  const isDir = await api.isDirectory(p);
  if (state.videoMode === 'folder' && !isDir) return toast('Mode Folder: pilih folder berisi klip video.');
  if (state.videoMode === 'file' && isDir) return toast('Mode 1 File: pilih satu file video, bukan folder.');
  state.videoPath = p;
  $('video-path').value = p;
  if (state.videoMode === 'file') {
    const info = await api.probe(p);
    const v = info.video;
    $('video-drop-text').textContent = basename(p);
    $('video-drop-sub').textContent = v
      ? `${v.width}×${v.height} • ${Math.round(v.fps)} fps • loop ${formatDuration(info.duration)}`
      : formatDuration(info.duration);
  } else {
    const res = await api.listVideo(p);
    $('video-drop-text').textContent = basename(p);
    $('video-drop-sub').textContent = `${res.count} klip • total stok ${formatDuration(res.totalDuration)}`;
    if (!res.count) toast('Folder itu tidak ada file videonya.');
  }
}
dropzone('video-drop', setVideo);
$('video-browse').addEventListener('click', () => setVideo(null));

async function setIntro(paths) {
  if (!paths) paths = await api.pick({ filters: VIDEO_FILTER });
  if (!paths || !paths.length) return;
  const p = paths[0];
  if (await api.isDirectory(p)) return toast('Intro harus satu file video.');
  const info = await api.probe(p);
  state.introPath = p;
  state.introDur = info.duration;
  $('intro-path').value = p;
  $('intro-drop-text').textContent = basename(p);
  $('intro-drop-sub').textContent = `Durasi intro ${formatDuration(info.duration)}`;
  updateIntroHint();
}
dropzone('intro-drop', setIntro);
$('intro-browse').addEventListener('click', () => setIntro(null));
$('intro-clear').addEventListener('click', () => {
  state.introPath = ''; state.introDur = 0;
  $('intro-path').value = '';
  $('intro-drop-text').textContent = 'Seret file intro ke sini, atau klik untuk pilih';
  $('intro-drop-sub').textContent = 'Tanpa intro juga boleh, kosongkan saja';
  updateIntroHint();
});
function updateIntroHint() {
  $('intro-hint').textContent = $('intro-audio').checked
    ? 'Intro bunyi pakai suara aslinya, musik mulai setelah intro berakhir. Musik tetap utuh.'
    : 'Musik jalan dari detik 0 di bawah visual intro.';
}
$('intro-audio').addEventListener('change', updateIntroHint);

async function setAudioFile(paths) {
  if (!paths) paths = await api.pick({ filters: AUDIO_FILTER });
  if (!paths || !paths.length) return;
  const p = paths[0];
  if (await api.isDirectory(p)) return toast('Mode 1 File: pilih satu file audio.');
  const info = await api.probe(p);
  state.audioPath = p;
  state.audioDur = info.duration;
  $('audio-path').value = p;
  $('audio-drop-text').textContent = basename(p);
}
dropzone('audio-drop', setAudioFile);
$('audio-browse').addEventListener('click', () => setAudioFile(null));

/* ---------- daftar audio folder ---------- */
function renderAudioList() {
  const list = $('audio-list');
  list.innerHTML = '';
  const pinIndex = new Map(state.pins.map((p, i) => [p, i + 1]));
  for (const f of state.audioFiles) {
    const row = document.createElement('div');
    row.className = 'audio-row' +
      (state.selected.has(f.path) ? ' is-selected' : '') +
      (pinIndex.has(f.path) ? ' is-pinned' : '');
    const pin = document.createElement('button');
    pin.className = 'pin-btn' + (pinIndex.has(f.path) ? ' is-pinned' : '');
    pin.title = pinIndex.has(f.path) ? 'Lepas pin' : 'Pin: selalu di depan';
    pin.innerHTML = '📌' + (pinIndex.has(f.path) ? `<span class="pin-order">${pinIndex.get(f.path)}</span>` : '');
    pin.addEventListener('click', (e) => { e.stopPropagation(); togglePin(f.path); });
    const name = document.createElement('span');
    name.className = 'audio-name';
    name.textContent = f.name;
    name.title = f.path;
    const dur = document.createElement('span');
    dur.className = 'audio-dur';
    dur.textContent = formatDuration(f.duration);
    const del = document.createElement('button');
    del.className = 'audio-del';
    del.textContent = '✕';
    del.title = 'Hapus dari list (file di folder aman)';
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteFromList([f.path]); });
    row.append(pin, name, dur, del);
    row.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey) {
        state.selected.has(f.path) ? state.selected.delete(f.path) : state.selected.add(f.path);
      } else if (e.shiftKey && state.selected.size) {
        const paths = state.audioFiles.map((x) => x.path);
        const last = [...state.selected].pop();
        const a = paths.indexOf(last), b = paths.indexOf(f.path);
        paths.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((p) => state.selected.add(p));
      } else {
        state.selected = new Set([f.path]);
      }
      renderAudioList();
    });
    list.appendChild(row);
  }
  const total = state.audioFiles.reduce((a, f) => a + (f.duration || 0), 0);
  $('audio-summary').textContent = state.audioFiles.length
    ? `${state.audioFiles.length} lagu • total ${formatDuration(total)}` +
      (state.pins.length ? ` • ${state.pins.length} di-pin` : '') +
      (state.selected.size ? ` • ${state.selected.size} dipilih` : '')
    : 'Belum ada lagu. Tambah folder musik dulu.';
}
function togglePin(p) {
  const i = state.pins.indexOf(p);
  if (i >= 0) state.pins.splice(i, 1);
  else state.pins.push(p);
  renderAudioList();
}
function deleteFromList(paths) {
  const gone = new Set(paths);
  state.audioFiles = state.audioFiles.filter((f) => !gone.has(f.path));
  state.pins = state.pins.filter((p) => !gone.has(p));
  paths.forEach((p) => { state.deleted.add(p); state.selected.delete(p); });
  renderAudioList();
}
async function addAudioFolder(dir) {
  if (!state.folders.includes(dir)) state.folders.push(dir);
  const files = await api.listAudio(dir);
  const seen = new Set(state.audioFiles.map((f) => f.path));
  let added = 0;
  for (const f of files) {
    if (seen.has(f.path) || state.deleted.has(f.path)) continue;
    state.audioFiles.push(f);
    added++;
  }
  renderAudioList();
  toast(added ? `${added} lagu ditambah dari ${basename(dir)}.` : 'Tidak ada lagu baru dari folder itu.');
}
$('audio-add-folder').addEventListener('click', async () => {
  const paths = await api.pick({ folder: true });
  if (paths && paths.length) addAudioFolder(paths[0]);
});
$('audio-refresh').addEventListener('click', async () => {
  if (!state.folders.length) return toast('Belum ada folder yang ditambah.');
  const fresh = [];
  for (const dir of state.folders) fresh.push(...await api.listAudio(dir));
  const freshPaths = new Set(fresh.map((f) => f.path));
  const byPath = new Map(fresh.map((f) => [f.path, f]));
  // File yang sudah hilang dari disk dibuang, pin yang selamat dipertahankan,
  // file baru masuk, yang dihapus user sesi ini tidak balik.
  state.audioFiles = state.audioFiles
    .filter((f) => freshPaths.has(f.path))
    .map((f) => byPath.get(f.path));
  const seen = new Set(state.audioFiles.map((f) => f.path));
  for (const f of fresh) {
    if (!seen.has(f.path) && !state.deleted.has(f.path)) state.audioFiles.push(f);
  }
  state.pins = state.pins.filter((p) => state.audioFiles.some((f) => f.path === p));
  renderAudioList();
  toast('Daftar lagu diperbarui dari folder.');
});
$('pick-random').addEventListener('click', () => {
  const count = Number($('pick-count').value);
  if (!state.audioFiles.length) return toast('Daftar lagu masih kosong.');
  if (!count || count <= 0) return toast('Isi jumlah lagu yang mau dipakai dulu.');
  if (count >= state.audioFiles.length) return toast('Jumlahnya sama atau lebih dari total lagu, semua dipakai.');
  const pinSet = new Set(state.pins);
  const pinned = state.pins.filter((p) => state.audioFiles.some((f) => f.path === p));
  const rest = state.audioFiles.filter((f) => !pinSet.has(f.path));
  const picked = shuffle(rest).slice(0, Math.max(0, count - pinned.length));
  const keep = new Set([...pinned, ...picked.map((f) => f.path)]);
  state.audioFiles = state.audioFiles.filter((f) => keep.has(f.path));
  state.selected.clear();
  renderAudioList();
  toast(`${state.audioFiles.length} lagu terpilih acak, pin tetap aman di depan. Refresh untuk mengembalikan semua.`);
});
$('audio-delete').addEventListener('click', () => {
  if (!state.selected.size) return toast('Klik lagu dulu untuk memilih, Ctrl/Shift untuk banyak.');
  deleteFromList([...state.selected]);
});
$('audio-list').addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected.size) {
    deleteFromList([...state.selected]);
  }
});
/* Seret folder/file audio langsung ke daftar */
{
  const list = $('audio-list');
  ['dragenter', 'dragover'].forEach((ev) => list.addEventListener(ev, (e) => {
    e.preventDefault(); list.classList.add('is-drag');
  }));
  ['dragleave', 'drop'].forEach((ev) => list.addEventListener(ev, (e) => {
    e.preventDefault(); list.classList.remove('is-drag');
  }));
  list.addEventListener('drop', async (e) => {
    const paths = [...e.dataTransfer.files].map((f) => api.getPathForFile(f)).filter(Boolean);
    for (const p of paths) {
      if (await api.isDirectory(p)) await addAudioFolder(p);
      else {
        const info = await api.probe(p);
        if (!state.audioFiles.some((f) => f.path === p) && !state.deleted.has(p)) {
          state.audioFiles.push({ path: p, name: basename(p), duration: info.duration });
        }
      }
    }
    renderAudioList();
  });
}

/* ---------- output ---------- */
$('output-browse').addEventListener('click', async () => {
  const paths = await api.pick({ folder: true });
  if (paths && paths.length) {
    state.outputDir = paths[0];
    $('output-dir').value = paths[0];
    localStorage.setItem('br-output-dir', paths[0]);
  }
});

/* ---------- tambah ke antrean ---------- */
function finalAudioOrder() {
  const paths = state.audioFiles.map((f) => f.path);
  const pinSet = new Set(state.pins);
  const pinned = state.pins.filter((p) => paths.includes(p));
  const rest = paths.filter((p) => !pinSet.has(p));
  const orderedRest = $('audio-random').checked
    ? shuffle(rest)
    : rest.slice().sort((a, b) => a.localeCompare(b));
  return [...pinned, ...orderedRest];
}
async function addToQueue() {
  if (!state.videoPath) return toast('Pilih video utama dulu.');
  if (state.audioMode === 'file' && !state.audioPath) return toast('Pilih file audio dulu.');
  if (state.audioMode === 'folder' && !state.audioFiles.length) return toast('Daftar lagu masih kosong.');
  if (!state.outputDir) return toast('Pilih folder simpan dulu.');

  const ordered = state.audioMode === 'folder' ? finalAudioOrder() : [];
  const durByPath = new Map(state.audioFiles.map((f) => [f.path, f.duration]));
  const audioDuration = state.audioMode === 'folder'
    ? ordered.reduce((a, p) => a + (durByPath.get(p) || 0), 0)
    : state.audioDur;
  const outputName = $('output-name').value.trim() ||
    `${basename(state.videoPath).replace(/\.[^.]+$/, '')} ${new Date().toISOString().slice(0, 10)}`;
  const form = {
    videoMode: state.videoMode,
    videoPath: state.videoPath,
    introPath: state.introPath,
    introAudio: $('intro-audio').checked,
    audioMode: state.audioMode,
    audioPath: state.audioPath,
    audioFiles: ordered,
    options: {
      fast: $('opt-fast').checked,
      gpu: $('opt-gpu').checked,
      normalize: $('opt-normalize').checked,
      timestamps: $('opt-timestamps').checked,
    },
    outputDir: state.outputDir,
    outputName,
    audioDuration,
    audioLabel: state.audioMode === 'folder'
      ? `${ordered.length} lagu • ${formatDuration(audioDuration)}`
      : `${basename(state.audioPath)} • ${formatDuration(audioDuration)}`,
    modeLabel: [
      state.videoMode === 'file' ? 'Video loop' : 'Video folder',
      state.introPath ? 'Intro' : null,
      $('opt-fast').checked ? 'Cepat' : 'Best',
    ].filter(Boolean).join(' • '),
  };
  const res = await api.queueAdd(form);
  toast(`Masuk antrean: ${basename(res.outputPath)}. Silakan setting projek berikutnya.`);
  return true;
}
$('add-to-queue').addEventListener('click', addToQueue);
$('render-all').addEventListener('click', async () => {
  const snap = await api.queueSnapshot();
  const waiting = snap.tasks.filter((t) => t.status === 'menunggu').length;
  if (!waiting && !snap.running) {
    toast('Antrean kosong. Tambah task dulu, atau atur render lalu klik Tambah ke Antrean.');
    return;
  }
  await api.queueStart();
  gotoView('antrean');
});
$('queue-cancel').addEventListener('click', () => api.queueCancelCurrent());
$('auto-shutdown').addEventListener('change', (e) => api.queueSetAutoShutdown(e.target.checked));
$('queue-clear').addEventListener('click', () => api.queueClearWaiting());
$('queue-clear-finished').addEventListener('click', () => api.queueClearFinished());

/* ---------- render antrean ---------- */
const STATUS_LABEL = {
  menunggu: 'Menunggu', berjalan: 'Berjalan', selesai: 'Selesai',
  gagal: 'Gagal', dibatalkan: 'Dibatalkan',
};
function renderQueue(snap) {
  const body = $('queue-body');
  body.innerHTML = '';
  $('queue-empty').hidden = snap.tasks.length > 0;
  const active = snap.tasks.filter((t) => t.status === 'menunggu' || t.status === 'berjalan').length;
  const badge = $('queue-badge');
  badge.hidden = active === 0;
  badge.textContent = active;
  $('queue-estimate').textContent = snap.tasks.length
    ? `Estimasi: ${formatBytes(snap.totalEstimateBytes)} • ${active} task aktif`
    : 'Estimasi: 0 MB (antrean kosong)';
  $('queue-cancel').hidden = !snap.running;
  $('render-all').disabled = snap.running;
  $('render-all').textContent = snap.running ? '▶ Render Berjalan…' : '▶ Render Semua Antrean';

  const running = snap.tasks.find((t) => t.status === 'berjalan');
  $('actionbar-status').textContent = running
    ? `Render: ${running.label} — ${running.stage} ${running.progress}%`
    : active
      ? `${active} task menunggu. Klik Render Semua Antrean untuk mulai.`
      : 'Siap. Atur render, tambah ke antrean, lalu Render Semua.';

  for (const t of snap.tasks) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.innerHTML = `<div class="task-name"></div><div class="task-sub"></div>`;
    tdName.querySelector('.task-name').textContent = t.label;
    tdName.querySelector('.task-sub').textContent = t.error || t.stage || '';
    tdName.querySelector('.task-sub').title = t.error || '';
    const tdAudio = document.createElement('td');
    tdAudio.textContent = t.audioLabel;
    const tdMode = document.createElement('td');
    tdMode.textContent = t.modeLabel;
    const tdStatus = document.createElement('td');
    tdStatus.innerHTML = `<span class="badge ${t.status}">${STATUS_LABEL[t.status] || t.status}</span>`;
    const tdProgress = document.createElement('td');
    tdProgress.innerHTML =
      `<div class="progress-wrap"><div class="progress-bar">` +
      `<div class="progress-fill" style="width:${t.progress}%"></div></div>` +
      `<span class="progress-pct">${t.progress}%</span></div>`;
    const tdAksi = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'task-actions';
    const mkBtn = (text, title, fn, cls = '') => {
      const b = document.createElement('button');
      b.className = `icon-btn ${cls}`;
      b.textContent = text;
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    if (t.status === 'menunggu') {
      actions.append(
        mkBtn('↑', 'Naikkan urutan', () => api.queueMove(t.id, -1)),
        mkBtn('↓', 'Turunkan urutan', () => api.queueMove(t.id, 1)),
        mkBtn('✕', 'Hapus dari antrean', () => api.queueRemove(t.id), 'danger'),
      );
    } else if (t.status === 'selesai') {
      actions.append(
        mkBtn('📂', 'Buka lokasi file', () => api.showItem(t.outputPath)),
        mkBtn('✕', 'Hapus dari daftar', () => api.queueRemove(t.id), 'danger'),
      );
    } else if (t.status !== 'berjalan') {
      actions.append(mkBtn('✕', 'Hapus dari daftar', () => api.queueRemove(t.id), 'danger'));
    }
    tdAksi.appendChild(actions);
    tr.append(tdName, tdAudio, tdMode, tdStatus, tdProgress, tdAksi);
    body.appendChild(tr);
  }
}
api.onQueueUpdate(renderQueue);

/* ---------- log + shutdown ---------- */
api.onLog((msg) => {
  const box = $('log-box');
  box.textContent += (box.textContent ? '\n' : '') + msg;
  box.scrollTop = box.scrollHeight;
});
let shutdownTimer = null;
api.onShutdownCountdown(({ seconds }) => {
  let left = seconds;
  $('modal-backdrop').hidden = false;
  $('shutdown-count').textContent = left;
  clearInterval(shutdownTimer);
  shutdownTimer = setInterval(() => {
    left--;
    $('shutdown-count').textContent = Math.max(0, left);
    if (left <= 0) { clearInterval(shutdownTimer); $('modal-backdrop').hidden = true; }
  }, 1000);
});
$('shutdown-cancel').addEventListener('click', async () => {
  await api.shutdownCancel();
  clearInterval(shutdownTimer);
  $('modal-backdrop').hidden = true;
  $('auto-shutdown').checked = false;
  api.queueSetAutoShutdown(false);
  toast('Auto shutdown dibatalkan.');
});

/* ---------- init ---------- */
(async () => {
  applySettings();
  updateIntroHint();
  renderAudioList();
  const savedOut = localStorage.getItem('br-output-dir');
  if (savedOut) { state.outputDir = savedOut; $('output-dir').value = savedOut; }
  const info = await api.info();
  $('brand-version').textContent = `v${info.version}`;
  const pill = $('ffmpeg-pill');
  if (!info.ffmpegReady) {
    pill.textContent = 'ffmpeg tidak ketemu';
    pill.style.color = 'var(--danger)';
  }
  $('about-text').textContent =
    `BRINGAS RENDER v${info.version} — semua sudah termasuk di dalam app, termasuk ffmpeg. Tidak perlu install apa pun lagi.`;
  renderQueue(await api.queueSnapshot());
})();
