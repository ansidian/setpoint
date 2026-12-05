// Settings › Alfred: his model (the row Settings › AI's Mail group once held), how long a chat
// stays in Chats untouched before it archives itself: 1 day, 7 days, 30 days (the default) or Never,
// and Permissions: what he may do, a row per capability in sections (a module's, such as Jobs', only
// while it's on), each with a menu showing its state with its glyph: Always allow, Ask or Deny. A
// section's header has the same menu: it sets every row in the section, and reads Mixed while they
// differ.
import type {AiOut, AlfredPermissionRowOut, AlfredPermissionsOut, AlfredPermissionState, Settings} from '@setpoint/shared';
import {useResource} from '../../api/client.ts';
import {SETTINGS_PATH} from '../../api/items.ts';
import {AI_PATH, ALFRED_PERMISSIONS_PATH, patchSettings} from '../../api/settings.ts';
import type {IconName} from '../../ui/glyphs.ts';
import {Icon} from '../../ui/Icon.tsx';
import {Segmented} from '../../ui/Segmented.tsx';
import {ALFRED_MODEL, ModelRow} from './Ai.tsx';
import {Line, Menu, Page, Section, SkeletonRows, useAttempt} from './parts.tsx';

// Never as a segment's value: the setting's null.
const NEVER = 0;
const ARCHIVE_CHOICES = [{value: 1, label: '1 day'}, {value: 7, label: '7 days'}, {value: 30, label: '30 days'}, {value: NEVER, label: 'Never'}] as const;

/** Each state's words and glyph. */
const STATES: Record<AlfredPermissionState, {label: string; icon: IconName}> = {
  allow: {label: 'Always allow', icon: 'check_circle'},
  ask: {label: 'Ask', icon: 'back_hand'},
  deny: {label: 'Deny', icon: 'block'},
};

const stateOf = (settings: Settings, row: AlfredPermissionRowOut) => settings.alfred.permissions[row.id] ?? row.default;

/** A state's menu: the current one with its glyph (or Mixed), opening to the choices. */
function PermissionMenu({value, states, label, onChange}: {value: AlfredPermissionState | null; states: AlfredPermissionState[]; label: string; onChange: (state: AlfredPermissionState) => void}) {
  return (
    <Menu label={label} button={(
      <button className={`select perm perm-${value ?? 'mixed'}`} type="button" aria-label={label}>
        {value && <Icon name={STATES[value].icon} size={16} className="perm-g" />}
        <span>{value ? STATES[value].label : 'Mixed'}</span>
        <Icon name="expand_more" size={16} />
      </button>
    )}>
      {close => states.map(state => (
        <button key={state} className={`menu-i perm perm-${state}`} type="button" role="menuitemradio" aria-checked={state === value} onClick={() => {
          close();
          if (state !== value) onChange(state);
        }}><Icon name={STATES[state].icon} size={16} className="perm-g" /><span>{STATES[state].label}</span>{state === value && <Icon name="check" size={16} />}</button>
      ))}
    </Menu>
  );
}

export function AlfredSettingsPage() {
  const aiLoad = {path: AI_PATH, ...useResource<AiOut>(AI_PATH)};
  const settingsLoad = {path: SETTINGS_PATH, ...useResource<Settings>(SETTINGS_PATH)};
  const permissionsLoad = {path: ALFRED_PERMISSIONS_PATH, ...useResource<AlfredPermissionsOut>(ALFRED_PERMISSIONS_PATH)};
  const ai = aiLoad.data;
  const settings = settingsLoad.data;
  const permissions = permissionsLoad.data;
  const model = useAttempt();
  const archive = useAttempt();
  const permitting = useAttempt();
  const label = (id: string) => ai?.models.find(one => one.id === id)?.label ?? id;
  // Rows set as asked. The map keeps only what differs from a row's default.
  const setRows = (current: Settings, rows: AlfredPermissionRowOut[], state: AlfredPermissionState) => {
    const next = {...current.alfred.permissions};
    for (const row of rows) {
      if (state === row.default) delete next[row.id];
      else next[row.id] = state;
    }
    void permitting.attempt(() => patchSettings({alfred: {permissions: next}}));
  };
  return (
    <Page title="Alfred" loads={[aiLoad, settingsLoad, permissionsLoad]}>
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
      <div className="set-part">
        <h3 className="set-part-t">Permissions</h3>
        <p className="set-part-s">What Alfred may do in his chats. Set to Ask, he stops mid-answer until you allow or deny it. Denied, he doesn't read or write it and says so, and what he'd create or change he proposes for you to apply. Help me write isn't affected.</p>
      </div>
      {!settings || !permissions ? <Section label="Mail"><SkeletonRows count={2} /></Section> : permissions.sections.map(section => {
        const states = new Set(section.rows.map(row => stateOf(settings, row)));
        const shared = states.size === 1 ? [...states][0]! : null;
        const offered = section.rows[0]!.states.filter(state => section.rows.every(row => row.states.includes(state)));
        return (
          <Section key={section.name} label={section.name} right={(
            <PermissionMenu value={shared} states={offered} label={`Every row in ${section.name}`} onChange={state => setRows(settings, section.rows, state)} />
          )}>
            <div className="set-group">
              {section.rows.map(row => (
                <div key={row.id} className="set-row">
                  <div className="lines grow"><span className="t">{row.name}</span><span className="s">{row.description}</span></div>
                  <PermissionMenu value={stateOf(settings, row)} states={row.states} label={row.name} onChange={state => setRows(settings, [row], state)} />
                </div>
              ))}
            </div>
          </Section>
        );
      })}
      <Line text={permitting.line?.text ?? null} tone={permitting.line?.tone} />
    </Page>
  );
}
