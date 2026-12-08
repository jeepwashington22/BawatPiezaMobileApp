export type SkyKind = "sunny" | "rainy" | "breezy";

/**
 * How hard it is raining right now (mm of rain per hour):
 * light < 2.5, moderate 2.5-7.6, heavy 7.6-20, intense >= 20.
 */
export type RainIntensity = "none" | "light" | "moderate" | "heavy" | "intense";

export type WindLevel = "calm" | "breezy" | "windy" | "strong";

export type DashboardWeatherReport = {
  date: string;
  currentCondition: string;
  forecastCondition: string;
  currentTemperatureC: number;
  minimumTemperatureC: number;
  maximumTemperatureC: number;
  precipitationProbability: number;
  isRainy: boolean;
  /** Rain falling right now, estimated in mm/h from the 15-minute nowcast. */
  rainRateMmH: number;
  rainIntensity: RainIntensity;
  /** Rain is forecast within the next 30 minutes but is not falling yet. */
  rainStartingSoon: boolean;
  /** Probability of rain for the current hour (not the whole day). */
  precipitationNowPct: number;
  humidityPct: number;
  feelsLikeC: number;
  /** Current wind speed at 10 m, km/h. */
  windSpeedKmh: number;
  windGustKmh: number;
  windLevel: WindLevel;
  /** Strongest wind forecast for today, km/h. */
  maximumWindKmh: number;
  /** 0-100. Drives how much cloud the sky scene draws. */
  cloudCoverPct: number;
  isDay: boolean;
  timeZone: string | null;
  sunriseTime: string | null;
  sunsetTime: string | null;
  isThunderstorm: boolean;
  /** Which sky the dashboard scene should show: rain beats wind beats sun. */
  sky: SkyKind;
};

export type SolarClockState = {
  isDay: boolean;
  dayProgress: number;
  nightProgress: number;
};

/** Breezy only when it is blowing NOW (sustained wind or gusts). */
const BREEZY_NOW_KMH = 20;
const BREEZY_GUST_KMH = 35;
/** Below this the "rain" is a trace, not worth drawing. */
const WET_THRESHOLD_MMH = 0.1;
const API_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTime(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
    ? value
    : null;
}

function minutesOfDay(value: string): number | null {
  const match = value.match(/T(\d{2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

function localMinutesOfDay(timestamp: number, timeZone: string | null): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone ?? undefined,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(timestamp));
    const hours = Number(parts.find((part) => part.type === "hour")?.value);
    const minutes = Number(parts.find((part) => part.type === "minute")?.value);
    if (Number.isFinite(hours) && Number.isFinite(minutes)) {
      return hours * 60 + minutes;
    }
  } catch {
    // Fall back to the device clock if the weather response has an invalid time zone.
  }
  const localDate = new Date(timestamp);
  return localDate.getHours() * 60 + localDate.getMinutes();
}

export function getSolarClockState(
  timestamp: number,
  timeZone: string | null,
  sunriseTime: string | null,
  sunsetTime: string | null,
  fallbackIsDay: boolean,
): SolarClockState {
  const sunrise = sunriseTime ? minutesOfDay(sunriseTime) : null;
  const sunset = sunsetTime ? minutesOfDay(sunsetTime) : null;
  if (sunrise === null || sunset === null) {
    return {
      isDay: fallbackIsDay,
      dayProgress: 0.85,
      nightProgress: 0.15,
    };
  }

  const current = localMinutesOfDay(timestamp, timeZone);
  const daylightDuration = (sunset - sunrise + 1440) % 1440;
  if (daylightDuration === 0) {
    return {
      isDay: fallbackIsDay,
      dayProgress: 0.85,
      nightProgress: 0.15,
    };
  }

  const dayElapsed = (current - sunrise + 1440) % 1440;
  if (dayElapsed < daylightDuration) {
    return {
      isDay: true,
      dayProgress: dayElapsed / daylightDuration,
      nightProgress: 0.5,
    };
  }

  const nightDuration = 1440 - daylightDuration;
  const nightElapsed = (current - sunset + 1440) % 1440;
  return {
    isDay: false,
    dayProgress: 0.5,
    nightProgress: nightDuration > 0 ? nightElapsed / nightDuration : 0.5,
  };
}

export function getMoonPhaseFraction(timestamp: number): number {
  const synodicMonthDays = 29.530588853;
  const knownNewMoon = Date.UTC(2000, 0, 6, 18, 14);
  const ageDays =
    (((timestamp - knownNewMoon) / 86_400_000) % synodicMonthDays +
      synodicMonthDays) %
    synodicMonthDays;
  return ageDays / synodicMonthDays;
}

export function getMoonPhaseLabel(timestamp: number): string {
  const phase = getMoonPhaseFraction(timestamp);

  if (phase < 0.03 || phase >= 0.97) return "New moon";
  if (phase < 0.22) return "Waxing crescent";
  if (phase < 0.28) return "First quarter";
  if (phase < 0.47) return "Waxing gibbous";
  if (phase < 0.53) return "Full moon";
  if (phase < 0.72) return "Waning gibbous";
  if (phase < 0.78) return "Last quarter";
  return "Waning crescent";
}

function weatherDescription(code: number): string {
  if (code === 0) return "Clear";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code === 51 || code === 53 || code === 55) return "Drizzle";
  if (code === 56 || code === 57) return "Freezing drizzle";
  if (code === 61 || code === 63 || code === 65) return "Rain";
  if (code === 66 || code === 67) return "Freezing rain";
  if (code === 71 || code === 73 || code === 75 || code === 77) return "Snow";
  if (code === 80 || code === 81 || code === 82) return "Rain showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code === 95 || code === 96 || code === 99) return "Thunderstorm";
  return "Unknown conditions";
}

function isRainCode(code: number): boolean {
  return (
    (code >= 51 && code <= 67) ||
    (code >= 80 && code <= 82) ||
    (code >= 95 && code <= 99)
  );
}

/** Lowest believable intensity for a WMO code, so a "Heavy rain" code never draws as a drizzle. */
function intensityFloorForCode(code: number): RainIntensity {
  if (code === 51 || code === 56 || code === 61 || code === 66 || code === 80) {
    return "light";
  }
  if (code === 53 || code === 63 || code === 81) return "moderate";
  if (code === 55 || code === 57 || code === 65 || code === 67) return "heavy";
  if (code === 82) return "intense";
  if (code === 95) return "moderate";
  if (code === 96 || code === 99) return "heavy";
  return "none";
}

const INTENSITY_ORDER: RainIntensity[] = [
  "none",
  "light",
  "moderate",
  "heavy",
  "intense",
];

export function rainIntensityFromRate(mmPerHour: number): RainIntensity {
  if (mmPerHour < WET_THRESHOLD_MMH) return "none";
  if (mmPerHour < 2.5) return "light";
  if (mmPerHour < 7.6) return "moderate";
  if (mmPerHour < 20) return "heavy";
  return "intense";
}

function maxIntensity(a: RainIntensity, b: RainIntensity): RainIntensity {
  return INTENSITY_ORDER.indexOf(a) >= INTENSITY_ORDER.indexOf(b) ? a : b;
}

/** 0-1 value the sky scene uses to scale how many drops it draws. */
export function rainIntensityScale(intensity: RainIntensity): number {
  if (intensity === "light") return 0.3;
  if (intensity === "moderate") return 0.55;
  if (intensity === "heavy") return 0.8;
  if (intensity === "intense") return 1;
  return 0;
}

export function rainIntensityLabel(intensity: RainIntensity): string {
  if (intensity === "light") return "Light rain";
  if (intensity === "moderate") return "Moderate rain";
  if (intensity === "heavy") return "Heavy rain";
  if (intensity === "intense") return "Intense rain";
  return "No rain";
}

export function windLevelFromSpeed(windKmh: number, gustKmh: number): WindLevel {
  const effective = Math.max(windKmh, gustKmh * 0.7);
  if (effective >= 50) return "strong";
  if (effective >= 32) return "windy";
  if (effective >= BREEZY_NOW_KMH || gustKmh >= BREEZY_GUST_KMH) return "breezy";
  return "calm";
}

/** Rain beats wind beats sun, and only what is happening NOW counts. */
function pickSky(isWetNow: boolean, windLevel: WindLevel): SkyKind {
  if (isWetNow) return "rainy";
  if (windLevel !== "calm") return "breezy";
  return "sunny";
}

export function skyLabel(sky: SkyKind): string {
  if (sky === "rainy") return "Rainy";
  if (sky === "breezy") return "Breezy";
  return "Sunny";
}

async function fetchJson(url: string, attempts = 2): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { "Cache-Control": "no-cache" },
      });
      if (!response.ok) {
        throw new Error(
          `Weather forecast request failed (HTTP ${response.status}).`,
        );
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Could not reach the weather service.");
}

function numberAt(list: unknown, index: number): number | null {
  return Array.isArray(list) && index >= 0 && index < list.length
    ? readNumber(list[index])
    : null;
}

export async function fetchDashboardWeather(
  latitude: number,
  longitude: number,
): Promise<DashboardWeatherReport> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", latitude.toFixed(4));
  url.searchParams.set("longitude", longitude.toFixed(4));
  url.searchParams.set("temperature_unit", "celsius");
  url.searchParams.set("wind_speed_unit", "kmh");
  url.searchParams.set("precipitation_unit", "mm");
  url.searchParams.set(
    "current",
    [
      "temperature_2m",
      "apparent_temperature",
      "relative_humidity_2m",
      "is_day",
      "precipitation",
      "rain",
      "showers",
      "weather_code",
      "cloud_cover",
      "wind_speed_10m",
      "wind_gusts_10m",
    ].join(","),
  );
  // 15-minute nowcast: the closest thing to "is it raining right now".
  url.searchParams.set("minutely_15", "precipitation");
  url.searchParams.set("past_minutely_15", "2");
  url.searchParams.set("forecast_minutely_15", "4");
  url.searchParams.set("hourly", "precipitation_probability,precipitation");
  url.searchParams.set("forecast_hours", "2");
  url.searchParams.set(
    "daily",
    "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset",
  );
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "1");

  const payload = await fetchJson(url.toString());
  if (!isRecord(payload) || !isRecord(payload.current) || !isRecord(payload.daily)) {
    throw new Error("The weather service returned an invalid forecast.");
  }
  const current = payload.current;

  const currentTemperatureC = readNumber(current.temperature_2m);
  const currentWeatherCode = readNumber(current.weather_code);
  const dates = payload.daily.time;
  const timeZone =
    typeof payload.timezone === "string" ? payload.timezone : null;
  const date =
    Array.isArray(dates) && typeof dates[0] === "string" ? dates[0] : null;
  const code = numberAt(payload.daily.weather_code, 0);
  const maximumTemperatureC = numberAt(payload.daily.temperature_2m_max, 0);
  const minimumTemperatureC = numberAt(payload.daily.temperature_2m_min, 0);
  const precipitationProbability = numberAt(
    payload.daily.precipitation_probability_max,
    0,
  );

  if (
    currentTemperatureC === null ||
    currentWeatherCode === null ||
    date === null ||
    code === null ||
    maximumTemperatureC === null ||
    minimumTemperatureC === null ||
    precipitationProbability === null
  ) {
    throw new Error("The weather service returned an incomplete daily forecast.");
  }

  // Wind, cloud and day/night only shape the visuals, so a missing value
  // falls back to calm / clear / daytime instead of failing the whole report.
  const windSpeedKmh = readNumber(current.wind_speed_10m) ?? 0;
  const windGustKmh = Math.max(
    readNumber(current.wind_gusts_10m) ?? windSpeedKmh,
    windSpeedKmh,
  );
  const maximumWindKmh =
    numberAt(payload.daily.wind_speed_10m_max, 0) ?? windSpeedKmh;
  const cloudCoverPct = readNumber(current.cloud_cover) ?? 0;
  const isDay = (readNumber(current.is_day) ?? 1) === 1;
  const humidityPct = readNumber(current.relative_humidity_2m) ?? 0;
  const feelsLikeC =
    readNumber(current.apparent_temperature) ?? currentTemperatureC;

  // ---- rain right now -------------------------------------------------
  // Find the 15-minute slot that contains "now" (ISO local strings sort
  // lexically), then look at that slot and the next two (30 minutes ahead).
  const minutely = isRecord(payload.minutely_15) ? payload.minutely_15 : null;
  const minutelyTimes =
    minutely && Array.isArray(minutely.time) ? minutely.time : [];
  const currentTime = typeof current.time === "string" ? current.time : "";
  let slot = -1;
  for (let i = 0; i < minutelyTimes.length; i += 1) {
    const t = minutelyTimes[i];
    if (typeof t === "string" && t <= currentTime) slot = i;
  }
  const slotMm = minutely ? numberAt(minutely.precipitation, slot) : null;
  const nextSlotsMm = minutely
    ? [1, 2].map((offset) => numberAt(minutely.precipitation, slot + offset) ?? 0)
    : [0, 0];
  const nowcastRateMmH = slotMm === null ? 0 : slotMm * 4; // 15 min -> per hour

  const hourly = isRecord(payload.hourly) ? payload.hourly : null;
  const hourlyMm = hourly ? (numberAt(hourly.precipitation, 0) ?? 0) : 0;
  const precipitationNowPct = hourly
    ? (numberAt(hourly.precipitation_probability, 0) ?? precipitationProbability)
    : precipitationProbability;

  const measuredMm = Math.max(
    readNumber(current.rain) ?? 0,
    (readNumber(current.rain) ?? 0) + (readNumber(current.showers) ?? 0),
    readNumber(current.precipitation) ?? 0,
  );
  const isSnowCode =
    (currentWeatherCode >= 71 && currentWeatherCode <= 77) ||
    currentWeatherCode === 85 ||
    currentWeatherCode === 86;
  const rainRateMmH = Math.max(nowcastRateMmH, hourlyMm, measuredMm);

  // Wet if ANY signal says so. This is what catches night rain that the
  // weather code alone reports as "Overcast".
  const isWetNow =
    !isSnowCode &&
    (isRainCode(currentWeatherCode) ||
      rainRateMmH >= WET_THRESHOLD_MMH ||
      measuredMm > 0);

  let rainIntensity: RainIntensity = "none";
  if (isWetNow) {
    rainIntensity = maxIntensity(
      maxIntensity(
        rainIntensityFromRate(rainRateMmH),
        intensityFloorForCode(currentWeatherCode),
      ),
      "light",
    );
  }
  const rainStartingSoon =
    !isWetNow && nextSlotsMm.some((mm) => mm * 4 >= 0.3);

  const windLevel = windLevelFromSpeed(windSpeedKmh, windGustKmh);

  return {
    date,
    currentCondition: isWetNow && !isRainCode(currentWeatherCode)
      ? rainIntensityLabel(rainIntensity)
      : weatherDescription(currentWeatherCode),
    forecastCondition: weatherDescription(code),
    currentTemperatureC,
    minimumTemperatureC,
    maximumTemperatureC,
    precipitationProbability,
    isRainy: isWetNow,
    rainRateMmH,
    rainIntensity,
    rainStartingSoon,
    precipitationNowPct,
    humidityPct,
    feelsLikeC,
    windSpeedKmh,
    windGustKmh,
    windLevel,
    maximumWindKmh,
    cloudCoverPct,
    isDay,
    timeZone,
    sunriseTime: readTime(
      Array.isArray(payload.daily.sunrise) ? payload.daily.sunrise[0] : null,
    ),
    sunsetTime: readTime(
      Array.isArray(payload.daily.sunset) ? payload.daily.sunset[0] : null,
    ),
    isThunderstorm: currentWeatherCode >= 95 && currentWeatherCode <= 99,
    sky: pickSky(isWetNow, windLevel),
  };
}