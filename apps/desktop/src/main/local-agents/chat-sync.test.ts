import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createChatSync } from './chat-sync.ts';
import type { ChatSync, LocalTurnBody } from './chat-sync.ts';
import { createLocalAgentChats } from './chats.ts';
import type { LocalAgentChats } from './chats.ts';
import type { AgentDriver, TurnInput } from './driver.ts';

const CODEX = LOCAL_AGENTS[1]!;

interface Sent {
  url: string;
  body: LocalTurnBody;
}

/** Chats run by a stand-in agent that answers at once, saved through a stand-in platform. */
async function withSync(
  body: (context: {
    chats: LocalAgentChats;
    sync: ChatSync;
    sent: Sent[];
    turns: TurnInput[];
    platform: { status: number; userId: string | null; token: string; keepLocal: boolean; down: boolean };
    finished: () => Promise<void>;
    queued: (projectId: string) => Promise<{ chatId: string; turnId: string; userId: string }[]>;
  }) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-chat-sync-'));
  const sent: Sent[] = [];
  const turns: TurnInput[] = [];
  const platform = {
    status: 200,
    userId: 'user-1' as string | null,
    token: 'session-1',
    keepLocal: false,
    down: false,
  };
  const saves: Promise<void>[] = [];
  const sync = createChatSync({
    dir: join(dir, 'chat-sync'),
    getSessionToken: () => Promise.resolve(platform.token),
    keepLocal: () => Promise.resolve(platform.keepLocal),
    readTurn: (projectId, chatId, turnId) => chats.turn(projectId, chatId, turnId),
    setTimer: () => () => undefined,
    request: async (request) => {
      if (platform.down) {
        throw new Error('offline');
      }

      if (request.url.endsWith('/-/me')) {
        return platform.userId === null
          ? new Response('{}', { status: 401 })
          : Response.json({ user: { id: platform.userId } });
      }

      sent.push({ url: request.url, body: (await request.json()) as LocalTurnBody });

      return Response.json({ status: 'saved' }, { status: platform.status });
    },
  });
  const fakeDriver: AgentDriver = {
    reads: ['image'],
    start: (input) => {
      turns.push(input);
      input.onChunk({ type: 'text-start', id: 't' });
      input.onChunk({ type: 'text-delta', id: 't', delta: `Reply to ${input.prompt.split('\n').pop() ?? ''}` });
      input.onChunk({ type: 'text-end', id: 't' });

      return {
        done: Promise.resolve({ status: 'complete', error: null, sessionId: `session-${turns.length.toString()}` }),
        interrupt: () => undefined,
      };
    },
  };
  const chats: LocalAgentChats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () => Promise.resolve({ definition: CODEX, path: '/bin/true', searchPath: '/usr/bin', env: {} }),
    drivers: { codex: fakeDriver, 'claude-code': fakeDriver },
    env: { PATH: '/usr/bin' },
    user: () => sync.user(),
    uploads: (projectId) =>
      Promise.resolve({
        origin: 'https://abc123.public.blob.vercel-storage.com',
        prefix: `${projectId}/chat-uploads/user-1/`,
      }),
    download: (url) =>
      url.includes('gone') ? Promise.reject(new Error('404')) : Promise.resolve(Buffer.from(`bytes of ${url}`)),
    onTurnSaved: (projectId, chatId, turnId) => {
      saves.push(sync.enqueue(projectId, chatId, turnId));
    },
  });

  try {
    await body({
      chats,
      sync,
      sent,
      turns,
      platform,
      finished: async () => {
        // The turn ends on a later tick, then its save is queued.
        for (let round = 0; round < 50 && saves.length === 0; round += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }

        await Promise.all(saves.splice(0));
      },
      queued: async (projectId) => {
        try {
          return (
            JSON.parse(await readFile(join(dir, 'chat-sync', `${projectId}.json`), 'utf8')) as {
              turns: { chatId: string; turnId: string; userId: string }[];
            }
          ).turns;
        } catch {
          return [];
        }
      },
    });
  } finally {
    sync.shutdown();
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}

test('a finished turn is saved to Flexkit under the chat and turn ids, with the model that wrote it', async () => {
  await withSync(async ({ chats, sent, turns, finished, queued }) => {
    const { chat, turn } = await chats.start('project1', {
      content: 'hello',
      modelId: 'local-agent/codex/gpt-6.3-astra:high',
    });

    await finished();

    assert.deepEqual([turns[0]?.model, turns[0]?.effort], ['gpt-6.3-astra', 'high']);
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0]?.url,
      `flexkit://app/api/flexkit/project1/agent/chats/${chat.id.slice('local-'.length)}/local-turns/${turn.assistantMessage.id}`
    );
    assert.equal(sent[0]?.body.modelId, 'local-agent/codex/gpt-6.3-astra:high');
    assert.equal(sent[0]?.body.userMessage.id, turn.userMessage.id);
    assert.equal(sent[0]?.body.userMessage.content, 'hello');
    assert.deepEqual(sent[0]?.body.assistantMessage.parts, [{ type: 'text', text: 'Reply to hello' }]);
    assert.equal(sent[0]?.body.assistantMessage.status, 'complete');
    assert.equal('error' in (sent[0]?.body.assistantMessage ?? {}), false);
    assert.deepEqual(await queued('project1'), []);
    assert.deepEqual(
      (await chats.list('project1')).map((listed) => listed.id),
      [chat.id]
    );
    assert.deepEqual(await chats.list('project2'), []);
  });
});

test('the next message can pick another model, effort or agent; a new agent is handed the conversation', async () => {
  await withSync(async ({ chats, sent, turns, finished }) => {
    const { chat } = await chats.start('project1', { content: 'one', modelId: 'local-agent/codex' });

    await finished();
    assert.deepEqual([turns[0]?.model, turns[0]?.effort, turns[0]?.sessionId], [null, null, null]);

    await chats.send('project1', chat.id, { content: 'two', modelId: 'local-agent/codex/gpt-6.2-sol:low' });
    await finished();
    // Not a model id: the chat keeps what it had.
    await chats.send('project1', chat.id, { content: 'three', modelId: 'local-agent/codex/--yolo' });
    await finished();
    assert.deepEqual(
      turns.map((turn) => [turn.model, turn.effort, turn.prompt]),
      [
        [null, null, 'one'],
        ['gpt-6.2-sol', 'low', 'two'],
        ['gpt-6.2-sol', 'low', 'three'],
      ]
    );
    assert.equal(turns[2]?.sessionId, 'session-2');

    // Another agent begins its own session and is told what was said so far.
    await chats.send('project1', chat.id, { content: 'four', modelId: 'local-agent/claude-code/opus:max' });
    await finished();
    assert.deepEqual([turns[3]?.model, turns[3]?.effort, turns[3]?.sessionId], ['opus', 'max', null]);
    assert.match(turns[3]?.prompt ?? '', /went on without you/);
    assert.match(turns[3]?.prompt ?? '', /The person:\n\none|The person:\none/);
    assert.match(turns[3]?.prompt ?? '', /Another assistant:\nReply to three/);
    assert.equal(turns[3]?.prompt.endsWith('four'), true);

    // Its next turn needs no catching up.
    await chats.send('project1', chat.id, { content: 'five' });
    await finished();
    assert.deepEqual([turns[4]?.prompt, turns[4]?.sessionId], ['five', 'session-4']);
    assert.deepEqual(
      sent.map((save) => save.body.modelId),
      [
        'local-agent/codex',
        'local-agent/codex/gpt-6.2-sol:low',
        'local-agent/codex/gpt-6.2-sol:low',
        'local-agent/claude-code/opus:max',
        'local-agent/claude-code/opus:max',
      ]
    );
    assert.equal(sent[3]?.body.userMessage.content, 'four');
  });
});

const CLOUD_ASKED = '11111111-1111-4111-8111-111111111111';
const CLOUD_REPLY = '22222222-2222-4222-8222-222222222222';
const cloudTurn = [
  {
    id: CLOUD_ASKED,
    role: 'user',
    status: 'complete',
    createdAt: '2026-12-20T10:00:00.000Z',
    textContent: 'How many products?',
    parts: [{ type: 'text', text: 'How many products?' }],
  },
  {
    id: CLOUD_REPLY,
    role: 'assistant',
    status: 'complete',
    createdAt: '2026-12-20T10:00:05.000Z',
    textContent: 'There are 24.',
    modelId: 'openai/gpt-6.2-sol:low',
    parts: [{ type: 'text', text: 'There are 24.' }],
  },
];

test('a chat that began on Flexkit continues here whole, and only the local turn is saved back', async () => {
  await withSync(async ({ chats, sent, turns, finished }) => {
    const id = 'local-33333333-3333-4333-8333-333333333333';

    // Without its history, or with an id that is not a chat's, there is nothing to continue.
    assert.equal(await chats.send('project1', id, { content: 'x', modelId: 'local-agent/codex' }), null);
    assert.equal(
      await chats.send('project1', 'local-../x', { content: 'x', modelId: 'local-agent/codex', history: cloudTurn }),
      null
    );
    assert.equal(await chats.send('project1', id, { content: 'x', modelId: 'auto', history: cloudTurn }), null);

    const turn = await chats.send('project1', id, {
      content: 'And customers?',
      modelId: 'local-agent/codex/gpt-6.3-astra:high',
      history: [
        ...cloudTurn,
        { id: 'not-an-id', role: 'user', status: 'complete', createdAt: 'x', textContent: 'junk' },
      ],
      title: 'Counts',
    });

    await finished();
    assert.ok(turn);
    assert.match(turns[0]?.prompt ?? '', /The person:\nHow many products\?/);
    assert.match(turns[0]?.prompt ?? '', /Another assistant:\nThere are 24\./);

    const detail = await chats.detail('project1', id);

    assert.equal(detail?.chat.title, 'Counts');
    assert.equal(detail?.chat.modelId, 'local-agent/codex/gpt-6.3-astra:high');
    assert.deepEqual(
      detail?.messages.map((message) => [message.role, message.textContent, message.modelId ?? null]),
      [
        ['user', 'How many products?', null],
        ['assistant', 'There are 24.', 'openai/gpt-6.2-sol:low'],
        ['user', 'And customers?', null],
        ['assistant', 'Reply to And customers?', 'local-agent/codex/gpt-6.3-astra:high'],
      ]
    );
    // Flexkit already has the first two: only the turn that ran here goes back.
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.body.userMessage.content, 'And customers?');
    assert.equal(sent[0]?.url.includes('/chats/33333333-3333-4333-8333-333333333333/local-turns/'), true);

    // A cloud turn made later arrives with the next message; what is already here is not added twice.
    await chats.send('project1', id, {
      content: 'Thanks',
      history: [
        ...cloudTurn,
        {
          id: '44444444-4444-4444-8444-444444444444',
          role: 'assistant',
          status: 'complete',
          createdAt: '2026-12-20T11:00:00.000Z',
          textContent: 'A cloud reply in between.',
        },
      ],
    });
    await finished();
    assert.equal((await chats.detail('project1', id))?.messages.length, 7);
    assert.match(turns[1]?.prompt ?? '', /Another assistant:\nA cloud reply in between\./);
    assert.doesNotMatch(turns[1]?.prompt ?? '', /How many products/);
  });
});
test('a turn that cannot be saved now waits on disk and goes later, in order', async () => {
  await withSync(async ({ chats, sync, sent, platform, finished, queued }) => {
    platform.status = 503;

    const { chat, turn } = await chats.start('project1', { content: 'one', modelId: 'local-agent/codex' });

    await finished();

    const next = await chats.send('project1', chat.id, { content: 'two' });

    await finished();

    // The first is tried each time; the second waits behind it.
    assert.deepEqual(
      sent.map((save) => save.body.userMessage.content),
      ['one', 'one']
    );
    assert.deepEqual(
      (await queued('project1')).map((queuedTurn) => queuedTurn.turnId),
      [turn.assistantMessage.id, next?.assistantMessage.id]
    );
    assert.deepEqual([...(await sync.waiting('project1'))], [chat.id]);

    platform.status = 200;
    sent.length = 0;
    await sync.resume();

    assert.deepEqual(
      sent.map((save) => save.body.userMessage.content),
      ['one', 'two']
    );
    assert.deepEqual(await queued('project1'), []);
  });
});

test('a chat that is busy on Flexkit waits while the other chats are saved', async () => {
  await withSync(async ({ chats, sync, sent, platform, finished, queued }) => {
    platform.status = 409;

    const busy = await chats.start('project1', { content: 'busy', modelId: 'local-agent/codex' });

    await finished();

    const other = await chats.start('project1', { content: 'other', modelId: 'local-agent/codex' });

    await finished();
    assert.equal((await queued('project1')).length, 2);

    // A turn the platform will never take is dropped, not tried forever.
    platform.status = 400;
    sent.length = 0;
    await sync.resume();
    assert.equal(sent.length, 2);
    assert.deepEqual(await queued('project1'), []);
    assert.ok(busy.chat.id !== other.chat.id);
  });
});

test("a turn is never saved under another account, and a kept-local project's turns never leave", async () => {
  await withSync(async ({ chats, sync, sent, platform, finished, queued }) => {
    platform.down = true;

    // Nobody can be asked who is signed in: the turn stays here.
    await chats.start('project1', { content: 'offline', modelId: 'local-agent/codex' });
    await finished();
    assert.deepEqual(await queued('project1'), []);

    platform.down = false;
    platform.status = 503;
    await chats.start('project1', { content: 'mine', modelId: 'local-agent/codex' });
    await finished();
    assert.equal((await queued('project1'))[0]?.userId, 'user-1');

    // Someone else signs in on this computer.
    platform.status = 200;
    platform.token = 'session-2';
    platform.userId = 'user-2';
    sent.length = 0;
    await sync.resume();
    assert.deepEqual(sent, []);
    assert.equal((await queued('project1')).length, 1);

    // Signed out: nothing is tried.
    platform.token = '';
    await sync.resume();
    assert.deepEqual(sent, []);

    // The first person is back and then keeps the project's chats here.
    platform.token = 'session-1b';
    platform.userId = 'user-1';
    platform.keepLocal = true;
    await sync.resume();
    assert.deepEqual(sent, []);
    assert.deepEqual(await queued('project1'), []);

    await chats.start('project1', { content: 'private', modelId: 'local-agent/codex' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(sent, []);
    assert.deepEqual(await queued('project1'), []);
  });
});

test('a chat can be renamed and deleted; a deleted chat has nothing left to save', async () => {
  await withSync(async ({ chats, sync, sent, platform, finished, queued }) => {
    platform.status = 503;

    const { chat } = await chats.start('project1', { content: 'first line', modelId: 'local-agent/codex' });

    await finished();
    assert.equal((await chats.rename('project1', chat.id, '  Plans  '))?.chat.title, 'Plans');
    assert.equal((await chats.list('project1'))[0]?.title, 'Plans');
    await assert.rejects(chats.rename('project1', chat.id, ' '));
    assert.equal(await chats.rename('project2', chat.id, 'x'), null);

    assert.deepEqual(await chats.remove('project1', chat.id), { success: true });
    assert.equal(await chats.detail('project1', chat.id), null);
    assert.equal(await chats.remove('project1', chat.id), null);

    platform.status = 200;
    sent.length = 0;
    await sync.resume();
    assert.deepEqual(sent, []);
    assert.deepEqual(await queued('project1'), []);
  });
});

const STORE = 'https://abc123.public.blob.vercel-storage.com/project1/chat-uploads/user-1';

test('attached files reach the agent, stay with the message, and are saved to Flexkit with it', async () => {
  await withSync(async ({ chats, sent, turns, finished }) => {
    const image = { filename: 'shot one.png', mediaType: 'image/png', sizeBytes: 10, url: `${STORE}/a.png` };
    const notes = { filename: 'notes.txt', mediaType: 'text/plain', sizeBytes: 5, url: `${STORE}/n.txt` };
    const { chat } = await chats.start('project1', {
      content: 'What is this?',
      modelId: 'local-agent/codex',
      attachments: [image, notes],
    });

    await finished();

    // The image is a file in the turn's folder; the text file is in the message itself.
    assert.equal(turns[0]?.files?.length, 1);
    assert.equal(turns[0]?.files?.[0]?.kind, 'image');
    assert.match(
      turns[0]?.files?.[0]?.path ?? '',
      /workspaces\/project1\/attachments\/local-[0-9a-f-]+\/[0-9a-f-]+\/1-shot-one\.png$/
    );
    assert.equal(await readFile(turns[0]?.files?.[0]?.path ?? '', 'utf8'), `bytes of ${STORE}/a.png`);
    assert.match(turns[0]?.prompt ?? '', /\[Attached file "notes\.txt" \(text\/plain\):\]\nbytes of .*n\.txt/);
    assert.equal(turns[0]?.prompt.endsWith('What is this?'), true);

    const detail = await chats.detail('project1', chat.id);

    assert.deepEqual(
      detail?.messages[0]?.parts?.map((part) => part.type),
      ['file', 'file', 'text']
    );
    assert.equal(detail?.messages[0]?.textContent, 'What is this?');
    assert.deepEqual(sent[0]?.body.userMessage.attachments, [{ ...image, filename: 'shot-one.png' }, notes]);

    // Files alone are a message too.
    await chats.send('project1', chat.id, { content: '', attachments: [image] });
    await finished();
    assert.equal((await chats.detail('project1', chat.id))?.messages[2]?.textContent, 'Attached: shot-one.png');
    assert.equal(turns[1]?.prompt, 'See the attached files.');

    // Refused before anything is kept: a kind the agent cannot open, a file that is gone, a file from elsewhere.
    const count = (await chats.detail('project1', chat.id))?.messages.length;
    const pdf = { filename: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 5, url: `${STORE}/a.pdf` };

    await assert.rejects(
      chats.send('project1', chat.id, { content: 'x', attachments: [pdf] }),
      /cannot read PDF files/
    );
    await assert.rejects(
      chats.send('project1', chat.id, { content: 'x', attachments: [{ ...image, url: `${STORE}/gone.png` }] }),
      /could not be fetched/
    );
    await assert.rejects(
      chats.send('project1', chat.id, { content: 'x', attachments: [{ ...image, url: 'https://evil.test/a.png' }] }),
      /could not be verified/
    );
    // Another store, or another person's uploads in this one, is not where this person's files are.
    await assert.rejects(
      chats.send('project1', chat.id, {
        content: 'x',
        attachments: [
          { ...image, url: 'https://other99.public.blob.vercel-storage.com/project1/chat-uploads/user-1/a.png' },
        ],
      }),
      /could not be verified/
    );
    await assert.rejects(
      chats.send('project1', chat.id, {
        content: 'x',
        attachments: [
          { ...image, url: 'https://abc123.public.blob.vercel-storage.com/project1/chat-uploads/user-2/a.png' },
        ],
      }),
      /could not be verified/
    );
    assert.equal((await chats.detail('project1', chat.id))?.messages.length, count);

    // Deleting the chat takes its files with it.
    const kept = turns[0]?.files?.[0]?.path ?? '';

    await chats.remove('project1', chat.id);
    await assert.rejects(readFile(kept), /ENOENT/);
  });
});

test('a turn that ends after someone else signed in is not saved under their account', async () => {
  await withSync(async ({ sync, sent, platform }) => {
    sync.begin('turn-a');
    await new Promise((resolve) => setTimeout(resolve, 5));
    platform.userId = 'user-2';
    platform.token = 'token-2';
    await sync.enqueue('project1', 'local-11111111-1111-4111-8111-111111111111', 'turn-a');
    await sync.idle();
    assert.equal(sent.length, 0);
    assert.equal((await sync.waiting('project1')).size, 0);
  });
});

test('a chat belongs to whoever started it: someone else signed in does not see or change it', async () => {
  await withSync(async ({ chats, platform, finished }) => {
    const { chat } = await chats.start('project1', { content: 'mine', modelId: 'local-agent/codex' });

    await finished();
    assert.equal((await chats.list('project1')).length, 1);

    platform.userId = 'user-2';
    platform.token = 'token-2';
    assert.deepEqual(await chats.list('project1'), []);
    assert.equal(await chats.detail('project1', chat.id), null);
    assert.equal(await chats.rename('project1', chat.id, 'theirs'), null);
    assert.equal(await chats.remove('project1', chat.id), null);
    assert.equal(await chats.send('project1', chat.id, { content: 'hello' }), null);
    // Nor is it replaced by a chat brought over under the same id.
    assert.equal(
      await chats.send('project1', chat.id, { content: 'x', modelId: 'local-agent/codex', history: cloudTurn }),
      null
    );

    platform.userId = 'user-1';
    platform.token = 'token-1';
    assert.equal((await chats.detail('project1', chat.id))?.chat.title, 'mine');
  });
});

test('offline, the person is who this sign-in was last known to be', async () => {
  await withSync(async ({ sync, platform }) => {
    assert.equal(await sync.user(), 'user-1');
    // Another sign-in that Flexkit never answered for is nobody.
    platform.down = true;
    platform.token = 'token-9';
    assert.equal(await sync.user(), null);
  });
});
