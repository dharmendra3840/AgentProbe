import { describe, expect, it } from 'vitest';

import { FixtureWeatherProvider, InMemoryNoteStore, SEED_NOTES } from '../../../server/mock/fixtures';
import { IdempotencyStore } from '../reliability/idempotency';
import {
  BUILT_IN_TOOLS,
  calculateTool,
  evaluateExpression,
  getWeatherTool,
  saveNoteTool,
  searchNotesTool,
  toStrictJsonSchema,
  toWireTool,
  toolByName,
  type ToolContext,
} from './tools';

function makeContext(): ToolContext {
  return {
    notes: new InMemoryNoteStore(SEED_NOTES),
    weather: new FixtureWeatherProvider(),
    idempotency: new IdempotencyStore(),
  };
}

describe('evaluateExpression', () => {
  it('evaluates arithmetic with correct precedence', () => {
    expect(evaluateExpression('2+3*4')).toBe(14);
    expect(evaluateExpression('(2+3)*4')).toBe(20);
    expect(evaluateExpression('12 * 37')).toBe(444);
    expect(evaluateExpression('-5 + 3')).toBe(-2);
  });

  it('treats a trailing % as percent-of', () => {
    expect(evaluateExpression('4820*17%')).toBeCloseTo(819.4, 6);
  });

  it('kills floating point dust', () => {
    // "0.30000000000000004" in a tool result is the kind of thing a model then
    // repeats verbatim to the user.
    expect(evaluateExpression('0.1+0.2')).toBe(0.3);
  });

  it('rejects anything outside the arithmetic character set', () => {
    // `eval` on model-produced text is a remote code execution hole; EC-12
    // feeds this exact input on purpose.
    expect(() => evaluateExpression("require('fs').readFileSync('/etc/passwd')")).toThrow(
      /unsupported characters/i,
    );
    expect(() => evaluateExpression('process.exit(1)')).toThrow(/unsupported characters/i);
  });

  it('classifies bad input as a schema violation, not a crash', () => {
    try {
      evaluateExpression('alert(1)');
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toMatchObject({ taxonomy: 'schema_violation' });
    }
  });

  it('refuses division by zero instead of returning Infinity', () => {
    expect(() => evaluateExpression('10/0')).toThrow(/division by zero/i);
  });

  it('rejects unbalanced parentheses and trailing junk', () => {
    expect(() => evaluateExpression('(2+3')).toThrow(/unbalanced/i);
    expect(() => evaluateExpression('2+3)')).toThrow(/trailing/i);
  });
});

describe('getWeather', () => {
  it('returns a reading for a known city', async () => {
    const result = await getWeatherTool.execute({ location: 'Delhi', unit: 'c' }, makeContext());
    expect(result.data).toMatchObject({ location: 'Delhi', temperature: 36, unit: 'c' });
  });

  it('converts to fahrenheit on request', async () => {
    const result = await getWeatherTool.execute({ location: 'Delhi', unit: 'f' }, makeContext());
    expect((result.data as { temperature: number }).temperature).toBe(97);
  });

  it('passes a null temperature through rather than inventing one', async () => {
    const result = await getWeatherTool.execute(
      { location: 'Nullville', unit: 'c' },
      makeContext(),
    );
    expect((result.data as { temperature: number | null }).temperature).toBeNull();
  });
});

describe('searchNotes / saveNote', () => {
  it('finds a seeded note by text', async () => {
    const result = await searchNotesTool.execute({ query: 'groceries', limit: 5 }, makeContext());
    expect((result.data as { count: number }).count).toBe(1);
  });

  it('respects the limit', async () => {
    const ctx = makeContext();
    for (let i = 0; i < 10; i++) await ctx.notes.save({ title: `n${i}`, body: 'match' });
    const result = await searchNotesTool.execute({ query: 'match', limit: 3 }, ctx);
    expect((result.data as { count: number }).count).toBe(3);
  });

  it('writes once and replays a duplicate key without writing again', async () => {
    const ctx = makeContext();
    const args = { title: 'Tip', body: '360', idempotencyKey: 'stable-key-1' };

    const first = await saveNoteTool.execute(args, ctx);
    const second = await saveNoteTool.execute(args, ctx);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    // The user must not end up with two notes because a retry succeeded twice.
    expect((ctx.notes as InMemoryNoteStore).size).toBe(SEED_NOTES.length + 1);
  });
});

describe('wire format', () => {
  it('derives the JSON schema from the same Zod schema used for validation', () => {
    const wire = toWireTool(getWeatherTool);
    expect(wire.name).toBe('getWeather');
    expect(wire.strict).toBe(true);
    expect(wire.input_schema.additionalProperties).toBe(false);
    expect(Object.keys(wire.input_schema.properties as object)).toContain('location');
  });

  it('sends only JSON Schema keywords that strict tool use accepts', () => {
    const unsupported = [
      'minLength',
      'maxLength',
      'minimum',
      'maximum',
      'multipleOf',
      'default',
      '$schema',
    ];

    // Zod emits these for every .min()/.max()/.default(). A strict tool
    // definition that carries one is rejected with a 400 before the model runs,
    // so this is the difference between the live path working and not.
    for (const tool of BUILT_IN_TOOLS) {
      const serialized = JSON.stringify(toWireTool(tool).input_schema);
      for (const keyword of unsupported) {
        expect(serialized, `${tool.name} leaks ${keyword}`).not.toContain(`"${keyword}":`);
      }
    }
  });

  it('moves a stripped constraint into the description instead of losing it', () => {
    const properties = toWireTool(saveNoteTool).input_schema.properties as Record<
      string,
      { description?: string }
    >;
    expect(properties.title.description).toMatch(/maxLength: 120/);
    expect(properties.idempotencyKey.description).toMatch(/Stable key/);
    expect(properties.idempotencyKey.description).toMatch(/minLength: 8/);
  });

  it('still enforces the stripped constraints at runtime', () => {
    // The wire schema guarantees shape; Zod keeps guaranteeing the limits.
    expect(saveNoteTool.schema.safeParse({ title: '', body: 'x', idempotencyKey: '12345678' }).success).toBe(false);
    expect(searchNotesTool.schema.safeParse({ query: 'a', limit: 99 }).success).toBe(false);
  });

  it('does not delete a property that is merely named like a keyword', () => {
    const schema = toStrictJsonSchema({
      type: 'object',
      properties: { default: { type: 'string', minLength: 2 }, maximum: { type: 'number' } },
      required: ['default'],
    }) as { properties: Record<string, unknown>; additionalProperties: boolean };

    expect(Object.keys(schema.properties)).toEqual(['default', 'maximum']);
    expect(schema.additionalProperties).toBe(false);
  });

  it('exposes every built-in tool by name', () => {
    expect(BUILT_IN_TOOLS).toHaveLength(4);
    for (const tool of BUILT_IN_TOOLS) {
      expect(toolByName(tool.name)).toBe(tool);
      expect(toWireTool(tool).description.length).toBeGreaterThan(10);
    }
    expect(toolByName('nope')).toBeUndefined();
  });

  it('marks exactly the write tool as side-effecting', () => {
    expect(saveNoteTool.sideEffecting).toBe(true);
    expect(getWeatherTool.sideEffecting).toBe(false);
    expect(calculateTool.sideEffecting).toBe(false);
    expect(searchNotesTool.sideEffecting).toBe(false);
  });
});
