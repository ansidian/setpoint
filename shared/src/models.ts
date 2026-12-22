// The Claude models Setpoint asks: one current model per family, and every part of it (triage, Alfred,
// Help me write, News, Jobs, search) reads its model from here. Settings picks a family, so a choice
// follows it from release to release.
//
// When Anthropic releases a model:
// 1. Change its family's id and label here.
// 2. Give it its price in server/src/domain/aiCost.ts, and what its requests may say in
//    server/src/providers/ai/index.ts (from Anthropic's docs: a release can refuse what the last one
//    took). server/tests/aiModels.test.ts fails until its tables have rows for the new id.
// 3. Try it on dev, in triage, an Alfred chat, a draft, a News story and a job search.
import type {Settings} from './settings.ts';

export const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus'] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

export const CLAUDE_MODELS = {
  haiku: {id: 'claude-haiku-5-5', label: 'Haiku 5.5'},
  sonnet: {id: 'claude-sonnet-5-6', label: 'Sonnet 5.6'},
  opus: {id: 'claude-opus-5-6', label: 'Opus 5.6'},
} as const satisfies Record<ModelFamily, {id: string; label: string}>;

export type ModelSetting = keyof Settings['ai'];

/** The family each model setting takes with no choice saved. */
export const DEFAULT_FAMILIES: Record<ModelSetting, ModelFamily> = {
  triage_model: 'sonnet', triage_strong_model: 'opus', history_model: 'haiku', alfred_model: 'opus',
};

/**
 * What a saved choice picks. A family is saved by name; a version saved before families were
 * ("claude-opus-5-5") is its family. Any other Claude id is itself. Nothing saved, or a GPT or
 * o-series id left from when OpenAI was a provider, is the setting's default.
 */
export function modelChoice(saved: string | null, setting: ModelSetting): string {
  const family = /^(?:claude-)?(haiku|sonnet|opus)(?:-|$)/i.exec(saved ?? '')?.[1]?.toLowerCase();
  if (family) return family;
  return saved && /^claude-/i.test(saved) ? saved : DEFAULT_FAMILIES[setting];
}

/** The id of the model a saved choice asks now. */
export function modelFor(saved: string | null, setting: ModelSetting): string {
  const choice = modelChoice(saved, setting);
  return MODEL_FAMILIES.includes(choice as ModelFamily) ? CLAUDE_MODELS[choice as ModelFamily].id : choice;
}
