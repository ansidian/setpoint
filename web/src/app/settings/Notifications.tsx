// Settings › Notifications (board 18b): this device's push with Allow notifications, the devices push
// reaches with Send test, ntfy's state with its Server and Token, the topics in mono with their
// switches, the reminder defaults and Alerts (Reconnect alerts, once per source), every group
// labelled. Time to Leave's group is on Calendar, under Home. The switches decide what's sent by
// push and by ntfy alike.
import type {NotifyStatusOut, PushDeviceOut, SecretOut, Settings} from '@setpoint/shared';
import {useState} from 'react';
import {timeZone} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {allowPush, removeDevice, useThisDevice} from '../../api/push.ts';
import {SETTINGS_PATH} from '../../api/items.ts';
import {NOTIFY_STATUS_PATH, patchSettings, SECRETS_PATH, sendTestNotification} from '../../api/settings.ts';
import {asOf, failingWords, listOf} from '../../logic/health.ts';
import {pushStateText} from '../../logic/push.ts';
import {failureText} from '../../logic/providerWords.ts';
import {EVENT_REMINDERS, minutesBefore, TASK_TIMES, taskTime} from '../../logic/settings.ts';
import {motion} from '../../tokens.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {SecretRow} from './Ai.tsx';
import {Line, Page, Row, Section, Select, SkeletonRows, Switch, useAttempt, useFlash} from './parts.tsx';

// How long Send test's check stays after a test went, and the Server field's after a save.
const SENT_MS = 2000;
const SAVED_MS = 1500;
// A reminder default's None in its menu.
const NONE = '';

export function NotificationsPage() {
  const settingsLoad = {path: SETTINGS_PATH, ...useResource<Settings>(SETTINGS_PATH)};
  const settings = settingsLoad.data;
  const statusLoad = {path: NOTIFY_STATUS_PATH, ...useResource<NotifyStatusOut>(NOTIFY_STATUS_PATH)};
  const status = statusLoad.data;
  const secretsLoad = {path: SECRETS_PATH, ...useResource<SecretOut[]>(SECRETS_PATH)};
  const secrets = secretsLoad.data;
  const now = useNow();
  const save = useAttempt();
  const test = useAttempt();
  const push = useAttempt();
  const remove = useAttempt();
  const here = useThisDevice();
  // A test that went: Send test's glyph is `check` in `good` for 2 s.
  const [sent, flashSent] = useFlash(SENT_MS);
  // The server saved: a `check` at the field's end, fading in, then out after 1.5 s.
  const [serverSaved, flashServerSaved] = useFlash(SAVED_MS + motion.medium);
  // Until its answers come, its groups' skeleton: nothing said about ntfy that isn't known.
  if (!settings || !secrets) {
    return (
      <Page title="Notifications" loads={[settingsLoad, statusLoad, secretsLoad]}>
        <Section label="This device" style={{marginTop: 0}}><SkeletonRows count={1} /></Section>
        <Section label="Devices"><SkeletonRows count={1} /></Section>
        <Section label="ntfy"><SkeletonRows count={4} /></Section>
        <Section label="Reminder defaults"><SkeletonRows count={2} one /></Section>
        <Section label="Alerts"><SkeletonRows count={1} /></Section>
      </Page>
    );
  }
  const {notifications: ntfy, reminders} = settings;
  const change = (patch: Parameters<typeof patchSettings>[0]) => void save.attempt(() => patchSettings(patch));

  // What the switches need before they can do anything: a device or a server for ntfy's topics.
  // Without either a switch shows off and can't be turned on, and says what's missing.
  const noServer = !ntfy.ntfy_server;
  const devices = status?.devices ?? [];
  const noWay = noServer && devices.length === 0;
  const missing = 'Allow notifications or set a server first';
  // ntfy failing is a source struggling: `caution`, as every failing source is.
  const state = !status ? null : !status.configured ? {dot: 'okdot off', text: 'Not set up'}
    : status.last_error ? {dot: 'okdot warn', text: failingWords(status.last_error, null)}
      : {dot: 'okdot', text: status.last_sent_at ? `Connected · last sent ${asOf(status.last_sent_at, now, timeZone())}` : 'Connected · nothing sent yet'};
  // Send test answers clearly: anything but sent is a failure, in `alert`.
  const sendTest = () => void test.attempt(sendTestNotification, out => {
    if (out.state !== 'sent') throw new Error(failureText('Failed to send', out.error ?? out.state));
    flashSent();
    // Sent, but a channel didn't take it: which, and why, in `caution`.
    if (out.error) return {text: `Sent, but ${out.error}`, tone: 'caution'};
    const to = [...devices.length ? [devices.length === 1 ? '1 device' : `${devices.length} devices`] : [], ...noServer ? [] : [ntfy.topics.reminders]];
    return {text: `Sent to ${listOf(to)}`, tone: 'done'};
  });
  const allow = () => void push.attempt(allowPush);

  return (
    <Page title="Notifications" loads={[settingsLoad, statusLoad, secretsLoad]}>
      <Section label="This device" style={{marginTop: 0}}>
        <div className="set-group">
          <Row title={here.label} sub={pushStateText(here.state, navigator)}>
            {here.state === 'allow' && <button className="btn sm" type="button" disabled={push.busy} onClick={allow}>Allow notifications</button>}
            {here.state === 'on' && devices.some(each => each.endpoint === here.endpoint) && (
              <button className="btn out sm" type="button" disabled={push.busy}
                onClick={() => void push.attempt(() => removeDevice(devices.find(each => each.endpoint === here.endpoint)!))}>Turn off</button>
            )}
            {here.state === 'on' && !devices.some(each => each.endpoint === here.endpoint) && (
              <button className="btn sm" type="button" disabled={push.busy} onClick={allow}>Allow notifications</button>
            )}
          </Row>
        </div>
        <Line text={push.line?.text ?? null} tone={push.line?.tone} />
      </Section>

      <Section label="Devices" right={!noWay && (
        <button className="btn out sm send-test" type="button" disabled={test.busy} onClick={sendTest}>
          {/* While it sends, the shared spinner takes the glyph's place, so the button keeps its width. */}
          {test.busy ? <span className="spin"><Icon name="progress_activity" size={17} /></span> : <Icon name={sent ? 'check' : 'send'} size={17} className={sent ? 'sent' : undefined} />}
          Send test
        </button>
      )}>
        <div className="set-group">
          {!status ? <SkeletonRows count={1} /> : devices.map(each => (
            <DeviceRow key={each.id} device={each} here={each.endpoint === here.endpoint} now={now} busy={push.busy || remove.busy}
              onRemove={() => void remove.attempt(() => removeDevice(each), () => `Removed ${each.label}`)} />
          ))}
          {status && devices.length === 0 && (
            <div className="set-row one">
              <span className="set-empty-icon"><Icon name="notifications" size={20} /></span>
              <span className="s set-empty">None yet · each device that allows notifications gets them</span>
            </div>
          )}
        </div>
        <Line text={remove.line?.text ?? null} tone={remove.line?.tone} />
        <Line text={test.line?.text ?? null} tone={test.line?.tone} />
      </Section>

      <Section label="ntfy" right={state && <span className="ink2 num" style={{display: 'inline-flex', alignItems: 'center', gap: 7}}><span className={state.dot} />{state.text}</span>}>
        <div className="set-group">
          <Row title="Server" kind="ctl">
            <span className="fld-at">
              <ServerField key={ntfy.ntfy_server ?? ''} value={ntfy.ntfy_server} onSave={server => void save.attempt(() => patchSettings({notifications: {ntfy_server: server}})).then(saved => saved && flashServerSaved())} />
              {serverSaved && <span className="saved" aria-label="Saved"><Icon name="check" size={16} /></span>}
            </span>
          </Row>
          <SecretRow name="ntfy_token" title="Token" noun="token" sub="If the server asks for one" secrets={secrets} />
          <Row title={ntfy.topics.reminders} sub={noWay ? missing : 'Reminders, Time to Leave, Reconnect alerts'} mono>
            <Switch on={ntfy.reminders && !noWay} disabled={noWay} label={ntfy.topics.reminders} onChange={on => change({notifications: {reminders: on}})} />
          </Row>
          <Row title={ntfy.topics.mail} sub={noWay ? missing : ntfy.attention_mail ? 'Attention mail' : 'Attention mail, off for now'} mono>
            <Switch on={ntfy.attention_mail && !noWay} disabled={noWay} label={ntfy.topics.mail} onChange={on => change({notifications: {attention_mail: on}})} />
          </Row>
          {/* Like its siblings, it says what's missing without a server. With one, no second line. */}
          <Row title="FYI mail" sub={noWay ? missing : undefined}>
            <Switch on={ntfy.fyi_mail && !noWay} disabled={noWay} label="FYI mail" onChange={on => change({notifications: {fyi_mail: on}})} />
          </Row>
        </div>
      </Section>

      <Section label="Reminder defaults">
        <div className="set-group">
          <Row title="Events" kind="ctl">
            <Select value={reminders.event_minutes_before ?? NONE} label="Event reminders" onChange={minutes => change({reminders: {event_minutes_before: minutes === NONE ? null : minutes}})}
              options={[{value: NONE, label: 'None'}, ...[...new Set([...EVENT_REMINDERS, reminders.event_minutes_before ?? 0])].sort((a, b) => a - b).map(minutes => ({value: minutes, label: minutesBefore(minutes)}))]} />
          </Row>
          <Row title="Tasks" kind="ctl">
            <Select value={reminders.task_time ?? NONE} label="Task reminders" onChange={time => change({reminders: {task_time: time || null}})}
              options={[{value: NONE, label: 'None'}, ...[...new Set([...TASK_TIMES, reminders.task_time ?? TASK_TIMES[0]!])].sort().map(time => ({value: time, label: taskTime(time)}))]} />
          </Row>
        </div>
      </Section>

      <Section label="Alerts">
        <div className="set-group">
          <Row title="Reconnect alerts" sub={noWay ? missing : 'Once per source'}>
            <Switch on={ntfy.reconnect_alerts && !noWay} disabled={noWay} label="Reconnect alerts" onChange={on => change({notifications: {reconnect_alerts: on}})} />
          </Row>
        </div>
        <Line text={save.line?.text ?? null} tone={save.line?.tone} />
      </Section>
    </Page>
  );
}

/** A device push reaches: its label, this one marked, when it last opened Setpoint, and Remove. */
function DeviceRow({device, here, now, busy, onRemove}: {device: PushDeviceOut; here: boolean; now: number; busy: boolean; onRemove: () => void}) {
  return (
    <Row title={device.label} sub={`${here ? 'This device · ' : ''}Last seen ${asOf(device.last_seen_at, now, timeZone())}`}>
      <button className="btn quiet sm" type="button" disabled={busy} onClick={onRemove}>Remove</button>
    </Row>
  );
}

/**
 * ntfy's server: saved on Enter or leaving the field. Empty turns ntfy off. The field is keyed by the
 * saved server, so the page, not the field a save replaces, shows that it saved.
 */
function ServerField({value, onSave}: {value: string | null; onSave: (server: string | null) => void}) {
  const [text, setText] = useState(value ?? '');
  const save = () => {
    const next = text.trim() || null;
    if (next !== value) onSave(next);
  };
  return (
    <input className="fld url" value={text} placeholder="https://ntfy.example.net" aria-label="ntfy server" spellCheck={false}
      onChange={event => setText(event.target.value)} onBlur={save} onKeyDown={event => event.key === 'Enter' && save()} />
  );
}
