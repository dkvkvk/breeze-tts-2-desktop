'use strict';

const VoiceTrackTasks = (() => {
  function metrics({ done = 0, total = 0, start, speed, queued }, now) {
    const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
    const elapsed = Math.max(0, (now - start) / 1000);
    const remaining = queued || !ratio || !elapsed ? null : Math.ceil(speed > 0
      ? (total - done) / speed : elapsed * (1 - ratio) / ratio);
    return { percent: Math.floor(ratio * 100), remaining };
  }

  function bind({ switchTab }) {
    const { el, api, bus, toast } = VoiceTrackCore;
    const tasks = new Map();
    const box = $('task-center'), button = $('task-open'), list = $('task-items');
    const setting = $('task-notify');
    const storage = 'voicetrack.taskNotifications';
    setting.checked = localStorage.getItem(storage) !== 'off';
    setting.onchange = () => localStorage.setItem(storage, setting.checked ? 'on' : 'off');

    function expand(open) {
      list.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
    button.onclick = () => expand(list.hidden);
    document.addEventListener('click', event => { if (!box.contains(event.target)) expand(false); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !list.hidden) { expand(false); button.focus(); } });

    function render() {
      const rows = [...tasks.values()].sort((a, b) => Number(!!a.queued) - Number(!!b.queued));
      box.hidden = !rows.length;
      $('task-empty').hidden = !box.hidden;
      if (!rows.length) { expand(false); list.replaceChildren(); return; }
      button.textContent = '当前任务 ' + (rows.length > 1 ? rows.length + ' · ' : '') + metrics(rows[0], Date.now()).percent + '%';
      const focus = document.activeElement?.dataset.taskAction;
      list.replaceChildren(...rows.map(row => {
        const { percent, remaining } = metrics(row, Date.now());
        const eta = remaining == null ? '估算中' : remaining >= 60
          ? '约 ' + Math.ceil(remaining / 60) + ' 分钟' : '约 ' + remaining + ' 秒';
        const progress = row.queued ? '排队中' : percent + '% · ' + row.count + ' · ' + eta;
        return el('section', {}, el('strong', {}, row.label),
          el('progress', { value: percent, max: 100, 'aria-label': row.label }), el('small', {}, progress),
          el('button', { type: 'button', class: 'btn btn-sm', 'data-task-action': row.id + ':open',
            onclick: () => { expand(false); row.jump ? row.jump() : switchTab(row.page); }
          }, '返回任务'),
          el('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'data-task-action': row.id + ':stop',
            onclick: async () => { try { await row.stop(); } catch (error) { toast(error.message); } }
          }, '停止'));
      }));
      if (focus) [...list.querySelectorAll('button')].find(b => b.dataset.taskAction === focus)?.focus({ preventScroll: true });
    }

    function finish({ id, failed }) {
      const task = tasks.get(id);
      if (!task) return;
      tasks.delete(id);
      const elapsedMs = Date.now() - task.start;
      if (setting.checked && elapsedMs > 10000 && ['chapter', 'longform', 'director', 'watch'].includes(task.kind)) {
        api.json('/local/task-notification', {
          method: 'POST', json: { kind: task.kind, elapsedMs, failed: Boolean(failed) }
        }).catch(() => {});
      }
      render();
    }
    function progress(row) {
      tasks.set(row.id, { start: Date.now(), ...tasks.get(row.id), ...row });
      render();
    }
    bus.on('task:progress', progress);
    bus.on('task:finish', finish);

    async function poll() {
      try {
        const { jobs, download, masterStage, watch } = await api.json('/local/tasks');
        const previous = tasks.get('watch');
        const task = watch?.task;
        if (previous && previous.run !== task?.id) {
          // Stopping or changing the rule is not a completion notification.
          if (watch?.lastFinish?.id === previous.run) finish({ id: 'watch', failed: watch.lastFinish.failed });
          else { tasks.delete('watch'); render(); }
        }
        if (task) progress({
          id: 'watch', run: task.id, kind: 'watch', label: '自动化热文件夹', jump: () => window.VoiceTrackWatch?.open(),
          queued: task.waiting, done: task.done, total: task.total, start: task.start,
          count: task.done + '/' + task.total + ' 步 · 排队 ' + watch.queued,
          stop: () => api.json('/local/watch/stop', { method: 'POST' })
        });
        const active = new Set();
        const master = tasks.get('master');
        if (master && masterStage > master.done) progress({ ...master, done: masterStage,
          count: ['准备音频', '解码', '人声处理', '响度校准', '混音', '峰值限制', '编码', '归档'][masterStage] });
        for (const job of jobs) {
          const id = 'job:' + job.id;
          if (!['queued', 'running'].includes(job.state)) {
            finish({ id, failed: job.state !== 'complete' });
            continue;
          }
          active.add(id);
          const long = job.workspace === 'longform';
          progress({ id, kind: job.workspace, label: (long ? '长文 · ' : '章节 · ') + job.title,
            page: job.workspace, jump: () => {
              switchTab(job.workspace);
              if (!long) {
                const history = $('chapter-history');
                if ([...history.options].some(option => option.value === job.id)) {
                  history.value = job.id;
                  history.dispatchEvent(new Event('change'));
                }
              }
            }, queued: job.state === 'queued', done: job.completed, total: job.total,
            start: Date.parse(job.queuedAt) || Date.now(),
            count: job.completed + '/' + job.total + ' 句',
            stop: () => api.json('/api/v1/jobs/' + job.id + '/cancel', { method: 'POST' }) });
        }
        for (const id of tasks.keys()) if (id.startsWith('job:') && !active.has(id)) finish({ id, failed: true });
        if (download?.running) {
          const done = download.bytes || 0;
          progress({ id: 'model', label: '模型 · ' + (download.file || '下载'), done, total: download.total || 0,
            count: Math.floor(done / 1048576) + ' MiB', speed: download.speed * 1048576,
            jump: () => $('model-open').click(), stop: () => api.json('/local/download-stop', { method: 'POST' }) });
        } else if (tasks.has('model')) {
          finish({ id: 'model' });
          if (!download?.error) bus.emit('models:changed');
        }
      } catch { /* A transient poll failure is not evidence of a completed task. */ }
      finally { setTimeout(poll, tasks.size ? 850 : 2200); }
    }
    poll();
  }

  return { bind, metrics };
})();
if (typeof module === 'object') module.exports = VoiceTrackTasks;
