'use strict';
const os = require('node:os');
function recommend(bytes = os.totalmem(), cores = os.cpus().length, platform = os.platform()) {
  const gib = bytes / (1024 ** 3);
  const id = gib >= 23 && cores >= 8 ? 'q8_0' : gib >= 11 && cores >= 4 ? 'q6_k' : 'q4_k';
  return { platform, cores, memoryGiB: Math.round(gib), id };
}
module.exports = { recommend };
