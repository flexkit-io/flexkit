import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getLocalAgentModels, type LocalAgent } from '../../src/apps/ai/local-agents/api';
import { findModelGroup, getModelShortName, groupModels } from '../../src/apps/ai/model-groups';
import { formatModelSelection, getModelKey, parseModelSelection } from '../../src/apps/ai/model-selection';
import type { AutomationModel } from '../../src/apps/ai/types';

function cloud(gatewayModelId: string, name: string, extra: Partial<AutomationModel> = {}): AutomationModel {
  return {
    defaultEffort: 'medium',
    deprecated: false,
    effort: 'Medium',
    efforts: ['low', 'medium', 'high'],
    gatewayModelId,
    id: `${gatewayModelId}:medium`,
    kind: 'model',
    name,
    ...extra,
  };
}

const AUTO: AutomationModel = { deprecated: false, effort: null, efforts: [], id: 'auto', kind: 'auto', name: 'Auto' };
const CODEX: LocalAgent = {
  chat: true,
  customPath: false,
  enabled: true,
  id: 'codex',
  installUrl: '',
  installed: true,
  models: [{ defaultEffort: 'low', efforts: ['low', 'high'], id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
  name: 'Codex',
  path: '/bin/codex',
  signInCommand: 'codex login',
  signedIn: true,
  version: '1.0.0',
};

const models = [
  AUTO,
  cloud('openai/gpt-6.2-sol', 'GPT-6.2 Sol'),
  cloud('anthropic/claude-opus-5.5', 'Opus 5.5'),
  cloud('openai/gpt-6-luna', 'GPT-6 Luna', { deprecated: true }),
  cloud('newlab/open-weights-1', 'Open Weights 1'),
  { ...cloud('', 'Old'), gatewayModelId: null, id: 'legacy' },
  ...getLocalAgentModels([CODEX]),
];

test('Auto stays apart and the rest are grouped by lab or local agent, in catalog order', () => {
  const { auto, groups } = groupModels(models);

  assert.equal(auto?.id, 'auto');
  assert.deepEqual(
    groups.map((group) => [group.label, group.models.map(getModelShortName), group.local]),
    [
      ['OpenAI', ['GPT-6.2 Sol', 'GPT-6 Luna (Legacy)'], false],
      ['Anthropic', ['Opus 5.5'], false],
      ['Newlab', ['Open Weights 1'], false],
      ['Other', ['Old'], false],
      ['Codex', ["Codex's default", 'GPT-6.3-Astra'], true],
    ]
  );
  assert.equal(findModelGroup(groups, 'anthropic/claude-opus-5.5')?.label, 'Anthropic');
  assert.equal(findModelGroup(groups, 'auto'), undefined);
});

test("a local agent's model and effort are named the way a cloud model's are", () => {
  const local = getLocalAgentModels([CODEX]);
  const [, picked] = local;

  assert.deepEqual(
    local.map((model) => model.id),
    ['local-agent/codex', 'local-agent/codex/gpt-6.3-astra:low']
  );
  assert.equal(picked && getModelKey(picked), 'local-agent/codex/gpt-6.3-astra');
  assert.equal(
    formatModelSelection({ effort: 'high', modelKey: 'local-agent/codex/gpt-6.3-astra' }, local),
    'local-agent/codex/gpt-6.3-astra:high'
  );
  assert.deepEqual(parseModelSelection('local-agent/codex/gpt-6.3-astra:high', local), {
    effort: 'high',
    modelKey: 'local-agent/codex/gpt-6.3-astra',
  });
  assert.deepEqual(parseModelSelection('local-agent/codex', local), { effort: null, modelKey: 'local-agent/codex' });
  // An older desktop app lists no models: the agent's default is the only entry.
  assert.deepEqual(
    getLocalAgentModels([{ ...CODEX, models: undefined }]).map((model) => model.id),
    ['local-agent/codex']
  );
});
