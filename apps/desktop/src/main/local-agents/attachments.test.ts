import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  fetchAttachments,
  fileKind,
  isChatUploadUrl,
  readAttachments,
  readUploadPlace,
  safeFilename,
} from './attachments.ts';

const STORE = 'https://abc123.public.blob.vercel-storage.com';

test("only this project's chat uploads in the file store are fetched", () => {
  assert.equal(isChatUploadUrl(`${STORE}/project1/chat-uploads/u/a.png`, 'project1'), true);

  for (const url of [
    `${STORE}/project2/chat-uploads/u/a.png`,
    `${STORE}/project1/assets/a.png`,
    `${STORE}/project1/chat-uploads/../../project2/a.png`,
    `${STORE}/project1/chat-uploads/%2e%2e/x.png`,
    `http://abc123.public.blob.vercel-storage.com/project1/chat-uploads/u/a.png`,
    `${STORE}:8443/project1/chat-uploads/u/a.png`,
    'https://user@abc123.public.blob.vercel-storage.com/project1/chat-uploads/u/a.png',
    'https://abc123.public.blob.vercel-storage.com.evil.test/project1/chat-uploads/u/a.png',
    'https://evil.test/project1/chat-uploads/u/a.png',
    'https://127.0.0.1/project1/chat-uploads/u/a.png',
    'file:///project1/chat-uploads/u/a.png',
    'nonsense',
  ]) {
    assert.equal(isChatUploadUrl(url, 'project1'), false, url);
  }
});

test('attachments are checked before anything is fetched', () => {
  const url = `${STORE}/project1/chat-uploads/u/a.png`;
  const ok = { filename: '../../etc/pass wd.png', mediaType: 'image/png', sizeBytes: 3, url, sha256: 'nope' };

  assert.deepEqual(readAttachments(undefined, 'project1'), []);
  // The name is made safe, a hash that is not one is dropped, and a file named twice is taken once.
  assert.deepEqual(readAttachments([ok, ok], 'project1'), [
    { filename: 'pass-wd.png', mediaType: 'image/png', sizeBytes: 3, url },
  ]);
  assert.throws(() => readAttachments('x', 'project1'), /could not be read/);
  assert.throws(() => readAttachments([{ ...ok, url: 'https://evil.test/a' }], 'project1'), /could not be verified/);
  assert.throws(() => readAttachments([{ ...ok, mediaType: 'application/zip' }], 'project1'), /not a supported/);
  assert.throws(() => readAttachments([{ ...ok, sizeBytes: 30 * 1024 * 1024 }], 'project1'), /larger than/);
  assert.throws(
    () =>
      readAttachments(
        Array.from({ length: 11 }, () => ok),
        'project1'
      ),
    /at most 10/
  );
  assert.equal(fileKind('image/svg+xml'), null);
  assert.equal(fileKind('application/json'), 'text');
  assert.equal(safeFilename('...'), 'file');
});

test('text is put into the message, images and PDFs become files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-attachments-'));

  try {
    const { files, text } = await fetchAttachments({
      attachments: [
        { filename: 'a.csv', mediaType: 'text/csv', sizeBytes: 3, url: 'csv' },
        { filename: 'b.pdf', mediaType: 'application/pdf', sizeBytes: 3, url: 'pdf' },
      ],
      dir: join(dir, 'turn'),
      download: (url) => Promise.resolve(Buffer.from(url === 'csv' ? 'x,y\n1,2' : '%PDF')),
    });

    assert.equal(text, '[Attached file "a.csv" (text/csv):]\nx,y\n1,2\n[End of "a.csv"]');
    assert.deepEqual(files, [
      { filename: 'b.pdf', kind: 'pdf', mediaType: 'application/pdf', path: join(dir, 'turn', '2-b.pdf') },
    ]);
    assert.deepEqual(await readdir(join(dir, 'turn')), ['2-b.pdf']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("with Flexkit's word on where uploads are, only that store and that person's files pass", () => {
  const place = readUploadPlace({ origin: STORE, prefix: 'project1/chat-uploads/user-1/' }, 'project1');

  assert.deepEqual(place, { origin: STORE, prefix: 'project1/chat-uploads/user-1/' });
  assert.equal(isChatUploadUrl(`${STORE}/project1/chat-uploads/user-1/a.png`, 'project1', place ?? undefined), true);

  for (const url of [
    'https://other99.public.blob.vercel-storage.com/project1/chat-uploads/user-1/a.png',
    `${STORE}/project1/chat-uploads/user-2/a.png`,
    `${STORE}/project1/chat-uploads/user-1/deeper/a.png`,
    `${STORE}/project1/chat-uploads/user-1/`,
  ]) {
    assert.equal(isChatUploadUrl(url, 'project1', place ?? undefined), false, url);
  }

  // An answer that is not a store's origin and this project's uploads folder is no answer.
  for (const answer of [
    null,
    { origin: 'https://evil.test', prefix: 'project1/chat-uploads/user-1/' },
    { origin: `${STORE}/x`, prefix: 'project1/chat-uploads/user-1/' },
    { origin: STORE, prefix: 'project2/chat-uploads/user-1/' },
    { origin: STORE, prefix: 'project1/chat-uploads/' },
    { origin: STORE, prefix: 'project1/chat-uploads/../x/' },
  ]) {
    assert.equal(readUploadPlace(answer, 'project1'), null);
  }
});
