// Setpoint's command line.
//
//   npm run cli -- setup-token      a one-time token for the first claim, valid an hour
//   npm run cli -- status           whether Setpoint is claimed, and its sources' health
//   npm run cli -- ha-token         a new bearer token for Home Assistant's GET /api/status/ha and
//                                   POST /api/presence, replacing (revoking) any earlier one; shown once
//   npm run cli -- ha-token --revoke   revoke Home Assistant's token
//   npm run cli -- jobs-token       a new bearer token for the browser extension's POST /api/jobs/check,
//                                  replacing (revoking) any earlier one; shown once
//   npm run cli -- jobs-token --revoke   revoke the extension's token
//   npm run cli -- triage-history   start or resume the one-time model pass over backfilled history
//   npm run cli -- search-terms     how much mail has search terms; --apply gives the go-ahead to read the rest
//   npm run cli -- jobs-reread      what Jobs would read again now it reads HTML; --apply does it
//   npm run cli -- jobs-repair-facts   the JDs' salaries and locations that were cut; --apply reads them again
//   npm run cli -- jobs-repair-postings   the application pages saved as JDs; --apply takes them away and looks each up again
//   npm run cli -- codes            which sorted emails' verification codes reading again would change,
//                                   and the code emails still without one
//   npm run cli -- codes --apply    write those changes
//   npm run cli -- bodies           the emails whose text was cut when links counted toward its length;
//                                   --apply rebuilds it from their HTML and sorts again those in FYI · Other
//
// It uses the same SETPOINT_DATA_DIR as the server (data/dev by default).
import {loadConfig} from './config.ts';
import {openDatabase} from './db/open.ts';
import {haTokenIssuedAt, issueHaToken, revokeHaToken} from './auth/haToken.ts';
import {getOwner, issueSetupToken} from './auth/owner.ts';
import {SetpointError} from './errors.ts';
import {issueJobsToken, jobsTokenIssuedAt, jobsWeb, migrateJobs, repairFactsPlan, repairFactsWithHaiku, repairPostings, repairPostingsPlan, revokeJobsToken, rereadPlan, rereadWithHaiku} from './jobs/index.ts';
import {AI_ENDPOINTS} from './providers/ai/index.ts';
import {sourceList} from './queries/sources.ts';
import {searchTermsProgress, startSearchTermsPass} from './search/terms.ts';
import {loadKeyring} from './secrets/crypto.ts';
import type {Store} from './store.ts';
import {rebuildBodies} from './triage/bodies.ts';
import {rereadCodes} from './triage/codes.ts';
import type {CodeEmail} from './triage/codes.ts';
import {startHistoryExtraction} from './triage/history.ts';

const USAGE = `Usage:
  setup-token     print a one-time token for claiming Setpoint (valid an hour)
  status          whether Setpoint is claimed, and each source's health
  ha-token        print a new token for Home Assistant's status read and zone push, replacing any earlier one
  ha-token --revoke   revoke Home Assistant's token
  jobs-token      print a new token for the browser extension's Jobs check, replacing any earlier one
  jobs-token --revoke   revoke the extension's token
  jobs-reread [--apply]   what Jobs would read again now it reads HTML; --apply does it (the server reads them)
  jobs-repair-facts [--apply]   the JDs' salaries and locations that were cut; --apply reads them again from the saved JDs
  jobs-repair-postings [--apply]   the application pages saved as JDs; --apply takes them away and looks each up again (the server does)
  triage-history  start or resume the model pass over backfilled history (needs an AI key; the server runs it)
  search-terms [--apply]   how much mail has search terms; --apply gives the go-ahead to read the rest (the server does)
  codes           list sorted emails whose verification code reading again would change, and code emails with none
  codes --apply   write those changes
  bodies [--apply]   the emails whose text was cut when links counted; --apply rebuilds it from their HTML and sorts again those in FYI · Other (the server does)`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const valid = ((command === 'ha-token' || command === 'jobs-token') && (rest.length === 0 || (rest.length === 1 && rest[0] === '--revoke')))
    || ((command === 'codes' || command === 'bodies' || command === 'search-terms' || command === 'jobs-reread' || command === 'jobs-repair-facts' || command === 'jobs-repair-postings') && (rest.length === 0 || (rest.length === 1 && rest[0] === '--apply')))
    || (['setup-token', 'status', 'triage-history'].includes(command ?? '') && rest.length === 0);
  if (!command || !valid) {
    console.log(USAGE);
    return command === '--help' || command === '-h' ? 0 : 1;
  }
  const config = loadConfig();
  const {sqlite, db} = openDatabase(config.databasePath);
  const keyring = (command === 'jobs-reread' || command === 'jobs-repair-facts') && rest[0] === '--apply' ? loadKeyring(process.env, config.dataDir).keyring : null;
  const store: Store = {sqlite, db, timeZone: config.timeZone, now: () => new Date(), keyring};
  try {
    if (command === 'setup-token') {
      const {token, expiresAt} = issueSetupToken(store);
      console.log(`Setup token for ${config.databasePath}, valid until ${expiresAt}. It's shown once:\n\n${token}\n`);
      return 0;
    }
    if (command === 'ha-token') {
      if (rest[0] === '--revoke') {
        console.log(revokeHaToken(store) ? 'Home Assistant\'s token is revoked.' : 'There was no Home Assistant token.');
        return 0;
      }
      const replaced = haTokenIssuedAt(store) !== null;
      const {token} = issueHaToken(store);
      console.log(`Home Assistant token for ${config.databasePath}${replaced ? ' (the earlier one no longer works)' : ''}. It's shown once:\n\n${token}\n`);
      console.log('Send it as "Authorization: Bearer <token>" to GET /api/status/ha.');
      return 0;
    }
    if (command === 'jobs-token') {
      // Jobs's tables as the server has them, should it not have started on this version yet.
      migrateJobs(sqlite);
      if (rest[0] === '--revoke') {
        console.log(revokeJobsToken(store) ? 'The extension\'s Jobs token is revoked.' : 'There was no Jobs token.');
        return 0;
      }
      const replaced = jobsTokenIssuedAt(store) !== null;
      const {token} = issueJobsToken(store);
      console.log(`Jobs token for ${config.databasePath}${replaced ? ' (the earlier one no longer works)' : ''}. It's shown once:\n\n${token}\n`);
      console.log('Paste it into the extension\'s options, beside Setpoint\'s address.');
      return 0;
    }
    if (command === 'triage-history') {
      const {state, done, total, queued} = startHistoryExtraction(store);
      console.log(state === 'waiting_for_key'
        ? `Started, but there's no AI key yet: add one in Settings › AI and the server reads ${total - done} emails.`
        : `${done} of ${total} backfilled emails read; ${queued} more queued for the server to read.`);
      return 0;
    }
    if (command === 'search-terms') {
      const {done, total, behind, started, key} = rest[0] === '--apply' ? startSearchTermsPass(store) : searchTermsProgress(store);
      console.log(`${done} of ${total} emails have search terms from this prompt; ${behind} ${started ? 'left to read' : 'wait for the go-ahead'}.`);
      if (!key) console.log('There\'s no Anthropic key: add one in Settings › AI and the server reads them.');
      else if (behind) console.log(started ? 'The server reads them as it comes to them, newest first.' : 'Nothing changed. Run with --apply to read them.');
      return 0;
    }
    if (command === 'jobs-reread') {
      const plan = rest[0] === '--apply' ? await rereadWithHaiku(store, AI_ENDPOINTS) : rereadPlan(store);
      console.log(`${plan.applications.length} application${plan.applications.length === 1 ? '' : 's'} to fill, ${plan.emails.length} ignored email${plan.emails.length === 1 ? '' : 's'} to read again.`);
      console.log(rest[0] === '--apply' ? 'The server reads the emails, and looks up the JDs, as it comes to them.' : 'Nothing changed. Run with --apply to do it.');
      return 0;
    }
    if (command === 'jobs-repair-facts') {
      const postings = (count: number) => `${count} posting${count === 1 ? '' : 's'}`;
      if (rest[0] === '--apply') {
        const {cut, repaired} = await repairFactsWithHaiku(store, AI_ENDPOINTS);
        console.log(`${postings(cut.length)} read again, ${repaired} repaired. One left as it was can be tried again.`);
        return 0;
      }
      const cut = repairFactsPlan(store);
      console.log(`${postings(cut.length)} with a salary or location that was cut.`);
      for (const posting of cut) console.log(`  #${posting.applicationId}\t${posting.cut.join(', ')}\t${posting.company}\t${posting.title}`);
      console.log('Nothing changed. Run with --apply to read them again.');
      return 0;
    }
    if (command === 'jobs-repair-postings') {
      const postings = (count: number) => `${count} application page${count === 1 ? '' : 's'}`;
      const {hosts} = jobsWeb();
      if (rest[0] === '--apply') {
        const repaired = repairPostings(store, hosts);
        console.log(`${postings(repaired.length)} taken away. The server looks up each one's JD again.`);
        return 0;
      }
      const pages = repairPostingsPlan(store, hosts);
      console.log(`${postings(pages.length)} saved as JDs.`);
      for (const page of pages) console.log(`  #${page.applicationId}\t${page.company}\t${page.title}`);
      console.log('Nothing changed. Run with --apply to take them away.');
      return 0;
    }
    if (command === 'codes') {
      const apply = rest[0] === '--apply';
      const {changes, missing} = rereadCodes(store, {apply});
      const line = (email: CodeEmail) => `  #${email.id}\t${email.fromAddress.split('@')[1] ?? email.fromAddress}\t${email.subject}`;
      console.log(changes.length
        ? `${changes.length} ${changes.length === 1 ? 'email\'s code' : 'emails\' codes'} ${apply ? 'changed' : 'would change (run codes --apply to write them)'}:`
        : 'No code changes.');
      for (const change of changes) console.log(`${line(change)}\t${change.before ?? 'none'} → ${change.after ?? 'none'}`);
      console.log(missing.length ? `\n${missing.length} code ${missing.length === 1 ? 'email has' : 'emails have'} no code:` : '\nEvery code email has a code.');
      for (const email of missing) console.log(line(email));
      return 0;
    }
    if (command === 'bodies') {
      const apply = rest[0] === '--apply';
      const emails = rebuildBodies(store, {apply});
      const states = {rebuild: apply ? 'rebuilt' : 'can be rebuilt', unchanged: 'nothing more to keep', cant_rebuild: 'can\'t rebuild'};
      console.log(`${emails.length} email${emails.length === 1 ? '' : 's'} with text that was cut.`);
      for (const email of emails) {
        const lane = email.lane === null ? 'Unsorted' : [email.lane, email.kind].filter(Boolean).join(' · ');
        console.log(`  #${email.id}\t${lane}\t${states[email.text]}${email.sortAgain ? `, ${apply ? 'sorted again' : 'would be sorted again'}` : ''}\t${email.fromName} <${email.fromAddress}>\t${email.subject}`);
      }
      const again = emails.filter(email => email.sortAgain).length;
      console.log(`${emails.filter(email => email.text === 'rebuild').length} ${apply ? 'rebuilt' : 'to rebuild'}, ${again} to sort again.`);
      console.log(apply ? 'History is sorted already. The server sorts the rest as it comes to them, and they wait in Unsorted until then.' : 'Nothing changed. Run with --apply to do it.');
      return 0;
    }
    const owner = getOwner(store);
    console.log(owner ? `Claimed ${owner.claimedAt} (${owner.authMode}).` : 'Not claimed yet: run `npm run cli -- setup-token`.');
    const haIssued = haTokenIssuedAt(store);
    console.log(haIssued ? `Home Assistant token issued ${haIssued}.` : 'No Home Assistant token.');
    for (const source of sourceList(store)) console.log(`${source.id}\t${source.name}\t${source.health.state}${source.dev ? ' (dev)' : ''}`);
    return 0;
  } catch (error) {
    if (error instanceof SetpointError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  } finally {
    sqlite.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
