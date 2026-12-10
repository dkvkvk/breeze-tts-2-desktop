'use strict';

export function bindReview({ getBoard, getPrevious, setBoard, setPrevious, articleEl, q, api, projectAction, projectRequest, changed, flush, loadBoard, setStatus, reviewBox, undoReview }) {
  let proposal = null;
  const dismiss = () => { proposal = null; reviewBox.hidden = true; };
  q('#aid-critic').onclick = projectAction(async () => {
    if (!getBoard()?.shots.length) { api.toast('请先生成分镜。'); return; }
    const current = JSON.stringify([articleEl.value, getBoard()]);
    const result = await projectRequest('/critic', 'POST', {
      article: articleEl.value, board: getBoard(), useModel: q('#aid-critic-model').checked
    });
    proposal = { ...result, current };
    const { split, missing, directions, roles, examples } = result.summary;
    q('#aid-review-summary').textContent = '拆分 ' + split + ' 镜 · 补回 ' + missing +
      ' 处 · 清理 ' + directions + ' 镜 · 规范 ' + roles + ' 个角色标记';
    q('#aid-review-examples').replaceChildren(...examples.map(message => {
      const li = document.createElement('li');
      li.className = message.includes('清理') ? 'aid-review-remove' : 'aid-review-add';
      li.textContent = message;
      return li;
    }));
    q('#aid-review-apply').hidden = !(split || missing || directions || roles);
    reviewBox.hidden = false;
    setStatus('质检完成，请核对变更。', false);
  });
  q('#aid-review-dismiss').onclick = dismiss;
  q('#aid-review-apply').onclick = projectAction(async () => {
    if (proposal?.current !== JSON.stringify([articleEl.value, getBoard()])) throw new Error('分镜已编辑，请重新质检。');
    setPrevious(getBoard());
    setBoard(proposal.board);
    reviewBox.hidden = true;
    proposal = null;
    changed();
    await flush();
    await loadBoard(getBoard());
  });
  undoReview.onclick = projectAction(async () => {
    if (!getPrevious()) return;
    setBoard(getPrevious());
    setPrevious(null);
    changed();
    await flush();
    await loadBoard(getBoard());
  });
  return { dismiss };
}
