'use strict';

const rendered = new WeakMap();

export function paintShots({ storyboard, shotClips, expandedSet, playingIdx, shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, usable, fmtSec, playShotInline, synthesizeOne, changed, renderShots, rebuildFinalMix, clearFinal, takes, takeControls }) {
  if (!storyboard) { rendered.delete(shotsEl); shotsEl.replaceChildren(); return; }
  const prior = rendered.get(shotsEl) || new Map();
  const next = new Map();
  const currentIds = new Set(storyboard.shots.map(shot => shot.id));
  for (const [id, item] of prior) if (!currentIds.has(id)) item.node.remove();
  const target = shotsEl.children.length ? shotsEl : document.createDocumentFragment();
  const cast = storyboard.cast.map(role => role.name);
  let previous = null;
  const total = storyboard.shots.length;
  const doneCount = storyboard.shots.filter((_, i) => usable(i)).length;
  const failedCount = storyboard.shots.filter((_, i) => shotClips[i] && shotClips[i].error).length;
  const remainCount = total - doneCount;
  boardTitle.textContent = storyboard.title;
  boardMeta.textContent = storyboard.cast.length + ' 角色 · ' + doneCount + '/' + total + ' 镜完成' +
    (failedCount ? (' · ' + failedCount + ' 镜失败') : '');
  resumeBtn.hidden = !((doneCount > 0 || failedCount > 0) && remainCount > 0);
  resumeBtn.textContent = doneCount === 0 && failedCount > 0
    ? ('重试失败（' + failedCount + '）')
    : ('继续未完成（剩 ' + remainCount + ' 镜）');
  toggleAllBtn.textContent = expandedSet.size >= total ? '全部收起' : '全部展开';

  storyboard.shots.forEach((shot, idx) => {
    const info = shotClips[idx];
    const ready = usable(idx);
    const isExpanded = expandedSet.has(idx);
    const fingerprint = JSON.stringify([idx, ready, info?.error, info?.durSec, isExpanded, idx === playingIdx,
      shot.speaker, takes[shot.id]?.locked, takes[shot.id]?.takes.map(take => take.id), cast]);
    const cached = prior.get(shot.id);
    const expected = previous ? previous.nextSibling : target.firstChild;
    if (cached?.fingerprint === fingerprint && cached.shot === shot) {
      if (cached.node !== expected) target.insertBefore(cached.node, expected);
      next.set(shot.id, cached);
      previous = cached.node;
      return;
    }
    const card = document.createElement('div');
    card.className = 'aid-shot' + (info && info.error ? ' is-error' : '');
    card.dataset.shotIdx = String(idx);

    // 紧凑 1 行摘要
    const row = document.createElement('div');
    row.className = 'aid-shot-row';
    row.onclick = () => {
      if (expandedSet.has(idx)) expandedSet.delete(idx);
      else expandedSet.add(idx);
      renderShots();
    };

    const num = document.createElement('span');
    num.className = 'aid-shot-num';
    num.textContent = '#' + (idx + 1);

    const spk = document.createElement('span');
    spk.className = 'aid-shot-spk';
    spk.textContent = shot.speaker;

    const prev = document.createElement('span');
    prev.className = 'aid-shot-preview';
    prev.textContent = shot.text || '（空台词）';

    const st = document.createElement('span');
    st.className = 'aid-shot-state' + (ready ? ' is-done' : (info && info.error ? ' is-err' : ''));
    st.textContent = ready ? fmtSec(info.durSec) : (info && info.error ? '失败' : '待生成');
    if (info && info.error) st.title = info.error;

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'aid-icon-btn' + (playingIdx === idx ? ' is-playing' : '');
    playBtn.append(window.VoiceTrackCore.icon(playingIdx === idx ? 'pause' : 'play'));
    playBtn.title = ready ? '试听本镜' : '生成并试听本镜';
    playBtn.onclick = e => {
      e.stopPropagation();
      if (usable(idx)) playShotInline(idx);
      else synthesizeOne(idx, playBtn);
    };

    const expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'aid-icon-btn';
    expBtn.textContent = isExpanded ? '收起 ▴' : '精调 ▾';
    expBtn.onclick = e => {
      e.stopPropagation();
      if (expandedSet.has(idx)) expandedSet.delete(idx);
      else expandedSet.add(idx);
      renderShots();
    };

    row.append(num, spk, prev, st, playBtn, expBtn);
    card.appendChild(row);

    // 展开后的精细调整区
    const detail = document.createElement('div');
    detail.className = 'aid-shot-detail';
    detail.hidden = !isExpanded;

    if (isExpanded) {
      const g = document.createElement('div');
      g.className = 'aid-detail-grid';

      const spkSel = document.createElement('select');
      for (const c of storyboard.cast) spkSel.add(new Option(c.name, c.name));
      spkSel.value = shot.speaker;
      spkSel.onchange = () => { shot.speaker = spkSel.value; changed(); renderShots(); rebuildFinalMix(); };

      const sceneIn = document.createElement('input');
      sceneIn.type = 'text';
      sceneIn.value = shot.scene || '';
      sceneIn.placeholder = '分镜场景备注';
      sceneIn.oninput = () => { shot.scene = sceneIn.value; changed(); };

      const instIn = document.createElement('input');
      instIn.type = 'text';
      instIn.value = shot.instruction || '';
      instIn.placeholder = '表演语气指令（如：低沉缓慢、略带焦急）';
      instIn.oninput = () => { shot.instruction = instIn.value; changed(); };

      g.append(spkSel, sceneIn, instIn);

      const ta = document.createElement('textarea');
      ta.rows = 2;
      ta.value = shot.text;
      ta.maxLength = 1000;
      ta.oninput = () => { shot.text = ta.value; prev.textContent = ta.value || '（空台词）'; changed(); clearFinal(); };
      ta.onchange = () => { st.textContent = usable(idx) ? fmtSec(info.durSec) : '待生成'; rebuildFinalMix(); };

      const foot = document.createElement('div');
      foot.className = 'aid-detail-foot';

      const cfgLbl = document.createElement('span'); cfgLbl.className = 'aid-hint'; cfgLbl.textContent = '引导';
      const cfgIn = document.createElement('input');
      cfgIn.className = 'aid-detail-num'; cfgIn.type = 'number'; cfgIn.step = '0.1'; cfgIn.min = '1.0'; cfgIn.max = '3.0';
      cfgIn.value = String(shot.cfgScale || 1.6);
      cfgIn.oninput = () => { shot.cfgScale = Math.min(3, Math.max(1, Number(cfgIn.value) || 1.6)); changed(); };

      const pLbl = document.createElement('span'); pLbl.className = 'aid-hint'; pLbl.textContent = '停顿ms';
      const pauseIn = document.createElement('input');
      pauseIn.className = 'aid-detail-num'; pauseIn.type = 'number'; pauseIn.step = '50'; pauseIn.min = '100'; pauseIn.max = '3000';
      pauseIn.value = String(shot.pauseMs || 550);
      pauseIn.oninput = () => { shot.pauseMs = Math.min(3000, Math.max(0, Number(pauseIn.value) || 0)); changed(); };
      pauseIn.onchange = rebuildFinalMix;

      const rerunBtn = document.createElement('button');
      rerunBtn.type = 'button'; rerunBtn.className = 'btn btn-sm';
      rerunBtn.textContent = ready ? '重录本镜' : '生成本镜';
      rerunBtn.onclick = () => synthesizeOne(idx, rerunBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn btn-sm btn-ghost';
      delBtn.textContent = '删除';
      delBtn.onclick = () => {
        storyboard.shots.splice(idx, 1);
        shotClips.splice(idx, 1);
        delete takes[shot.id];
        expandedSet.clear();
        changed();
        renderShots();
        rebuildFinalMix();
      };

      foot.append(cfgLbl, cfgIn, pLbl, pauseIn, rerunBtn, delBtn);
      if (info && info.error) {
        const errLine = document.createElement('div');
        errLine.className = 'aid-status is-err';
        errLine.textContent = '失败原因：' + info.error;
        detail.append(errLine);
      }
      detail.append(g, ta, foot, takeControls(shot, idx));
    }

    card.appendChild(detail);
    if (cached?.node === expected && expected) expected.replaceWith(card);
    else { target.insertBefore(card, expected); cached?.node.remove(); }
    next.set(shot.id, { node: card, fingerprint, shot });
    previous = card;
  });
  if (target !== shotsEl) shotsEl.append(target);
  rendered.set(shotsEl, next);
}
