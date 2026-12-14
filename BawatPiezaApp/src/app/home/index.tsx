import { useTheme, type Mode } from "../../theme";
import React, { useEffect, useState, useRef, useCallback } from "react";
import {
  View,
  StyleSheet,
  Pressable,
  Animated,
  ScrollView,
  RefreshControl,
  DeviceEventEmitter,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { AppText as Text } from "../../components/app-text";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { ScreenShell } from "../../components/screen-shell";
import { LoadingScreen } from "../../components/loading-screen";
import { TourSpot } from "../../components/app-tour-overlay";
import { useAppTour } from "../../hooks/use-app-tour";
import { useAuth } from "../../hooks/use-auth";
import { usePowerOverride } from "../../hooks/use-power-override";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Paho from "paho-mqtt";
import "text-encoding";
import { supabase } from "../../lib/supabase";
import {
  DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
  loadConfiguredDashboardZones,
  loadDashboardTileLayout,
  loadDetectedDashboardTileCount,
  loadInstalledDashboardTileCount,
  loadDashboardTileHealth,
  subscribeToLiveDashboardTileHealth,
  subscribeToLiveTileDetection,
} from "../../components/home-dashboard/dashboard-scene-config";
import type {
  TileGridDimensions,
  TilePlacement,
} from "../../lib/device-setup";
import { resolveSite } from "../../components/home-dashboard/room-kind";
import { DashboardStats } from "../../components/home-dashboard/stats-and-battery";
import {
  DashboardActions,
  type DashboardZone,
} from "../../components/home-dashboard/dashboard-actions";
import { st } from "../../components/home-dashboard/home-styles";
import { useDeviceConnection } from "../../components/device-status-banner";
import { scale } from "../../components/glass-ui";
import { updateSmokeAlarm } from "../../lib/push-notifications";
import { useUiAlert } from "../../components/ui-alert";
import { apiFetch } from "../../lib/api";
import {
  getAdvancedWeeklyScheduleStatus,
  stopAdvancedWeeklySchedule,
} from "../../features/system-allocation/allocation-api";
import {
  loadSystemAllocationStatus,
  SYSTEM_ALLOCATION_STATUS_CHANGED,
  type SystemAllocationStatus,
} from "../../lib/system-allocation-status";

const BRAND_ORANGE = "#F5A220";
const BRAND_ORANGE_DARK = "#E6641F";
const DEVICE_TELEMETRY_TIMEOUT_MS = 15_000;
const DEVICE_STATUS_CACHE_PREFIX = "bawatpieza_device_status:";

const getDateKey = (d: Date) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

type GenerationSummaryDay = {
  log_day: string;
  footsteps: number;
  generated_kwh: number;
  dynamo_kwh: number;
  piezo_kwh: number;
};

type SystemEnergyGenerationDay = {
  log_date: string;
  daily_est_footsteps: number | string | null;
  daily_total_piezo_wh: number | string | null;
  daily_total_dynamo_wh: number | string | null;
};

type HubTelemetry = {
  bat_pct?: unknown;
  bat_v?: unknown;
  bat_a?: unknown;
  bat_w?: unknown;
  dyn_v?: unknown;
  dyn_w?: unknown;
  grid_v?: unknown;
  grid_a?: unknown;
  grid_w?: unknown;
  grid_kwh?: unknown;
  grid_ac_available?: unknown;
  grid_in_v?: unknown;
  grid_in_a?: unknown;
  grid_in_w?: unknown;
  charger_on?: unknown;
  power_mode?: unknown;
  ch1_on?: unknown;
  ch2_on?: unknown;
  smoke_alert?: unknown;
  smoke_zone?: unknown;
  smoke_event_id?: unknown;
  event?: unknown;
};

type HubConnectionStatus = "online" | "offline";
type CachedHubConnectionStatus = {
  status: HubConnectionStatus;
  updatedAtMs: number;
};

type HardwareTestSettings = {
  enabled: boolean;
  simulated_at: string;
  battery_percentage: number;
  updated_at: string;
};

function isHardwareTestSettings(value: unknown): value is HardwareTestSettings {
  if (typeof value !== "object" || value === null) return false;
  const settings = value as Partial<HardwareTestSettings>;
  return (
    typeof settings.enabled === "boolean" &&
    typeof settings.simulated_at === "string" &&
    Number.isFinite(Date.parse(settings.simulated_at)) &&
    typeof settings.battery_percentage === "number" &&
    Number.isFinite(settings.battery_percentage) &&
    settings.battery_percentage >= 0 &&
    settings.battery_percentage <= 100 &&
    typeof settings.updated_at === "string" &&
    Number.isFinite(Date.parse(settings.updated_at))
  );
}

function getApplicationDate(
  settings: HardwareTestSettings | null,
  nowMs = Date.now(),
) {
  if (settings?.enabled) {
    const simulatedAt = Date.parse(settings.simulated_at);
    const updatedAt = Date.parse(settings.updated_at);
    if (Number.isFinite(simulatedAt) && Number.isFinite(updatedAt)) {
      return new Date(simulatedAt + Math.max(0, nowMs - updatedAt));
    }
  }
  return new Date(nowMs);
}

function readTelemetryNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function readTelemetryBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return null;
}

type GridPalette = {
  gridActive: boolean;
  batteryCardInk: string;
};

function useGridPalette(usingGrid: boolean, mode: Mode): GridPalette {
  return {
    gridActive: usingGrid,
    batteryCardInk: mode === "dark" ? "#FFFFFF" : "#0A2A4A",
  };
}

export default function HomeScreen() {
  const { colors: c, mode } = useTheme();
  const showUiAlert = useUiAlert();
  const { ready, isLoggedIn, user } = useAuth();
  const router = useRouter();
  const hasDevice = useDeviceConnection();
  const [hardwareTestSettings, setHardwareTestSettings] =
    useState<HardwareTestSettings | null>(null);
  const [clockNowMs, setClockNowMs] = useState(() => Date.now());

  const {
    override,
    pendingMode,
    openOverrides,
    runWithAllocationInterlock,
    setVoiceRoomControl,
  } = usePowerOverride();
  const [hubPowerMode, setHubPowerMode] = useState<
    "grid" | "battery" | "shutdown" | null
  >(null);
  const [gridAcAvailable, setGridAcAvailable] = useState<boolean | null>(null);
  const [smokeDetected, setSmokeDetected] = useState(false);
  const [smokeZone, setSmokeZone] = useState("");
  const previousSmokeRef = useRef(false);

  // Priority: what the user just picked (instant) > what the hub reports >
  // grid-availability fallback > saved override. Waiting for the hub's next
  // telemetry packet before switching the UI was the source of the delay.
  const effectiveMode: "grid" | "battery" | "shutdown" = pendingMode
    ? pendingMode
    : hubPowerMode === "shutdown"
      ? "shutdown"
      : gridAcAvailable === false
        ? "battery"
        : (hubPowerMode ??
          (gridAcAvailable === true ? "grid" : (override ?? "grid")));

  const usingGrid = effectiveMode === "grid";

  const activeOrange = BRAND_ORANGE;
  const activeOrangeDark = BRAND_ORANGE_DARK;
  const activeAccent = c.orange;

  const {
    checked,
    completed,
    welcomeSeen,
    openWelcome,
    scrollContainerRef,
    setScrollOffsetY,
  } = useAppTour();
  const { gridActive, batteryCardInk } = useGridPalette(usingGrid, mode);

  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [livePower, setLivePower] = useState<number | null>(null);
  const [displayVoltage, setDisplayVoltage] = useState<string>("0.00");
  const [batteryVoltage, setBatteryVoltage] = useState<number | null>(null);
  const [batteryCurrent, setBatteryCurrent] = useState<number | null>(null);
  const [batteryPower, setBatteryPower] = useState<number | null>(null);
  const [gridVoltage, setGridVoltage] = useState<number | null>(null);
  const [gridCurrent, setGridCurrent] = useState<number | null>(null);
  const [gridPower, setGridPower] = useState<number | null>(null);
  const [gridEnergyKwh, setGridEnergyKwh] = useState<number | null>(null);
  const [footsteps, setFootsteps] = useState<number>(0);
  const [generationByDay, setGenerationByDay] = useState<
    GenerationSummaryDay[]
  >([]);
  const [generationByHour, setGenerationByHour] = useState<number[]>(
    () => Array(24).fill(0),
  );
  const [hasLoadedGenerationSummary, setHasLoadedGenerationSummary] =
    useState(false);
  const [mqttStatus, setMqttStatus] = useState<
    "Connecting..." | "Live" | "Offline"
  >("Connecting...");
  const [mqttHubStatus, setMqttHubStatus] =
    useState<HubConnectionStatus | null>(null);
  const [mqttHubStatusAtMs, setMqttHubStatusAtMs] = useState<number | null>(
    null,
  );
  const [cachedHubStatus, setCachedHubStatus] =
    useState<CachedHubConnectionStatus | null>(null);
  const [lastTelemetryAtMs, setLastTelemetryAtMs] = useState<number | null>(
    null,
  );
  const [mqttConnectedAtMs, setMqttConnectedAtMs] = useState<number | null>(
    null,
  );
  const [deviceStatusClockMs, setDeviceStatusClockMs] = useState(() => Date.now());
  const statusHubIdRef = useRef<string | null>(null);
  useEffect(() => {
    const statusTimestamps = [
      lastTelemetryAtMs,
      mqttHubStatusAtMs,
      cachedHubStatus?.updatedAtMs ?? null,
      mqttConnectedAtMs,
    ].filter((timestamp): timestamp is number => timestamp !== null);
    if (statusTimestamps.length === 0) return undefined;

    const nextExpiryAt =
      Math.max(...statusTimestamps) + DEVICE_TELEMETRY_TIMEOUT_MS + 1;
    const delay = nextExpiryAt - Date.now();
    if (delay <= 0) return undefined;

    const timeout = setTimeout(
      () => setDeviceStatusClockMs(Date.now()),
      delay,
    );
    return () => clearTimeout(timeout);
  }, [
    cachedHubStatus?.updatedAtMs,
    lastTelemetryAtMs,
    mqttConnectedAtMs,
    mqttHubStatusAtMs,
  ]);
  const [systemAllocationStatus, setSystemAllocationStatus] =
    useState<SystemAllocationStatus | null>(null);
  const [systemAllocationClockMs, setSystemAllocationClockMs] = useState(
    () => Date.now(),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [isSharedUser, setIsSharedUser] = useState(false);
  const hasFreshTelemetry =
    lastTelemetryAtMs !== null &&
    deviceStatusClockMs - lastTelemetryAtMs <= DEVICE_TELEMETRY_TIMEOUT_MS;
  const hasFreshMqttStatus =
    mqttHubStatusAtMs !== null &&
    deviceStatusClockMs - mqttHubStatusAtMs <= DEVICE_TELEMETRY_TIMEOUT_MS;
  const hasFreshCachedStatus =
    cachedHubStatus !== null &&
    deviceStatusClockMs - cachedHubStatus.updatedAtMs <= DEVICE_TELEMETRY_TIMEOUT_MS;
  const deviceStatus =
    hasFreshTelemetry
      ? "Online"
      : hasFreshMqttStatus && mqttHubStatus === "offline"
        ? "Offline"
        : hasFreshMqttStatus && mqttHubStatus === "online"
          ? "Online"
          : hasFreshCachedStatus
            ? cachedHubStatus.status === "online"
              ? "Online"
              : "Offline"
            : mqttStatus === "Offline"
              ? "Offline"
              : mqttConnectedAtMs !== null &&
                  deviceStatusClockMs - mqttConnectedAtMs <= DEVICE_TELEMETRY_TIMEOUT_MS
                ? "Connecting..."
                : mqttStatus === "Connecting..."
                  ? "Connecting..."
                  : "Offline";

  const [zones, setZones] = useState<DashboardZone[]>([]);

  const mqttClientRef = useRef<Paho.Client | null>(null);
  const lastToggleAtRef = useRef<Record<number, number>>({});
  const configuredZonesLoadIdRef = useRef(0);
  const refreshSystemAllocationStatus = useCallback(async () => {
    try {
      const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
      const status = hubId ? await loadSystemAllocationStatus(hubId) : null;
      setSystemAllocationStatus(status);
      setSystemAllocationClockMs(Date.now());
    } catch (error) {
      console.error("[dashboard] Could not load system allocation status", error);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshSystemAllocationStatus();
      const interval = setInterval(() => {
        void refreshSystemAllocationStatus();
      }, 10_000);
      return () => clearInterval(interval);
    }, [refreshSystemAllocationStatus]),
  );

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      SYSTEM_ALLOCATION_STATUS_CHANGED,
      (status: SystemAllocationStatus | null) => {
        setSystemAllocationStatus(status);
        setSystemAllocationClockMs(Date.now());
      },
    );
    return () => subscription.remove();
  }, []);

  const batteryCardMutedInk =
    mode === "dark" ? "rgba(255,255,255,0.82)" : "rgba(10,42,74,0.72)";
  const [consumptionRange, setConsumptionRange] = useState<
    "today" | "7days" | "month"
  >("today");
  const [energyUnit, setEnergyUnit] = useState<"Wh" | "kWh">("Wh");
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const statsPop = useRef(new Animated.Value(0)).current;
  const graphProgress = useRef(new Animated.Value(0)).current;
  const appNow = getApplicationDate(hardwareTestSettings, clockNowMs);
  const currentHour = appNow.getHours();
  const greeting =
    currentHour < 12
      ? "Good morning"
      : currentHour < 18
        ? "Good afternoon"
        : "Good evening";
  const metadataName =
    typeof user?.user_metadata?.firstname === "string"
      ? user.user_metadata.firstname
      : typeof user?.user_metadata?.first_name === "string"
        ? user.user_metadata.first_name
        : typeof user?.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name.split(" ")[0]
          : "";

  // === LOAD TODAY'S FOOTSTEPS FROM ASYNCSTORAGE ON MOUNT ===
  useEffect(() => {
    const loadTodaySteps = async () => {
      try {
        const todayKey = getDateKey(new Date());
        const storedTodaySteps = await AsyncStorage.getItem(todayKey);

        if (storedTodaySteps !== null) {
          setFootsteps(Number(storedTodaySteps));
        } else {
          setFootsteps(0);
          await AsyncStorage.setItem(todayKey, "0");
        }
      } catch (error) {
        console.error("Failed to load today's footstep count", error);
      }
    };
    loadTodaySteps();
  }, []);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem("bawatpieza_shared_access")
      .then((value) => {
        if (!cancelled) setIsSharedUser(value === "1");
      })
      .catch((error) => {
        console.warn("failed to read shared user status", error);
        if (!cancelled) setIsSharedUser(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready || !isLoggedIn || hasDevice !== true) return;

    let active = true;
    let hasLoggedSettingsError = false;
    const loadHardwareTestSettings = async () => {
      try {
        const { data: authData, error: sessionError } =
          await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const token = authData.session?.access_token;
        if (!token) {
          if (active) setHardwareTestSettings(null);
          return;
        }

        const response = await apiFetch(
          "/api/v1/public/hardware-test-settings",
          {
            headers: { Authorization: `Bearer ${token}` },
            cacheTtlMs: 0,
            timeoutMs: 8_000,
            silent: true,
          },
        );
        if (!response.ok) {
          throw new Error(
            `Hardware test settings request failed with status ${response.status}.`,
          );
        }

        const body = (await response.json()) as { settings?: unknown };
        if (!isHardwareTestSettings(body.settings)) {
          throw new Error("Hardware test settings response is invalid.");
        }
        if (!active) return;
        hasLoggedSettingsError = false;

        const settings = body.settings;
        setHardwareTestSettings((current) => {
          if (
            current &&
            current.updated_at === settings.updated_at &&
            current.enabled === settings.enabled &&
            current.simulated_at === settings.simulated_at &&
            current.battery_percentage === settings.battery_percentage
          ) {
            return current;
          }
          return settings;
        });
        setClockNowMs(Date.now());
      } catch (error) {
        if (!hasLoggedSettingsError) {
          console.warn("[dashboard] failed to load hardware test settings", error);
          hasLoggedSettingsError = true;
        }
      }
    };

    void loadHardwareTestSettings();
    const interval = setInterval(() => {
      if (active) void loadHardwareTestSettings();
    }, 10_000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [ready, isLoggedIn, hasDevice]);

  useEffect(() => {
    if (!hardwareTestSettings?.enabled) return;
    const interval = setInterval(() => setClockNowMs(Date.now()), 10_000);
    return () => clearInterval(interval);
  }, [hardwareTestSettings?.enabled]);

  const loadConfiguredZones = useCallback(async () => {
    const requestId = ++configuredZonesLoadIdRef.current;
    try {
      const fetchedZones = await loadConfiguredDashboardZones();
      if (requestId !== configuredZonesLoadIdRef.current) return;
      setZones((prev) => {
        if (prev.length === 0) return fetchedZones;
        return fetchedZones.map((fz) => {
          const existing = prev.find(
            (p) => p.channel === fz.channel || p.id === fz.id,
          );
          return existing ? { ...fz, on: existing.on } : fz;
        });
      });
    } catch (err) {
      console.error("[dashboard] failed to load configured rooms", err);
    }
  }, []);

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
      () => void loadConfiguredZones(),
    );
    return () => subscription.remove();
  }, [loadConfiguredZones]);

  const loadGenerationSummary = useCallback(async () => {
    const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
    if (!hubId) {
      setGenerationByDay([]);
      setGenerationByHour(Array(24).fill(0));
      setFootsteps(0);
      return;
    }

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const summaryStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const [
      { data, error },
      { data: todayLogs, error: todayLogsError },
    ] = await Promise.all([
      supabase
        .from("system_energy_logs")
        .select(
          "log_date,daily_est_footsteps,daily_total_piezo_wh,daily_total_dynamo_wh",
        )
        .eq("hub_id", hubId)
        .gte("log_date", getDateKey(summaryStart))
        .lte("log_date", getDateKey(now))
        .order("log_date", { ascending: true }),
      supabase
        .from("kinetic_logs")
        .select("id,event_id,created_at,energy_j,duration_ms,piezo_power_mw")
        .eq("hub_id", hubId)
        .gte("created_at", todayStart.toISOString())
        .lt("created_at", tomorrow.toISOString())
        .order("created_at", { ascending: true })
        .limit(5000),
    ]);
    if (error) throw error;
    if (todayLogsError) throw todayLogsError;

    const rows: GenerationSummaryDay[] = (
      (data ?? []) as SystemEnergyGenerationDay[]
    ).map((row) => {
      const dynamoKwh =
        (readTelemetryNumber(row.daily_total_dynamo_wh) ?? 0) / 1000;
      const piezoKwh =
        (readTelemetryNumber(row.daily_total_piezo_wh) ?? 0) / 1000;
      return {
        log_day: row.log_date,
        footsteps: readTelemetryNumber(row.daily_est_footsteps) ?? 0,
        generated_kwh: dynamoKwh + piezoKwh,
        dynamo_kwh: dynamoKwh,
        piezo_kwh: piezoKwh,
      };
    });
    const hourlyGeneration = Array(24).fill(0) as number[];
    const seenEvents = new Set<string>();
    let todayEventFootsteps = 0;
    let todayEventDynamoKwh = 0;
    let todayEventPiezoKwh = 0;
    for (const log of todayLogs ?? []) {
      const eventKey = log.event_id
        ? `${hubId}:${log.event_id}`
        : String(log.id);
      if (seenEvents.has(eventKey)) continue;
      seenEvents.add(eventKey);

      const timestamp = new Date(log.created_at).getTime();
      const energyJ = readTelemetryNumber(log.energy_j);
      const durationMs = readTelemetryNumber(log.duration_ms);
      const piezoPowerMw = readTelemetryNumber(log.piezo_power_mw);
      const dynamoJ =
        energyJ !== null && energyJ > 0 && energyJ <= 6 ? energyJ : 0;
      const piezoJ =
        durationMs !== null &&
        durationMs > 0 &&
        piezoPowerMw !== null &&
        piezoPowerMw >= 0.3 &&
        piezoPowerMw <= 2
          ? (piezoPowerMw * durationMs) / 1_000_000
          : 0;
      if (!Number.isFinite(timestamp)) continue;
      todayEventFootsteps += 1;
      todayEventDynamoKwh += dynamoJ / 3_600_000;
      todayEventPiezoKwh += piezoJ / 3_600_000;
      if (dynamoJ + piezoJ <= 0) continue;
      hourlyGeneration[new Date(timestamp).getHours()] +=
        (dynamoJ + piezoJ) / 3_600_000;
    }
    const todayDateKey = getDateKey(now);
    const todaySummaryIndex = rows.findIndex(
      (row) => row.log_day === todayDateKey,
    );
    const todaySummary =
      todaySummaryIndex >= 0 ? rows[todaySummaryIndex] : null;
    const todayGeneration: GenerationSummaryDay = {
      log_day: todayDateKey,
      footsteps: Math.max(todaySummary?.footsteps ?? 0, todayEventFootsteps),
      dynamo_kwh: Math.max(
        todaySummary?.dynamo_kwh ?? 0,
        todayEventDynamoKwh,
      ),
      piezo_kwh: Math.max(todaySummary?.piezo_kwh ?? 0, todayEventPiezoKwh),
      generated_kwh:
        Math.max(todaySummary?.dynamo_kwh ?? 0, todayEventDynamoKwh) +
        Math.max(todaySummary?.piezo_kwh ?? 0, todayEventPiezoKwh),
    };
    if (todaySummaryIndex >= 0) {
      rows[todaySummaryIndex] = todayGeneration;
    } else if (todayGeneration.footsteps > 0 || todayGeneration.generated_kwh > 0) {
      rows.push(todayGeneration);
    }
    if ((await AsyncStorage.getItem("bawatpieza_hub_id")) !== hubId) return;
    setGenerationByDay(rows);
    setGenerationByHour(hourlyGeneration);
    const today = rows.find((row) => row.log_day === todayDateKey);
    setFootsteps(Number(today?.footsteps ?? 0));
  }, []);

  useEffect(() => {
    if (!ready || !isLoggedIn || hasDevice !== true) return;
    let cancelled = false;

    const refreshSummary = async () => {
      try {
        await Promise.all([loadGenerationSummary(), loadConfiguredZones()]);
      } catch (error) {
        console.error("[dashboard] failed to load device data", error);
      } finally {
        if (!cancelled) setHasLoadedGenerationSummary(true);
      }
    };

    void refreshSummary();
    const interval = setInterval(() => {
      if (!cancelled) void refreshSummary();
    }, 30_000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [
    ready,
    isLoggedIn,
    hasDevice,
    loadGenerationSummary,
    loadConfiguredZones,
  ]);

  useEffect(() => {
    if (hasDevice !== false) return;

    const client = mqttClientRef.current;
    mqttClientRef.current = null;
    try {
      if (client?.isConnected()) client.disconnect();
    } catch (error) {
      console.warn(
        "[dashboard] MQTT disconnect after device unlink failed",
        error,
      );
    }
    setBatteryPct(null);
    setLivePower(null);
    setDisplayVoltage("0.00");
    setBatteryVoltage(null);
    setBatteryCurrent(null);
    setBatteryPower(null);
    setGridVoltage(null);
    setGridCurrent(null);
    setGridPower(null);
    setGridEnergyKwh(null);
    setGenerationByDay([]);
    setFootsteps(0);
    setZones([]);
    setHubPowerMode(null);
    setGridAcAvailable(null);
    setMqttHubStatus(null);
    setMqttHubStatusAtMs(null);
    setCachedHubStatus(null);
    statusHubIdRef.current = null;
    setLastTelemetryAtMs(null);
    setMqttConnectedAtMs(null);
    setHasLoadedGenerationSummary(true);
    setMqttStatus("Offline");
  }, [hasDevice]);

  const connectMQTT = useCallback(async () => {
    setMqttStatus("Connecting...");
    let client: Paho.Client | null = null;

    try {
      const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
      if (!hubId) {
        setMqttHubStatus(null);
        setMqttHubStatusAtMs(null);
        setCachedHubStatus(null);
        statusHubIdRef.current = null;
        setLastTelemetryAtMs(null);
        setMqttConnectedAtMs(null);
        setMqttStatus("Offline");
        setRefreshing(false);
        return;
      }

      const statusCacheKey = `${DEVICE_STATUS_CACHE_PREFIX}${hubId}`;
      const telemetryTopic = `bawatpieza/devices/${hubId}/telemetry`;
      const statusTopic = `bawatpieza/devices/${hubId}/status`;
      if (statusHubIdRef.current !== hubId) {
        statusHubIdRef.current = hubId;
        setMqttHubStatus(null);
        setMqttHubStatusAtMs(null);
        setCachedHubStatus(null);
        setLastTelemetryAtMs(null);
        setMqttConnectedAtMs(null);
      }
      void AsyncStorage.getItem(statusCacheKey)
        .then((cachedValue) => {
          if (!cachedValue || statusHubIdRef.current !== hubId) return;
          const parsed = JSON.parse(cachedValue) as Partial<CachedHubConnectionStatus>;
          if (
            (parsed.status === "online" || parsed.status === "offline") &&
            typeof parsed.updatedAtMs === "number" &&
            Number.isFinite(parsed.updatedAtMs) &&
            parsed.updatedAtMs <= Date.now()
          ) {
            setCachedHubStatus({
              status: parsed.status,
              updatedAtMs: parsed.updatedAtMs,
            });
            setDeviceStatusClockMs(Date.now());
          }
        })
        .catch((error) => {
          console.warn("[dashboard] failed to load cached hub status", error);
        });

      const clientId = `app-home-${Math.random().toString(16).substring(2, 8)}`;
      client = new Paho.Client("broker.hivemq.com", 8884, clientId);
      mqttClientRef.current = client;

      client.onConnectionLost = (responseObject: { errorCode?: number }) => {
        setMqttStatus("Offline");
        if (responseObject.errorCode !== 0) {
          setTimeout(() => {
            connectMQTT();
          }, 4000);
        }
      };

      client.onMessageArrived = (message: Paho.Message) => {
        const receivedAtMs = Date.now();
        if (message.destinationName === statusTopic) {
          try {
            const data = JSON.parse(message.payloadString) as {
              status?: unknown;
            };
            if (data.status !== "online" && data.status !== "offline") return;
            const status: HubConnectionStatus = data.status;
            const cachedStatus = { status, updatedAtMs: receivedAtMs };
            setMqttHubStatus(status);
            setMqttHubStatusAtMs(receivedAtMs);
            setCachedHubStatus(cachedStatus);
            setDeviceStatusClockMs(receivedAtMs);
            void AsyncStorage.setItem(
              statusCacheKey,
              JSON.stringify(cachedStatus),
            ).catch((error) => {
              console.warn("[dashboard] failed to cache hub status", error);
            });
          } catch (error) {
            console.error("[dashboard] could not parse hub status", error);
          }
          return;
        }
        if (message.destinationName !== telemetryTopic) return;
        setLastTelemetryAtMs(receivedAtMs);
        setMqttHubStatus("online");
        setMqttHubStatusAtMs(receivedAtMs);
        setDeviceStatusClockMs(receivedAtMs);
        try {
          const data = JSON.parse(message.payloadString) as HubTelemetry;

          const batteryPercentage = readTelemetryNumber(data.bat_pct);
          if (batteryPercentage !== null) {
            setBatteryPct(Math.min(100, Math.max(0, batteryPercentage)));
          }

          const reportedBatteryVoltage = readTelemetryNumber(data.bat_v);
          if (reportedBatteryVoltage !== null) {
            setBatteryVoltage(reportedBatteryVoltage);
            setDisplayVoltage(reportedBatteryVoltage.toFixed(2));
          }

          const reportedBatteryCurrent = readTelemetryNumber(data.bat_a);
          if (reportedBatteryCurrent !== null) {
            setBatteryCurrent(reportedBatteryCurrent);
          }

          const generatedPower = readTelemetryNumber(data.dyn_w);
          const reportedBatteryPower = readTelemetryNumber(data.bat_w);
          if (reportedBatteryPower !== null) {
            setBatteryPower(reportedBatteryPower);
          }
          if (generatedPower !== null) setLivePower(Math.round(generatedPower));
          else if (reportedBatteryPower !== null) {
            setLivePower(Math.round(reportedBatteryPower));
          }

          const voltage =
            readTelemetryNumber(data.grid_v) ??
            readTelemetryNumber(data.grid_in_v);
          const current =
            readTelemetryNumber(data.grid_a) ??
            readTelemetryNumber(data.grid_in_a);
          const power =
            readTelemetryNumber(data.grid_w) ??
            readTelemetryNumber(data.grid_in_w);
          const energy = readTelemetryNumber(data.grid_kwh);
          if (voltage !== null) setGridVoltage(voltage);
          if (current !== null) setGridCurrent(current);
          if (power !== null) setGridPower(power);
          if (energy !== null) setGridEnergyKwh(energy);

          // Sync 2nd PZEM Grid AC availability & live physical power_mode from ESP32 telemetry
          const gridAcOnline = readTelemetryBoolean(data.grid_ac_available);
          if (gridAcOnline !== null) {
            setGridAcAvailable(gridAcOnline);
          }

          if (
            data.power_mode === "grid" ||
            data.power_mode === "battery" ||
            data.power_mode === "shutdown"
          ) {
            setHubPowerMode(data.power_mode);
          }

          setSmokeDetected(
            data.smoke_alert === true ||
              data.smoke_alert === 1 ||
              data.smoke_alert === "1" ||
              data.smoke_alert === "true",
          );
          setSmokeZone(
            typeof data.smoke_zone === "string" ? data.smoke_zone : "",
          );
          const smokeActive =
            data.smoke_alert === true ||
            data.smoke_alert === 1 ||
            data.smoke_alert === "1" ||
            data.smoke_alert === "true";
          if (smokeActive !== previousSmokeRef.current) {
            previousSmokeRef.current = smokeActive;
            updateSmokeAlarm(
              smokeActive,
              typeof data.smoke_zone === "string" ? data.smoke_zone : "",
              hubId,
              typeof data.smoke_event_id === "string"
                ? data.smoke_event_id
                : "",
            );
          }

          // Sync live physical room relay states (CH1 & CH2) from ESP32 telemetry
          const ch1State = readTelemetryBoolean(data.ch1_on);
          const ch2State = readTelemetryBoolean(data.ch2_on);
          if (ch1State !== null || ch2State !== null) {
            const nowMs = Date.now();
            setZones((prev) => {
              let changed = false;
              const next = prev.map((zone) => {
                if (
                  zone.channel === 1 &&
                  ch1State !== null &&
                  nowMs - (lastToggleAtRef.current[1] ?? 0) > 2500 &&
                  zone.on !== ch1State
                ) {
                  changed = true;
                  return { ...zone, on: ch1State };
                }
                if (
                  zone.channel === 2 &&
                  ch2State !== null &&
                  nowMs - (lastToggleAtRef.current[2] ?? 0) > 2500 &&
                  zone.on !== ch2State
                ) {
                  changed = true;
                  return { ...zone, on: ch2State };
                }
                return zone;
              });
              return changed ? next : prev;
            });
          }

          if (data.event === "footstep") {
            setTimeout(() => {
              void loadGenerationSummary().catch((error) => {
                console.error(
                  "[dashboard] failed to refresh generation after footstep",
                  error,
                );
              });
            }, 1_000);
          }
        } catch (error) {
          console.error("[dashboard] could not parse hub telemetry", error);
        }
      };

      client.connect({
        onSuccess: () => {
          const connectedAtMs = Date.now();
          setMqttConnectedAtMs(connectedAtMs);
          setDeviceStatusClockMs(connectedAtMs);
          setMqttStatus("Live");
          setRefreshing(false);
          client?.subscribe(statusTopic);
          client?.subscribe(telemetryTopic);
        },
        onFailure: () => {
          setMqttStatus("Offline");
          setRefreshing(false);
          setTimeout(() => {
            connectMQTT();
          }, 4000);
        },
        useSSL: true,
        keepAliveInterval: 20,
        timeout: 10,
      });
    } catch (error) {
      setMqttStatus("Offline");
      setRefreshing(false);
    }

    return client;
  }, [loadGenerationSummary, user?.id]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    connectMQTT();
    loadConfiguredZones();
    loadGenerationSummary().catch((error) => {
      console.error("[dashboard] failed to refresh device generation", error);
    });
  }, [connectMQTT, loadConfiguredZones, loadGenerationSummary]);

  useEffect(() => {
    if (hasDevice !== true) return;

    let activeClient: Paho.Client | null = null;
    let disposed = false;
    connectMQTT().then((client) => {
      if (!client) return;
      if (disposed) {
        if (client.isConnected()) client.disconnect();
        return;
      }
      activeClient = client;
    });

    return () => {
      disposed = true;
      if (activeClient && activeClient.isConnected()) {
        activeClient.disconnect();
      }
    };
  }, [connectMQTT, hasDevice]);

  useEffect(() => {
    Animated.parallel([
      Animated.spring(statsPop, {
        toValue: 1,
        friction: 8,
        tension: 55,
        useNativeDriver: true,
      }),
      Animated.timing(graphProgress, {
        toValue: 1,
        duration: 1100,
        delay: 180,
        useNativeDriver: false,
      }),
    ]).start();
  }, [graphProgress, statsPop]);

  useEffect(() => {
    if (!ready || !isLoggedIn) return;
    if (!checked) return;
    if (completed || welcomeSeen) return;
    const timer = setTimeout(() => openWelcome(), 700);
    return () => clearTimeout(timer);
  }, [ready, isLoggedIn, checked, completed, welcomeSeen, openWelcome]);

  const onZoneToggle = useCallback(
    async (zoneId: string) => {
      if (smokeDetected) return;
      const selectedZone = zones.find((zone) => zone.id === zoneId);
      if (!selectedZone) return;
      const targetChannel = selectedZone.channel;
      const nextState = !selectedZone.on;

      const applyToggle = async () => {
        setZones((currentZones) =>
          currentZones.map((zone) =>
            zone.id === zoneId ? { ...zone, on: nextState } : zone,
          ),
        );
        if (targetChannel !== undefined) {
          lastToggleAtRef.current[targetChannel] = Date.now();
        }

        try {
          const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
          const client = mqttClientRef.current;
          if (!hubId || !client?.isConnected()) return;

          const payload =
            targetChannel !== undefined
              ? {
                  command: "room_relay",
                  channel: targetChannel,
                  state: nextState,
                  source: "manual",
                }
              : { command: nextState ? "charger_on" : "charger_off" };

          const message = new Paho.Message(JSON.stringify(payload));
          message.destinationName = `bawatpieza/devices/${hubId}/commands`;
          client.send(message);
        } catch (error) {
          console.error("[dashboard] failed to send zone relay command", error);
        }
      };

      const stopScheduleAndTurnOff = async (hubId: string) => {
        try {
          await stopAdvancedWeeklySchedule(hubId);
        } catch (error) {
          console.error(
            "[dashboard] failed to stop Schedule Allocation before turning off a room",
            error,
          );
          showUiAlert(
            "Could Not Stop Schedule Allocation",
            "The schedule could not be stopped, so the room bulb was left unchanged. Please try again.",
          );
          return;
        }

        try {
          await runWithAllocationInterlock(
            "turning off a room bulb",
            applyToggle,
          );
        } catch (error) {
          console.error(
            "[dashboard] failed to continue room turn-off after stopping Schedule Allocation",
            error,
          );
          showUiAlert(
            "Schedule Stopped",
            "Schedule Allocation was stopped, but the room bulb could not be turned off. Please try again.",
          );
        }
      };

      if (targetChannel !== undefined && !nextState) {
        try {
          const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
          if (!hubId) throw new Error("The paired hub could not be found.");
          const schedule = await getAdvancedWeeklyScheduleStatus(hubId);
          if (
            schedule.activeNow &&
            (schedule.activeChannels === null ||
              schedule.activeChannels.includes(targetChannel))
          ) {
            showUiAlert(
              "Schedule Allocation Is In Its Work Time",
              "Turning this bulb off will stop the current Schedule Allocation for all rooms. You will need to set up a new schedule before using Schedule Allocation again.",
              [
                { text: "Keep schedule", style: "cancel" },
                {
                  text: "Stop schedule and turn off",
                  style: "destructive",
                  onPress: () => {
                    void stopScheduleAndTurnOff(hubId);
                  },
                },
              ],
            );
            return;
          }
        } catch (error) {
          console.error(
            "[dashboard] failed to verify active schedule before turning off a room",
            error,
          );
          showUiAlert(
            "Could Not Check Schedule",
            "The room was not turned off because its schedule status could not be verified. Please try again.",
          );
          return;
        }
      }

      if (targetChannel !== undefined && !nextState) {
        try {
          await runWithAllocationInterlock(
            "turning off a room bulb",
            applyToggle,
          );
        } catch (error) {
          console.error(
            "[dashboard] allocation interruption check failed",
            error,
          );
        }
        return;
      }
      await applyToggle();
    },
    [runWithAllocationInterlock, showUiAlert, smokeDetected, zones],
  );

  useEffect(() => {
    const configuredRooms = zones
      .filter((zone) => zone.channel !== undefined)
      .map((zone) => ({
        id: zone.id,
        name: zone.name,
        channel: zone.channel,
        placeType: resolveSite(zone.name, zone.site).kind,
      }));

    setVoiceRoomControl({
      rooms: configuredRooms,
      turnOnRoom: async (roomId) => {
        const zone = zones.find((item) => item.id === roomId);
        if (!zone) throw new Error("That configured room is no longer available.");
        if (!zone.on) await onZoneToggle(roomId);
      },
      turnOffRoom: async (roomId) => {
        const zone = zones.find((item) => item.id === roomId);
        if (!zone) throw new Error("That configured room is no longer available.");
        if (zone.on) await onZoneToggle(roomId);
      },
    });

    return () => setVoiceRoomControl(null);
  }, [onZoneToggle, setVoiceRoomControl, zones]);

  const [activeTile] = useState<number | null>(null);
  const [installedTileCount, setInstalledTileCount] = useState(0);
  const [tilePlacements, setTilePlacements] = useState<TilePlacement[]>([]);
  const [tileGridDimensions, setTileGridDimensions] =
    useState<TileGridDimensions>({ columns: 1, rows: 1 });
  const [detectedTileCount, setDetectedTileCount] = useState(0);
  const [offlineTileIndexes, setOfflineTileIndexes] = useState<number[]>([]);
  const [hasLoadedInstalledTileCount, setHasLoadedInstalledTileCount] =
    useState(false);
  const [hasLoadedTileLayout, setHasLoadedTileLayout] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let unsubscribeFromTileDetection: (() => void) | null = null;
    let unsubscribeFromTileHealth: (() => void) | null = null;
    if (hasDevice !== true) {
      if (hasDevice === false) {
        setInstalledTileCount(0);
        setDetectedTileCount(0);
        setOfflineTileIndexes([]);
        setHasLoadedInstalledTileCount(true);
      }
      return;
    }

    setHasLoadedInstalledTileCount(false);

    const loadInstalledTileCount = async () => {
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        const [tileCount, activeTileCount, tileHealth] = await Promise.all([
          loadInstalledDashboardTileCount(hubId),
          loadDetectedDashboardTileCount(hubId),
          loadDashboardTileHealth(hubId),
        ]);
        if (!cancelled) {
          setInstalledTileCount(tileCount);
          setDetectedTileCount(activeTileCount);
          setOfflineTileIndexes(
            tileHealth.flatMap((tile, index) =>
              tile.healthStatus === "offline" ? [index] : [],
            ),
          );
          if (hubId) {
            unsubscribeFromTileDetection = subscribeToLiveTileDetection(
              hubId,
              ({
                installedTileCount: configuredCount,
                detectedTileCount: nextCount,
              }) => {
                if (!cancelled) {
                  setInstalledTileCount(configuredCount);
                  setDetectedTileCount(nextCount);
                }
              },
            );
            unsubscribeFromTileHealth = subscribeToLiveDashboardTileHealth(
              hubId,
              (tiles) => {
                if (!cancelled) {
                  setOfflineTileIndexes(
                    tiles.flatMap((tile, index) =>
                      tile.healthStatus === "offline" ? [index] : [],
                    ),
                  );
                }
              },
            );
          }
        }
      } catch (error) {
        console.error("[dashboard] failed to read installed tile count", error);
        if (!cancelled) {
          setInstalledTileCount(0);
          setDetectedTileCount(0);
          setOfflineTileIndexes([]);
        }
      } finally {
        if (!cancelled) setHasLoadedInstalledTileCount(true);
      }
    };

    void loadInstalledTileCount();
    return () => {
      cancelled = true;
      unsubscribeFromTileDetection?.();
      unsubscribeFromTileHealth?.();
    };
  }, [hasDevice]);

  useEffect(() => {
    let cancelled = false;
    if (hasDevice !== true) return undefined;

    const loadTileLayout = async () => {
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        const tileCount = await loadInstalledDashboardTileCount(hubId);
        const layout = await loadDashboardTileLayout(hubId, tileCount);
        if (!cancelled) {
          setTilePlacements(layout.tilePlacements);
          setTileGridDimensions(layout.tileGridDimensions);
        }
      } catch (error) {
        console.error("[dashboard] failed to read tile placement", error);
        if (!cancelled) {
          setTilePlacements([]);
          setTileGridDimensions({ columns: 1, rows: 1 });
        }
      } finally {
        if (!cancelled) setHasLoadedTileLayout(true);
      }
    };

    const subscription = DeviceEventEmitter.addListener(
      DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
      () => {
        setHasLoadedTileLayout(false);
        void loadTileLayout();
      },
    );
    void loadTileLayout();
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [hasDevice]);

  const isActive = hasDevice === true;
  const displayedBatteryPct = hardwareTestSettings?.enabled
    ? hardwareTestSettings.battery_percentage
    : batteryPct;
  const isLoadingDashboardData =
    hasDevice === null ||
    !hasLoadedInstalledTileCount ||
    (isActive && (!hasLoadedGenerationSummary || !hasLoadedTileLayout));

  const generationTotalsByDay = new Map(
    generationByDay.map((row) => [
      row.log_day,
      {
        footsteps: readTelemetryNumber(row.footsteps) ?? 0,
        kwh: readTelemetryNumber(row.generated_kwh) ?? 0,
        dynamoKwh: readTelemetryNumber(row.dynamo_kwh) ?? 0,
        piezoKwh: readTelemetryNumber(row.piezo_kwh) ?? 0,
      },
    ]),
  );

  const totalForDateRange = (start: Date, endExclusive: Date) => {
    let footstepsTotal = 0;
    let kwhTotal = 0;
    let dynamoKwhTotal = 0;
    let piezoKwhTotal = 0;
    const day = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
    );
    while (day < endExclusive) {
      const total = generationTotalsByDay.get(getDateKey(day));
      footstepsTotal += total?.footsteps ?? 0;
      kwhTotal += total?.kwh ?? 0;
      dynamoKwhTotal += total?.dynamoKwh ?? 0;
      piezoKwhTotal += total?.piezoKwh ?? 0;
      day.setDate(day.getDate() + 1);
    }
    return {
      footsteps: footstepsTotal,
      kwh: kwhTotal,
      dynamoKwh: dynamoKwhTotal,
      piezoKwh: piezoKwhTotal,
    };
  };

  const makeGenerationEntry = (
    label: string,
    current: {
      footsteps: number;
      kwh: number;
      dynamoKwh: number;
      piezoKwh: number;
    },
    previous: {
      footsteps: number;
      kwh: number;
      dynamoKwh: number;
      piezoKwh: number;
    },
    deltaLabel: string,
  ) => ({
    label,
    footsteps: current.footsteps,
    kwh: current.kwh,
    dynamoKwh: current.dynamoKwh,
    piezoKwh: current.piezoKwh,
    comparison: `${previous.kwh.toFixed(2)} kWh ${deltaLabel}`,
    delta:
      previous.kwh === 0
        ? current.kwh === 0
          ? "0.0%"
          : "New"
        : `${(((current.kwh - previous.kwh) / previous.kwh) * 100).toFixed(1)}%`,
    detail: `${current.footsteps.toLocaleString()} steps · Dynamo ${current.dynamoKwh.toFixed(3)} kWh · Piezo ${(current.piezoKwh * 1_000_000).toFixed(3)} mWh`,
    deltaLabel,
  });

  const now = appNow;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  );
  const yesterdayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  const sevenDaysStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 6,
  );
  const previousSevenDaysStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 13,
  );
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const previousMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const previousMonthEnd = new Date(
    now.getFullYear(),
    now.getMonth() - 1,
    Math.min(
      now.getDate(),
      new Date(now.getFullYear(), now.getMonth(), 0).getDate(),
    ) + 1,
  );

  const generationData = {
    today: makeGenerationEntry(
      "Today",
      totalForDateRange(todayStart, tomorrow),
      totalForDateRange(yesterdayStart, todayStart),
      "vs yesterday",
    ),
    "7days": makeGenerationEntry(
      "Last 7 days",
      totalForDateRange(sevenDaysStart, tomorrow),
      totalForDateRange(previousSevenDaysStart, sevenDaysStart),
      "vs previous 7 days",
    ),
    month: makeGenerationEntry(
      "This month",
      totalForDateRange(currentMonthStart, tomorrow),
      totalForDateRange(previousMonthStart, previousMonthEnd),
      "vs previous period",
    ),
  };

  const selectedGeneration = generationData[consumptionRange];
  const stats = [
    {
      label: "Voltage",
      value: readTelemetryNumber(displayVoltage) ?? 0,
      decimals: 2,
      unit: "V",
    },
    { label: "Power", value: livePower ?? 0, unit: "W" },
    {
      label: "Footsteps",
      value: selectedGeneration.footsteps.toLocaleString(),
      unit: "Steps",
    },
  ];
  const generationTrendStart =
    consumptionRange === "today"
      ? todayStart
      : consumptionRange === "7days"
        ? sevenDaysStart
        : currentMonthStart;
  const generationTrendDays =
    consumptionRange === "today"
      ? 1
      : Math.max(
          1,
          Math.ceil(
            (tomorrow.getTime() - generationTrendStart.getTime()) /
              (24 * 60 * 60 * 1000),
          ),
        );
  const generationTrend =
    consumptionRange === "today"
      ? generationByHour
      : Array.from({ length: generationTrendDays }, (_, index) => {
          const day = new Date(generationTrendStart);
          day.setDate(day.getDate() + index);
          return generationTotalsByDay.get(getDateKey(day))?.kwh ?? 0;
        });
  const runningAllocationRooms =
    systemAllocationStatus?.rooms.filter(
      (room) =>
        Date.parse(room.startAt) <= systemAllocationClockMs &&
        Date.parse(room.endAt) > systemAllocationClockMs,
    ) ?? [];
  const nextAllocationStart = systemAllocationStatus?.rooms
    .filter((room) => Date.parse(room.startAt) > systemAllocationClockMs)
    .sort((first, second) => Date.parse(first.startAt) - Date.parse(second.startAt))[0];
  const allocationAwaitingConfirmation =
    systemAllocationStatus !== null &&
    runningAllocationRooms.length === 0 &&
    nextAllocationStart === undefined;

  return (
    <ScreenShell
      scroll={false}
      title="Dashboard"
      contentPaddingHorizontal={10}
      contentPaddingBottom={0}
      showNoDeviceNotice={hasDevice === false}
    >
      <ScrollView
        ref={(node) => {
          scrollContainerRef.current = node;
        }}
        onScroll={(event) =>
          setScrollOffsetY(event.nativeEvent.contentOffset.y)
        }
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          paddingBottom: scale(88),
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={activeOrangeDark}
            colors={[activeOrangeDark]}
          />
        }
      >
        {isLoadingDashboardData ? (
          <LoadingScreen label="Loading dashboard..." size="md" />
        ) : (
          <>
            <View
              style={[
                st.greetingRow,
                { marginHorizontal: scale(2), marginTop: scale(2) },
              ]}
            >
              <View style={st.greeting}>
                {isSharedUser && (
                  <Text style={[st.greetingEyebrow, { color: c.orange }]}>
                    Shared user
                  </Text>
                )}
                <Text style={[st.greetingEyebrow, { color: c.muted }]}>
                  Welcome back
                </Text>
                <Text style={[st.greetingTitle, { color: c.text }]}>
                  {greeting}, {metadataName || "There"}
                </Text>
              </View>
            </View>
            {hardwareTestSettings?.enabled && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: scale(8),
                  marginHorizontal: scale(10),
                  marginTop: scale(10),
                  paddingHorizontal: scale(12),
                  paddingVertical: scale(10),
                  borderRadius: scale(12),
                  borderWidth: 1,
                  borderColor: c.line,
                  backgroundColor: c.surface,
                }}
              >
                <View
                  style={{
                    width: scale(30),
                    height: scale(30),
                    borderRadius: scale(10),
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: c.accentSoft,
                  }}
                >
                  <Ionicons
                    name="flask-outline"
                    size={scale(16)}
                    color={c.accent}
                  />
                </View>
                <Text style={{ flex: 1, color: c.text, fontSize: scale(11) }}>
                  Test mode · {appNow.toLocaleString()} · Battery{" "}
                  {Math.floor(hardwareTestSettings.battery_percentage)}%
                </Text>
              </View>
            )}
            {systemAllocationStatus ? (
              <Pressable
                onPress={() => router.push("/pages/power-management")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: scale(10),
                  marginHorizontal: scale(10),
                  marginTop: scale(10),
                  paddingHorizontal: scale(14),
                  paddingVertical: scale(12),
                  borderRadius: scale(14),
                  borderWidth: 1,
                  borderColor: c.line,
                  backgroundColor: c.surface,
                }}
                accessibilityRole="button"
                accessibilityLabel="System allocation status. Open power management."
              >
                <View
                  style={{
                    width: scale(32),
                    height: scale(32),
                    borderRadius: scale(10),
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: c.accentSoft,
                  }}
                >
                  <Ionicons
                    name={
                      allocationAwaitingConfirmation
                        ? "alert-circle"
                        : runningAllocationRooms.length > 0
                          ? "flash"
                          : "time-outline"
                    }
                    size={scale(18)}
                    color={allocationAwaitingConfirmation ? c.danger : c.accent}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.text, fontSize: scale(12), fontWeight: "700" }}>
                    {runningAllocationRooms.length > 0
                      ? "System allocation is working"
                      : allocationAwaitingConfirmation
                        ? "System allocation needs confirmation"
                        : "System allocation is scheduled"}
                  </Text>
                  <Text style={{ color: c.muted, fontSize: scale(10), marginTop: scale(2) }}>
                    {runningAllocationRooms.length > 0
                      ? `${runningAllocationRooms.map((room) => room.roomName).join(", ")} running on battery`
                      : allocationAwaitingConfirmation
                        ? "Calculated end time passed. Verify the room relays or use Force Stop."
                        : nextAllocationStart
                          ? `Starts ${new Date(nextAllocationStart.startAt).toLocaleString()}`
                          : "Room relays are being managed by the allocation schedule"}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={scale(16)} color={c.muted} />
              </Pressable>
            ) : null}
            <DashboardStats
              c={c}
              mode={mode}
              usingGrid={usingGrid}
              powerMode={effectiveMode}
              isActive={isActive}
              isLoading={isLoadingDashboardData}
              activeAccent={activeAccent}
              activeOrangeDark={activeOrangeDark}
              batteryPct={displayedBatteryPct}
              todayTileGenerationWh={generationData.today.kwh * 1000}
              displayVoltage={displayVoltage}
              batteryVoltage={batteryVoltage}
              batteryCurrent={batteryCurrent}
              batteryPower={batteryPower}
              gridVoltage={gridVoltage}
              gridCurrent={gridCurrent}
              gridPower={gridPower}
              gridEnergyKwh={gridEnergyKwh}
              deviceStatus={deviceStatus}
              batteryCardInk={batteryCardInk}
              batteryCardMutedInk={batteryCardMutedInk}
              statsPop={statsPop}
              graphProgress={graphProgress}
              consumptionRange={consumptionRange}
              consumptionData={generationData}
              selectedConsumption={selectedGeneration}
              generationTrend={generationTrend}
              energyUnit={energyUnit}
              setEnergyUnit={setEnergyUnit}
              setConsumptionRange={setConsumptionRange}
              rangeMenuOpen={rangeMenuOpen}
              setRangeMenuOpen={setRangeMenuOpen}
              stats={stats}
              openOverrides={openOverrides}
              installedTileCount={installedTileCount}
              tilePlacements={tilePlacements}
              tileGridDimensions={tileGridDimensions}
              detectedTileCount={detectedTileCount}
              offlineTileIndexes={offlineTileIndexes}
              footsteps={footsteps}
              activeTile={activeTile}
              onOpenHeatmap={() => router.push("/pages/heatmap")}
              zones={zones}
              onZoneToggle={onZoneToggle}
              smokeDetected={smokeDetected}
            />
            <DashboardActions
              c={c}
              mode={mode}
              usingGrid={usingGrid}
              activeOrange={activeOrange}
              activeOrangeDark={activeOrangeDark}
              activeAccent={activeAccent}
              gridActive={gridActive}
              isActive={isActive}
              router={router}
              zones={zones}
              smokeDetected={smokeDetected}
              smokeZone={smokeZone}
              onZoneToggle={onZoneToggle}
            />
          </>
        )}
      </ScrollView>
    </ScreenShell>
  );
}