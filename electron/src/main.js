'use strict';
/* BRINGAS RENDER v2 — Electron main.
 * ffmpeg + ffprobe SUDAH termasuk di dalam installer (resources/bin),
 * user tidak install apa pun lagi. */
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const logic = require('./lib/logic');
const render = require('./lib/render');
const { RenderQueue } = require('./lib/queue');

let win = null;

function toolPath(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.env[`BRINGAS_${name.toUpperCase()}`],
    process.resourcesPath && path.join(process.resourcesPath, 'bin', exe),
    path.join(__dirname, '..', 'bin', exe),
    path.join(path.dirname(process.execPath), 'bin', exe),
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return exe; // terakhir: PATH
}
const FFMPEG = toolPath('ffmpeg');
const FFPROBE = toolPath('ffprobe');

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}
function log(msg) { send('app:log', `[${new Date().toLocaleTimeString('id-ID')}] ${msg}`); }

/* ---------- antrean ---------- */
let finishedThisRun = 0;
const queue = new RenderQueue(
  async (task, control, report) => {
    log(`Render mulai: ${task.label}`);
    const result = await render.renderTask(task.payload, {
      ffmpeg: FFMPEG, ffprobe: FFPROBE, control,
      log, progress: report,
    });
    finishedThisRun++;
    log(`Render selesai: ${result.outputPath}`);
    if (result.timestampsPath) log(`Timestamp: ${result.timestampsPath}`);
    return result;
  },
  (snapshot) => send('queue:update', snapshot),
);
queue.onDrained = (snapshot) => {
  const anyDone = snapshot.tasks.some((t) => t.status === 'selesai');
  if (queue.autoShutdown && anyDone && finishedThisRun > 0) {
    finishedThisRun = 0;
    if (process.platform === 'win32') {
      execFile('shutdown', ['/s', '/t', '60', '/c', 'BRINGAS RENDER: antrean selesai, PC mati dalam 60 detik.'], { windowsHide: true });
      send('shutdown:countdown', { seconds: 60 });
      log('Auto shutdown: PC mati dalam 60 detik (bisa dibatalkan).');
    } else {
      log('Auto shutdown hanya jalan di Windows.');
    }
  }
};

/* ---------- jendela ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 1024, minHeight: 640,
    backgroundColor: '#000000',
    title: 'BRINGAS RENDER',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (queue.running) {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Batalkan render & tutup', 'Tetap render'],
        defaultId: 1, cancelId: 1,
        message: 'Render masih berjalan.',
        detail: 'Tutup app akan membatalkan render yang sedang jalan. Task yang masih antre hilang.',
      });
      if (choice === 1) { e.preventDefault(); return; }
      queue.cancelCurrent();
    }
  });
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

/* ---------- IPC ---------- */
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  ffmpeg: FFMPEG, ffprobe: FFPROBE,
  ffmpegReady: fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE),
}));

ipcMain.handle('dialog:pick', async (_e, opts) => {
  const props = opts.folder ? ['openDirectory'] : ['openFile'];
  if (opts.multi) props.push('multiSelections');
  const res = await dialog.showOpenDialog(win, {
    properties: props,
    filters: opts.filters || undefined,
  });
  if (res.canceled) return [];
  return res.filePaths;
});

const durationCache = new Map();
async function probeCached(file) {
  try {
    const stat = fs.statSync(file);
    const key = `${file}|${stat.size}|${Math.round(stat.mtimeMs)}`;
    if (durationCache.has(key)) return durationCache.get(key);
    const info = await render.probe(FFPROBE, file);
    durationCache.set(key, info);
    return info;
  } catch (_) {
    return { duration: 0, formatBitrate: 0, video: null, audio: null };
  }
}

ipcMain.handle('fs:listAudio', async (_e, dir) => {
  const files = render.listAudioFiles(dir);
  const out = [];
  for (const f of files) {
    const info = await probeCached(f);
    out.push({ path: f, name: path.basename(f), duration: info.duration });
  }
  return out;
});

ipcMain.handle('fs:listVideo', async (_e, dir) => {
  const files = render.listVideoFiles(dir);
  let total = 0;
  for (const f of files) total += (await probeCached(f)).duration;
  return { count: files.length, totalDuration: total, files: files.map((f) => path.basename(f)) };
});

ipcMain.handle('fs:probe', async (_e, file) => probeCached(file));
ipcMain.handle('fs:isDirectory', (_e, p) => {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
});

/* Tambah task: nama output dibuat unik di sini (tidak pernah menimpa),
 * estimasi ukuran dihitung dari durasi audio + bitrate sumber. */
ipcMain.handle('queue:add', async (_e, form) => {
  const outputDir = form.outputDir;
  fs.mkdirSync(outputDir, { recursive: true });
  const base = logic.sanitizeFilename(form.outputName || 'Hasil Render');
  const outputPath = logic.uniqueOutputPath(outputDir, base, '.mp4', (p) => fs.existsSync(p));

  let audioDur = form.audioDuration || 0;
  let videoBitrate = 0;
  try {
    if (form.videoMode === 'file') {
      const vi = await probeCached(form.videoPath);
      videoBitrate = (vi.video && vi.video.bitrate) || vi.formatBitrate || 0;
    }
  } catch (_) {}
  const introDur = form.introPath ? (await probeCached(form.introPath)).duration : 0;
  const totalDur = audioDur + (form.introPath && form.introAudio ? introDur : 0);
  const estimateBytes = logic.estimateTaskBytes(totalDur, videoBitrate, 320000);

  const payload = { ...form, outputPath };
  delete payload.outputDir; delete payload.outputName; delete payload.audioDuration;
  const id = queue.add({
    label: path.basename(outputPath),
    audioLabel: form.audioLabel || '',
    modeLabel: form.modeLabel || '',
    estimateBytes,
    payload,
  });
  log(`Task ditambah ke antrean: ${path.basename(outputPath)}`);
  return { id, outputPath };
});

ipcMain.handle('queue:start', () => { finishedThisRun = 0; queue.start(); return true; });
ipcMain.handle('queue:cancelCurrent', () => { queue.cancelCurrent(); return true; });
ipcMain.handle('queue:remove', (_e, id) => queue.remove(id));
ipcMain.handle('queue:move', (_e, id, dir) => queue.move(id, dir));
ipcMain.handle('queue:clearWaiting', () => { queue.clearWaiting(); return true; });
ipcMain.handle('queue:clearFinished', () => { queue.clearFinished(); return true; });
ipcMain.handle('queue:setAutoShutdown', (_e, on) => { queue.setAutoShutdown(on); return true; });
ipcMain.handle('queue:snapshot', () => queue.snapshot());

ipcMain.handle('shutdown:cancel', () => {
  if (process.platform === 'win32') execFile('shutdown', ['/a'], { windowsHide: true });
  log('Auto shutdown dibatalkan.');
  return true;
});

ipcMain.handle('shell:openPath', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:showItem', (_e, p) => { shell.showItemInFolder(p); return true; });
