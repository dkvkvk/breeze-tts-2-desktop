const prefix = /^(?:\[([^\]\r\n]{1,32})\]|([\p{L}\p{N}·_ -]{1,24})：)\s*(.+)$/u;
export function speaker(text) {
  const match = prefix.exec(text.trim());
  return match ? { role: (match[1] || match[2]).trim(), text: match[3].trim() } : { role: '', text };
}
export function prepare(cue) {
  const spoken = speaker(cue.text);
  const reference = speaker(cue.original);
  return { ...cue, role: spoken.role || reference.role, text: spoken.text };
}
export function bindRole(cues, role, voiceId, instruction) {
  let count = 0;
  for (const cue of cues) {
    if (!role || cue.role !== role || cue.voiceId === voiceId && cue.instruction === instruction) continue;
    Object.assign(cue, { voiceId, instruction, raw: null, fitted: null });
    count++;
  }
  return count;
}
export function adopt(cues, drafts) {
  const saved = [];
  for (const { index, before, after } of drafts) {
    const cue = cues[index];
    if (!cue || cue.text !== before || !after.trim() || after.length > 1000) throw Error('该句已修改，请重新生成建议。');
    saved.push({ index, cue: { ...cue } });
  }
  for (const { index, after } of drafts) Object.assign(cues[index], { text: after, raw: null, fitted: null });
  return saved;
}
export function restore(cues, saved) {
  for (const { index, cue } of saved) Object.assign(cues[index], cue);
}
const colors = { pending: '#9095a0', fit: '#3374e8', borrow: '#548dea', over: '#d04947', shrink: '#b77a0d', shrunk: '#e6a32d' };
export function draw(canvas, cues, plans, movieMs, jump) {
  const duration = movieMs || cues.at(-1)?.endMs || 1;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.hidden = !cues.length;
  const scale = canvas.width / duration;
  for (const [i, cue] of cues.entries()) {
    ctx.fillStyle = colors[plans[i]?.state] || colors.pending;
    ctx.fillRect(cue.startMs * scale, 3, Math.max(1, (cue.endMs - cue.startMs) * scale - 1), canvas.height - 6);
  }
  canvas.onclick = e => {
    const rect = canvas.getBoundingClientRect();
    const ms = (e.clientX - rect.left) * duration / rect.width;
    const index = cues.findIndex(c => c.startMs <= ms && c.endMs > ms);
    if (index >= 0) jump(index);
  };
}
