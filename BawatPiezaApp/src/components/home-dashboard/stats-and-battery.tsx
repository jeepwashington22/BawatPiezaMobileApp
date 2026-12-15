import React from "react";
import {
  ActivityIndicator,
  Animated,
  Linking,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppText as Text } from "../app-text";
import { Card, LiveDot, scale } from "../glass-ui";
import { CountUpText } from "../count-up-text";
import { TourSpot } from "../app-tour-overlay";
import { TileLoader } from "../tile-loader";
import { getHeatmapTileColor } from "../heatmap-tile-grid";
import type {
  TileGridDimensions,
  TilePlacement,
} from "../../lib/device-setup";
import { TileHeatScene } from "./tile-heat-scene-adaptive";
import {
  GENERATION_CHART_H,
  GENERATION_CHART_W,
  GenerationChart,
  METRIC_ACCENT,
  MetricScene3D,
  PowerModeIcon3D,
} from "./power-visuals";
import type { DashboardZone } from "./dashboard-actions";
import Svg, {
  Defs,
  LinearGradient as SvgGradient,
  Line,
  Path,
  Stop,
} from "react-native-svg";
import { Mode, ThemeColors, fonts, useTheme } from "../../theme";
import type { PowerOverride } from "../../hooks/use-power-override";
import {
  useDashboardWeather,
  type LocatedDashboardWeatherReport,
} from "../../hooks/use-dashboard-weather";
import {
  getMoonPhaseFraction,
  getMoonPhaseLabel,
  getSolarClockState,
  rainIntensityLabel,
  skyLabel,
  type SkyKind,
} from "../../lib/weather";
import {
  HOLIDAYS,
  getActiveHoliday,
  holidayLabel,
  type HolidayKind,
} from "../../lib/holidays";
import { WeatherSky } from "./weather-sky";
import { StatIllustration, type StatIllustrationKind } from "./stat-illustrations";
import { st } from "./home-styles";

const AnimatedPath = Animated.createAnimatedComponent(Path);
const NOMINAL_BATTERY_CAPACITY_WH = 768;

function formatWeatherDate(date: string): string {
  const match = date.match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (!match) return "Today";
  const month = Number(match[1]);
  const day = Number(match[2]);
  const monthName = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ][month - 1];
  return monthName ? `Today · ${monthName} ${day}` : "Today";
}

function formatLocationDateTime(timestamp: number, timeZone: string | null) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function formatLocationTime(timestamp: number, timeZone: string | null) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  }
}

function solarMinutes(value: string | null): number | null {
  const match = value?.match(/T(\d{2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

function formatSolarTime(value: string | null): string {
  const minutes = solarMinutes(value);
  if (minutes === null) return "—";
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function formatTelemetryValue(value: number | null, decimals: number): string {
  const safeValue =
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  return safeValue.toFixed(decimals);
}

function formatSolarNoon(sunriseTime: string | null, sunsetTime: string | null) {
  const sunrise = solarMinutes(sunriseTime);
  const sunset = solarMinutes(sunsetTime);
  if (sunrise === null || sunset === null) return "—";
  const noonMinutes = Math.floor((sunrise + sunset) / 2);
  const hours = Math.floor(noonMinutes / 60);
  return `${hours % 12 || 12}:${String(noonMinutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

const SKY_OPTIONS: { kind: SkyKind; icon: IoniconName }[] = [
  { kind: "sunny", icon: "sunny-outline" },
  { kind: "rainy", icon: "rainy-outline" },
  { kind: "breezy", icon: "leaf-outline" },
];

const HOLIDAY_ICONS: Record<HolidayKind, IoniconName> = {
  christmas: "snow-outline",
  newyear: "sparkles-outline",
  valentines: "heart-outline",
  halloween: "skull-outline",
};

function skyIcon(sky: SkyKind, isDay: boolean): IoniconName {
  if (sky === "rainy") return "rainy-outline";
  if (sky === "breezy") return "leaf-outline";
  return isDay ? "sunny-outline" : "moon-outline";
}

export function WeatherWidget({
  weather,
  c,
  skyPreview,
  onSkyPreviewChange,
  holidayPreview,
  onHolidayPreviewChange,
  autoHoliday,
  currentTimeMs,
  holidayThemeEnabled,
}: {
  weather:
    | {
        status: "loading";
        isRefreshing: boolean;
        refresh: () => Promise<void>;
      }
    | {
        status: "ready";
        report: LocatedDashboardWeatherReport;
        isRefreshing: boolean;
        refresh: () => Promise<void>;
      }
    | {
        status: "error";
        message: string;
        isRefreshing: boolean;
        refresh: () => Promise<void>;
      };
  c: ThemeColors;
  skyPreview: SkyKind | null;
  onSkyPreviewChange: (sky: SkyKind | null) => void;
  /** null = follow the calendar, "off" = no decorations, otherwise a preview. */
  holidayPreview: HolidayKind | "off" | null;
  onHolidayPreviewChange: (holiday: HolidayKind | "off" | null) => void;
  autoHoliday: HolidayKind | null;
  currentTimeMs: number;
  holidayThemeEnabled: boolean;
}) {
  const [isOpen, setIsOpen] = React.useState(false);
  const report = weather.status === "ready" ? weather.report : null;
  const activeSky: SkyKind | null = skyPreview ?? report?.sky ?? null;
  const solarClock = report
    ? getSolarClockState(
        currentTimeMs,
        report.timeZone,
        report.sunriseTime,
        report.sunsetTime,
        report.isDay,
      )
    : null;

  const renderChip = (
    key: string,
    label: string,
    icon: IoniconName,
    selected: boolean,
    onPress: () => void,
    kind: "sky" | "theme" = "sky",
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={kind === "sky" ? `${label} sky` : `${label} theme`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: scale(3),
        paddingHorizontal: scale(7),
        paddingVertical: scale(4),
        borderRadius: scale(10),
        borderWidth: 1,
        borderColor: selected ? c.orange : c.line,
        backgroundColor: selected ? c.orange : "transparent",
      }}
    >
      <Ionicons
        name={icon}
        size={scale(11)}
        color={selected ? "#FFFFFF" : c.muted}
      />
      <Text
        style={{
          color: selected ? "#FFFFFF" : c.text,
          fontSize: scale(9),
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: "42%",
        height: scale(38),
        zIndex: 20,
      }}
    >
      <Pressable
        onPress={() => setIsOpen((open) => !open)}
        style={{
          position: "absolute",
          left: scale(4),
          top: 0,
          width: scale(38),
          height: scale(38),
          borderRadius: scale(19),
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: skyPreview ? c.orange : c.line,
          backgroundColor: c.surface,
          shadowColor: "#000000",
          shadowOpacity: 0.16,
          shadowRadius: scale(6),
          shadowOffset: { width: 0, height: 2 },
          elevation: 5,
        }}
        accessibilityRole="button"
        accessibilityLabel="Toggle today's weather"
        accessibilityState={{ expanded: isOpen }}
      >
        {weather.status === "loading" || weather.isRefreshing ? (
          <ActivityIndicator size="small" color={c.orange} />
        ) : (
          <Ionicons
            name={
              weather.status === "error" || !activeSky
                ? "location-outline"
                : skyIcon(activeSky, solarClock?.isDay ?? report?.isDay ?? true)
            }
            size={scale(20)}
            color={c.orange}
          />
        )}
      </Pressable>
      {isOpen ? (
        <View
          style={{
            position: "absolute",
            left: scale(46),
            right: scale(4),
            top: -scale(22),
            paddingHorizontal: scale(10),
            paddingVertical: scale(9),
            borderRadius: scale(12),
            borderWidth: 1,
            borderColor: c.line,
            backgroundColor: c.surface,
            shadowColor: "#000000",
            shadowOpacity: 0.18,
            shadowRadius: scale(8),
            shadowOffset: { width: 0, height: 3 },
            elevation: 7,
          }}
          accessibilityLabel="Today's local weather forecast"
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: scale(6),
            }}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{ color: c.text, fontSize: scale(10), fontWeight: "700" }}
              >
                {report ? report.locationLabel : "Finding your location…"}
              </Text>
              <Text
                numberOfLines={1}
                style={{ color: c.muted, fontSize: scale(8), marginTop: scale(1) }}
              >
                {report
                  ? `${formatWeatherDate(report.date)} · ${report.currentCondition}`
                  : "Today's weather"}
              </Text>
            </View>
            <Pressable
              onPress={() => void weather.refresh()}
              hitSlop={6}
              disabled={weather.status === "loading" || weather.isRefreshing}
              accessibilityRole="button"
              accessibilityLabel={
                weather.status === "error"
                  ? "Retry weather forecast"
                  : "Refresh weather forecast"
              }
            >
              <Ionicons name="refresh" size={scale(14)} color={c.orange} />
            </Pressable>
          </View>
          {report ? (
            <>
              <Text
                style={{ color: c.muted, fontSize: scale(9), marginTop: scale(3) }}
              >
                {Math.round(report.currentTemperatureC)}°C now · Low{" "}
                {Math.round(report.minimumTemperatureC)}° / High{" "}
                {Math.round(report.maximumTemperatureC)}°
              </Text>
              <Text
                style={{ color: c.muted, fontSize: scale(9), marginTop: scale(2) }}
              >
                Now: {formatLocationDateTime(currentTimeMs, report.timeZone)} ·{" "}
                {solarClock?.isDay ? "Daylight" : "Night"} · Moon{" "}
                {getMoonPhaseLabel(currentTimeMs)}
              </Text>
              <Text
                style={{ color: c.muted, fontSize: scale(9), marginTop: scale(2) }}
              >
                Sunrise {formatSolarTime(report.sunriseTime)} · Solar noon{" "}
                {formatSolarNoon(report.sunriseTime, report.sunsetTime)} ·
                Sunset {formatSolarTime(report.sunsetTime)}
              </Text>
              <Text
                style={{ color: c.muted, fontSize: scale(9), marginTop: scale(2) }}
              >
                Now:{" "}
                {report.isRainy
                  ? `${rainIntensityLabel(report.rainIntensity)} (${report.rainRateMmH.toFixed(1)} mm/h)`
                  : report.rainStartingSoon
                    ? "Rain starting soon"
                    : "No rain"}{" "}
                · {report.precipitationNowPct}% this hour · Wind{" "}
                {Math.round(report.windSpeedKmh)} km/h (gusts{" "}
                {Math.round(report.windGustKmh)})
              </Text>
              <Text
                style={{ color: c.muted, fontSize: scale(9), marginTop: scale(2) }}
              >
                Today: {report.forecastCondition} ·{" "}
                {report.precipitationProbability}% chance of rain · Humidity{" "}
                {Math.round(report.humidityPct)}% · Feels{" "}
                {Math.round(report.feelsLikeC)}°
              </Text>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: scale(5),
                  marginTop: scale(8),
                }}
              >
                {renderChip(
                  "live",
                  "Live",
                  "locate-outline",
                  skyPreview === null,
                  () => onSkyPreviewChange(null),
                )}
                {SKY_OPTIONS.map(({ kind, icon }) =>
                  renderChip(
                    kind,
                    skyLabel(kind),
                    icon,
                    skyPreview === kind,
                    () => onSkyPreviewChange(skyPreview === kind ? null : kind),
                  ),
                )}
              </View>
              <Text
                style={{ color: c.muted, fontSize: scale(8), marginTop: scale(5) }}
              >
                {skyPreview
                  ? `Previewing a ${skyLabel(skyPreview).toLowerCase()} sky. Tap Live to return to the forecast.`
                  : `Showing today's forecast: ${skyLabel(report.sky).toLowerCase()}. Tap a sky to preview it.`}
              </Text>
              {holidayThemeEnabled ? <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: scale(5),
                  marginTop: scale(8),
                }}
              >
                {renderChip(
                  "holiday-auto",
                  "Auto",
                  "calendar-outline",
                  holidayPreview === null,
                  () => onHolidayPreviewChange(null),
                  "theme",
                )}
                {HOLIDAYS.map(({ kind, label }) =>
                  renderChip(
                    `holiday-${kind}`,
                    label,
                    HOLIDAY_ICONS[kind],
                    holidayPreview === kind,
                    () =>
                      onHolidayPreviewChange(
                        holidayPreview === kind ? null : kind,
                      ),
                    "theme",
                  ),
                )}
                {renderChip(
                  "holiday-off",
                  "Off",
                  "close-circle-outline",
                  holidayPreview === "off",
                  () =>
                    onHolidayPreviewChange(
                      holidayPreview === "off" ? null : "off",
                    ),
                  "theme",
                )}
              </View> : null}
              <Text
                style={{ color: c.muted, fontSize: scale(8), marginTop: scale(5) }}
              >
                {!holidayThemeEnabled
                  ? "Enable Holiday theme in Preferences to show seasonal decorations."
                  : holidayPreview === "off"
                  ? "Holiday theme is off."
                  : holidayPreview
                    ? `Previewing the ${holidayLabel(holidayPreview)} theme. Tap Auto to follow the calendar.`
                    : autoHoliday
                      ? `${holidayLabel(autoHoliday)} theme is on (by date).`
                      : "No holiday today. Tap a theme to preview it."}
              </Text>
            </>
          ) : (
            <Text
              style={{ color: c.muted, fontSize: scale(9), marginTop: scale(3) }}
            >
              {weather.status === "loading"
                ? "Loading local forecast…"
                : weather.status === "error"
                  ? weather.message
                  : ""}
            </Text>
          )}
          {report ? (
            <Pressable
              onPress={() => {
                void Linking.openURL("https://open-meteo.com/en/licence").catch(
                  (error) =>
                    console.warn(
                      "[dashboard] Could not open weather data attribution",
                      error,
                    ),
                );
              }}
              accessibilityRole="link"
              accessibilityLabel="Weather data attribution and CC BY 4.0 license"
              hitSlop={4}
            >
              <Text
                style={{
                  color: c.muted,
                  fontSize: scale(8),
                  marginTop: scale(3),
                  textDecorationLine: "underline",
                }}
              >
                Weather by Open-Meteo · CC BY 4.0
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function EnterView({
  delay,
  style,
  children,
}: {
  delay?: number;
  style?: object;
  children: React.ReactNode;
}) {
  return <View style={style}>{children}</View>;
}
export type ConsumptionRange = "today" | "7days" | "month";
export type ConsumptionEntry = {
  label: string;
  kwh: number;
  dynamoKwh: number;
  piezoKwh: number;
  comparison: string;
  delta: string;
  detail: string;
  deltaLabel: string;
};
export type Stat = {
  label: string;
  value: number | string;
  decimals?: number;
  unit: string;
};
type Props = {
  c: ThemeColors;
  mode: Mode;
  usingGrid: boolean;
  powerMode: PowerOverride;
  isActive: boolean;
  isLoading: boolean;
  isTestMode?: boolean;
  activeAccent: string;
  activeOrangeDark: string;
  batteryPct: number | null;
  todayTileGenerationWh: number;
  displayVoltage: string;
  batteryVoltage: number | null;
  batteryCurrent: number | null;
  batteryPower: number | null;
  gridVoltage: number | null;
  gridCurrent: number | null;
  gridPower: number | null;
  gridEnergyKwh: number | null;
  deviceStatus: "Connecting..." | "Online" | "Offline";
  batteryCardInk: string;
  batteryCardMutedInk: string;
  statsPop: Animated.Value;
  graphProgress: Animated.Value;
  consumptionRange: ConsumptionRange;
  consumptionData: Record<ConsumptionRange, ConsumptionEntry>;
  selectedConsumption: ConsumptionEntry;
  generationTrend: number[];
  energyUnit: "Wh" | "kWh";
  setEnergyUnit: (unit: "Wh" | "kWh") => void;
  setConsumptionRange: (range: ConsumptionRange) => void;
  rangeMenuOpen: boolean;
  setRangeMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  stats: Stat[];
  openOverrides: () => void;
  installedTileCount?: number;
  tilePlacements?: TilePlacement[];
  tileGridDimensions?: TileGridDimensions;
  detectedTileCount?: number;
  offlineTileIndexes?: number[];
  footsteps?: number;
  activeTile?: number | null;
  onOpenHeatmap?: () => void;
  zones?: DashboardZone[];
  onZoneToggle?: (zoneId: string) => void | Promise<void>;
  smokeDetected?: boolean;
};
export function DashboardStats({
  c,
  mode,
  usingGrid,
  powerMode,
  isActive,
  isLoading,
  isTestMode = false,
  activeAccent,
  activeOrangeDark,
  batteryPct,
  todayTileGenerationWh,
  displayVoltage,
  batteryVoltage,
  batteryCurrent,
  batteryPower,
  gridVoltage,
  gridCurrent,
  gridPower,
  gridEnergyKwh,
  deviceStatus,
  batteryCardInk,
  batteryCardMutedInk,
  statsPop,
  graphProgress,
  consumptionRange,
  consumptionData,
  selectedConsumption,
  generationTrend,
  energyUnit,
  setEnergyUnit,
  setConsumptionRange,
  rangeMenuOpen,
  setRangeMenuOpen,
  stats,
  openOverrides,
  installedTileCount = 0,
  tilePlacements = [],
  tileGridDimensions,
  detectedTileCount = installedTileCount,
  offlineTileIndexes = [],
  footsteps = 0,
  activeTile = null,
  onOpenHeatmap,
  zones = [],
  onZoneToggle,
  smokeDetected = false,
}: Props) {
  const { holidayThemeEnabled } = useTheme();
  const batteryConsumptionActive = powerMode === "battery";
  const hasActiveConsumptionSource =
    powerMode === "battery" || powerMode === "grid";
  const consumptionVoltage = batteryConsumptionActive
    ? batteryVoltage
    : powerMode === "grid"
      ? gridVoltage
      : null;
  const consumptionCurrent = batteryConsumptionActive
    ? batteryCurrent
    : powerMode === "grid"
      ? gridCurrent
      : null;
  const consumptionPower = batteryConsumptionActive
    ? batteryPower
    : powerMode === "grid"
      ? gridPower
      : null;
  const consumptionEnergy = hasActiveConsumptionSource ? gridEnergyKwh : null;
  const displayedGeneration =
    energyUnit === "Wh"
      ? selectedConsumption.kwh * 1000
      : selectedConsumption.kwh;
  const generationDecimals = energyUnit === "Wh" ? 2 : 6;
  const weather = useDashboardWeather();
  const [weatherClockMs, setWeatherClockMs] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setWeatherClockMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // null = follow the live forecast; otherwise the sky the user is previewing
  const [skyPreview, setSkyPreview] = React.useState<SkyKind | null>(null);
  const liveReport = weather.status === "ready" ? weather.report : null;
  const activeSky = skyPreview ?? liveReport?.sky ?? null;
  // null = follow the calendar, "off" = hide it, otherwise a previewed theme
  const [holidayPreview, setHolidayPreview] = React.useState<
    HolidayKind | "off" | null
  >(null);
  const autoHoliday = getActiveHoliday(
    weatherClockMs,
    liveReport?.timeZone ?? null,
  );
  const activeHoliday = holidayThemeEnabled
    ? holidayPreview === "off"
      ? null
      : (holidayPreview ?? autoHoliday)
    : null;
  const solarClock = liveReport
    ? getSolarClockState(
        weatherClockMs,
        liveReport.timeZone,
        liveReport.sunriseTime,
        liveReport.sunsetTime,
        liveReport.isDay,
      )
    : null;
  // stable callback so the memoised 3D scene is not re-rendered on every packet
  const zonesRef = React.useRef(zones);
  zonesRef.current = zones;
  const zoneToggleRef = React.useRef(onZoneToggle);
  zoneToggleRef.current = onZoneToggle;
  const onToggleRoom = React.useCallback((index: number) => {
    const zone = zonesRef.current[index];
    if (zone) return zoneToggleRef.current?.(zone.id);
  }, []);
  const maxGeneration = Math.max(...generationTrend, 0);
  const generationPoints = generationTrend.map((value, index) => {
    const x =
      generationTrend.length > 1
        ? (index * 320) / (generationTrend.length - 1)
        : 160;
    const y = maxGeneration > 0 ? 70 - (value / maxGeneration) * 60 : 70;
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const generationLine = generationPoints.length
    ? generationPoints.join(" ")
    : "M0 70 L320 70";
  const generationArea = `${generationLine} L320 78 L0 78 Z`;
  const generationAxisLabels =
    consumptionRange === "today"
      ? ["12 AM", "6 AM", "12 PM", "6 PM", "11 PM"]
      : ["6 days ago", "4 days ago", "2 days ago", "today"];
  const isShutdown = powerMode === "shutdown";
  const isBatteryMode = powerMode === "battery";
  const isDeviceOffline = deviceStatus === "Offline";
  const hasBatteryReading =
    typeof batteryPct === "number" && Number.isFinite(batteryPct);
  const safeBatteryPct = hasBatteryReading
    ? Math.min(100, Math.max(0, batteryPct))
    : 0;
  const estimatedFootstepPct =
    (Math.max(0, todayTileGenerationWh) / NOMINAL_BATTERY_CAPACITY_WH) * 100;
  const batteryPctWithFootstepEstimate = hasBatteryReading
    ? Math.min(
        100,
        safeBatteryPct + (isTestMode ? 0 : estimatedFootstepPct),
      )
    : null;
  const batteryDisplayDecimals = 3;
  const voltageNumber = Number(displayVoltage);
  const safeVoltage = Number.isFinite(voltageNumber)
    ? voltageNumber.toFixed(2)
    : "0.00";
  const activeModeColor = isShutdown
    ? c.danger
    : usingGrid
      ? c.gridGreen
      : c.orange;
  const activeModeTint = `${activeModeColor}14`;
  return (
    <>
      <EnterView delay={90} style={st.statsSection}>
        <TourSpot id="simulation">
          <Animated.View
            style={[
              st.statsPop,
              {
                opacity: statsPop,
                transform: [
                  {
                    scale: statsPop.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.94, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            {isLoading ? (
              <TileLoader label="Loading dashboard data..." size="sm" />
            ) : (
              <>
                <View style={st.hsLegendRow}>
                  <View style={st.hsLegendLeft}>
                    <Text style={[st.hsLegendText, { color: c.muted }]}>
                      less
                    </Text>
                    <View
                      style={[st.hsLegendSwatches, !isActive && { opacity: 0.4 }]}
                    >
                      {[0.1, 0.35, 0.6, 0.82, 0.98].map((v, i) => (
                        <View
                          key={i}
                          style={[
                            st.hsLegendSwatch,
                            { backgroundColor: getHeatmapTileColor(v) },
                          ]}
                        />
                      ))}
                    </View>
                    <Text style={[st.hsLegendText, { color: c.muted }]}>
                      more
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <TourSpot id="full-heatmap" style={{ alignSelf: "flex-end" }}>
                      <Pressable
                        onPress={onOpenHeatmap}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="Full heatmap"
                        style={st.hsLink}
                      >
                        <Text style={[st.hsLinkText, { color: activeOrangeDark }]}>
                          Full heatmap
                        </Text>
                        <Ionicons
                          name="chevron-forward"
                          size={scale(11)}
                          color={activeOrangeDark}
                        />
                      </Pressable>
                    </TourSpot>
                    {liveReport ? (
                      <Text
                        numberOfLines={1}
                        style={{
                          color: c.muted,
                          fontSize: scale(7),
                          marginTop: scale(1),
                          textAlign: "right",
                        }}
                      >
                        {formatLocationTime(
                          weatherClockMs,
                          liveReport.timeZone,
                        )}{" "}
                        · {solarClock?.isDay ? "Daylight" : "Night"}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View style={{ position: "relative" }}>
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      top: scale(8),
                      right: scale(8),
                      zIndex: 2,
                    }}
                  >
                    <Text
                      style={{
                        color: c.muted,
                        fontSize: scale(8),
                        fontFamily: fonts.semibold,
                      }}
                    >
                      DETECTED {detectedTileCount} / {installedTileCount}
                    </Text>
                  </View>
                  <TileHeatScene
                    mode={mode}
                    isActive={isActive}
                    deviceStatus={deviceStatus}
                    installedTileCount={installedTileCount}
                    tilePlacements={tilePlacements}
                    tileGridDimensions={tileGridDimensions}
                    offlineTileIndexes={offlineTileIndexes}
                    footsteps={footsteps}
                    batteryPct={batteryPct}
                    activeTile={activeTile}
                    bulbs={zones.map((zone) => isActive && zone.on)}
                    roomNames={zones.map((zone) => zone.name)}
                    roomSites={zones.map((zone) => zone.site)}
                    powerMode={powerMode}
                    gridVoltage={gridVoltage}
                    gridPower={gridPower}
                    holiday={activeHoliday}
                    onToggleRoom={onToggleRoom}
                    roomSwitchDisabled={smokeDetected || deviceStatus !== "Online"}
                  />
                  {/* light, see-through weather over the scene; touches pass through */}
                  <WeatherSky
                    sky={activeSky}
                    dark={mode === "dark"}
                    isDay={solarClock?.isDay ?? liveReport?.isDay ?? true}
                    dayProgress={solarClock?.dayProgress ?? 0.85}
                    nightProgress={solarClock?.nightProgress ?? 0.15}
                    moonPhase={getMoonPhaseFraction(weatherClockMs)}
                    cloudCoverPct={liveReport?.cloudCoverPct ?? 0}
                    windSpeedKmh={
                      skyPreview === "breezy"
                        ? Math.max(liveReport?.windSpeedKmh ?? 0, 28)
                        : (liveReport?.windSpeedKmh ?? 0)
                    }
                    rainChancePct={
                      skyPreview === "rainy"
                        ? Math.max(liveReport?.precipitationProbability ?? 0, 70)
                        : (liveReport?.precipitationProbability ?? 60)
                    }
                    rainIntensity={liveReport?.rainIntensity}
                    stormy={
                      activeSky === "rainy" && (liveReport?.isThunderstorm ?? false)
                    }
                    holiday={activeHoliday}
                  />
                  <WeatherWidget
                    weather={weather}
                    c={c}
                    skyPreview={skyPreview}
                    onSkyPreviewChange={setSkyPreview}
                    holidayPreview={holidayPreview}
                    onHolidayPreviewChange={setHolidayPreview}
                    autoHoliday={autoHoliday}
                    currentTimeMs={weatherClockMs}
                    holidayThemeEnabled={holidayThemeEnabled}
                  />
                </View>
                <View style={st.hsTop}>
                  <View style={st.hsTopData}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: scale(8),
                      }}
                    >
                      <StatIllustration
                        kind="generation"
                        size={scale(44)}
                        live={isActive}
                        dark={mode === "dark"}
                        uid="hs-generation"
                      />
                      <View style={{ flexShrink: 1 }}>
                    <Text style={[st.hsEyebrow, { color: c.text }]}>
                      {selectedConsumption.label}&apos;s generation
                    </Text>
                    <View style={st.hsKwhRow}>
                      <Text style={[st.hsKwh, { color: c.text }]}>
                        {isActive
                          ? formatTelemetryValue(
                              displayedGeneration,
                              generationDecimals,
                            )
                          : formatTelemetryValue(0, generationDecimals)}
                      </Text>
                      <Text style={[st.hsKwhUnit, { color: c.text }]}>
                        {energyUnit}
                      </Text>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: c.muted,
                        fontSize: scale(8),
                        marginTop: scale(2),
                      }}
                    >
                      Dynamo{" "}
                      {formatTelemetryValue(
                        isActive
                          ? energyUnit === "Wh"
                            ? selectedConsumption.dynamoKwh * 1000
                            : selectedConsumption.dynamoKwh
                          : 0,
                        energyUnit === "Wh" ? 3 : 6,
                      )}{" "}
                      {energyUnit} · Piezo{" "}
                      {formatTelemetryValue(
                        isActive ? selectedConsumption.piezoKwh * 1_000_000 : 0,
                        3,
                      )}{" "}
                      mWh
                    </Text>
                      </View>
                    </View>
                  </View>
                  {isBatteryMode && (
                    <View style={[st.hsBattery, !isActive && { opacity: 0.5 }]}>
                      <Ionicons
                        name="battery-charging"
                        size={scale(14)}
                        color={c.muted}
                      />
                      <View>
                        <Text style={[st.hsBatteryValue, { color: c.text }]}>
                          {batteryPctWithFootstepEstimate !== null
                            ? `${batteryPctWithFootstepEstimate.toFixed(batteryDisplayDecimals)}%`
                            : "--%"}
                        </Text>
                      </View>
                    </View>
                  )}
                </View>

                <View style={[st.hsTiles, { borderTopColor: c.line }]}>
                  {stats.map((s, i) => {
                    const kind = (
                      {
                        Voltage: "voltage",
                        Power: "power",
                        Footsteps: "footsteps",
                      } as const
                    )[s.label as "Voltage" | "Power" | "Footsteps"] as StatIllustrationKind;
                    return (
                      <View
                        key={s.label}
                        style={[
                          st.hsTile,
                          i > 0 && [
                            st.hsTileDivider,
                            { borderLeftColor: c.line },
                          ],
                        ]}
                      >
                        <StatIllustration
                          kind={kind}
                          size={scale(38)}
                          value={Number(s.value)}
                          live={isActive}
                          dark={mode === "dark"}
                          uid={`hs-${kind}`}
                        />
                        <View style={st.hsTileValueRow}>
                          <Text
                            style={[st.hsTileValue, { color: c.text }]}
                            numberOfLines={1}
                          >
                            {s.value}
                          </Text>
                          <Text style={[st.hsTileUnit, { color: c.muted }]}>
                            {s.unit}
                          </Text>
                        </View>
                        <Text style={[st.hsTileLabel, { color: c.muted }]}>
                          {s.label}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </>
            )}
          </Animated.View>
        </TourSpot>
      </EnterView>

      <TourSpot id="power-mode">
        <EnterView delay={120} style={st.dashboardCard}>
          <Pressable
            onPress={openOverrides}
            accessibilityRole="button"
            accessibilityLabel="battery percentage — open quick overrides"
            style={({ pressed }) => [
              pressed && { opacity: 0.96, transform: [{ scale: 0.995 }] },
            ]}
          >
            <Card
              mode={mode}
              style={[
                st.batteryCard,
                {
                  backgroundColor: activeModeTint,
                  borderColor: activeModeColor,
                  borderWidth: StyleSheet.hairlineWidth,
                },
              ]}
            >
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: scale(4),
                  top: 0,
                  bottom: 0,
                  width: scale(92),
                }}
                accessibilityRole="image"
                accessibilityLabel={
                  isDeviceOffline
                    ? "Hub offline, last reported power mode"
                    : isShutdown
                      ? "Power mode: shutdown"
                      : usingGrid
                        ? "Power mode: grid"
                        : "Power mode: battery"
                }
              >
                <PowerModeIcon3D
                  mode={isShutdown ? "shutdown" : usingGrid ? "grid" : "battery"}
                  offline={isDeviceOffline}
                  batteryPct={batteryPct}
                  dark={mode === "dark"}
                  uid="pmi"
                />
              </View>
              <View style={{ marginLeft: scale(92) }}>
              <View style={st.batteryCardHeader}>
                <View style={st.batteryCardIdentity}>
                  <View>
                    <Text
                      style={[
                        st.batteryCardEyebrow,
                        {
                          color: batteryCardMutedInk,
                        },
                      ]}
                    >
                      {isDeviceOffline
                        ? isShutdown
                          ? "LAST MODE: SHUTDOWN"
                          : usingGrid
                            ? "LAST MODE: GRID"
                            : "LAST MODE: BATTERY"
                        : isShutdown
                          ? "SYSTEM SHUTDOWN"
                          : usingGrid
                            ? "CURRENTLY USING GRID"
                            : "CURRENTLY USING BATTERY"}
                    </Text>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: scale(4),
                        marginTop: scale(2),
                      }}
                    >
                      <LiveDot
                        color={
                          deviceStatus === "Online"
                            ? c.ok
                            : deviceStatus === "Offline"
                              ? c.danger
                              : c.muted
                        }
                      />
                      <Text
                        style={{
                          fontSize: scale(8),
                          fontFamily: fonts.medium,
                          color: c.muted,
                        }}
                      >
                        {deviceStatus === "Online"
                          ? "hardware online"
                          : deviceStatus === "Offline"
                            ? "hardware offline"
                            : "checking hardware"}
                      </Text>
                    </View>
                  </View>
                </View>
                <View style={st.batteryCardIndicator}>
                  {isBatteryMode && (
                    <>
                      <View style={st.batteryCardValueRow}>
                        <Text
                          style={[
                            st.batteryCardValue,
                            { color: batteryCardInk },
                          ]}
                        >
                          {batteryPctWithFootstepEstimate?.toFixed(batteryDisplayDecimals) ?? "--"}
                        </Text>
                        <Text
                          style={[
                            st.batteryCardUnit,
                            { color: batteryCardInk },
                          ]}
                        >
                          %
                        </Text>
                      </View>
                      <Text
                        numberOfLines={1}
                        accessibilityLabel={
                          batteryPctWithFootstepEstimate === null
                            ? `Battery reading unavailable. Estimated footstep generation today is ${estimatedFootstepPct.toFixed(2)} percent of battery capacity.`
                            : isTestMode
                              ? `Battery charge is ${batteryPctWithFootstepEstimate.toFixed(3)} percent after generation and room energy use.`
                              : `Battery reading plus estimated footstep generation today is ${batteryPctWithFootstepEstimate.toFixed(2)} percent. Footstep generation is estimated at ${estimatedFootstepPct.toFixed(2)} percent of battery capacity.`
                        }
                        style={{
                          color: batteryCardMutedInk,
                          fontSize: scale(7),
                          fontFamily: fonts.medium,
                          marginTop: scale(2),
                          textAlign: "right",
                        }}
                      >
                        {isTestMode
                          ? "Charge reflects step generation and room use."
                          : `Steps today +${estimatedFootstepPct.toFixed(2)}% est.`}
                      </Text>
                    </>
                  )}
                  <Text
                    style={{
                      color: batteryCardMutedInk,
                      fontSize: scale(8),
                      fontFamily: fonts.medium,
                      marginTop: scale(3),
                      textAlign: "right",
                    }}
                  >
                    {safeVoltage} V
                  </Text>
                </View>
              </View>
              {isDeviceOffline ? (
                <View
                  style={[st.batteryGridBanner, { backgroundColor: c.danger }]}
                  accessibilityRole="text"
                  accessibilityLabel="Hub offline. The displayed power mode is the last reported mode."
                >
                  <Ionicons
                    name="cloud-offline-outline"
                    size={scale(13)}
                    color="#FFFFFF"
                  />
                  <Text style={st.batteryGridBannerText}>
                    HUB OFFLINE — mode shown is last reported
                  </Text>
                </View>
              ) : usingGrid ? (
                <View style={st.batteryGridBanner}>
                  <Ionicons name="flash" size={scale(12)} color="#FFFFFF" />
                  <Text style={st.batteryGridBannerText}>
                    Using Grid — Battery on Standby
                  </Text>
                  <Ionicons
                    name="chevron-forward"
                    size={scale(12)}
                    color="#FFFFFF"
                  />
                </View>
              ) : isShutdown ? (
                <View
                  style={[st.batteryGridBanner, { backgroundColor: "#DC2626" }]}
                  accessibilityRole="text"
                  accessibilityLabel="Device power outputs are shut down"
                >
                  <Ionicons name="power" size={scale(12)} color="#FFFFFF" />
                  <Text style={st.batteryGridBannerText}>
                    Shutdown — Grid and Battery Outputs Off
                  </Text>
                </View>
              ) : null}
              <Text
                style={[
                  st.batteryCardDescription,
                  {
                    color: isDeviceOffline
                      ? c.danger
                      : isShutdown
                        ? "#DC2626"
                        : usingGrid
                          ? c.muted
                          : batteryCardMutedInk,
                  },
                ]}
              >
                {isDeviceOffline
                  ? "The hub is offline. The power mode shown above may be outdated."
                  : isShutdown
                    ? "Power outputs are disabled. Tap to choose Grid or Battery."
                    : usingGrid
                      ? "Normally open logic: grid is active by default. Tap to change."
                      : batteryPct !== null
                        ? `live telemetry: 4s lifepo4 bank detected at ${safeBatteryPct.toFixed(1)}% (${safeVoltage}v)`
                        : "Awaiting hardware telemetry to detect battery..."}
              </Text>
              </View>
            </Card>
          </Pressable>
        </EnterView>
      </TourSpot>

      <TourSpot id="grid-consumption">
        <EnterView delay={150} style={st.dashboardCard}>
          <View style={st.sectionTitleRow}>
            <Ionicons name="speedometer" size={scale(15)} color={activeAccent} />
            <Text style={[st.sectionTitle, { color: c.text }]}>
              {batteryConsumptionActive
                ? "live battery consumption"
                : powerMode === "grid"
                  ? "live grid consumption"
                  : "live consumption"}
            </Text>
          </View>
          {/* Four separate colour-coded cards, 2 rows x 2 columns. */}
          <View style={{ gap: scale(9) }}>
            {[
              [
                { label: "Voltage", value: formatTelemetryValue(consumptionVoltage, 1), unit: "V", kind: "voltage" as const, raw: consumptionVoltage },
                { label: "Current", value: formatTelemetryValue(consumptionCurrent, 3), unit: "A", kind: "current" as const, raw: consumptionCurrent },
              ],
              [
                { label: "Power", value: formatTelemetryValue(consumptionPower, 1), unit: "W", kind: "power" as const, raw: consumptionPower },
                { label: "Energy", value: formatTelemetryValue(consumptionEnergy, 3), unit: "kWh", kind: "energy" as const, raw: consumptionEnergy },
              ],
            ].map((pair, rowIndex) => (
              <View key={rowIndex} style={{ flexDirection: "row", gap: scale(9) }}>
                {pair.map((metric) => {
                  const live = deviceStatus === "Online";
                  const tone = METRIC_ACCENT[metric.kind];
                  return (
                    <View
                      key={metric.label}
                      style={{
                        flex: 1,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: scale(4),
                        minHeight: scale(84),
                        borderRadius: 0,
                        backgroundColor: mode === "dark" ? c.surface : "#FFFFFF",
                        borderWidth: 0,
                        borderColor: "transparent",
                        shadowOpacity: 0,
                        shadowRadius: 0,
                        elevation: 0,
                        paddingVertical: scale(10),
                        paddingLeft: scale(4),
                        paddingRight: scale(10),
                      }}
                    >
                      <MetricScene3D
                        kind={metric.kind}
                        value={metric.raw}
                        live={live}
                        dark={mode === "dark"}
                        size={scale(62)}
                        uid={`gm-${metric.kind}`}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: tone,
                            fontSize: scale(8.5),
                            letterSpacing: 0.8,
                            fontFamily: fonts.extrabold,
                          }}
                        >
                          {metric.label.toUpperCase()}
                        </Text>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "baseline",
                            gap: scale(3),
                            marginTop: scale(3),
                          }}
                        >
                          <Text
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.6}
                            style={{
                              color: c.text,
                              fontSize: scale(22),
                              fontFamily: fonts.extrabold,
                              flexShrink: 1,
                            }}
                          >
                            {metric.value}
                          </Text>
                          <Text
                            style={{
                              color: c.muted,
                              fontSize: scale(9),
                              fontFamily: fonts.medium,
                            }}
                          >
                            {metric.unit}
                          </Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: scale(5),
              marginTop: scale(8),
            }}
          >
            {deviceStatus === "Online" && <LiveDot color={c.ok} />}
            <Text
              style={{
                color: c.muted,
                fontSize: scale(8),
                fontFamily: fonts.medium,
                flex: 1,
              }}
            >
              {powerMode === "shutdown"
                ? "Power is shut down · no active consumption source"
                : deviceStatus === "Online"
                ? batteryConsumptionActive
                  ? "Live battery-bus readings · energy is cumulative ATS output kWh"
                  : "Live PZEM-004T readings · energy is cumulative ATS output kWh"
                : deviceStatus === "Offline"
                  ? "Device offline · readings may be outdated"
                  : "Waiting for device telemetry"}
            </Text>
          </View>
        </EnterView>
      </TourSpot>

      <TourSpot id="consumption-graph">
        <EnterView delay={180} style={st.dashboardCard}>
          <View
            style={[
              st.sectionTitleRow,
              { justifyContent: "space-between", zIndex: 10, elevation: 10 },
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: scale(6) }}>
              <Ionicons name="analytics" size={scale(15)} color={activeAccent} />
              <Text style={[st.sectionTitle, { color: c.text }]}>
                Energy Generation
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: scale(5) }}>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="Generation energy unit"
                style={{
                  flexDirection: "row",
                  padding: scale(2),
                  borderRadius: scale(8),
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.line,
                  backgroundColor: c.surface,
                }}
              >
                {(["Wh", "kWh"] as const).map((unit) => (
                  <Pressable
                    key={unit}
                    onPress={() => setEnergyUnit(unit)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: energyUnit === unit }}
                    accessibilityLabel={`Show generation in ${unit}`}
                    style={{
                      paddingHorizontal: scale(6),
                      paddingVertical: scale(5),
                      borderRadius: scale(6),
                      backgroundColor:
                        energyUnit === unit ? activeAccent : "transparent",
                    }}
                  >
                    <Text
                      style={{
                        color: energyUnit === unit ? "#FFFFFF" : c.muted,
                        fontSize: scale(9),
                        fontFamily: fonts.semibold,
                      }}
                    >
                      {unit}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={st.statsFilterWrap}>
                <Pressable
                  onPress={() => setRangeMenuOpen((open) => !open)}
                  style={[
                    st.statsFilterButton,
                    { backgroundColor: c.surface, borderColor: c.line },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`generation date range: ${selectedConsumption.label}`}
                >
                  <Ionicons
                    name="calendar-outline"
                    size={scale(11)}
                    color={activeAccent}
                  />
                  <Text style={[st.statsFilterButtonText, { color: c.text }]}>
                    {selectedConsumption.label}
                  </Text>
                  <Ionicons
                    name={rangeMenuOpen ? "chevron-up" : "chevron-down"}
                    size={scale(10)}
                    color={c.muted}
                  />
                </Pressable>
                {rangeMenuOpen && (
                  <View
                    style={[
                      st.statsFilterMenu,
                      { backgroundColor: c.surface, borderColor: c.line },
                    ]}
                  >
                    {(
                      Object.keys(
                        consumptionData,
                      ) as (keyof typeof consumptionData)[]
                    ).map((range) => (
                      <Pressable
                        key={range}
                        onPress={() => {
                          setConsumptionRange(range);
                          setRangeMenuOpen(false);
                        }}
                        style={st.rangeOption}
                      >
                        <Text
                          style={[
                            st.rangeOptionText,
                            {
                              color:
                                range === consumptionRange
                                  ? activeAccent
                                  : c.muted,
                            },
                          ]}
                        >
                          {consumptionData[range].label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            </View>
          </View>
          <Card
            mode={mode}
            style={[
              st.balanceChartCard,
              {
                backgroundColor: c.surface,
                borderColor: c.line,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: scale(14),
                paddingVertical: scale(8),
                paddingHorizontal: scale(10),
                shadowOpacity: 0,
                elevation: 0,
              },
            ]}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: scale(6),
                }}
              >
                <MetricScene3D
                  kind="energy"
                  value={selectedConsumption.kwh}
                  live={deviceStatus === "Online"}
                  dark={mode === "dark"}
                  size={scale(60)}
                  uid="gen-kwh"
                />
                <View>
                  <View style={st.balanceChartValueRow}>
                    <CountUpText
                      value={displayedGeneration}
                      decimals={generationDecimals}
                      style={[st.balanceChartValue, { color: c.text }]}
                    />
                    <Text style={[st.balanceChartValue, { color: c.text }]}>
                      {energyUnit}
                    </Text>
                  </View>
                  <Text style={[st.balanceChartPeriod, { color: c.muted }]}>
                    {selectedConsumption.label.toLowerCase()} generation
                  </Text>
                </View>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: scale(3),
                }}
              >
                <Ionicons
                  name={
                    selectedConsumption.delta.startsWith("-")
                      ? "trending-down"
                      : "trending-up"
                  }
                  size={scale(11)}
                  color={activeAccent}
                />
                <Text
                  style={{
                    color: activeAccent,
                    fontSize: scale(9),
                    fontFamily: fonts.medium,
                  }}
                >
                  {selectedConsumption.delta}
                </Text>
              </View>
            </View>
            <View
              style={{
                aspectRatio: GENERATION_CHART_W / GENERATION_CHART_H,
                marginTop: scale(2),
              }}
            >
              <GenerationChart
                trend={generationTrend}
                unit={energyUnit}
                accent={activeAccent}
                grid={c.line}
                muted={c.muted}
                dark={mode === "dark"}
                progress={graphProgress}
                uid="gen"
              />
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingHorizontal: scale(2),
                marginTop: scale(2),
              }}
            >
              {generationAxisLabels.map((label) => (
                  <Text
                    key={label}
                    style={{
                      color: c.muted,
                      fontSize: scale(8),
                      fontFamily: fonts.medium,
                    }}
                  >
                    {label}
                  </Text>
                ))}
            </View>
          </Card>
        </EnterView>
      </TourSpot>
    </>
  );
}