/**
 * Deterministic tool backends for CI and tests (PRD FR-4.8).
 *
 * Fixture mode isolates *model* variance from *harness* variance. If the
 * weather changed between two eval runs, a red suite would not tell you whether
 * the agent regressed or Mumbai did — and a flake detector that cannot tell
 * those apart is worse than none, because it looks authoritative.
 */

import type {
  Note,
  NoteStore,
  WeatherProvider,
  WeatherReading,
} from '../../src/core/agent/tools';

export class InMemoryNoteStore implements NoteStore {
  private readonly notes: Note[] = [];
  private counter = 0;

  constructor(seed: { title: string; body: string }[] = []) {
    for (const note of seed) void this.save(note);
  }

  async search(query: string, limit: number): Promise<Note[]> {
    const needle = query.toLowerCase();
    return this.notes
      .filter(
        (note) =>
          note.title.toLowerCase().includes(needle) ||
          note.body.toLowerCase().includes(needle),
      )
      .slice(0, limit);
  }

  async save(note: { title: string; body: string }): Promise<Note> {
    this.counter += 1;
    const saved: Note = {
      id: `note_${this.counter}`,
      title: note.title,
      body: note.body,
      // Fixed timestamp: a real clock here would make note ids and ordering
      // differ between runs, which is variance the harness introduced.
      createdAt: 1_700_000_000_000 + this.counter,
    };
    this.notes.push(saved);
    return saved;
  }

  get all(): Note[] {
    return [...this.notes];
  }

  get size(): number {
    return this.notes.length;
  }
}

const READINGS: Record<string, Omit<WeatherReading, 'location' | 'unit'>> = {
  mumbai: { temperature: 31, conditions: 'humid and overcast', precipitationChance: 60 },
  delhi: { temperature: 36, conditions: 'clear', precipitationChance: 10 },
  pune: { temperature: 28, conditions: 'partly cloudy', precipitationChance: 25 },
  bengaluru: { temperature: 24, conditions: 'light rain', precipitationChance: 70 },
  chennai: { temperature: 33, conditions: 'hot and humid', precipitationChance: 40 },
  kolkata: { temperature: 30, conditions: 'thundery showers', precipitationChance: 80 },
  hyderabad: { temperature: 29, conditions: 'sunny', precipitationChance: 15 },
  // The hostile fixture (EC-13): a real provider that returns a partial record.
  // Interpolating this straight into a sentence yields "undefined degrees".
  nullville: { temperature: null, conditions: 'overcast', precipitationChance: 50 },
};

export class FixtureWeatherProvider implements WeatherProvider {
  constructor(private readonly delayMs = 0) {}

  async get(location: string, unit: 'c' | 'f'): Promise<WeatherReading> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }

    const key = location.trim().toLowerCase();
    const reading = READINGS[key] ?? {
      temperature: 27,
      conditions: 'fair',
      precipitationChance: 20,
    };

    const temperature =
      reading.temperature === null
        ? null
        : unit === 'f'
          ? Math.round((reading.temperature * 9) / 5 + 32)
          : reading.temperature;

    return {
      location: location.trim(),
      temperature,
      unit,
      conditions: reading.conditions,
      precipitationChance: reading.precipitationChance,
    };
  }
}

export const SEED_NOTES = [
  { title: 'Groceries', body: 'milk and eggs' },
  { title: 'Tip', body: 'Standard tip is 15%.' },
  { title: 'Standup', body: 'Daily at 9:30.' },
];
