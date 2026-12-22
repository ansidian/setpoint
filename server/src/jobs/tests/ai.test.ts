// Settings › AI's Jobs group (board 39b) through GET /api/jobs/ai:
// whether its models can run, and this month's spend from the ledger in its three parts, counting only
// Jobs's calls since local midnight on the 1st.
import type {AiPurpose} from '@setpoint/shared';
import {CLAUDE_MODELS, jobsAiSchema} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {signedIn, world} from '../../../tests/helpers.ts';
import {FAKE_KEYS} from '../../../tests/fakeModels.ts';
import * as t from '../../db/schema.ts';
import {setSecret} from '../../secrets/store.ts';
import {jobsApi} from '../api.ts';

const call = (at: string, purpose: AiPurpose, dollars: number, input = 1000, output = 100) => ({
  at, provider: 'anthropic' as const, model: CLAUDE_MODELS.haiku.id, purpose, messageId: null, inputTokens: input, outputTokens: output, costMicros: Math.round(dollars * 1_000_000),
});

describe('Settings › AI\'s Jobs group (39b)', () => {
  test('it needs a key until Anthropic\'s is set', async () => {
    const w = world({seed: true});
    const c = await signedIn(w, {routes: [jobsApi(w.store)]});
    const before = jobsAiSchema.parse((await c.send('GET', '/api/jobs/ai')).body);
    expect(before.missing).not.toBeNull();
    setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    expect(jobsAiSchema.parse((await c.send('GET', '/api/jobs/ai')).body).missing).toBeNull();
  });

  test('this month\'s spend in its three parts, and nothing from last month or from mail and News', async () => {
    const w = world({seed: true});
    w.store.db.insert(t.aiUsage).values([
      // Sep 30, 11:59 PM in Los Angeles: last month.
      call('2026-10-01T06:59:00.000Z', 'jobs_emails', 9),
      // Oct 1, 12:00 AM: this month.
      call('2026-10-01T07:00:00.000Z', 'jobs_emails', 0.25, 1200, 80),
      call('2026-10-04T16:00:00.000Z', 'jobs_emails', 0.37, 900, 60),
      call('2026-10-05T16:00:00.000Z', 'jobs_finding_jds', 2.71, 24_000, 900),
      call('2026-10-06T16:00:00.000Z', 'jobs_reading_jds', 0.52, 5200, 380),
      call('2026-10-06T17:00:00.000Z', 'triage', 4),
      call('2026-10-06T18:00:00.000Z', 'news_stories', 5),
    ]).run();
    const c = await signedIn(w, {routes: [jobsApi(w.store)]});
    const {this_month: month} = jobsAiSchema.parse((await c.send('GET', '/api/jobs/ai')).body);
    expect(month.emails).toEqual({calls: 2, input_tokens: 2100, output_tokens: 140, cost_usd: 0.62});
    expect(month.finding_jds).toEqual({calls: 1, input_tokens: 24_000, output_tokens: 900, cost_usd: 2.71});
    expect(month.reading_jds).toEqual({calls: 1, input_tokens: 5200, output_tokens: 380, cost_usd: 0.52});
    expect(month).toMatchObject({calls: 4, input_tokens: 31_300, output_tokens: 1420});
    expect(month.cost_usd).toBeCloseTo(3.85);
  });

});
