import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteGalleryItems } from '../src/lib/gallery.js';

for (const ids of [[1], [1, 2]]) {
  test(`deleting ${ids.length} selection(s) keeps a later save and skips an earlier removal`, () => {
    const newer = { savedAt: 3, params: { seed: 12 } };
    const original = { savedAt: 1 };
    const storage = new Map([['gallery', JSON.stringify([newer, original])]]);
    const result = deleteGalleryItems({
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    }, new Set(ids));
    assert.deepEqual(result, [newer]);
    assert.deepEqual(JSON.parse(storage.get('gallery')), [newer]);
  });
}

test('a rejected write does not report a successful deletion', () => {
  const storage = {
    getItem: () => '[{"savedAt":1}]',
    setItem: () => { throw new DOMException('Full', 'QuotaExceededError'); },
  };
  assert.throws(() => deleteGalleryItems(storage, new Set([1])), { name: 'QuotaExceededError' });
});
