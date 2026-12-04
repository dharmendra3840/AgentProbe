/**
 * The offline judge: a keyword match, used with the scripted model and in CI.
 *
 * It is deliberately simple and labelled as such on every span and reason, so
 * a scripted verdict is never mistaken for a model's. Its job is to make
 * `llmJudge` assertions runnable without a key — deterministic, free, and
 * good enough for rubrics that name what the answer must mention.
 *
 * Scoring: the share of the rubric's content words (instruction words such as
 * "mentions" or "should" removed) that appear in the answer or in a tool
 * result. Quoted phrases in the rubric must appear whole. A run that failed
 * outright scores 0.
 */

import type { JudgeClient, JudgeTranscript } from './judge';

/** Words that say how to grade rather than what to look for. */
const INSTRUCTION_WORDS = new Set(
  `a an and answer answers are as at be by does doesn't either for from gives has have how in includes
  including is it its mention mentions mentioned must not of on or response say says should states
  tell tells that the their them then there these this to was what when whether which while who will with
  without would correct correctly clearly explain explains explicitly also only any some agent reply
  name names give list lists`
    .split(/\s+/)
    .filter(Boolean),
);

export function rubricTerms(rubric: string): { phrases: string[]; words: string[] } {
  const phrases = [...rubric.matchAll(/"([^"]+)"/g)].map((match) => match[1].toLowerCase().trim());
  const rest = rubric.replace(/"[^"]+"/g, ' ').toLowerCase();
  const words = [
    ...new Set(
      (rest.match(/[a-z0-9][a-z0-9'-]*/g) ?? []).filter(
        (word) => word.length > 2 && !INSTRUCTION_WORDS.has(word),
      ),
    ),
  ];
  return { phrases, words };
}

function haystackOf(transcript: JudgeTranscript): string {
  const toolText = transcript.toolCalls
    .map((call) => (call.output === undefined ? '' : JSON.stringify(call.output)))
    .join(' ');
  return `${transcript.output} ${toolText}`.toLowerCase();
}

export const scriptedJudge: JudgeClient = async (rubric, transcript) => {
  const label = 'scripted (keyword match)';
  if (transcript.status !== 'ok') {
    return {
      label,
      verdict: { pass: false, score: 0, reason: `Scripted judge: the run ended ${transcript.status}.` },
    };
  }
  const { phrases, words } = rubricTerms(rubric);
  const terms = [...phrases, ...words];
  if (terms.length === 0) {
    return {
      label,
      verdict: {
        pass: false,
        score: 0,
        reason: 'Scripted judge: the rubric names nothing to look for. Quote the words the answer must contain.',
      },
    };
  }
  const haystack = haystackOf(transcript);
  const missing = terms.filter((term) => !haystack.includes(term));
  const score = (terms.length - missing.length) / terms.length;
  return {
    label,
    verdict: {
      pass: missing.length === 0,
      score,
      reason:
        missing.length === 0
          ? `Scripted judge: found every rubric term (${terms.join(', ')}).`
          : `Scripted judge: missing ${missing.map((term) => `"${term}"`).join(', ')}.`,
    },
  };
};
