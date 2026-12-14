'use strict';

const { build } = require('esbuild');

build({
  absWorkingDir: __dirname, entryPoints: ['./cli.cjs'], outfile: './agent/voicetrack-cli.cjs',
  bundle: true, minify: true, platform: 'node', target: 'node22', metafile: true
}).then(result => {
  const size = Object.values(result.metafile.outputs)[0].bytes;
  if (size >= 40000) throw new Error('CLI 超出 40 KB 限制。');
  console.log('VoiceTrack CLI: ' + size + ' bytes');
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
