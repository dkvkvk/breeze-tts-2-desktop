'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterLibrary, createPreviewCache } = require('../../src/ui/voices-ui');
const voices = [
  { id: 'a', saved: true, library: { tags: ['英语'] } },
  { id: 'b', saved: true, metadata: { display_name: '林夏' }, library: { favorite: true, tags: ['女声', '英语'], note: '主角' } },
  { id: 'temp', saved: false }
];
test('voice filters combine favorites, tags and multiword search including notes', () => {
  assert.deepEqual(filterLibrary(voices, {}).map(v => v.id), ['b', 'a']);
  assert.deepEqual(filterLibrary(voices, { query: '林夏 主角', tag: '英语', favorites: true }), [voices[1]]);
  assert.deepEqual(filterLibrary(voices, { tag: '旁白' }), []);
});
test('preview cache distinguishes text, refreshes recency and releases evictions and invalidations', () => {
  const disposed = [];
  const cache = createPreviewCache(2, a => disposed.push(a));
  cache.set('a:短句', 1);
  cache.set('a:改写', 2);
  assert.equal(cache.get('a:短句'), 1);
  cache.set('b:短句', 3);
  assert.equal(cache.get('a:改写'), undefined);
  cache.clear();
  assert.deepEqual(disposed, [2, 1, 3]);
  assert.equal(cache.get('b:短句'), undefined);
});
