'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const logic = require('../src/lib/logic');
const { RenderQueue } = require('../src/lib/queue');
const { RenderCancelled } = require('../src/lib/render');

const rng = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

test('orderAudioFiles: pin di depan persis urutan pin, sisanya alfabet', () => {
  const files = ['c.mp3', 'a.mp3', 'b.mp3', 'd.mp3'];
  assert.deepStrictEqual(
    logic.orderAudioFiles(files, ['b.mp3', 'd.mp3'], false),
    ['b.mp3', 'd.mp3', 'a.mp3', 'c.mp3']);
});

test('orderAudioFiles: acak tetap pin di depan', () => {
  const files = ['a', 'b', 'c', 'd', 'e'];
  const out = logic.orderAudioFiles(files, ['c'], true, rng(42));
  assert.strictEqual(out[0], 'c');
  assert.deepStrictEqual(out.slice().sort(), files);
});

test('pickRandomSongs: jumlah pas, pin aman, tanpa duplikat', () => {
  const files = Array.from({ length: 20 }, (_, i) => `lagu${i}.mp3`);
  const out = logic.pickRandomSongs(files, ['lagu3.mp3', 'lagu7.mp3'], 12, rng(7));
  assert.strictEqual(out.length, 12);
  assert.ok(out.includes('lagu3.mp3') && out.includes('lagu7.mp3'));
  assert.strictEqual(new Set(out).size, 12);
});

test('pickRandomSongs: pin menang atas jumlah, count besar = semua', () => {
  const files = ['a', 'b', 'c'];
  assert.deepStrictEqual(logic.pickRandomSongs(files, ['a', 'b'], 1, rng(1)), ['a', 'b']);
  assert.deepStrictEqual(logic.pickRandomSongs(files, [], 99, rng(1)), files);
  assert.deepStrictEqual(logic.pickRandomSongs(files, [], 0, rng(1)), files);
});

test('mergeFileLists: duplikat dilewati, yang dihapus tidak balik', () => {
  const out = logic.mergeFileLists(['a', 'b'], ['b', 'c', 'd'], new Set(['d']));
  assert.deepStrictEqual(out, ['a', 'b', 'c']);
});

test('formatTimestamp + chapters dengan offset intro', () => {
  assert.strictEqual(logic.formatTimestamp(0), '0:00');
  assert.strictEqual(logic.formatTimestamp(65), '1:05');
  assert.strictEqual(logic.formatTimestamp(273.2), '4:33');
  assert.strictEqual(logic.formatTimestamp(3661), '1:01:01');
  const text = logic.buildChaptersText(
    [{ file: 'A_Thousand_Miles.mp3', duration: 273 }, { file: 'Electric Feeling.wav', duration: 210 }],
    10);
  assert.strictEqual(text, '0:10 A Thousand Miles\n4:43 Electric Feeling\n');
});

test('uniqueOutputPath: tidak pernah menimpa', () => {
  const existing = new Set(['/out/Mix.mp4', '/out/Mix (1).mp4']);
  assert.strictEqual(
    logic.uniqueOutputPath('/out', 'Mix', '.mp4', (p) => existing.has(p)),
    '/out/Mix (2).mp4');
  assert.strictEqual(
    logic.uniqueOutputPath('/out', 'Baru', '.mp4', (p) => existing.has(p)),
    '/out/Baru.mp4');
});

test('pickVideoClips: stok kurang diduplikat sampai nutup durasi', () => {
  const clips = [{ path: 'a.mp4', duration: 10 }, { path: 'b.mp4', duration: 10 }];
  const picked = logic.pickVideoClips(clips, 55, rng(3));
  assert.ok(picked.length >= 6);
  assert.ok(picked.every((p) => p === 'a.mp4' || p === 'b.mp4'));
});

test('estimate + formatBytes', () => {
  const bytes = logic.estimateTaskBytes(3600, 8000000, 320000);
  assert.ok(bytes > 3.5e9 && bytes < 3.9e9);
  assert.strictEqual(logic.formatBytes(0), '0 MB');
  assert.ok(logic.formatBytes(2 * 1024 * 1024 * 1024).includes('GB'));
});

test('queue: jalan berurutan, tambah selagi jalan, gagal tidak menghentikan', async () => {
  const order = [];
  let queue;
  queue = new RenderQueue(async (task, control, report) => {
    order.push(`mulai:${task.label}`);
    report(50, 'setengah');
    await new Promise((r) => setTimeout(r, 20));
    if (task.label === 'B') throw new Error('sengaja gagal');
    order.push(`selesai:${task.label}`);
  }, () => {});
  queue.add({ label: 'A', payload: { outputPath: '/tmp/a.mp4' } });
  queue.add({ label: 'B', payload: { outputPath: '/tmp/b.mp4' } });
  const run = queue.start();
  // Tambah task selagi A berjalan: form tidak kekunci.
  queue.add({ label: 'C', payload: { outputPath: '/tmp/c.mp4' } });
  await run;
  assert.deepStrictEqual(order, ['mulai:A', 'selesai:A', 'mulai:B', 'mulai:C', 'selesai:C']);
  const snap = queue.snapshot();
  assert.deepStrictEqual(snap.tasks.map((t) => t.status), ['selesai', 'gagal', 'selesai']);
});

test('queue: cancel task berjalan, antrean lanjut', async () => {
  const queue = new RenderQueue(async (task, control) => {
    if (task.label === 'lama') {
      await new Promise((resolve, reject) => {
        const iv = setInterval(() => {
          if (control.cancelled) { clearInterval(iv); reject(new RenderCancelled()); }
        }, 5);
      });
    }
  }, () => {});
  queue.add({ label: 'lama', payload: { outputPath: '/tmp/x.mp4' } });
  queue.add({ label: 'cepat', payload: { outputPath: '/tmp/y.mp4' } });
  const run = queue.start();
  await new Promise((r) => setTimeout(r, 30));
  queue.cancelCurrent();
  await run;
  assert.deepStrictEqual(queue.snapshot().tasks.map((t) => t.status), ['dibatalkan', 'selesai']);
});

test('queue: hapus/geser hanya task menunggu', async () => {
  const queue = new RenderQueue(async () => {}, () => {});
  const a = queue.add({ label: 'A', payload: { outputPath: '/tmp/a.mp4' } });
  const b = queue.add({ label: 'B', payload: { outputPath: '/tmp/b.mp4' } });
  assert.strictEqual(queue.move(b, -1), true);
  assert.deepStrictEqual(queue.snapshot().tasks.map((t) => t.label), ['B', 'A']);
  assert.strictEqual(queue.remove(a), true);
  assert.deepStrictEqual(queue.snapshot().tasks.map((t) => t.label), ['B']);
});
