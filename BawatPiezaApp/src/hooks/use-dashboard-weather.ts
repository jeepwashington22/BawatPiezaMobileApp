import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  fetchDashboardWeather,
  type DashboardWeatherReport,
} from "../lib/weather";

const WEATHER_CACHE_KEY = "bawatpieza_dashboard_weather:v3";
/** Rain changes fast, so a forecast is only "fresh" for 10 minutes... */
const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
/** ...and is not shown at all once it is older than an hour. */
const WEATHER_CACHE_MAX_AGE_MS = 60 * 60 * 1000;
const WEATHER_AUTO_REFRESH_MS = 10 * 60 * 1000;

export type LocatedDashboardWeatherReport = DashboardWeatherReport & {
  locationLabel: string;
};

type CachedWeatherReport = {
  cachedAtMs: number;
  report: LocatedDashboardWeatherReport;
};

type WeatherState =
  | { status: "loading" }
  | { status: "ready"; report: LocatedDashboardWeatherReport }
  | { status: "error"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLocatedWeatherReport(
  value: unknown,
): value is LocatedDashboardWeatherReport {
  if (!isRecord(value)) return false;
  const numberFields = [
    "currentTemperatureC",
    "minimumTemperatureC",
    "maximumTemperatureC",
    "precipitationProbability",
    "windSpeedKmh",
    "maximumWindKmh",
    "cloudCoverPct",
    "rainRateMmH",
    "precipitationNowPct",
    "humidityPct",
    "feelsLikeC",
    "windGustKmh",
  ];
  const stringFields = [
    "date",
    "currentCondition",
    "forecastCondition",
    "locationLabel",
    "rainIntensity",
    "windLevel",
  ];
  return (
    stringFields.every((field) => typeof value[field] === "string") &&
    numberFields.every(
      (field) =>
        typeof value[field] === "number" &&
        Number.isFinite(value[field]),
    ) &&
    typeof value.isRainy === "boolean" &&
    typeof value.isDay === "boolean" &&
    typeof value.isThunderstorm === "boolean" &&
    typeof value.rainStartingSoon === "boolean" &&
    (value.timeZone === null || typeof value.timeZone === "string") &&
    (value.sunriseTime === null || typeof value.sunriseTime === "string") &&
    (value.sunsetTime === null || typeof value.sunsetTime === "string") &&
    (value.sky === "sunny" || value.sky === "rainy" || value.sky === "breezy")
  );
}

function isCachedWeatherReport(value: unknown): value is CachedWeatherReport {
  return (
    isRecord(value) &&
    typeof value.cachedAtMs === "number" &&
    Number.isFinite(value.cachedAtMs) &&
    isLocatedWeatherReport(value.report)
  );
}

export async function getCachedDashboardWeatherForPiezii() {
  try {
    const cachedValue = await AsyncStorage.getItem(WEATHER_CACHE_KEY);
    if (!cachedValue) return null;

    const parsed: unknown = JSON.parse(cachedValue);
    if (!isCachedWeatherReport(parsed)) {
      console.warn("[dashboard weather] Ignoring invalid cached forecast for Piezii");
      return null;
    }

    const cacheAgeMs = Date.now() - parsed.cachedAtMs;
    if (cacheAgeMs < 0 || cacheAgeMs >= WEATHER_CACHE_MAX_AGE_MS) return null;

    const { report } = parsed;
    return {
      locationLabel: "your local area",
      date: report.date,
      updatedAt: new Date(parsed.cachedAtMs).toISOString(),
      currentCondition: report.currentCondition,
      forecastCondition: report.forecastCondition,
      currentTemperatureC: report.currentTemperatureC,
      minimumTemperatureC: report.minimumTemperatureC,
      maximumTemperatureC: report.maximumTemperatureC,
      precipitationProbability: report.precipitationProbability,
      isRainy: report.isRainy,
      rainRateMmH: report.rainRateMmH,
      rainIntensity: report.rainIntensity,
      rainStartingSoon: report.rainStartingSoon,
      humidityPct: report.humidityPct,
      feelsLikeC: report.feelsLikeC,
      windSpeedKmh: report.windSpeedKmh,
      windGustKmh: report.windGustKmh,
      maximumWindKmh: report.maximumWindKmh,
      windLevel: report.windLevel,
      isThunderstorm: report.isThunderstorm,
      sunriseTime: report.sunriseTime,
      sunsetTime: report.sunsetTime,
    };
  } catch (error) {
    console.warn("[dashboard weather] Could not read cached forecast for Piezii", error);
    return null;
  }
}

function formatCoordinates(latitude: number, longitude: number): string {
  const lat = `${Math.abs(latitude).toFixed(3)}° ${latitude >= 0 ? "N" : "S"}`;
  const lon = `${Math.abs(longitude).toFixed(3)}° ${longitude >= 0 ? "E" : "W"}`;
  return `${lat}, ${lon}`;
}

function formatPlace(
  address: Location.LocationGeocodedAddress | undefined,
): string | null {
  const locality =
    address?.district ??
    address?.city ??
    address?.subregion ??
    address?.region;
  const region =
    address?.region && address.region !== locality
      ? address.region
      : address?.country;
  const parts = [locality, region].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return [...new Set(parts)].join(", ") || null;
}

export function useDashboardWeather() {
  const [state, setState] = useState<WeatherState>({ status: "loading" });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const requestId = useRef(0);
  const refreshInProgress = useRef(false);
  const hasReport = useRef(false);
  hasReport.current = state.status === "ready";

  const refresh = useCallback(async () => {
    if (refreshInProgress.current) return;
    refreshInProgress.current = true;
    const currentRequestId = ++requestId.current;
    setIsRefreshing(true);
    setState((current) =>
      current.status === "ready" ? current : { status: "loading" },
    );

    try {
      let permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted) {
        permission = await Location.requestForegroundPermissionsAsync();
      }
      if (!permission.granted) {
        throw new Error(
          permission.canAskAgain
            ? "Allow location access to see your local forecast."
            : "Enable location access in device settings to see your local forecast.",
        );
      }

      // Weather does not need GPS-grade accuracy; Balanced (~100 m) is much
      // faster and works indoors. Fall back to the last known fix if needed.
      let location: Location.LocationObject | null = null;
      try {
        location = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
      } catch (error) {
        console.warn("[dashboard weather] Live position failed", error);
        location = await Location.getLastKnownPositionAsync({
          maxAge: 30 * 60 * 1000,
        });
      }
      if (!location) {
        throw new Error("Could not determine your location. Try again.");
      }
      let locationLabel = formatCoordinates(
        location.coords.latitude,
        location.coords.longitude,
      );
      try {
        const addresses = await Location.reverseGeocodeAsync({
          latitude: location.coords.latitude,
          longitude: location.coords.longitude,
        });
        locationLabel = formatPlace(addresses[0]) ?? locationLabel;
      } catch (error) {
        console.warn("[dashboard weather] Could not resolve location name", error);
      }

      const report = await fetchDashboardWeather(
        location.coords.latitude,
        location.coords.longitude,
      );

      if (currentRequestId === requestId.current) {
        const locatedReport = { ...report, locationLabel };
        setState({
          status: "ready",
          report: locatedReport,
        });
        void AsyncStorage.setItem(
          WEATHER_CACHE_KEY,
          JSON.stringify({ cachedAtMs: Date.now(), report: locatedReport }),
        ).catch((error) => {
          console.warn("[dashboard weather] Could not cache forecast", error);
        });
      }
    } catch (error) {
      if (currentRequestId === requestId.current) {
        setState((current) =>
          current.status === "ready"
            ? current
            : {
                status: "error",
                message:
                  error instanceof Error
                    ? error.message
                    : "Could not load today's weather.",
              },
        );
        console.warn("[dashboard weather] Forecast refresh failed", error);
      }
    } finally {
      if (currentRequestId === requestId.current) {
        refreshInProgress.current = false;
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    const loadCachedForecast = async () => {
      let cacheIsFresh = false;
      try {
        const cachedValue = await AsyncStorage.getItem(WEATHER_CACHE_KEY);
        if (cachedValue) {
          const parsed: unknown = JSON.parse(cachedValue);
          if (isCachedWeatherReport(parsed)) {
            const cacheAgeMs = Date.now() - parsed.cachedAtMs;
            if (cacheAgeMs >= 0 && cacheAgeMs < WEATHER_CACHE_MAX_AGE_MS) {
              if (active) {
                setState({ status: "ready", report: parsed.report });
              }
              cacheIsFresh = cacheAgeMs < WEATHER_CACHE_TTL_MS;
            }
          } else {
            console.warn("[dashboard weather] Ignoring invalid cached forecast");
          }
        }
      } catch (error) {
        console.warn("[dashboard weather] Could not read cached forecast", error);
      }

      if (active && !cacheIsFresh) {
        void refresh();
      }
    };
    void loadCachedForecast();
    return () => {
      active = false;
      requestId.current += 1;
    };
  }, [refresh]);

  // Keep the sky honest while the screen stays open: refresh every 10 minutes
  // and whenever the app comes back to the foreground.
  useEffect(() => {
    // Only auto-refresh once a report exists, so a denied location
    // permission never re-prompts in the background.
    const timer = setInterval(() => {
      if (hasReport.current) void refresh();
    }, WEATHER_AUTO_REFRESH_MS);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active" && hasReport.current) void refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [refresh]);

  return { ...state, isRefreshing, refresh };
}