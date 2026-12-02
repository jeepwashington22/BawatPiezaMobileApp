import { useCallback, useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  fetchDashboardWeather,
  type DashboardWeatherReport,
} from "../lib/weather";

const WEATHER_CACHE_KEY = "bawatpieza_dashboard_weather:v2";
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;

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
  ];
  const stringFields = [
    "date",
    "currentCondition",
    "forecastCondition",
    "locationLabel",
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

      const location = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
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
            if (cacheAgeMs >= 0) {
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

  return { ...state, isRefreshing, refresh };
}
