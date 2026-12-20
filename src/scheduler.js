const { getSettings, updateSettings, logAudit } = require('./auth');
const { mtaManager } = require('./mtaManager');
const { createBackup } = require('./backupManager');

class Scheduler {
  constructor() {
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 30000);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  tick() {
    const settings = getSettings();
    const list = Array.isArray(settings.schedules) ? settings.schedules : [];
    if (!list.length) return;

    const now = Date.now();
    let changed = false;

    for (const task of list) {
      if (!task.enabled) continue;
      const intervalMs = Math.max(5, parseInt(task.intervalMinutes, 10) || 60) * 60 * 1000;
      const last = task.lastRunAt ? new Date(task.lastRunAt).getTime() : 0;
      if (last === 0) {
        task.lastRunAt = new Date(now).toISOString();
        changed = true;
        continue;
      }
      if (now - last >= intervalMs) {
        task.lastRunAt = new Date(now).toISOString();
        changed = true;
        this.runTask(task);
      }
    }

    if (changed) {
      updateSettings({ schedules: list });
    }
  }

  runTask(task) {
    try {
      if (task.type === 'command') {
        if (mtaManager.process && task.payload) {
          mtaManager.sendCommand(task.payload, 'scheduler');
        }
      } else if (task.type === 'backup') {
        const b = createBackup({ scope: task.payload || 'deathmatch', label: 'auto' });
        mtaManager.pushConsole(`[Scheduler] Created automatic backup: ${b.name}`, 'system');
        logAudit('scheduler', 'auto_backup', b.name);
      } else if (task.type === 'restart') {
        if (mtaManager.process) {
          mtaManager.restart('scheduler').catch(() => {});
        }
      }
    } catch (err) {
      mtaManager.pushConsole(`[Scheduler] Task "${task.name}" error: ${err.message}`, 'warn');
    }
  }
}

const scheduler = new Scheduler();
module.exports = { scheduler };
