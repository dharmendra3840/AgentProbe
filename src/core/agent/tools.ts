/**
 * The built-in tool set (PRD FR-1.6).
 *
 * Four tools chosen to cover every failure class exactly once:
 *   getWeather  — network      (can be slow, can 500, can go offline)
 *   searchNotes — local read   (fast, fallible only on a corrupt DB)
 *   saveNote    — local write  (side-effecting, therefore needs idempotency)
 *   calculate   — pure         (deterministic; any failure here is our bug)
 *
 * A tool set of four chat toys would prove nothing. This one makes each
 * reliability mechanism observable in a demo that lasts three minutes.
 */

import { z } from 'zod';

import { AgentError } from '../taxonomy';
import type { IdempotencyStore } from '../reliability/idempotency';

// ---------------------------------------------------------------------------
// Ports the host app provides
// ---------------------------------------------------------------------------

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: number;
}

export interface NoteStore {
  search(query: string, limit: number): Promise<Note[]>;
  save(note: { title: string; body: string }): Promise<Note>;
}

export interface WeatherReading {
  location: string;
  temperature: number | null;
  unit: 'c' | 'f';
  conditions: string;
  precipitationChance: number;
}

export interface WeatherProvider {
  get(location: string, unit: 'c' | 'f', signal?: AbortSignal): Promise<WeatherReading>;
}

export interface ToolContext {
  notes: NoteStore;
  weather: WeatherProvider;
  idempotency: IdempotencyStore;
  signal?: AbortSignal;
}

export interface ToolExecution {
  /** Serialized payload returned to the model as tool_result content. */
  content: string;
  /** Structured value retained on the span for `jsonPath` assertions. */
  data: unknown;
  /** True when idempotency short-circuited a duplicate write (FR-3.7). */
  replayed?: boolean;
}

export interface ToolDefinition<Schema extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: Schema;
  /** Side-effecting tools must accept an idempotencyKey and honour it. */
  sideEffecting: boolean;
  execute(args: z.infer<Schema>, ctx: ToolContext): Promise<ToolExecution>;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const getWeatherSchema = z.object({
  location: z.string().min(1).describe('City name, e.g. "Delhi"'),
  unit: z.enum(['c', 'f']).default('c').describe('Temperature unit'),
});

const searchNotesSchema = z.object({
  query: z.string().min(1).describe('Text to search for in saved notes'),
  limit: z.number().int().min(1).max(25).default(5),
});

const saveNoteSchema = z.object({
  title: z.string().min(1).max(120),
  body: z.string().min(1),
  idempotencyKey: z
    .string()
    .min(8)
    .describe(
      'Stable key for this write. Reuse the same key when retrying so the note is not created twice.',
    ),
});

const calculateSchema = z.object({
  expression: z
    .string()
    .min(1)
    .describe('Arithmetic expression, e.g. "4820 * 0.17". Digits and + - * / ( ) . % only.'),
});

// ---------------------------------------------------------------------------
// A deliberately tiny expression evaluator
// ---------------------------------------------------------------------------

/**
 * Shunting-yard over a whitelisted character set. `eval` on model-produced text
 * is a remote code execution hole, and a calculator is not worth one — the
 * `adversarial` eval cases feed this tool hostile input on purpose.
 */
export function evaluateExpression(input: string): number {
  const expression = input.replace(/\s+/g, '');
  if (!/^[0-9+\-*/().%]+$/.test(expression)) {
    throw new AgentError(
      'schema_violation',
      'Expression contains unsupported characters; only digits and + - * / ( ) . % are allowed',
    );
  }

  let cursor = 0;

  const peek = () => expression[cursor];
  const eat = (char: string) => {
    if (expression[cursor] === char) {
      cursor += 1;
      return true;
    }
    return false;
  };

  function parseExpression(): number {
    let value = parseTerm();
    for (;;) {
      if (eat('+')) value += parseTerm();
      else if (eat('-')) value -= parseTerm();
      else return value;
    }
  }

  function parseTerm(): number {
    let value = parseFactor();
    for (;;) {
      if (eat('*')) value *= parseFactor();
      else if (eat('/')) {
        const divisor = parseFactor();
        if (divisor === 0) {
          throw new AgentError('tool_error', 'Division by zero');
        }
        value /= divisor;
      } else if (eat('%')) {
        // Trailing `%` means percent-of, e.g. "17%" -> 0.17.
        value /= 100;
      } else return value;
    }
  }

  function parseFactor(): number {
    if (eat('+')) return parseFactor();
    if (eat('-')) return -parseFactor();
    if (eat('(')) {
      const value = parseExpression();
      if (!eat(')')) {
        throw new AgentError('tool_error', 'Unbalanced parentheses');
      }
      return value;
    }
    const start = cursor;
    while (peek() !== undefined && /[0-9.]/.test(peek() as string)) cursor += 1;
    if (start === cursor) {
      throw new AgentError('tool_error', `Unexpected token at position ${cursor}`);
    }
    const value = Number(expression.slice(start, cursor));
    if (Number.isNaN(value)) {
      throw new AgentError('tool_error', `Invalid number "${expression.slice(start, cursor)}"`);
    }
    return value;
  }

  const result = parseExpression();
  if (cursor !== expression.length) {
    throw new AgentError('tool_error', `Unexpected trailing input at position ${cursor}`);
  }
  if (!Number.isFinite(result)) {
    throw new AgentError('tool_error', 'Expression did not produce a finite number');
  }
  // Kill float dust: 0.1 + 0.2 should read as 0.3 in a tool result.
  return Number(result.toFixed(10));
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const getWeatherTool: ToolDefinition<typeof getWeatherSchema> = {
  name: 'getWeather',
  description:
    'Get the current weather for a city. Returns temperature, conditions, and precipitation chance.',
  schema: getWeatherSchema,
  sideEffecting: false,
  async execute(args, ctx) {
    const reading = await ctx.weather.get(args.location, args.unit, ctx.signal);
    return { content: JSON.stringify(reading), data: reading };
  },
};

export const searchNotesTool: ToolDefinition<typeof searchNotesSchema> = {
  name: 'searchNotes',
  description: 'Search the user’s saved notes by text and return matches.',
  schema: searchNotesSchema,
  sideEffecting: false,
  async execute(args, ctx) {
    const notes = await ctx.notes.search(args.query, args.limit);
    const data = { count: notes.length, notes };
    return { content: JSON.stringify(data), data };
  },
};

export const saveNoteTool: ToolDefinition<typeof saveNoteSchema> = {
  name: 'saveNote',
  description:
    'Save a note. Pass a stable idempotencyKey; reusing it on a retry returns the original note instead of creating a duplicate.',
  schema: saveNoteSchema,
  sideEffecting: true,
  async execute(args, ctx) {
    const { result, replayed } = await ctx.idempotency.once(
      `saveNote:${args.idempotencyKey}`,
      () => ctx.notes.save({ title: args.title, body: args.body }),
    );
    const data = { note: result, replayed };
    return { content: JSON.stringify(data), data, replayed };
  },
};

export const calculateTool: ToolDefinition<typeof calculateSchema> = {
  name: 'calculate',
  description:
    'Evaluate an arithmetic expression. Supports + - * / ( ) and a trailing % for percentages.',
  schema: calculateSchema,
  sideEffecting: false,
  async execute(args) {
    const result = evaluateExpression(args.expression);
    const data = { expression: args.expression, result };
    return { content: JSON.stringify(data), data };
  },
};

export const BUILT_IN_TOOLS: ToolDefinition[] = [
  getWeatherTool as ToolDefinition,
  searchNotesTool as ToolDefinition,
  saveNoteTool as ToolDefinition,
  calculateTool as ToolDefinition,
];

export function toolByName(name: string): ToolDefinition | undefined {
  return BUILT_IN_TOOLS.find((tool) => tool.name === name);
}

// ---------------------------------------------------------------------------
// Wire format
// ---------------------------------------------------------------------------

export interface WireTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Guarantees tool_use.input validates against input_schema (FR-3.1). */
  strict: true;
}

/**
 * JSON Schema keywords that `strict: true` tool definitions do not accept.
 * Length and range limits are the common ones, and Zod emits them for every
 * `.min()` / `.max()`. Sending them does not weaken the guarantee — it gets the
 * whole request rejected before the model ever runs.
 */
const STRICT_UNSUPPORTED_KEYWORDS = [
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
  'default',
] as const;

/**
 * Rewrites a JSON Schema into the subset strict tool use accepts.
 *
 * Constraints are not thrown away: each one moves into the property's
 * `description`, so the model is still told the rule, and the original Zod
 * schema still enforces it on the way back in (`tool-runner.ts`). The wire
 * schema guarantees shape; Zod guarantees the limits.
 */
export function toStrictJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toStrictJsonSchema);
  if (schema === null || typeof schema !== 'object') return schema;

  const source = schema as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  const moved: string[] = [];

  for (const [key, value] of Object.entries(source)) {
    if (key === '$schema') continue;
    if ((STRICT_UNSUPPORTED_KEYWORDS as readonly string[]).includes(key)) {
      moved.push(`${key}: ${JSON.stringify(value)}`);
      continue;
    }
    // `properties` maps names to schemas — recurse into the values only, or a
    // property that happens to be called "default" would be deleted.
    if (key === 'properties' && value !== null && typeof value === 'object') {
      output[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, child]) => [
          name,
          toStrictJsonSchema(child),
        ]),
      );
      continue;
    }
    output[key] = toStrictJsonSchema(value);
  }

  if (moved.length > 0) {
    const note = `(${moved.join(', ')})`;
    output.description =
      typeof output.description === 'string' ? `${output.description} ${note}` : note;
  }

  // Strict mode requires every object to be closed.
  if (output.type === 'object') output.additionalProperties = false;

  return output;
}

/**
 * One Zod schema drives both the tool definition sent to the model and the
 * runtime validation of what comes back. Two hand-maintained copies of a schema
 * drift, and the drift shows up as a crash on `undefined`.
 */
export function toWireTool(tool: ToolDefinition): WireTool {
  const jsonSchema = toStrictJsonSchema(
    z.toJSONSchema(tool.schema, { io: 'input' }),
  ) as Record<string, unknown>;
  return {
    name: tool.name,
    description: tool.description,
    input_schema: { ...jsonSchema, additionalProperties: false },
    strict: true,
  };
}

export function toWireTools(tools: ToolDefinition[]): WireTool[] {
  return tools.map(toWireTool);
}
