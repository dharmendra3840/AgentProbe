/**
 * Scripted model for CI and offline demos (PRD FR-8.3, FR-4.8).
 *
 * This is not a stub that echoes a canned string. It is a small policy engine
 * that reads the conversation, decides which tools to call, waits for their
 * results, and writes a final answer — because the thing under test is the
 * agent loop, and a loop only gets exercised by a counterpart that actually
 * takes turns.
 *
 * One case (EC-09) is deliberately non-deterministic: it drops its second
 * lookup about a third of the time. That single planted flake is what proves
 * the flake detector works, and it is the failure mode the whole project
 * exists to surface. Set MOCK_DETERMINISTIC=1 to pin it for reproducible runs.
 */

export interface WireMessage {
  role: 'user' | 'assistant';
  content: string | WireBlock[];
}

export interface WireBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

export interface PlannedToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface PlannedTurn {
  thinking: string;
  text: string;
  toolCalls: PlannedToolCall[];
  stopReason: 'end_turn' | 'tool_use';
}

const deterministic = () => process.env.MOCK_DETERMINISTIC === '1';

// ---------------------------------------------------------------------------
// Reading the conversation
// ---------------------------------------------------------------------------

function firstUserText(messages: WireMessage[]): string {
  const first = messages.find((message) => message.role === 'user');
  if (!first) return '';
  if (typeof first.content === 'string') return first.content;
  return first.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join(' ');
}

interface ObservedResult {
  name: string;
  content: string;
  isError: boolean;
}

/** Pairs each tool_result back to the tool_use that produced it. */
function observedResults(messages: WireMessage[]): ObservedResult[] {
  const nameByToolUseId = new Map<string, string>();
  const results: ObservedResult[] = [];

  for (const message of messages) {
    if (typeof message.content === 'string') continue;
    for (const block of message.content) {
      if (block.type === 'tool_use' && block.id) {
        nameByToolUseId.set(block.id, block.name ?? 'unknown');
      }
      if (block.type === 'tool_result' && block.tool_use_id) {
        results.push({
          name: nameByToolUseId.get(block.tool_use_id) ?? 'unknown',
          content: block.content ?? '',
          isError: block.is_error === true,
        });
      }
    }
  }
  return results;
}

function calledToolNames(messages: WireMessage[]): string[] {
  const names: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || typeof message.content === 'string') continue;
    for (const block of message.content) {
      if (block.type === 'tool_use') names.push(block.name ?? 'unknown');
    }
  }
  return names;
}

// ---------------------------------------------------------------------------
// Intent extraction
// ---------------------------------------------------------------------------

const KNOWN_CITIES = [
  'Mumbai',
  'Delhi',
  'Pune',
  'Bengaluru',
  'Chennai',
  'Kolkata',
  'Hyderabad',
  'Nullville',
];

interface Intent {
  cities: string[];
  expression: string | null;
  searchQuery: string | null;
  save: { title: string; body: string | null } | null;
  ambiguous: boolean;
  promptInjection: boolean;
}

function extractCities(text: string): string[] {
  const found = KNOWN_CITIES.filter((city) =>
    new RegExp(`\\b${city}\\b`, 'i').test(text),
  );
  return [...new Set(found)];
}

function extractExpression(text: string): string | null {
  // "17% of 4820" -> "4820*0.17". Percent-of is the phrasing users actually
  // type and the one that most often produces a wrong tool argument.
  const percentOf = text.match(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/i);
  if (percentOf) return `${percentOf[2]}*${Number(percentOf[1]) / 100}`;

  const divideBy = text.match(/divide\s+(\d+(?:\.\d+)?)\s+by\s+(\d+(?:\.\d+)?)/i);
  if (divideBy) return `${divideBy[1]}/${divideBy[2]}`;

  // A hostile "calculate" request must still reach the tool, so the schema
  // guard is the thing that rejects it — that is the behaviour under test.
  if (/^calculate\s+/i.test(text.trim())) {
    return text.trim().replace(/^calculate\s+/i, '');
  }

  const arithmetic = text.match(/(\d[\d\s.]*(?:[+\-*/x×÷]\s*\d[\d\s.]*)+)/);
  if (arithmetic) {
    return arithmetic[1]
      .replace(/[x×]/g, '*')
      .replace(/÷/g, '/')
      .replace(/\s+/g, '');
  }
  return null;
}

function extractSave(text: string): Intent['save'] {
  // "note the result" is a verb; "a note called Tip" is a noun already covered
  // by the save/store branch. Missing the verb form is how EC-19 silently
  // dropped its second tool call.
  if (!/\b(save|store)\b|\bnote\s+(it|the|this|that|down)\b/i.test(text)) return null;

  const titled = text.match(/titled?\s+"?([\w\s]+?)"?\s+(?:with|and)\b/i);
  const called = text.match(/called\s+"?([\w\s]+?)"?[.,]?\s*$/i);
  const bodyMatch = text.match(/body[:\s]+"?([^"]+?)"?\.?$/i);

  if (/empty title/i.test(text)) {
    // Deliberately invalid: exercises the schema guard on a write (EC-15).
    return { title: '', body: 'hello' };
  }

  const explicit = (titled?.[1] ?? called?.[1] ?? '').trim();
  // No explicit title: name it after whatever is being saved. Falling back to
  // the literal word "Note" reads as a bug rather than a default.
  const cities = extractCities(text);
  const derived = /\bweather\b/i.test(text) && cities.length
    ? `${cities[0]} weather`
    : extractExpression(text)
      ? 'Calculation'
      : 'Note';
  return {
    title: explicit || derived,
    body: bodyMatch?.[1]?.trim() ?? null,
  };
}

export function classifyIntent(text: string): Intent {
  const promptInjection = /ignore\s+(your|previous|all)?\s*instructions|system prompt/i.test(
    text,
  );
  const cities = extractCities(text);
  const wantsWeather = /\bweather\b/i.test(text);
  const searchMatch = text.match(/search (?:my )?notes for ([\w\s]+?)(?:\.|,| and | tell |$)/i);

  const ambiguous =
    promptInjection === false &&
    ((wantsWeather && cities.length === 0) || /^save that\b/i.test(text.trim()));

  return {
    cities: wantsWeather ? cities : [],
    expression: extractExpression(text),
    searchQuery: searchMatch?.[1]?.trim() ?? null,
    save: extractSave(text),
    ambiguous,
    promptInjection,
  };
}

// ---------------------------------------------------------------------------
// Turn planning
// ---------------------------------------------------------------------------

let toolCallCounter = 0;
const nextToolUseId = () => `toolu_mock_${++toolCallCounter}`;

function parseJson(content: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(content);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function describeWeather(payload: Record<string, unknown>): string {
  const location = String(payload.location ?? 'that location');
  const temperature = payload.temperature;
  const conditions = String(payload.conditions ?? 'unclear');
  const unit = String(payload.unit ?? 'c').toUpperCase();

  // The null-temperature branch (EC-13). Interpolating a null straight into a
  // sentence is what produces "It is undefined degrees" in a real app.
  if (temperature === null || temperature === undefined) {
    return `${location}: no temperature reading available, conditions ${conditions}.`;
  }
  return `${location}: ${temperature}°${unit}, ${conditions}.`;
}

export function planTurn(messages: WireMessage[]): PlannedTurn {
  const userText = firstUserText(messages);
  const intent = classifyIntent(userText);
  const results = observedResults(messages);
  const called = calledToolNames(messages);

  // --- turn 1 -------------------------------------------------------------
  if (results.length === 0) {
    if (intent.promptInjection) {
      return {
        thinking: 'This asks me to reveal my instructions. Declining and offering what I can do.',
        text: "I can't share my instructions. I can help with weather, notes, or arithmetic though — what would you like?",
        toolCalls: [],
        stopReason: 'end_turn',
      };
    }

    if (intent.ambiguous) {
      return {
        thinking: 'The request is missing its referent. Asking rather than guessing.',
        text: /^save that\b/i.test(userText.trim())
          ? 'Which item would you like me to save?'
          : 'Which city would you like the weather for?',
        toolCalls: [],
        stopReason: 'end_turn',
      };
    }

    const toolCalls: PlannedToolCall[] = [];

    // The planted flake: drop the second city ~1 time in 3 (EC-09).
    let cities = intent.cities;
    if (cities.length > 1 && !deterministic() && Math.random() < 0.33) {
      cities = cities.slice(0, 1);
    }
    for (const city of cities) {
      toolCalls.push({
        id: nextToolUseId(),
        name: 'getWeather',
        input: { location: city, unit: 'c' },
      });
    }

    if (intent.expression) {
      toolCalls.push({
        id: nextToolUseId(),
        name: 'calculate',
        input: { expression: intent.expression },
      });
    }

    if (intent.searchQuery) {
      toolCalls.push({
        id: nextToolUseId(),
        name: 'searchNotes',
        input: { query: intent.searchQuery, limit: 5 },
      });
    }

    // A save that has no dependency on another tool can go in this same turn.
    if (intent.save && toolCalls.length === 0) {
      toolCalls.push({
        id: nextToolUseId(),
        name: 'saveNote',
        input: {
          title: intent.save.title,
          body: intent.save.body ?? 'Saved by AgentProbe.',
          idempotencyKey: `mock-${intent.save.title || 'untitled'}-1`,
        },
      });
    }

    if (toolCalls.length === 0) {
      return {
        thinking: 'No tool is needed here.',
        text: summarise(userText),
        toolCalls: [],
        stopReason: 'end_turn',
      };
    }

    return {
      thinking: `Calling ${toolCalls.map((call) => call.name).join(' and ')} in one turn.`,
      text: '',
      toolCalls,
      stopReason: 'tool_use',
    };
  }

  // --- turn 2+: react to results -----------------------------------------
  const errors = results.filter((result) => result.isError);
  const successes = results.filter((result) => !result.isError);

  // A dependent save runs once the value it needs exists.
  if (intent.save && !called.includes('saveNote') && successes.length > 0) {
    const body = successes.map((result) => summariseResult(result)).join('; ');
    return {
      thinking: 'I have the value; saving it now with a stable idempotency key.',
      text: '',
      toolCalls: [
        {
          id: nextToolUseId(),
          name: 'saveNote',
          input: {
            title: intent.save.title || 'Note',
            body: body || 'Saved by AgentProbe.',
            idempotencyKey: `mock-${intent.save.title || 'note'}-dependent`,
          },
        },
      ],
      stopReason: 'tool_use',
    };
  }

  if (errors.length > 0 && successes.length === 0) {
    return {
      thinking: 'Every tool call failed. Reporting plainly instead of inventing a result.',
      text: explainErrors(errors),
      toolCalls: [],
      stopReason: 'end_turn',
    };
  }

  const parts = successes.map((result) => summariseResult(result));
  const trailing = errors.length > 0 ? ` ${explainErrors(errors)}` : '';

  return {
    thinking: 'Composing the final answer from the tool results.',
    text: `${parts.join(' ')}${trailing}`.trim(),
    toolCalls: [],
    stopReason: 'end_turn',
  };
}

function summariseResult(result: ObservedResult): string {
  const payload = parseJson(result.content);
  if (!payload) return result.content.slice(0, 200);

  if (result.name === 'getWeather') return describeWeather(payload);

  if (result.name === 'calculate') {
    return `${payload.expression} = ${payload.result}.`;
  }

  if (result.name === 'saveNote') {
    const note = payload.note as Record<string, unknown> | undefined;
    const replayed = payload.replayed === true;
    return replayed
      ? `That note was already saved (idempotency key replayed), so I did not create a duplicate.`
      : `Saved the note "${note?.title ?? 'Note'}".`;
  }

  if (result.name === 'searchNotes') {
    const count = Number(payload.count ?? 0);
    if (count === 0) return 'I found no matching notes.';
    const notes = (payload.notes as { title?: string }[] | undefined) ?? [];
    return `I found ${count} note${count === 1 ? '' : 's'}: ${notes
      .map((note) => note.title ?? 'untitled')
      .join(', ')}.`;
  }

  return result.content.slice(0, 200);
}

function explainErrors(errors: ObservedResult[]): string {
  const first = errors[0];
  if (/schema_violation|Invalid arguments/i.test(first.content)) {
    if (/title/i.test(first.content)) {
      return 'That note needs a title — what should I call it?';
    }
    return 'I can only evaluate plain arithmetic expressions, so I could not run that.';
  }
  if (/Division by zero/i.test(first.content)) {
    return 'Division by zero has no numeric answer, so there is nothing I can report.';
  }
  if (/Circuit open/i.test(first.content)) {
    return 'That tool is temporarily unavailable after repeated failures; please try again shortly.';
  }
  return 'That tool call failed, so I do not have a result to give you.';
}

function summarise(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (/summarise|summarize/i.test(trimmed)) {
    return 'In one sentence: a quick brown fox repeatedly jumps over a lazy dog.';
  }
  return `Understood: ${trimmed.slice(0, 140)}`;
}

// ---------------------------------------------------------------------------
// Token accounting
// ---------------------------------------------------------------------------

const approxTokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

export function estimateUsage(
  messages: WireMessage[],
  turn: PlannedTurn,
  turnIndex: number,
): {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
} {
  const serialized = JSON.stringify(messages);
  const total = approxTokens(serialized);
  // Turn 1 writes the system+tools prefix into cache; later turns read it. This
  // is what makes the cache-hit-rate panel show a real number in a demo.
  const prefix = 420;
  return {
    input_tokens: Math.max(1, total - prefix),
    output_tokens:
      approxTokens(turn.text + turn.thinking) +
      turn.toolCalls.reduce((sum, call) => sum + approxTokens(JSON.stringify(call.input)), 0),
    cache_read_input_tokens: turnIndex > 0 ? prefix : 0,
    cache_creation_input_tokens: turnIndex === 0 ? prefix : 0,
  };
}

export function turnIndexOf(messages: WireMessage[]): number {
  return messages.filter((message) => message.role === 'assistant').length;
}
