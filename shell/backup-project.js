'use strict';

// Share the bundled plugin's canonical board schema; never load code from the backup,
// user plugin directory or an imported filename. A release keeps plugins outside app.asar.
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { projectBoard } = require(path.join(
  path.basename(__dirname) === 'app.asar' && process.resourcesPath
    ? path.resolve(process.resourcesPath, 'bundled-plugins') : path.resolve(__dirname, '..', 'plugins'),
  'ai-director', 'projects.js'
));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fields = new Set(['id', 'title', 'article', 'style', 'autoLock', 'board', 'previous',
  'version', 'revision', 'updatedAt', 'media']);

function validateProject(project, id) {
  const ensure = ok => {
    if (!ok) throw Object.assign(new Error('AI 导演工程元数据无效，无法恢复。'), { status: 400 });
  };
  ensure(typeof id === 'string' && uuid.test(id) && project?.id === id && project.version === 1 &&
    Object.keys(project).every(key => fields.has(key)) &&
    Number.isSafeInteger(project.revision) && project.revision >= 1 && project.revision < Number.MAX_SAFE_INTEGER &&
    Number.isSafeInteger(project.updatedAt) && project.updatedAt >= 0 && project.updatedAt <= 8640000000000000 &&
    typeof project.autoLock === 'boolean' && ['audiobook', 'video', 'listening', 'podcast'].includes(project.style) &&
    typeof project.title === 'string' && project.title.trim() && project.title.length <= 80 &&
    typeof project.article === 'string' && project.article.length <= 300000 &&
    project.media && typeof project.media === 'object' && !Array.isArray(project.media));
  const shots = new Set();
  for (const board of [project.board, project.previous]) {
    // Reject non-canonical values rather than silently repairing bad metadata.
    try { ensure(isDeepStrictEqual(board, projectBoard(board))); } catch { ensure(false); }
    for (const shot of board?.shots || []) {
      ensure(typeof shot.id === 'string' && uuid.test(shot.id));
      shots.add(shot.id);
    }
  }
  const allTakes = new Set();
  for (const [shotId, group] of Object.entries(project.media)) {
    ensure(shots.has(shotId) && Array.isArray(group?.takes) && group.takes.length <= 3 &&
      Object.keys(group).every(key => ['takes', 'locked'].includes(key)) &&
      (group.locked === '' || group.takes.some(take => take?.id === group.locked)));
    for (const take of group.takes) {
      ensure(typeof take?.id === 'string' && uuid.test(take.id) && !allTakes.has(take.id) &&
        Number.isSafeInteger(take.createdAt) && take.createdAt >= 0 &&
        Number.isFinite(take.duration) && take.duration > 0 && take.duration <= 35 &&
        Number.isFinite(take.cfgScale) && take.cfgScale >= 1 && take.cfgScale <= 3);
      const limits = { text: 1000, spokenText: 2000, speaker: 40, voiceId: 128, instruction: 4000 };
      ensure(Object.keys(take).every(key => Object.hasOwn(limits, key) || ['id', 'createdAt', 'duration', 'cfgScale'].includes(key)));
      for (const [key, max] of Object.entries(limits)) ensure(typeof take[key] === 'string' && take[key].length <= max);
      allTakes.add(take.id);
    }
  }
  // No Take WAV is transported: a destination must not show stale playable/locked takes.
  return { ...project, media: {} };
}

module.exports = { validateProject };
