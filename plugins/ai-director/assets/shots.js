'use strict';

export function arrange(shots, index, action, offset) {
  const list = shots.map(shot => ({ ...shot }));
  const shot = list[index], next = list[index + 1];
  if (!shot) throw new Error('镜头不存在。');
  if (action === 'up' || action === 'down') {
    const dest = index + (action === 'up' ? -1 : 1);
    if (list[dest]) [list[index], list[dest]] = [list[dest], list[index]];
  } else if (action === 'merge') {
    if (!next || next.speaker !== shot.speaker) throw new Error('请选择相邻的同一角色镜头。');
    const separator = /[a-z0-9.!?]$/i.test(shot.text) && /^[a-z0-9]/i.test(next.text) ? ' ' : '';
    shot.text += separator + next.text;
    if (shot.text.length > 1000) throw new Error('合并后不能超过 1000 字。');
    shot.pauseMs = next.pauseMs;
    list.splice(index + 1, 1);
  } else if (action === 'delete') {
    list.splice(index, 1);
  } else if (action === 'insert' || action === 'split') {
    if (list.length >= 1000) throw new Error('单个工程最多 1000 镜。');
    const inserted = { ...shot, id: crypto.randomUUID(), text: '' };
    if (action === 'split') {
      if (!Number.isInteger(offset) || !shot.text.slice(0, offset).trim() || !shot.text.slice(offset).trim() ||
          /[\uDC00-\uDFFF]/.test(shot.text[offset])) throw new Error('请把光标移到台词的拆分位置。');
      inserted.text = shot.text.slice(offset);
      shot.text = shot.text.slice(0, offset);
    }
    list.splice(index + 1, 0, inserted);
  } else throw new Error('不支持的镜头操作。');
  return list.map((item, i) => ({ ...item, index: i + 1 }));
}

const rendered = new WeakMap();

export function paintShots({ storyboard, shotClips, expandedSet, playingIdx, shotsEl, boardTitle, boardMeta, resumeBtn, toggleAllBtn, usable, fmtSec, playShotInline, synthesizeOne, changed, renderShots, rebuildFinalMix, clearFinal, takes, takeControls, selection, refreshBatch, editShot }) {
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
    const fingerprint = JSON.stringify([idx, total, selection.has(shot.id), ready, info?.error, info?.durSec, isExpanded, idx === playingIdx,
      shot.speaker, storyboard.shots[idx + 1]?.speaker, takes[shot.id]?.locked, takes[shot.id]?.takes.map(take => take.id), cast]);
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
    playBtn.className = 'aid-icon-btn aid-shot-listen' + (playingIdx === idx ? ' is-playing' : '');
    playBtn.append(window.VoiceTrackCore.icon(playingIdx === idx ? 'pause' : 'play'));
    playBtn.title = playingIdx === idx ? '停止试听本镜' : ready ? '试听本镜' : '生成并试听本镜';
    playBtn.onclick = e => {
      e.stopPropagation();
      if (usable(idx)) {
        const restoreFocus = document.activeElement === playBtn;
        playShotInline(idx);
        if (restoreFocus) shotsEl.querySelector('[data-shot-idx="' + idx + '"] .aid-shot-listen')?.focus();
      } else synthesizeOne(idx, playBtn);
    };

    const expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'aid-icon-btn aid-shot-toggle';
    expBtn.title = isExpanded ? '收起镜头设置' : '展开镜头设置';
    expBtn.setAttribute('aria-label', expBtn.title + ' ' + (idx + 1));
    expBtn.textContent = isExpanded ? '收起 ▴' : '精调 ▾';
    expBtn.onclick = e => {
      e.stopPropagation();
      if (expandedSet.has(idx)) expandedSet.delete(idx);
      else expandedSet.add(idx);
      const restoreFocus = document.activeElement === expBtn;
      renderShots();
      if (restoreFocus) shotsEl.querySelector('[data-shot-idx="' + idx + '"] .aid-shot-toggle')?.focus();
    };

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = selection.has(shot.id);
    check.title = '选择镜头 ' + (idx + 1);
    check.setAttribute('aria-label', check.title);
    check.onclick = event => event.stopPropagation();
    check.onchange = () => {
      if (check.checked) selection.add(shot.id);
      else selection.delete(shot.id);
      refreshBatch();
    };
    playBtn.setAttribute('aria-label', playBtn.title);
    expBtn.setAttribute('aria-expanded', String(isExpanded));
    row.append(check, num, spk, prev, st, playBtn, expBtn);
    card.appendChild(row);

    // 展开后的精细调整区
    const detail = document.createElement('div');
    detail.className = 'aid-shot-detail';
    detail.id = 'aid-shot-detail-' + shot.id;
    expBtn.setAttribute('aria-controls', detail.id);
    detail.hidden = !isExpanded;

    if (isExpanded) {
      const g = document.createElement('div');
      g.className = 'aid-detail-grid';

      const spkSel = document.createElement('select');
      for (const c of storyboard.cast) spkSel.add(new Option(c.name, c.name));
      spkSel.value = shot.speaker;
      spkSel.setAttribute('aria-label', '本镜说话人');
      spkSel.onchange = () => { shot.speaker = spkSel.value; changed(); renderShots(); rebuildFinalMix(); };

      const sceneIn = document.createElement('input');
      sceneIn.type = 'text';
      sceneIn.value = shot.scene || '';
      sceneIn.placeholder = '分镜场景备注';
      sceneIn.setAttribute('aria-label', sceneIn.placeholder);
      sceneIn.oninput = () => { shot.scene = sceneIn.value; changed(); };

      const instIn = document.createElement('input');
      instIn.type = 'text';
      instIn.value = shot.instruction || '';
      instIn.placeholder = '表演语气指令（如：低沉缓慢、略带焦急）';
      instIn.setAttribute('aria-label', '本镜表演语气指令');
      instIn.oninput = () => { shot.instruction = instIn.value; changed(); };

      g.append(spkSel, sceneIn, instIn);

      const ta = document.createElement('textarea');
      ta.rows = 2;
      ta.setAttribute('aria-label', '第 ' + (idx + 1) + ' 镜台词');
      ta.value = shot.text;
      ta.maxLength = 1000;
      ta.oninput = () => { shot.text = ta.value; prev.textContent = ta.value || '（空台词）'; changed(); clearFinal(); };
      ta.onchange = () => { st.textContent = usable(idx) ? fmtSec(info.durSec) : '待生成'; rebuildFinalMix(); };

      const foot = document.createElement('div');
      foot.className = 'aid-detail-foot';

      const cfgLbl = document.createElement('span'); cfgLbl.className = 'aid-hint'; cfgLbl.textContent = '引导';
      const cfgIn = document.createElement('input');
      cfgIn.className = 'aid-detail-num'; cfgIn.type = 'number'; cfgIn.step = '0.1'; cfgIn.min = '1.0'; cfgIn.max = '3.0';
      cfgIn.value = String(shot.cfgScale ?? 1.6);
      cfgIn.setAttribute('aria-label', '本镜引导强度');
      cfgIn.oninput = () => { shot.cfgScale = Math.min(3, Math.max(1, Number(cfgIn.value) || 1.6)); changed(); };

      const pLbl = document.createElement('span'); pLbl.className = 'aid-hint'; pLbl.textContent = '停顿（毫秒）';
      const pauseIn = document.createElement('input');
      pauseIn.className = 'aid-detail-num'; pauseIn.type = 'number'; pauseIn.step = '50'; pauseIn.min = '0'; pauseIn.max = '3000';
      pauseIn.value = String(shot.pauseMs ?? 550);
      pauseIn.setAttribute('aria-label', '本镜结束后停顿毫秒');
      pauseIn.oninput = () => { shot.pauseMs = Math.min(3000, Math.max(0, Number(pauseIn.value) || 0)); changed(); };
      pauseIn.onchange = rebuildFinalMix;

      const rerunBtn = document.createElement('button');
      rerunBtn.type = 'button'; rerunBtn.className = 'btn btn-sm';
      rerunBtn.textContent = ready ? '重录本镜' : '生成本镜';
      rerunBtn.onclick = () => synthesizeOne(idx, rerunBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn btn-sm btn-ghost';
      delBtn.textContent = '删除';
      delBtn.onclick = () => editShot(idx, 'delete');
      const tools = document.createElement('div');
      tools.className = 'aid-actions';
      for (const [action, title, disabled] of [
        ['up', '上移', !idx], ['down', '下移', idx === total - 1],
        ['insert', '下方插入'], ['split', '按光标拆分'], ['merge', '合并下一镜', idx === total - 1 || storyboard.shots[idx + 1]?.speaker !== shot.speaker]
      ]) {
        const button = document.createElement('button');
        button.className = 'btn btn-sm';
        button.type = 'button';
        button.textContent = title;
        button.title = action === 'merge' ? '合并相邻的同一角色镜头' : action === 'split' ? '在台词光标处拆分' : title;
        button.disabled = Boolean(disabled);
        button.onclick = () => editShot(idx, action, ta.selectionStart);
        tools.append(button);
      }

      foot.append(cfgLbl, cfgIn, pLbl, pauseIn, rerunBtn, delBtn);
      if (info && info.error) {
        const errLine = document.createElement('div');
        errLine.className = 'aid-status is-err';
        errLine.textContent = '失败原因：' + info.error;
        detail.append(errLine);
      }
      detail.append(g, ta, tools, foot, takeControls(shot, idx));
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
