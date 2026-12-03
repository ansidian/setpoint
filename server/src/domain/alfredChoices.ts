// The rules for an answer's choices: the buttons under Alfred's latest answer when he asks which of a
// few things the user means. A set is kept only when it is 2 to 4 choices, each words of its own,
// distinct and short; any other set is dropped whole, and the answer shows without buttons. A press
// sends the choice's words as the next question, and it counts as pressed only when those words are
// among the choices the chat's answers offered (the latest's, or an older one's on a page that hadn't
// yet shown the reply). Words compare as the tools compare a quoted message (spacing and case
// aside), so a press is never missed for a difference a quote would ignore.

/** The most characters a choice has: it names one thing ("Dentist · Tue 3:00 PM"). */
export const CHOICE_MAX = 60;
const FEWEST = 2;
const MOST = 4;

/** Words as a quoted message compares them: spacing and case aside. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The choices the answer tool gave, trimmed, or none when the set fails. */
export function answerChoices(given: unknown): string[] {
  if (!Array.isArray(given) || given.length < FEWEST || given.length > MOST) return [];
  const choices: string[] = [];
  for (const one of given) {
    if (typeof one !== 'string') return [];
    const words = one.trim();
    if (!words || words.length > CHOICE_MAX || choices.some(kept => sameWords(kept, words))) return [];
    choices.push(words);
  }
  return choices;
}

/** Whether a question the page says was pressed is one of the choices offered. */
export const wasPressed = (question: string, offered: string[]) => offered.some(choice => sameWords(choice, question));
