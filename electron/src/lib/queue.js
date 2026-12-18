'use strict';
/* BRINGAS RENDER — antrean task.
 * Render jalan berurutan satu-satu; task baru boleh ditambah kapan
 * saja selagi render berjalan (form tidak pernah kekunci). Task yang
 * masih menunggu bisa dihapus/digeser; yang berjalan cuma bisa
 * dibatalkan. Task gagal tidak menghentikan antrean. */
const { RenderControl, RenderCancelled } = require('./render');

let seq = 0;

class RenderQueue {
  /* runTask(task, control, report) -> Promise<result>
   * report(pct, stage) untuk progress task yang berjalan.
   * onChange(snapshot) dipanggil tiap ada perubahan. */
  constructor(runTask, onChange) {
    this.runTask = runTask;
    this.onChange = onChange || (() => {});
    this.tasks = [];
    this.running = false;
    this.currentControl = null;
    this.autoShutdown = false;
    this.onDrained = null; // dipanggil saat antrean habis (auto shutdown)
  }

  snapshot() {
    return {
      running: this.running,
      autoShutdown: this.autoShutdown,
      tasks: this.tasks.map((t) => ({
        id: t.id, label: t.label, status: t.status,
        progress: t.progress, stage: t.stage, error: t.error,
        estimateBytes: t.estimateBytes, outputPath: t.payload.outputPath,
        audioLabel: t.audioLabel, modeLabel: t.modeLabel,
      })),
      totalEstimateBytes: this.tasks
        .filter((t) => t.status === 'menunggu' || t.status === 'berjalan')
        .reduce((a, t) => a + (t.estimateBytes || 0), 0),
    };
  }

  emit() { this.onChange(this.snapshot()); }

  add({ label, audioLabel, modeLabel, estimateBytes, payload }) {
    const task = {
      id: `task-${++seq}`, label, audioLabel, modeLabel,
      estimateBytes: estimateBytes || 0, payload,
      status: 'menunggu', progress: 0, stage: '', error: '',
    };
    this.tasks.push(task);
    this.emit();
    return task.id;
  }

  remove(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t || t.status === 'berjalan') return false;
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.emit();
    return true;
  }

  move(id, dir) {
    const i = this.tasks.findIndex((x) => x.id === id);
    if (i < 0 || this.tasks[i].status !== 'menunggu') return false;
    const j = i + dir;
    if (j < 0 || j >= this.tasks.length) return false;
    if (this.tasks[j].status === 'berjalan') return false;
    [this.tasks[i], this.tasks[j]] = [this.tasks[j], this.tasks[i]];
    this.emit();
    return true;
  }

  clearWaiting() {
    this.tasks = this.tasks.filter((t) => t.status === 'berjalan');
    this.emit();
  }

  clearFinished() {
    this.tasks = this.tasks.filter((t) =>
      t.status === 'menunggu' || t.status === 'berjalan');
    this.emit();
  }

  setAutoShutdown(on) {
    this.autoShutdown = !!on;
    this.emit();
  }

  cancelCurrent() {
    if (this.currentControl) this.currentControl.cancel();
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.emit();
    try {
      for (;;) {
        const task = this.tasks.find((t) => t.status === 'menunggu');
        if (!task) break;
        task.status = 'berjalan';
        task.progress = 0;
        task.stage = 'Mulai';
        task.error = '';
        this.emit();
        const control = new RenderControl();
        this.currentControl = control;
        try {
          await this.runTask(task, control, (pct, stage) => {
            task.progress = Math.round(pct);
            if (stage) task.stage = stage;
            this.emit();
          });
          task.status = 'selesai';
          task.progress = 100;
          task.stage = 'Selesai';
        } catch (err) {
          if (err instanceof RenderCancelled || control.cancelled) {
            task.status = 'dibatalkan';
            task.stage = 'Dibatalkan';
          } else {
            task.status = 'gagal';
            task.stage = 'Gagal';
            task.error = String((err && err.message) || err);
          }
        } finally {
          this.currentControl = null;
          this.emit();
        }
      }
    } finally {
      this.running = false;
      this.emit();
      if (this.onDrained) this.onDrained(this.snapshot());
    }
  }
}

module.exports = { RenderQueue };
