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
import type { TurnInput } from './driver.ts';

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
  const chats: LocalAgentChats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () => Promise.resolve({ definition: CODEX, path: '/bin/true', searchPath: '/usr/bin', env: {} }),
    drivers: {
      codex: {
        start: (input) => {
          turns.push(input);
          input.onChunk({ type: 'text-start', id: 't' });
          input.onChunk({ type: 'text-delta', id: 't', delta: `Reply to ${input.prompt}` });
          input.onChunk({ type: 'text-end', id: 't' });

          return {
            done: Promise.resolve({ status: 'complete', error: null, sessionId: 'thread-1' }),
            interrupt: () => undefined,
          };
        },
      },
    },
    env: { PATH: '/usr/bin' },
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

test('the next message can pick another model or effort of the same agent, never another agent', async () => {
  await withSync(async ({ chats, sent, turns, finished }) => {
    const { chat } = await chats.start('project1', { content: 'one', modelId: 'local-agent/codex' });

    await finished();
    assert.deepEqual([turns[0]?.model, turns[0]?.effort], [null, null]);

    await chats.send('project1', chat.id, { content: 'two', modelId: 'local-agent/codex/gpt-6.2-sol:low' });
    await finished();
    await chats.send('project1', chat.id, { content: 'three', modelId: 'local-agent/claude-code/opus:max' });
    await finished();
    await chats.send('project1', chat.id, { content: 'four', modelId: 'local-agent/codex/--yolo' });
    await finished();

    assert.deepEqual(
      turns.map((turn) => [turn.model, turn.effort]),
      [
        [null, null],
        ['gpt-6.2-sol', 'low'],
        ['gpt-6.2-sol', 'low'],
        ['gpt-6.2-sol', 'low'],
      ]
    );
    assert.deepEqual(
      sent.map((save) => save.body.modelId),
      [
        'local-agent/codex',
        'local-agent/codex/gpt-6.2-sol:low',
        'local-agent/codex/gpt-6.2-sol:low',
        'local-agent/codex/gpt-6.2-sol:low',
      ]
    );
    assert.equal((await chats.detail('project1', chat.id))?.chat.modelId, 'local-agent/codex/gpt-6.2-sol:low');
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
