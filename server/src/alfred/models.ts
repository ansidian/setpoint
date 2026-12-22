// Which model Alfred asks (bring your own key, Settings › AI's `ai.alfred_model`): the current model
// of the family chosen there. With no choice that's Opus, the most capable on offer: he answers a
// question or two at a time, so cost per answer is small next to triage's every email. It needs the
// Anthropic key. A chat under way keeps the model it started on (ask.ts).
import {CLAUDE_MODELS, modelFor} from '@setpoint/shared';
import type {AiModelChoiceOut, AiProvider, Settings} from '@setpoint/shared';

/** Alfred's model, or why there isn't one. */
export function chooseAlfredModel(ai: Settings['ai'], keys: Record<AiProvider, boolean>): {choice: AiModelChoiceOut | null; missing: string | null} {
  if (!keys.anthropic) return {choice: null, missing: 'Alfred needs an Anthropic key in Settings › AI.'};
  return {choice: {provider: 'anthropic', model: modelFor(ai.alfred_model, 'alfred_model')}, missing: null};
}

/**
 * Help me write's model, in the composer: Opus, whatever Alfred is set to, since a draft
 * goes out in the user's name (the owner's choice; about $0.035 a simple draft, $0.07 with two
 * lookups). It needs the Anthropic key. Alfred writes his own drafts' bodies, with his own model.
 */
export const DRAFT_MODEL = CLAUDE_MODELS.opus.id;

export function chooseDraftModel(keys: Record<AiProvider, boolean>): {choice: AiModelChoiceOut | null; missing: string | null} {
  if (!keys.anthropic) return {choice: null, missing: 'Help me write needs an Anthropic key in Settings › AI.'};
  return {choice: {provider: 'anthropic', model: DRAFT_MODEL}, missing: null};
}
