// Settings › Alfred › Permissions: a row's menu changes its setting, keeping only what differs from
// the row's default; a section's menu sets every row in it at once and reads Mixed while they differ.
// Each offers Always allow, Ask and Deny. The server is faked at fetch, its settings changed by each PATCH.
import type {AlfredPermissionsOut, Settings, SettingsPatch} from '@setpoint/shared';
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {AlfredSettingsPage} from '../../src/app/settings/Alfred.tsx';
import '../../src/app/settings/settings.css';

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
const row = (id: string, name: string) => ({id, name, description: `${name}, described`, default: 'allow' as const, states: ['allow' as const, 'ask' as const, 'deny' as const]});
const ROWS: AlfredPermissionsOut = {sections: [
  {name: 'Mail', rows: [row('read_mail', 'Search and read mail'), row('read_attachments', 'Read PDF attachments')]},
  {name: 'Alfred', rows: [row('write_drafts', 'Write drafts')]},
]};

let settings: Settings;
let patches: SettingsPatch[];

beforeEach(() => {
  settings = structuredClone(DEFAULT_SETTINGS);
  patches = [];
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    if (path === '/settings' && init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body)) as SettingsPatch;
      patches.push(patch);
      settings = {...settings, alfred: {...settings.alfred, ...patch.alfred}};
      return json(settings);
    }
    if (path === '/settings') return json(settings);
    if (path === '/alfred/permissions') return json(ROWS);
    if (path === '/ai') return json({keys: {anthropic: true}, models: [], defaults: {}, alfred: null});
    return json({});
  });
});
afterEach(() => {
  clearCache();
  vi.restoreAllMocks();
});

const menu = (name: string) => page.getByRole('button', {name, exact: true});
async function pick(name: string, state: 'Always allow' | 'Ask' | 'Deny') {
  await menu(name).click();
  await page.getByRole('menuitemradio', {name: state}).click();
}

test('a row\'s menu sets that row, and setting it back to its default leaves the map empty', async () => {
  await render(<div className="settings"><AlfredSettingsPage /></div>);
  await expect.element(menu('Search and read mail')).toHaveTextContent('Always allow');

  await pick('Search and read mail', 'Deny');
  await expect.element(menu('Search and read mail')).toHaveTextContent('Deny');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {read_mail: 'deny'}}});
  await expect.element(menu('Read PDF attachments')).toHaveTextContent('Always allow');

  await pick('Search and read mail', 'Always allow');
  await expect.element(menu('Search and read mail')).toHaveTextContent('Always allow');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {}}});
});

test('a section\'s menu reads Mixed while its rows differ, and sets every row in it, not another section\'s', async () => {
  await render(<div className="settings"><AlfredSettingsPage /></div>);
  await expect.element(menu('Every row in Mail')).toHaveTextContent('Always allow');

  await pick('Read PDF attachments', 'Deny');
  await expect.element(menu('Every row in Mail')).toHaveTextContent('Mixed');

  await pick('Every row in Mail', 'Deny');
  await expect.element(menu('Every row in Mail')).toHaveTextContent('Deny');
  await expect.element(menu('Search and read mail')).toHaveTextContent('Deny');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {read_mail: 'deny', read_attachments: 'deny'}}});
  await expect.element(menu('Write drafts')).toHaveTextContent('Always allow');

  await pick('Every row in Mail', 'Always allow');
  await expect.element(menu('Read PDF attachments')).toHaveTextContent('Always allow');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {}}});
});

test('a row and a section can be set to Ask', async () => {
  await render(<div className="settings"><AlfredSettingsPage /></div>);
  await expect.element(menu('Every row in Mail')).toHaveTextContent('Always allow');
  await pick('Read PDF attachments', 'Ask');
  await expect.element(menu('Read PDF attachments')).toHaveTextContent('Ask');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {read_attachments: 'ask'}}});
  await pick('Every row in Mail', 'Ask');
  await expect.element(menu('Every row in Mail')).toHaveTextContent('Ask');
  expect(patches.at(-1)).toEqual({alfred: {permissions: {read_mail: 'ask', read_attachments: 'ask'}}});
});
