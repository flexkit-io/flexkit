import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeModelsFromHandshake, claudeModelsFromHelp, codexModelsFromList, parseLocalModelId } from './models.ts';

test('a model id names an agent, and optionally a model with an effort', () => {
  assert.deepEqual(parseLocalModelId('local-agent/codex'), { agentId: 'codex', model: null, effort: null });
  assert.deepEqual(parseLocalModelId('local-agent/codex/gpt-6.3-astra:high'), {
    agentId: 'codex',
    model: 'gpt-6.3-astra',
    effort: 'high',
  });
  assert.deepEqual(parseLocalModelId('local-agent/claude-code/opus'), {
    agentId: 'claude-code',
    model: 'opus',
    effort: null,
  });
});

test('nothing in a model id can pass as another argument of the program', () => {
  for (const id of [
    'auto',
    'openai/gpt-6.2-sol:low',
    'local-agent/',
    'local-agent/codex:high',
    'local-agent/codex/--dangerously-skip-permissions',
    'local-agent/codex/-m',
    'local-agent/codex/gpt 6',
    'local-agent/codex/gpt:--yolo',
    'local-agent/codex/gpt:high low',
    'local-agent/codex/a/b',
    'local-agent/codex/gpt\n--flag',
    `local-agent/codex/${'a'.repeat(65)}`,
    5,
    null,
  ]) {
    assert.equal(parseLocalModelId(id), null, String(id));
  }
});

const CLAUDE_HELP = `
Options:
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --environment <environment_id>        Create a new cloud session
  --model <model>                       Model for the current session. Use an
                                        alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
  -n, --name <name>                     Set a display name for this session
`;

test("Claude Code's models are its short names, with the efforts its help lists", () => {
  const models = claudeModelsFromHelp(CLAUDE_HELP);

  assert.deepEqual(
    models.map((model) => model.id),
    ['fable', 'opus', 'sonnet', 'haiku']
  );
  assert.deepEqual(models[0], {
    id: 'fable',
    name: 'Fable',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
  });
  // An older version without the effort setting still offers its models.
  assert.deepEqual(claudeModelsFromHelp('  --model <model>  Model'), [
    { id: 'opus', name: 'Opus', efforts: [], defaultEffort: null },
    { id: 'sonnet', name: 'Sonnet', efforts: [], defaultEffort: null },
    { id: 'haiku', name: 'Haiku', efforts: [], defaultEffort: null },
  ]);
});

test("Codex's models are what its app server lists, without the hidden or oddly named ones", () => {
  const models = codexModelsFromList({
    data: [
      {
        id: 'gpt-6.3-astra',
        model: 'gpt-6.3-astra',
        displayName: 'GPT-6.3-Astra',
        hidden: false,
        defaultReasoningEffort: 'low',
        supportedReasoningEfforts: [
          { reasoningEffort: 'low' },
          { reasoningEffort: 'high' },
          { reasoningEffort: '--x' },
        ],
      },
      { id: 'secret', model: 'secret', displayName: 'Secret', hidden: true },
      { id: '--config', model: '--config', displayName: 'Bad' },
      { id: 'plain', displayName: ' ', defaultReasoningEffort: 'ultra', supportedReasoningEfforts: [] },
      'junk',
    ],
  });

  assert.deepEqual(models, [
    { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', efforts: ['low', 'high'], defaultEffort: 'low' },
    { id: 'plain', name: 'plain', efforts: [], defaultEffort: null },
  ]);
  assert.deepEqual(codexModelsFromList(null), []);
});

test("Claude Code's handshake gives each model its shown name and efforts, and nothing of the account is read", () => {
  const models = claudeModelsFromHandshake({
    account: { email: 'someone@example.com' },
    models: [
      { value: 'default', displayName: 'Default (recommended)', supportedEffortLevels: ['low', 'high'] },
      { value: 'opus', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high', '--x'] },
      { value: 'claude-fable-5-2', displayName: 'Fable 5.2', supportedEffortLevels: ['high', 'max'] },
      { value: 'claude-haiku-4-5-20251001', displayName: ' ' },
      { value: 'opus', displayName: 'Again' },
      { value: '--model', displayName: 'Bad' },
      'junk',
    ],
  });

  assert.deepEqual(models, [
    { id: 'opus', name: 'Opus 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'claude-fable-5-2', name: 'Fable 5.2', efforts: ['high', 'max'], defaultEffort: 'high' },
    { id: 'claude-haiku-4-5-20251001', name: 'claude-haiku-4-5-20251001', efforts: [], defaultEffort: null },
  ]);
  assert.deepEqual(claudeModelsFromHandshake({ account: {} }), []);
});
