'use strict';
/* Tes integrasi ffmpeg asli. Dilewati kalau ffmpeg tidak ada. */
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const render = require('../src/lib/render');

const FFMPEG = process.env.BRINGAS_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.BRINGAS_FFPROBE || 'ffprobe';
let hasFfmpeg = true;
try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }); } catch (_) { hasFfmpeg = false; }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bringas_render_test_'));
const P = (n) => path.join(tmp, n);

function make(args) { execFileSync(FFMPEG, ['-y', '-v', 'error', ...args]); }

before(() => {
  if (!hasFfmpeg) return;
  make(['-f', 'lavfi', '-i', 'color=c=purple:s=640x360:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', P('master.mp4')]);
  make(['-f', 'lavfi', '-i', 'color=c=teal:s=640x360:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-ar', '48000', '-shortest', P('intro.mp4')]);
  make(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-ar', '48000', '-ac', '2', P('song.wav')]);
  make(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-ar', '44100', '-ac', '2', P('lagu1.mp3')]);
  make(['-f', 'lavfi', '-i', 'sine=frequency=550:duration=3', '-ar', '44100', '-ac', '2', P('lagu2.mp3')]);
  fs.mkdirSync(P('klip'), { recursive: true });
  make(['-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', P('klip/a.mp4')]);
  make(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24', P('klip/b.mp4')]);
});

const ctx = (control) => ({
  ffmpeg: FFMPEG, ffprobe: FFPROBE,
  control: control || new render.RenderControl(),
  log: () => {}, progress: () => {},
});
const baseTask = (over) => ({
  videoMode: 'file', videoPath: P('master.mp4'),
  introPath: '', introAudio: false,
  audioMode: 'file', audioPath: P('song.wav'), audioFiles: [],
  options: { fast: true, gpu: false, normalize: true, timestamps: true },
  outputPath: P('out.mp4'),
  ...over,
});

test('loudnorm fast: output WAJIB 48000 (bukan 96000)', { skip: !hasFfmpeg }, async () => {
  const dst = P('ln_fast.m4a');
  await render.loudnormEncodeFile(FFMPEG, P('song.wav'), dst, { fast: true });
  const info = await render.probe(FFPROBE, dst);
  assert.strictEqual(info.audio.sampleRate, 48000);
});

test('loudnorm best dual-pass: output WAJIB 48000', { skip: !hasFfmpeg }, async () => {
  const dst = P('ln_best.m4a');
  await render.loudnormEncodeFile(FFMPEG, P('song.wav'), dst, { fast: false });
  const info = await render.probe(FFPROBE, dst);
  assert.strictEqual(info.audio.sampleRate, 48000);
});

test('audio folder: gabungan durasi + rate 48000 + entries chapters', { skip: !hasFfmpeg }, async () => {
  const work = fs.mkdtempSync(path.join(tmp, 'work-'));
  const res = await render.buildAudioFolder(FFMPEG, FFPROBE, [P('lagu1.mp3'), P('lagu2.mp3')], work,
    { fast: true, control: new render.RenderControl() });
  assert.ok(Math.abs(res.duration - 7) < 0.6, `durasi ${res.duration}`);
  const info = await render.probe(FFPROBE, res.audioPath);
  assert.strictEqual(info.audio.sampleRate, 48000);
  assert.strictEqual(res.entries.length, 2);
});

test('renderTask loop + WAV: durasi ikut audio, rate 48000', { skip: !hasFfmpeg }, async () => {
  const out = P('out_loop.mp4');
  await render.renderTask(baseTask({ outputPath: out }), ctx());
  const info = await render.probe(FFPROBE, out);
  assert.ok(Math.abs(info.duration - 6) < 0.6, `durasi ${info.duration}`);
  assert.strictEqual(info.audio.sampleRate, 48000);
  assert.strictEqual(info.video.width, 640);
});

test('renderTask MP3 tunggal: audio copy 44100 utuh', { skip: !hasFfmpeg }, async () => {
  const out = P('out_mp3.mp4');
  await render.renderTask(baseTask({ audioPath: P('lagu1.mp3'), outputPath: out }), ctx());
  const info = await render.probe(FFPROBE, out);
  assert.strictEqual(info.audio.codec, 'mp3');
  assert.strictEqual(info.audio.sampleRate, 44100);
});

test('intro tanpa audio intro: musik dari detik 0, total = durasi audio', { skip: !hasFfmpeg }, async () => {
  const out = P('out_intro_visual.mp4');
  await render.renderTask(baseTask({
    introPath: P('intro.mp4'), introAudio: false, outputPath: out,
  }), ctx());
  const info = await render.probe(FFPROBE, out);
  assert.ok(Math.abs(info.duration - 6) < 0.7, `durasi ${info.duration}`);
  assert.strictEqual(info.audio.sampleRate, 48000);
});

test('intro pakai audio intro: total = intro + audio penuh', { skip: !hasFfmpeg }, async () => {
  const out = P('out_intro_audio.mp4');
  await render.renderTask(baseTask({
    introPath: P('intro.mp4'), introAudio: true, outputPath: out,
  }), ctx());
  const info = await render.probe(FFPROBE, out);
  assert.ok(Math.abs(info.duration - 8) < 0.7, `durasi ${info.duration}`);
  assert.strictEqual(info.audio.sampleRate, 48000);
});

test('intro + audio folder: timestamp geser sebesar intro', { skip: !hasFfmpeg }, async () => {
  const out = P('out_intro_folder.mp4');
  const res = await render.renderTask(baseTask({
    introPath: P('intro.mp4'), introAudio: true,
    audioMode: 'folder', audioFiles: [P('lagu1.mp3'), P('lagu2.mp3')],
    outputPath: out,
  }), ctx());
  assert.ok(res.timestampsPath && fs.existsSync(res.timestampsPath));
  const text = fs.readFileSync(res.timestampsPath, 'utf8');
  assert.ok(text.startsWith('0:02 lagu1'), text);
});

test('video folder beda spek: re-encode 1080p30 jalan', { skip: !hasFfmpeg }, async () => {
  const out = P('out_folder.mp4');
  await render.renderTask(baseTask({
    videoMode: 'folder', videoPath: P('klip'), outputPath: out,
  }), ctx());
  const info = await render.probe(FFPROBE, out);
  assert.strictEqual(info.video.width, 1920);
  assert.strictEqual(info.video.height, 1080);
  assert.ok(Math.abs(info.duration - 6) < 0.7, `durasi ${info.duration}`);
});

test('cancel: render panjang berhenti cepat, output parsial dihapus', { skip: !hasFfmpeg }, async () => {
  const control = new render.RenderControl();
  const out = P('out_cancel.mp4');
  // Audio folder banyak lagu supaya render cukup lama untuk dibatalkan.
  const files = Array.from({ length: 12 }, () => P('song.wav'));
  const promise = render.renderTask(baseTask({
    audioMode: 'folder', audioFiles: files,
    options: { fast: false, gpu: false, normalize: true, timestamps: false },
    outputPath: out,
  }), ctx(control));
  setTimeout(() => control.cancel(), 250);
  await assert.rejects(promise, render.RenderCancelled);
  assert.ok(!fs.existsSync(out));
});
