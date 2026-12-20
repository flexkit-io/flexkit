import { getModelKey, isAutoModel } from './model-selection';
import type { AutomationModel } from './types';

/**
 * The model picker's first level: who makes or runs a model. A cloud model
 * belongs to its lab, read from its gateway id (`openai/gpt-…`); a local
 * agent's models name their own group.
 */
export interface ModelGroup {
  key: string;
  label: string;
  /** A local agent on this computer, as opposed to a lab's models in the cloud. */
  local: boolean;
  models: AutomationModel[];
}

const LOCAL_MODEL_PREFIX = 'local-agent/';

const LAB_LABELS: { [slug: string]: string } = {
  alibaba: 'Alibaba',
  amazon: 'Amazon',
  anthropic: 'Anthropic',
  cohere: 'Cohere',
  deepseek: 'DeepSeek',
  google: 'Google',
  meta: 'Meta',
  minimax: 'MiniMax',
  mistral: 'Mistral',
  moonshotai: 'Moonshot AI',
  nvidia: 'NVIDIA',
  openai: 'OpenAI',
  perplexity: 'Perplexity',
  // Grok is listed under both slugs; they are one lab in the picker.
  spacexai: 'xAI',
  xai: 'xAI',
  zai: 'Z.ai',
};

const OTHER_GROUP = 'Other';

/** "Meta" for `meta`; a lab the list does not know gets its slug with a capital. */
function labLabel(slug: string): string {
  return LAB_LABELS[slug] ?? `${slug.charAt(0).toUpperCase()}${slug.slice(1)}`;
}

export function getModelGroupLabel(model: AutomationModel): string {
  if (model.group) {
    return model.group;
  }

  const id = model.gatewayModelId ?? model.id;
  const separator = id.indexOf('/');

  return separator > 0 ? labLabel(id.slice(0, separator)) : OTHER_GROUP;
}

/** The name a model has inside its group. */
export function getModelShortName(model: AutomationModel): string {
  return `${model.shortName ?? model.name}${model.deprecated ? ' (Legacy)' : ''}`;
}

/**
 * Auto apart, and the rest by group in the order the catalog lists them:
 * labs first, then the local agents, since that is how the lists are joined.
 */
export function groupModels(models: AutomationModel[]): { auto: AutomationModel | null; groups: ModelGroup[] } {
  const groups: ModelGroup[] = [];
  let auto: AutomationModel | null = null;

  for (const model of models) {
    if (isAutoModel(model)) {
      auto ??= model;
    } else {
      const label = getModelGroupLabel(model);
      const group = groups.find((existing) => existing.label === label);

      if (group) {
        group.models.push(model);
      } else {
        groups.push({ key: label, label, local: model.id.startsWith(LOCAL_MODEL_PREFIX), models: [model] });
      }
    }
  }

  return { auto, groups };
}

/** The group the model with this key is in, if any. */
export function findModelGroup(groups: ModelGroup[], modelKey: string | null): ModelGroup | undefined {
  return modelKey ? groups.find((group) => group.models.some((model) => getModelKey(model) === modelKey)) : undefined;
}
