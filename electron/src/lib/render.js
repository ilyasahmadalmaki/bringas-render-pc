'use strict';
/* BRINGAS RENDER — mesin ffmpeg (port Node dari ffmpeg_utils.py).
 *
 * Spek terkunci (jangan diubah tanpa keputusan user):
 * - Video 1 file: seamless loop, -c:v copy, tidak di-re-encode.
 * - Video folder: semua klip diacak tiap putaran, duplikat kalau stok
 *   kurang, potong pas durasi audio. Spek sama = concat copy; beda =
 *   re-encode 1920x1080 30fps (GPU NVENC > QSV > AMF > libx264 CRF18).
 * - Audio: AAC 320k 48kHz stereo, loudnorm -14 LUFS / -1 dBTP.
 *   MP3 file tunggal = copy. Folder = normalize per file lalu concat
 *   copy (tanpa encode lossy kedua).
 * - CRITICAL (bug 2026-11-25): loudnorm menaikkan sample rate 2x
 *   (96kHz) untuk ukur true peak dan output ikut 96kHz; YouTube Live
 *   menolaknya ("frekuensi sampel 0"). Rantai filter WAJIB diakhiri
 *   aresample=48000.
 * - Intro opsional: pakai audio intro (musik mulai setelah intro,
 *   total = intro + audio penuh) atau musik dari detik 0 di bawah
 *   visual intro (total = durasi audio). Musik tidak pernah kepotong.
 * - Batal wajib berhenti: semua proses ffmpeg terdaftar di
 *   RenderControl dan dimatikan saat cancel.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const logic = require('./logic');

const AUDIO_RATE = 48000;
const AUDIO_BITRATE = '320k';
const TARGET_LUFS = -14;
const TARGET_TP = -1;
const TARGET_LRA = 11;

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);

class RenderCancelled extends Error {
  constructor() { super('Render dibatalkan'); this.name = 'RenderCancelled'; }
}

class RenderControl {
  constructor() {
    this.cancelled = false;
    this.procs = new Set();
  }
  check() { if (this.cancelled) throw new RenderCancelled(); }
  register(proc) {
    this.procs.add(proc);
    proc.on('close', () => this.procs.delete(proc));
    if (this.cancelled) killProc(proc);
  }
  cancel() {
    this.cancelled = true;
    for (const proc of [...this.procs]) killProc(proc);
  }
}

function killProc(proc) {
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
      proc.kill('SIGKILL');
    }
  } catch (_) { /* sudah mati */ }
}

/* Jalankan ffmpeg/ffprobe. onTime(seconds) dipanggil dari parsing
 * "time=" di stderr untuk progress. Reject RenderCancelled kalau
 * control dibatalkan, Error berisi ekor stderr kalau gagal. */
function run(bin, args, control, onTime) {
  return new Promise((resolve, reject) => {
    if (control) control.check();
    const proc = spawn(bin, args, { windowsHide: true });
    if (control) control.register(proc);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => {
      const text = d.toString();
      stderr += text;
      if (stderr.length > 512 * 1024) stderr = stderr.slice(-256 * 1024);
      if (onTime) {
        const matches = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g);
        if (matches && matches.length) {
          const last = matches[matches.length - 1];
          const m = last.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (m) onTime(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
        }
      }
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (control && control.cancelled) return reject(new RenderCancelled());
      if (code === 0) return resolve({ stdout, stderr });
      const tail = stderr.trim().split('\n').slice(-6).join('\n');
      reject(new Error(`ffmpeg gagal (kode ${code}):\n${tail}`));
    });
  });
}

async function probe(ffprobe, file) {
  const { stdout } = await run(ffprobe, [
    '-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', file,
  ], null, null);
  const data = JSON.parse(stdout || '{}');
  const streams = data.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  const fpsOf = (s) => {
    if (!s) return 0;
    const raw = s.avg_frame_rate || s.r_frame_rate || '0/1';
    const [n, d] = raw.split('/').map(Number);
    return d ? n / d : 0;
  };
  return {
    duration: Number((data.format && data.format.duration) || (v && v.duration) || (a && a.duration) || 0),
    formatBitrate: Number((data.format && data.format.bit_rate) || 0),
    video: v ? {
      codec: v.codec_name, width: v.width, height: v.height,
      fps: fpsOf(v), bitrate: Number(v.bit_rate || 0),
    } : null,
    audio: a ? {
      codec: a.codec_name, sampleRate: Number(a.sample_rate || 0),
      channels: a.channels, bitrate: Number(a.bit_rate || 0),
    } : null,
  };
}

function listFiles(dir, exts) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names
    .filter((n) => exts.has(path.extname(n).toLowerCase()))
    .sort((a, b) => a.localeCompare(b))
    .map((n) => path.join(dir, n));
}
const listAudioFiles = (dir) => listFiles(dir, AUDIO_EXTS);
const listVideoFiles = (dir) => listFiles(dir, VIDEO_EXTS);

/* ---------- loudnorm ---------- */

async function loudnormMeasure(ffmpeg, src, control) {
  const { stderr } = await run(ffmpeg, [
    '-i', src, '-vn',
    '-af', `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_TP}:LRA=${TARGET_LRA}:print_format=json`,
    '-f', 'null', '-',
  ], control, null);
  const match = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/s);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch (_) { return null; }
}

async function loudnormEncodeFile(ffmpeg, src, dst, { fast = false, control = null } = {}) {
  let base = `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_TP}:LRA=${TARGET_LRA}`;
  if (!fast) {
    const m = await loudnormMeasure(ffmpeg, src, control);
    if (m) {
      base += `:measured_I=${m.input_i}:measured_TP=${m.input_tp}` +
        `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}` +
        `:offset=${m.target_offset}:linear=true`;
    } else {
      base += ':linear=true';
    }
  }
  // Best: soxr dulu, fallback resampler default. Fast: langsung default.
  // Rantai WAJIB diakhiri aresample=48000 (bug 96kHz, lihat header).
  const resamplers = fast ? [null] : ['soxr', null];
  let lastErr = null;
  for (const resampler of resamplers) {
    if (control) control.check();
    const af = resampler
      ? `aresample=${AUDIO_RATE}:resampler=${resampler},${base},aresample=${AUDIO_RATE}`
      : `aresample=${AUDIO_RATE},${base},aresample=${AUDIO_RATE}`;
    try {
      await run(ffmpeg, [
        '-y', '-i', src, '-vn', '-af', af,
        '-c:a', 'aac', '-b:a', AUDIO_BITRATE, '-ac', '2', dst,
      ], control, null);
      return true;
    } catch (err) {
      if (err instanceof RenderCancelled) throw err;
      lastErr = err;
    }
  }
  throw lastErr || new Error('loudnorm gagal');
}

async function encodeAudioAac(ffmpeg, src, dst, control) {
  await run(ffmpeg, [
    '-y', '-i', src, '-vn', '-af', `aresample=${AUDIO_RATE}`,
    '-c:a', 'aac', '-b:a', AUDIO_BITRATE, '-ac', '2', dst,
  ], control, null);
}

/* ---------- cache normalize ---------- */

function cachePathFor(src, fast) {
  const stat = fs.statSync(src);
  const key = [path.resolve(src), stat.size, Math.round(stat.mtimeMs),
    fast ? 'fast' : 'best', TARGET_LUFS, TARGET_TP, TARGET_LRA,
    AUDIO_BITRATE, AUDIO_RATE].join('|');
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  const dir = path.join(os.tmpdir(), 'bringas_render_cache');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${hash}.m4a`);
}

async function loudnormCached(ffmpeg, src, dst, { fast, control }) {
  const cache = cachePathFor(src, fast);
  if (fs.existsSync(cache) && fs.statSync(cache).size > 0) {
    fs.copyFileSync(cache, dst);
    return;
  }
  await loudnormEncodeFile(ffmpeg, src, dst, { fast, control });
  try { fs.copyFileSync(dst, cache); } catch (_) { /* cache opsional */ }
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

function concatListFile(workDir, name, files) {
  const listPath = path.join(workDir, name);
  const body = files
    .map((f) => `file '${f.replace(/'/g, "'\\''")}'`)
    .join('\n') + '\n';
  fs.writeFileSync(listPath, body, 'utf8');
  return listPath;
}

/* ---------- bangun audio ---------- */

/* Audio 1 file. MP3 = copy (hindari encode lossy kedua).
 * WAV/FLAC/lainnya: loudnorm (normalize ON) atau AAC polos (OFF). */
async function buildAudioSingle(ffmpeg, ffprobe, src, workDir, { fast, normalize, control }) {
  const ext = path.extname(src).toLowerCase();
  const info = await probe(ffprobe, src);
  if (ext === '.mp3') {
    return { audioPath: src, duration: info.duration, codec: 'mp3', entries: null };
  }
  const dst = path.join(workDir, 'audio_single.m4a');
  if (normalize) await loudnormCached(ffmpeg, src, dst, { fast, control });
  else await encodeAudioAac(ffmpeg, src, dst, control);
  const out = await probe(ffprobe, dst);
  return { audioPath: dst, duration: out.duration || info.duration, codec: 'aac', entries: null };
}

/* Audio folder: urutan final sudah ditentukan UI (pin/acak/pilih N).
 * Tiap file di-normalize paralel (maks 4, pakai cache), lalu concat
 * copy supaya tidak ada encode lossy kedua. */
async function buildAudioFolder(ffmpeg, ffprobe, files, workDir, { fast, control, log, progress }) {
  const parts = files.map((_, i) => path.join(workDir, `audio_part_${i}.m4a`));
  let done = 0;
  const durations = await pool(files, Math.min(4, os.cpus().length || 2), async (file, i) => {
    if (control) control.check();
    await loudnormCached(ffmpeg, file, parts[i], { fast, control });
    const info = await probe(ffprobe, parts[i]);
    done++;
    if (log) log(`Audio ${done}/${files.length}: ${path.basename(file)}`);
    if (progress) progress(done / files.length);
    return info.duration;
  });
  const listPath = concatListFile(workDir, 'audio_concat.txt', parts);
  const dst = path.join(workDir, 'audio_folder.m4a');
  await run(ffmpeg, [
    '-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', dst,
  ], control, null);
  const entries = files.map((file, i) => ({ file, duration: durations[i] }));
  const duration = durations.reduce((a, b) => a + b, 0);
  return { audioPath: dst, duration, codec: 'aac', entries };
}

/* ---------- GPU ---------- */

let gpuCache; // undefined = belum dicek, null = tidak ada
async function detectGpuEncoder(ffmpeg, control) {
  if (gpuCache !== undefined) return gpuCache;
  gpuCache = null;
  try {
    const { stdout } = await run(ffmpeg, ['-hide_banner', '-encoders'], control, null);
    const candidates = [
      { name: 'h264_nvenc', label: 'NVIDIA NVENC', args: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '19', '-pix_fmt', 'yuv420p'] },
      { name: 'h264_qsv', label: 'Intel Quick Sync', args: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '19', '-pix_fmt', 'nv12'] },
      { name: 'h264_amf', label: 'AMD AMF', args: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '19', '-qp_p', '19', '-pix_fmt', 'yuv420p'] },
    ];
    for (const cand of candidates) {
      if (!new RegExp(`\\b${cand.name}\\b`).test(stdout)) continue;
      // Terdaftar di ffmpeg belum tentu jalan: verifikasi encode 1 frame.
      try {
        await run(ffmpeg, [
          '-y', '-f', 'lavfi', '-i', 'color=s=320x240:d=0.1:r=30',
          '-frames:v', '1', ...cand.args, '-f', 'null', '-',
        ], control, null);
        gpuCache = cand;
        break;
      } catch (err) {
        if (err instanceof RenderCancelled) throw err;
      }
    }
  } catch (err) {
    if (err instanceof RenderCancelled) throw err;
    gpuCache = null;
  }
  return gpuCache;
}

const CPU_ENCODER = { name: 'libx264', label: 'CPU libx264', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'] };

/* ---------- bangun video utama (video-only) ---------- */

async function buildMainVideo(ffmpeg, ffprobe, task, mainDur, workDir, ctx) {
  const { control, log, progress } = ctx;
  const dst = path.join(workDir, 'main_video.mp4');
  const onTime = progress ? (t) => progress(Math.min(1, t / Math.max(1, mainDur))) : null;

  if (task.videoMode === 'file') {
    // Seamless loop mode copy, video tidak disentuh.
    await run(ffmpeg, [
      '-y', '-stream_loop', '-1', '-i', task.videoPath,
      '-map', '0:v:0', '-an', '-c:v', 'copy', '-t', String(mainDur), dst,
    ], control, onTime);
    return dst;
  }

  // Folder: semua klip, acak tiap putaran, duplikat sampai nutup.
  const clipPaths = listVideoFiles(task.videoPath);
  if (!clipPaths.length) throw new Error('Folder video kosong / tidak ada file video.');
  const clips = [];
  for (const p of clipPaths) {
    const info = await probe(ffprobe, p);
    clips.push({ path: p, duration: info.duration, spec: info.video });
  }
  const picked = logic.pickVideoClips(clips, mainDur);
  const specs = clips.map((c) => c.spec).filter(Boolean);
  const first = specs[0];
  const sameSpec = specs.length === clips.length && specs.every((s) =>
    s.codec === first.codec && s.width === first.width &&
    s.height === first.height && Math.abs(s.fps - first.fps) < 0.01);

  if (sameSpec) {
    const listPath = concatListFile(workDir, 'video_concat.txt', picked);
    await run(ffmpeg, [
      '-y', '-f', 'concat', '-safe', '0', '-i', listPath,
      '-map', '0:v:0', '-an', '-c:v', 'copy', '-t', String(mainDur), dst,
    ], control, onTime);
    return dst;
  }

  // Spek beda: re-encode concat filter ke 1920x1080 30fps.
  const encoder = task.options.gpu ? (await detectGpuEncoder(ffmpeg, control)) || CPU_ENCODER : CPU_ENCODER;
  if (log) log(`Klip beda spek, re-encode pakai ${encoder.label}.`);
  const inputs = [];
  picked.forEach((p) => inputs.push('-i', p));
  const chains = picked.map((_, i) =>
    `[${i}:v]scale=1920:1080:force_original_aspect_ratio=decrease,` +
    `pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1[v${i}]`).join(';');
  const concatIn = picked.map((_, i) => `[v${i}]`).join('');
  const filter = `${chains};${concatIn}concat=n=${picked.length}:v=1:a=0[vout]`;
  await run(ffmpeg, [
    '-y', ...inputs, '-filter_complex', filter, '-map', '[vout]', '-an',
    ...encoder.args, '-t', String(mainDur), dst,
  ], control, onTime);
  return dst;
}

/* ---------- intro ---------- */

/* Siapkan intro: video-only dengan spek menyamai video utama
 * (re-encode intro saja kalau spek beda, sisanya copy), plus audio
 * intro sebagai AAC 48k kalau opsi audio intro dipakai. */
async function prepareIntro(ffmpeg, ffprobe, introPath, mainVideoPath, workDir, task, ctx) {
  const { control, log } = ctx;
  const introInfo = await probe(ffprobe, introPath);
  const mainInfo = await probe(ffprobe, mainVideoPath);
  const iv = introInfo.video;
  const mv = mainInfo.video;
  if (!iv) throw new Error('File intro tidak punya trek video.');
  const introDur = introInfo.duration;
  const sameSpec = mv && iv.codec === mv.codec && iv.width === mv.width &&
    iv.height === mv.height && Math.abs(iv.fps - mv.fps) < 0.01;

  const introVideo = path.join(workDir, 'intro_video.mp4');
  if (sameSpec) {
    await run(ffmpeg, [
      '-y', '-i', introPath, '-map', '0:v:0', '-an', '-c:v', 'copy', introVideo,
    ], control, null);
  } else {
    const encoder = task.options.gpu ? (await detectGpuEncoder(ffmpeg, control)) || CPU_ENCODER : CPU_ENCODER;
    if (log) log(`Spek intro beda, intro di-re-encode pakai ${encoder.label}.`);
    const w = mv ? mv.width : 1920;
    const h = mv ? mv.height : 1080;
    const fps = mv && mv.fps ? Math.round(mv.fps) : 30;
    await run(ffmpeg, [
      '-y', '-i', introPath, '-map', '0:v:0', '-an',
      '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setsar=1`,
      ...encoder.args, introVideo,
    ], control, null);
  }

  let introAudio = null;
  if (task.introAudio) {
    introAudio = path.join(workDir, 'intro_audio.m4a');
    if (introInfo.audio) {
      await encodeAudioAac(ffmpeg, introPath, introAudio, control);
    } else {
      // Intro tanpa trek audio: isi hening sepanjang intro, bukan error.
      await run(ffmpeg, [
        '-y', '-f', 'lavfi', '-i', `anullsrc=r=${AUDIO_RATE}:cl=stereo`,
        '-t', String(introDur), '-c:a', 'aac', '-b:a', AUDIO_BITRATE, '-ac', '2', introAudio,
      ], control, null);
    }
  }
  return { introVideo, introAudio, introDur };
}

/* ---------- orkestrasi satu task ---------- */

/* task: {videoMode, videoPath, introPath, introAudio, audioMode,
 *        audioPath, audioFiles (urutan final), options{fast,gpu,
 *        normalize,timestamps}, outputPath}
 * ctx: {ffmpeg, ffprobe, control, log(msg), progress(pct0to100, stage)} */
async function renderTask(task, ctx) {
  const { ffmpeg, ffprobe, control, log } = ctx;
  const progress = ctx.progress || (() => {});
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bringas_render_'));
  try {
    // 1) Audio
    progress(2, 'Menyiapkan audio');
    let audio;
    if (task.audioMode === 'folder') {
      if (!task.audioFiles || !task.audioFiles.length) throw new Error('Daftar audio kosong.');
      audio = await buildAudioFolder(ffmpeg, ffprobe, task.audioFiles, workDir, {
        fast: task.options.fast, control, log,
        progress: (f) => progress(2 + f * 48, 'Normalize audio'),
      });
    } else {
      audio = await buildAudioSingle(ffmpeg, ffprobe, task.audioPath, workDir, {
        fast: task.options.fast, normalize: task.options.normalize, control,
      });
    }
    const audioDur = audio.duration;
    if (!audioDur || audioDur <= 0) throw new Error('Durasi audio tidak terbaca.');

    // 2) Durasi: musik tidak pernah kepotong, durasi ngikut audio.
    let introDur = 0;
    if (task.introPath) {
      const ii = await probe(ffprobe, task.introPath);
      introDur = ii.duration;
    }
    const mainDur = task.introPath && !task.introAudio
      ? Math.max(0.1, audioDur - introDur)
      : audioDur;
    const totalDur = task.introPath && task.introAudio ? introDur + audioDur : audioDur;

    // 3) Video utama
    progress(52, 'Menyiapkan video');
    const mainVideo = await buildMainVideo(ffmpeg, ffprobe, task, mainDur, workDir, {
      control, log, progress: (f) => progress(52 + f * 36, 'Menyiapkan video'),
    });

    // 4) Intro + audio final
    let videoInputArgs;
    let finalAudio = audio.audioPath;
    if (task.introPath) {
      progress(90, 'Menempel intro');
      const intro = await prepareIntro(ffmpeg, ffprobe, task.introPath, mainVideo, workDir, task, ctx);
      const listPath = concatListFile(workDir, 'final_video_concat.txt', [intro.introVideo, mainVideo]);
      videoInputArgs = ['-f', 'concat', '-safe', '0', '-i', listPath];
      if (task.introAudio) {
        let music = audio.audioPath;
        if (audio.codec !== 'aac') {
          // Concat copy butuh codec sama: MP3 tunggal di-encode AAC di
          // kasus khusus ini saja.
          music = path.join(workDir, 'music_aac.m4a');
          await encodeAudioAac(ffmpeg, audio.audioPath, music, control);
        }
        const aList = concatListFile(workDir, 'final_audio_concat.txt', [intro.introAudio, music]);
        finalAudio = path.join(workDir, 'final_audio.m4a');
        await run(ffmpeg, [
          '-y', '-f', 'concat', '-safe', '0', '-i', aList, '-c', 'copy', finalAudio,
        ], control, null);
      }
    } else {
      videoInputArgs = ['-i', mainVideo];
    }

    // 5) Mux final (copy semua)
    progress(94, 'Menggabung video + audio');
    await run(ffmpeg, [
      '-y', ...videoInputArgs, '-i', finalAudio,
      '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
      '-t', String(totalDur), '-movflags', '+faststart', task.outputPath,
    ], control, (t) => progress(94 + Math.min(1, t / Math.max(1, totalDur)) * 6, 'Menggabung video + audio'));

    // 6) Timestamp chapters (audio folder saja)
    let timestampsPath = null;
    if (task.options.timestamps && audio.entries) {
      const offset = task.introPath && task.introAudio ? introDur : 0;
      timestampsPath = task.outputPath.replace(/\.[^.]+$/, '') + '_timestamps.txt';
      fs.writeFileSync(timestampsPath, logic.buildChaptersText(audio.entries, offset), 'utf8');
    }

    progress(100, 'Selesai');
    return { outputPath: task.outputPath, timestampsPath, duration: totalDur };
  } catch (err) {
    try { if (fs.existsSync(task.outputPath)) fs.unlinkSync(task.outputPath); } catch (_) {}
    throw err;
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = {
  AUDIO_RATE, AUDIO_BITRATE, TARGET_LUFS, TARGET_TP, TARGET_LRA,
  RenderCancelled, RenderControl, run, probe,
  listAudioFiles, listVideoFiles,
  loudnormMeasure, loudnormEncodeFile, encodeAudioAac,
  buildAudioSingle, buildAudioFolder,
  detectGpuEncoder, buildMainVideo, prepareIntro, renderTask,
  _resetGpuCache: () => { gpuCache = undefined; },
};
