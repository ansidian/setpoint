// Settings › Alfred: his model (the row Settings › AI's Mail group once held), and how long a chat
// stays in Chats untouched before it archives itself: 1 day, 7 days, 30 days (the default) or Never.
import type {AiOut, Settings} from '@setpoint/shared';
import {useResource} from '../../api/client.ts';
import {SETTINGS_PATH} from '../../api/items.ts';
import {AI_PATH, patchSettings} from '../../api/settings.ts';
import {Segmented} from '../../ui/Segmented.tsx';
import {ALFRED_MODEL, ModelRow} from './Ai.tsx';
import {Line, Page, Section, SkeletonRows, useAttempt} from './parts.tsx';

// Never as a segment's value: the setting's null.
const NEVER = 0;
const ARCHIVE_CHOICES = [{value: 1, label: '1 day'}, {value: 7, label: '7 days'}, {value: 30, label: '30 days'}, {value: NEVER, label: 'Never'}] as const;

export function AlfredSettingsPage() {
  const aiLoad = {path: AI_PATH, ...useResource<AiOut>(AI_PATH)};
  const settingsLoad = {path: SETTINGS_PATH, ...useResource<Settings>(SETTINGS_PATH)};
  const ai = aiLoad.data;
  const settings = settingsLoad.data;
  const model = useAttempt();
  const archive = useAttempt();
  const label = (id: string) => ai?.models.find(one => one.id === id)?.label ?? id;
  return (
    <Page title="Alfred" loads={[aiLoad, settingsLoad]}>
      <Section label="Model">
        {!ai || !settings ? <SkeletonRows count={1} /> : <div className="set-group">
          <ModelRow model={ALFRED_MODEL} ai={ai} settings={settings} label={label} onSave={patch => void model.attempt(patch)} />
        </div>}
        <Line text={model.line?.text ?? null} tone={model.line?.tone} />
      </Section>
      <Section label="Chats">
        {!settings ? <SkeletonRows count={1} /> : <div className="set-group">
          <div className="set-row">
            <div className="lines grow"><span className="t">Archive chats after</span><span className="s">A chat untouched this long moves to Archived, read-only until unarchived</span></div>
            <Segmented role="radio" label="Archive chats after" value={settings.alfred.archive_after_days ?? NEVER}
              segments={ARCHIVE_CHOICES.map(choice => ({value: choice.value, label: choice.label}))}
              onChange={days => void archive.attempt(() => patchSettings({alfred: {archive_after_days: days === NEVER ? null : days as 1 | 7 | 30}}))} />
          </div>
        </div>}
        <Line text={archive.line?.text ?? null} tone={archive.line?.tone} />
      </Section>
    </Page>
  );
}
