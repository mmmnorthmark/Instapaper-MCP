import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from '../build/validation.js';

test('getArguments normalizes non-object arguments to an empty object', () => {
  assert.deepEqual(v.getArguments(undefined), {});
  assert.deepEqual(v.getArguments(null), {});
  assert.deepEqual(v.getArguments('nope'), {});
  assert.deepEqual(v.getArguments([1, 2]), {});
  assert.deepEqual(v.getArguments({ a: 1 }), { a: 1 });
});

test('optionalString enforces type and length, and passes through absence', () => {
  assert.equal(v.optionalString({}, 'title', 10), undefined);
  assert.equal(v.optionalString({ title: null }, 'title', 10), undefined);
  assert.equal(v.optionalString({ title: 'ok' }, 'title', 10), 'ok');
  assert.throws(() => v.optionalString({ title: 5 }, 'title', 10), /title must be a string/);
  assert.throws(
    () => v.optionalString({ title: 'x'.repeat(11) }, 'title', 10),
    /title must be 10 characters or fewer/
  );
  assert.equal(v.optionalString({ title: 'x'.repeat(10) }, 'title', 10).length, 10);
});

test('requireString rejects missing and empty values', () => {
  assert.equal(v.requireString({ q: 'hi' }, 'q', 10), 'hi');
  assert.throws(() => v.requireString({}, 'q', 10), /q is required/);
  assert.throws(() => v.requireString({ q: '' }, 'q', 10), /q is required/);
});

test('requireUrl accepts only http and https', () => {
  assert.equal(v.requireUrl({ url: 'https://example.com/a' }, 'url'), 'https://example.com/a');
  assert.equal(v.requireUrl({ url: 'http://example.com' }, 'url'), 'http://example.com');
  assert.throws(() => v.requireUrl({ url: 'not a url' }, 'url'), /must be a valid URL/);
  // Schemes that could smuggle non-web payloads must be refused.
  assert.throws(() => v.requireUrl({ url: 'javascript:alert(1)' }, 'url'), /must use http or https/);
  assert.throws(() => v.requireUrl({ url: 'file:///etc/passwd' }, 'url'), /must use http or https/);
  assert.throws(() => v.requireUrl({ url: 'data:text/html,x' }, 'url'), /must use http or https/);
});

test('optionalFolder accepts the named folders or a numeric id', () => {
  for (const folder of ['unread', 'archive', 'starred', '12345']) {
    assert.equal(v.optionalFolder({ folder }, 'folder'), folder);
  }
  assert.equal(v.optionalFolder({}, 'folder'), undefined);
  assert.throws(() => v.optionalFolder({ folder: 'inbox' }, 'folder'), /must be unread, archive/);
  assert.throws(() => v.optionalFolder({ folder: '12a' }, 'folder'), /must be unread, archive/);
  assert.throws(() => v.optionalFolder({ folder: '-1' }, 'folder'), /must be unread, archive/);
});

test('requirePositiveInteger rejects non-integers and values below one', () => {
  assert.equal(v.requirePositiveInteger({ id: 3 }, 'id'), 3);
  for (const id of [0, -1, 1.5, '4', NaN, Infinity, undefined]) {
    assert.throws(() => v.requirePositiveInteger({ id }, 'id'), /id must be a positive integer/);
  }
});

test('optionalPositiveInteger allows absence but still validates a value', () => {
  assert.equal(v.optionalPositiveInteger({}, 'folder_id'), undefined);
  assert.equal(v.optionalPositiveInteger({ folder_id: null }, 'folder_id'), undefined);
  assert.equal(v.optionalPositiveInteger({ folder_id: 9 }, 'folder_id'), 9);
  assert.throws(() => v.optionalPositiveInteger({ folder_id: 0 }, 'folder_id'), /positive integer/);
});

test('optionalListLimit defaults and bounds the requested size', () => {
  assert.equal(v.optionalListLimit({}), v.DEFAULT_LIST_LIMIT);
  assert.equal(v.optionalListLimit({ limit: 1 }), 1);
  assert.equal(v.optionalListLimit({ limit: v.MAX_LIST_LIMIT }), v.MAX_LIST_LIMIT);
  assert.throws(() => v.optionalListLimit({ limit: 0 }), /limit must be an integer from 1 to/);
  assert.throws(() => v.optionalListLimit({ limit: v.MAX_LIST_LIMIT + 1 }), /limit must be an integer/);
  assert.throws(() => v.optionalListLimit({ limit: 2.5 }), /limit must be an integer/);
});

test('requireProgress accepts the full 0..1 range and nothing outside it', () => {
  assert.equal(v.requireProgress({ progress: 0 }), 0);
  assert.equal(v.requireProgress({ progress: 0.5 }), 0.5);
  assert.equal(v.requireProgress({ progress: 1 }), 1);
  for (const progress of [-0.1, 1.1, NaN, Infinity, '0.5', undefined]) {
    assert.throws(() => v.requireProgress({ progress }), /progress must be a finite number/);
  }
});

test('requireBookmarkIds dedupes, bounds and type-checks the batch', () => {
  assert.deepEqual(v.requireBookmarkIds({ bookmark_ids: [3, 1, 3, 2] }, 10), [3, 1, 2]);
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: 'x' }, 10), /must be an array/);
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: [] }, 10), /at least one ID/);
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: [1, 2, 3] }, 2), /2 IDs or fewer/);
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: [1, 0] }, 10), /only positive integers/);
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: [1, '2'] }, 10), /only positive integers/);
});

test('requireBookmarkIds caps on the submitted length, before deduping', () => {
  // Deduping must not become a way to smuggle an oversized batch past the cap.
  assert.throws(() => v.requireBookmarkIds({ bookmark_ids: [1, 1, 1] }, 2), /2 IDs or fewer/);
});

test('runLimited preserves result order and respects the concurrency bound', async () => {
  const items = [1, 2, 3, 4, 5, 6, 7];
  let inFlight = 0;
  let peak = 0;

  const results = await v.runLimited(items, 3, async (n) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    return n * 2;
  });

  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(peak <= 3, `peak concurrency ${peak} exceeded the limit of 3`);
});

test('runLimited handles an empty batch without spawning workers', async () => {
  assert.deepEqual(await v.runLimited([], 5, async () => 'never'), []);
});

test('summarizeBookmark returns only allowlisted fields', () => {
  const summary = v.summarizeBookmark({
    bookmark_id: 1,
    title: 'T',
    url: 'https://example.com',
    description: 'D',
    time: 100,
    starred: '1',
    folder: 'unread',
    progress: 0.5,
    private_source: '',
    // Fields the client must never see:
    hash: 'abc',
    progress_timestamp: 999,
    internal_secret: 'leak',
  });

  assert.deepEqual(Object.keys(summary).sort(), [
    'bookmark_id',
    'description',
    'folder',
    'private_source',
    'progress',
    'starred',
    'time',
    'title',
    'url',
  ]);
  assert.equal('internal_secret' in summary, false);
  assert.equal('hash' in summary, false);
});

test('summarizeBookmarks maps every item through the allowlist', () => {
  const summaries = v.summarizeBookmarks([
    { bookmark_id: 1, secret: 'a' },
    { bookmark_id: 2, secret: 'b' },
  ]);
  assert.equal(summaries.length, 2);
  assert.ok(summaries.every((s) => !('secret' in s)));
});

test('assertSensitivePrivateUploadConfirmed gates the sensitive source labels', () => {
  for (const label of v.SENSITIVE_PRIVATE_SOURCE_LABELS) {
    assert.throws(
      () => v.assertSensitivePrivateUploadConfirmed(label, {}),
      /Set confirm_sensitive=true/,
      `${label} should require confirmation`
    );
    // Only a real boolean true counts as confirmation.
    assert.throws(
      () => v.assertSensitivePrivateUploadConfirmed(label, { confirm_sensitive: 'true' }),
      /confirm_sensitive/
    );
    assert.doesNotThrow(() => v.assertSensitivePrivateUploadConfirmed(label, { confirm_sensitive: true }));
  }
  // Matching is case-insensitive so casing cannot bypass the gate.
  assert.throws(() => v.assertSensitivePrivateUploadConfirmed('EMAIL', {}), /confirm_sensitive/);
  // Non-sensitive labels pass straight through.
  assert.doesNotThrow(() => v.assertSensitivePrivateUploadConfirmed('generated', {}));
});

test('readPositiveIntEnv falls back, parses, and rejects bad values', (t) => {
  t.after(() => {
    delete process.env.TEST_LIMIT;
  });

  delete process.env.TEST_LIMIT;
  assert.equal(v.readPositiveIntEnv('TEST_LIMIT', 42), 42);

  process.env.TEST_LIMIT = '7';
  assert.equal(v.readPositiveIntEnv('TEST_LIMIT', 42), 7);

  for (const bad of ['0', '-3', '1.5', 'abc']) {
    process.env.TEST_LIMIT = bad;
    assert.throws(() => v.readPositiveIntEnv('TEST_LIMIT', 42), /must be a positive integer/);
  }
});

test('truncateText clips oversized text and reports what was dropped', () => {
  const short = v.truncateText('hello', 10);
  assert.deepEqual(short, { text: 'hello', truncated: false, originalLength: 5, returnedLength: 5 });

  const exact = v.truncateText('hello', 5);
  assert.equal(exact.truncated, false, 'text at exactly the cap is kept whole');

  const long = v.truncateText('abcdefghij', 4);
  assert.deepEqual(long, { text: 'abcd', truncated: true, originalLength: 10, returnedLength: 4 });
});

test('requireNonNegativeInteger accepts zero but still rejects bad input', () => {
  // A highlight at the very start of an article has position 0, so zero must
  // be a legal offset even though bookmark and folder IDs start at 1.
  assert.equal(v.requireNonNegativeInteger({ position: 0 }, 'position'), 0);
  assert.equal(v.requireNonNegativeInteger({ position: 2500 }, 'position'), 2500);
  for (const position of [-1, 1.5, '0', NaN, Infinity, undefined, null]) {
    assert.throws(
      () => v.requireNonNegativeInteger({ position }, 'position'),
      /position must be a non-negative integer/
    );
  }
});
