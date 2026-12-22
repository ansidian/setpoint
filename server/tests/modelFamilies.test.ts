// Claude's families (shared/src/models.ts): what a saved choice asks now. One table names each
// family's current model, so a choice follows its family from release to release.
import {CLAUDE_MODELS, DEFAULT_FAMILIES, modelChoice, modelFor} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';

describe('a saved model choice', () => {
  test.each<[string, string | null, string, string]>([
    // name, saved for Triage (whose default is Sonnet), the picker's choice, the model asked
    ['nothing saved is the default', null, 'sonnet', CLAUDE_MODELS.sonnet.id],
    ['a family is its current model', 'opus', 'opus', CLAUDE_MODELS.opus.id],
    ['a current version is its family', CLAUDE_MODELS.opus.id, 'opus', CLAUDE_MODELS.opus.id],
    ['an older version moves up with its family', 'claude-opus-5-5', 'opus', CLAUDE_MODELS.opus.id],
    ['and an older Haiku', 'claude-haiku-4-5', 'haiku', CLAUDE_MODELS.haiku.id],
    ['a dated snapshot is its family', 'claude-haiku-4-5-20251001', 'haiku', CLAUDE_MODELS.haiku.id],
    ['another Claude model is asked as it is', 'claude-fable-5-1', 'claude-fable-5-1', 'claude-fable-5-1'],
    ['a GPT model left from OpenAI is the default', 'gpt-5.5', 'sonnet', CLAUDE_MODELS.sonnet.id],
    ['an o-series model too', 'o4-mini', 'sonnet', CLAUDE_MODELS.sonnet.id],
  ])('%s', (_, saved, choice, model) => {
    expect(modelChoice(saved, 'triage_model')).toBe(choice);
    expect(modelFor(saved, 'triage_model')).toBe(model);
  });

  test('each setting has its own default', () => {
    expect(DEFAULT_FAMILIES).toEqual({triage_model: 'sonnet', triage_strong_model: 'opus', history_model: 'haiku', alfred_model: 'opus'});
    expect(modelFor(null, 'history_model')).toBe(CLAUDE_MODELS.haiku.id);
  });
});
