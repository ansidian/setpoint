// Which models triage asks (bring your own key, Settings › AI). Each is the current model of the
// family chosen there, or of the setting's default (shared/src/models.ts): Sonnet cheap, Opus strong,
// and Haiku for the one-time history pass, since a year of mail on Sonnet would cost about 20× as
// much. They need the Anthropic key.
import {modelFor} from '@setpoint/shared';
import type {AiModelChoiceOut, AiProvider, ModelSetting, Settings} from '@setpoint/shared';
import {listSecrets, readSecret} from '../secrets/store.ts';
import type {Store} from '../store.ts';

const KEY_SECRET = 'anthropic_api_key';

export interface TriageModels {
  cheap: AiModelChoiceOut | null;
  strong: AiModelChoiceOut | null;
  history: AiModelChoiceOut | null;
  // Why there's no cheap model, for "Triage is down".
  missing: string | null;
}

/** The models to use, from the AI settings and whether the key is set. */
export function chooseTriageModels(ai: Settings['ai'], keys: Record<AiProvider, boolean>): TriageModels {
  if (!keys.anthropic) return {cheap: null, strong: null, history: null, missing: 'Triage has no model to ask: add an Anthropic key in Settings › AI.'};
  const pick = (setting: ModelSetting): AiModelChoiceOut => ({provider: 'anthropic', model: modelFor(ai[setting], setting)});
  return {cheap: pick('triage_model'), strong: pick('triage_strong_model'), history: pick('history_model'), missing: null};
}

/** Which AI keys can be used (their values never leave the server). A stored OpenAI key stays in the database and counts for nothing. */
export function aiKeys(store: Store): Record<AiProvider, boolean> {
  return {anthropic: listSecrets(store).some(secret => secret.name === KEY_SECRET && secret.set), openai: false};
}

/** The Anthropic key, decrypted for its client. Null when unset or no encryption key is loaded. */
export function anthropicKey(store: Store): string | null {
  if (!store.keyring) return null;
  return readSecret(store, KEY_SECRET);
}

export const isAiKeySecret = (name: string) => name === KEY_SECRET;
