// Settings › Notifications (board 18b): this device's push with Allow notifications, the devices push
// reaches with Send test, what's sent (a switch per kind, under push's state: "On for 2 devices · last
// sent 8:02 AM" or its last error) and the reminder defaults, every group labelled. Time to Leave's
// group is on Calendar, under Home.
import type {NotifyStatusOut, PushDeviceOut, Settings} from '@setpoint/shared';
import {timeZone} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {allowPush, removeDevice, useThisDevice} from '../../api/push.ts';
import {SETTINGS_PATH} from '../../api/items.ts';
import {NOTIFY_STATUS_PATH, patchSettings, sendTestNotification} from '../../api/settings.ts';
import {asOf, failingWords} from '../../logic/health.ts';
import {pushStateText} from '../../logic/push.ts';
import {failureText} from '../../logic/providerWords.ts';
import {EVENT_REMINDERS, minutesBefore, TASK_TIMES, taskTime} from '../../logic/settings.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {Line, Page, Row, Section, Select, SkeletonRows, Switch, useAttempt, useFlash} from './parts.tsx';

// How long Send test's check stays after a test went.
const SENT_MS = 2000;
// A reminder default's None in its menu.
const NONE = '';

export function NotificationsPage() {
  const settingsLoad = {path: SETTINGS_PATH, ...useResource<Settings>(SETTINGS_PATH)};
  const settings = settingsLoad.data;
  const statusLoad = {path: NOTIFY_STATUS_PATH, ...useResource<NotifyStatusOut>(NOTIFY_STATUS_PATH)};
  const status = statusLoad.data;
  const now = useNow();
  const save = useAttempt();
  const test = useAttempt();
  const push = useAttempt();
  const remove = useAttempt();
  const here = useThisDevice();
  // A test that went: Send test's glyph is `check` in `good` for 2 s.
  const [sent, flashSent] = useFlash(SENT_MS);
  // Until its answers come, its groups' skeleton.
  if (!settings) {
    return (
      <Page title="Notifications" loads={[settingsLoad, statusLoad]}>
        <Section label="This device" style={{marginTop: 0}}><SkeletonRows count={1} /></Section>
        <Section label="Devices"><SkeletonRows count={1} /></Section>
        <Section label="Sent"><SkeletonRows count={5} /></Section>
        <Section label="Reminder defaults"><SkeletonRows count={2} one /></Section>
      </Page>
    );
  }
  const {notifications, reminders} = settings;
  const change = (patch: Parameters<typeof patchSettings>[0]) => void save.attempt(() => patchSettings(patch));

  // What the switches need before they can do anything: a device. Without one a switch shows off and
  // can't be turned on, and says what's missing.
  const devices = status?.devices ?? [];
  const noWay = devices.length === 0;
  const missing = 'Allow notifications on a device first';
  const reach = devices.length === 1 ? '1 device' : `${devices.length} devices`;
  // Push failing is a source struggling: `caution`, as every failing source is.
  const state = !status ? null : noWay ? {dot: 'okdot off', text: 'Not set up'}
    : status.last_error ? {dot: 'okdot warn', text: failingWords(status.last_error, null)}
      : {dot: 'okdot', text: `On for ${reach} · ${status.last_sent_at ? `last sent ${asOf(status.last_sent_at, now, timeZone())}` : 'nothing sent yet'}`};
  // Send test answers clearly: anything but sent is a failure, in `alert`.
  const sendTest = () => void test.attempt(sendTestNotification, out => {
    if (out.state !== 'sent') throw new Error(failureText('Failed to send', out.error ?? out.state));
    flashSent();
    return {text: `Sent to ${reach}`, tone: 'done'};
  });
  const allow = () => void push.attempt(allowPush);
  const kind = (title: string, on: boolean, key: keyof Settings['notifications'], sub?: string) => (
    <Row title={title} sub={noWay ? missing : sub}>
      <Switch on={on && !noWay} disabled={noWay} label={title} onChange={next => change({notifications: {[key]: next}})} />
    </Row>
  );

  return (
    <Page title="Notifications" loads={[settingsLoad, statusLoad]}>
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

      <Section label="Sent" right={state && <span className="ink2 num" style={{display: 'inline-flex', alignItems: 'center', gap: 7}}><span className={state.dot} />{state.text}</span>}>
        <div className="set-group">
          {kind('Reminders and Time to Leave', notifications.reminders, 'reminders')}
          {kind('Attention mail', notifications.attention_mail, 'attention_mail')}
          {kind('FYI mail', notifications.fyi_mail, 'fyi_mail')}
          {kind('Reconnect alerts', notifications.reconnect_alerts, 'reconnect_alerts', 'Once per source')}
          {kind('Alfred’s check-ins', notifications.check_ins, 'check_ins', 'When one has something to say')}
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
