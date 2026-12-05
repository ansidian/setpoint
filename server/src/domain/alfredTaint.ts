// Whether an Alfred chat has read mail: the server decides it from what the chat holds, never the
// model. A chat holds mail once anything built from mail is in it: a mail search, an email, a PDF, a
// Jobs read (applications are built from mail), a draft's brief (it hands him the email answered and
// his last emails with that person), or an opening built on an email or an application. Calendar and
// task reads leave it clean. A check-in's run chat opens from what an earlier answer saved, which
// may have come from mail, so it holds mail from the start. Once a chat holds mail it always does.

/**
 * The tools whose result carries mail text: a call to one that ran taints the chat. Acting on a
 * conversation does too: its result names it by its subject and sender.
 */
const MAIL_TOOLS = new Set(['search_mail', 'get_email', 'read_attachment', 'draft_email', 'revise_draft', 'mark_conversation']);

/**
 * Whether running this tool puts mail in the chat. `registered` names a module's tools (Jobs'), every
 * one of which reads what was built from mail, a proposing one too (its result names applications).
 */
export const readsMail = (tool: string, registered: readonly string[] = []) => MAIL_TOOLS.has(tool) || registered.includes(tool);

/** How a chat's first question was asked. */
export interface Opening {
  // Ask about this email: the email comes with the question.
  email?: boolean;
  // From ⌘K or the phone with an email or an application open.
  emailOpen?: boolean;
  applicationOpen?: boolean;
  // A check-in's run.
  run?: boolean;
}

/** Whether a chat opened this way holds mail before he reads anything. */
export const opensWithMail = (opening: Opening) => Boolean(opening.email || opening.emailOpen || opening.applicationOpen || opening.run);
