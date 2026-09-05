/**
 * Live weather provider (PRD FR-1.6).
 *
 * Uses Open-Meteo, which needs no API key — so the one network tool in the
 * demo has no second secret to leak. Two calls (geocode, then forecast) is
 * deliberate: it gives the tool a realistic failure surface, since either half
 * can be slow, 500, or return a partial record.
 *
 * Anything unexpected is thrown as a classified `AgentError`, never returned as
 * a half-filled object. A tool that returns `{temperature: undefined}` on
 * failure is how "It is undefined degrees in Delhi" reaches a user.
 */

import { AgentError } from '@/core/taxonomy';
import type { WeatherProvider, WeatherReading } from '@/core/agent/tools';

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** WMO weather interpretation codes, condensed to what a person would say. */
const WMO_CONDITIONS: Record<number, string> = {
  0: 'clear',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'freezing fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  80: 'rain showers',
  81: 'heavy rain showers',
  82: 'violent rain showers',
  95: 'thunderstorms',
  96: 'thunderstorms with hail',
  99: 'severe thunderstorms with hail',
};

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (err) {
    throw new AgentError('network', `Weather service unreachable: ${String(err)}`, {
      cause: err,
    });
  }

  if (!response.ok) {
    throw new AgentError(
      response.status === 429 ? 'rate_limit' : 'network',
      `Weather service returned ${response.status}`,
      { status: response.status },
    );
  }

  try {
    return await response.json();
  } catch (err) {
    throw new AgentError('tool_error', 'Weather service returned malformed JSON', {
      cause: err,
    });
  }
}

interface GeocodeResult {
  name: string;
  latitude: number;
  longitude: number;
  country_code?: string;
}

export class OpenMeteoWeatherProvider implements WeatherProvider {
  private readonly cache = new Map<string, GeocodeResult>();

  async get(location: string, unit: 'c' | 'f', signal?: AbortSignal): Promise<WeatherReading> {
    const place = await this.geocode(location, signal);

    const params = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      current: 'temperature_2m,weather_code,precipitation_probability',
      temperature_unit: unit === 'f' ? 'fahrenheit' : 'celsius',
    });

    const payload = (await getJson(`${FORECAST_URL}?${params}`, signal)) as {
      current?: {
        temperature_2m?: number;
        weather_code?: number;
        precipitation_probability?: number;
      };
    };

    const current = payload.current;
    if (!current) {
      throw new AgentError('tool_error', `No current conditions available for ${place.name}`);
    }

    return {
      location: place.name,
      // A missing temperature stays null rather than becoming 0 or undefined:
      // the model is told what is unknown instead of being handed a wrong
      // number that reads as authoritative.
      temperature:
        typeof current.temperature_2m === 'number' ? Math.round(current.temperature_2m) : null,
      unit,
      conditions: WMO_CONDITIONS[current.weather_code ?? -1] ?? 'unclear',
      precipitationChance: current.precipitation_probability ?? 0,
    };
  }

  private async geocode(location: string, signal?: AbortSignal): Promise<GeocodeResult> {
    const key = location.trim().toLowerCase();
    const cached = this.cache.get(key);
    if (cached) return cached;

    const params = new URLSearchParams({ name: location.trim(), count: '1', format: 'json' });
    const payload = (await getJson(`${GEOCODE_URL}?${params}`, signal)) as {
      results?: GeocodeResult[];
    };

    const first = payload.results?.[0];
    if (!first) {
      // A place that does not exist is a bad argument, not an outage — so it is
      // classified as a tool error the model can act on, and is never retried.
      throw new AgentError('tool_error', `No location found matching "${location}"`);
    }

    this.cache.set(key, first);
    return first;
  }
}
