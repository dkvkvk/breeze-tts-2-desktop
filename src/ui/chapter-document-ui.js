'use strict';

function createChapterDocument({ paper, legend, pendingCount, nextPending, narratorId, narratorVoice }) {
  const roleColors = ['#255ae3', '#4669ad', '#626eaa', '#4669c5', '#506697', '#354fc4'];
  const positions = new WeakMap();
  let rows = [];
  let trailing;
  let source;
  let legendKey;
  let previousPending;

  function colorRole(element, id) {
    const index = id && Array.from(id).reduce((hash, char) => (hash * 33 + char.charCodeAt(0)) % roleColors.length, 0);
    const color = id === narratorId ? '#596171' : id ? roleColors[index] : '#8a5509';
    element.style.setProperty('--speaker-color', color);
  }

  const hasNarratorMark = role => role?.voiceId && role.voiceId !== narratorVoice;

  function updateLegend(chapter, used, pending) {
    const roles = chapter.roles.filter(role => used.has(role.id) && (role.id !== narratorId || hasNarratorMark(role)));
    const key = JSON.stringify(roles.map(role => [role.id, role.name]));
    if (key !== legendKey) {
      legendKey = key;
      legend.replaceChildren(...roles.map(role => {
        const label = document.createElement('span');
        colorRole(label, role.id);
        label.textContent = role.name;
        return label;
      }));
    }
    if (pending !== previousPending) {
      previousPending = pending;
      pendingCount.textContent = pending ? pending + ' 处对白待确认' : '';
      if (nextPending) nextPending.hidden = pending === 0;
    }
  }

  function makeRow(segment) {
    const gap = document.createTextNode('');
    const mark = document.createElement('span');
    const text = document.createTextNode(source.slice(segment.start, segment.end));
    mark.append(text);
    positions.set(text, segment.start);
    return { gap, mark, start: segment.start, end: segment.end };
  }

  function render(chapter) {
    const sameSource = source === chapter.source && trailing?.parentNode === paper;
    source = chapter.source;
    const segments = chapter.segments;
    const roles = new Map(chapter.roles.map(role => [role.id, role]));
    const sameRange = (row, segment) => row.start === segment.start && row.end === segment.end;
    let prefix = 0;
    let suffix = 0;
    if (sameSource) {
      const shared = Math.min(rows.length, segments.length);
      while (prefix < shared && sameRange(rows[prefix], segments[prefix])) prefix++;
      while (prefix + suffix < shared &&
          sameRange(rows[rows.length - 1 - suffix], segments[segments.length - 1 - suffix])) suffix++;
    }

    const middle = segments.slice(prefix, segments.length - suffix).map(makeRow);
    if (!sameSource || middle.length || prefix + suffix !== rows.length) {
      const fragment = document.createDocumentFragment();
      for (const row of middle) fragment.append(row.gap, row.mark);
      if (sameSource) {
        const end = rows.length - suffix;
        const next = rows[end]?.gap || trailing;
        for (const row of rows.slice(prefix, end)) {
          row.gap.remove();
          row.mark.remove();
        }
        paper.insertBefore(fragment, next);
        rows.splice(prefix, end - prefix, ...middle);
      } else {
        trailing = document.createTextNode('');
        fragment.append(trailing);
        paper.replaceChildren(fragment);
        rows = middle;
      }
    }

    let cursor = 0;
    let pending = 0;
    const used = new Set();
    for (const [index, segment] of segments.entries()) {
      const row = rows[index];
      const gap = source.slice(cursor, segment.start);
      if (row.gap.data !== gap) {
        row.gap.data = gap;
        row.mark.toggleAttribute('data-script-prefix', /[:：]\s*$/.test(gap));
      }
      positions.set(row.gap, cursor);
      cursor = segment.end;
      if (row.index !== index) {
        row.index = index;
        row.mark.dataset.index = String(index);
      }
      used.add(segment.speakerId);
      if (segment.speakerId === null) pending++;
      const role = roles.get(segment.speakerId);
      const marked = segment.speakerId !== narratorId || Boolean(hasNarratorMark(role));
      const title = marked ? role?.name || '待确认说话人' : '';
      if (row.title !== title || row.speakerId !== segment.speakerId) {
        row.title = title;
        row.speakerId = segment.speakerId;
        row.mark.className = marked ? segment.speakerId ? 'chapter-mark' : 'chapter-mark is-unassigned' : '';
        if (title) row.mark.title = title;
        else row.mark.removeAttribute('title');
        if (marked) colorRole(row.mark, segment.speakerId);
        else row.mark.style.removeProperty('--speaker-color');
      }
    }
    const tail = source.slice(cursor);
    if (trailing.data !== tail) trailing.data = tail;
    positions.set(trailing, cursor);
    updateLegend(chapter, used, pending);
  }

  function textPosition(node, offset) {
    const start = positions.get(node);
    if (start !== undefined) return start + offset;
    const prefix = document.createRange();
    prefix.selectNodeContents(paper);
    prefix.setEnd(node, offset);
    return prefix.toString().length;
  }

  return { render, textPosition, hasNarratorMark, colorRole };
}
