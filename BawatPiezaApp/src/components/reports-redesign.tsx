import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, DeviceEventEmitter, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppText as Text } from './app-text';
import { Ionicons } from '@expo/vector-icons';

import { ScreenShell } from './screen-shell';
import { TopBar } from './top-bar';
import { Card, scale } from './glass-ui';
import { TileLoader } from './tile-loader';
import { fonts, useTheme, type ThemeColors } from '../theme';
import { supabase } from '../lib/supabase';
import { apiFetch } from '../lib/api';
import { TileHeatScene } from './home-dashboard/tile-heat-scene-adaptive';
import { WeatherSky } from './home-dashboard/weather-sky';
import { WeatherWidget } from './home-dashboard/stats-and-battery';
import {
  DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
  loadConfiguredDashboardZones,
  loadDashboardTileLayout,
  loadInstalledDashboardTileCount,
} from './home-dashboard/dashboard-scene-config';
import type {
  TileGridDimensions,
  TilePlacement,
} from '../lib/device-setup';
import type { DashboardZone } from './home-dashboard/dashboard-actions';
import { useDashboardWeather } from '../hooks/use-dashboard-weather';
import { getMoonPhaseFraction, getSolarClockState, type SkyKind } from '../lib/weather';
import { getActiveHoliday, type HolidayKind } from '../lib/holidays';
import {
  ConsumptionChart,
  KpiMeter,
  PowerMixVisual,
  ReportKpiIcon,
  type KpiKind,
} from './report-visuals';
import { ReportAIForecastSection } from './ReportAIForecastSection';
import { UtilityProviderLogo } from './utility-provider-logo';
import { UTILITY_PROVIDER_CHANGED_EVENT, formatUtilityRate } from '../lib/utility-providers';


type ReportRange = 'all' | 'day' | 'month' | 'year';
const HISTORY_HUB_STORAGE_KEY = 'bawatpieza_history_hub_id';

async function getReportsHub(): Promise<{
  hubId: string | null;
  historyOnly: boolean;
}> {
  const activeHubId = await AsyncStorage.getItem('bawatpieza_hub_id');
  if (activeHubId) return { hubId: activeHubId, historyOnly: false };
  const cachedHistoryHubId = await AsyncStorage.getItem(HISTORY_HUB_STORAGE_KEY);
  if (cachedHistoryHubId) {
    return { hubId: cachedHistoryHubId, historyOnly: true };
  }

  const token = (await supabase.auth.getSession()).data.session?.access_token;
  if (!token) return { hubId: null, historyOnly: false };
  const response = await apiFetch('/accounts/device-access', {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 6_000,
  });
  const access = await response.json().catch(() => null) as
    | {
        access_granted?: boolean;
        hub_id?: string | null;
        history_hub_id?: string | null;
        can_unlink?: boolean;
        message?: string;
      }
    | null;
  if (!response.ok) {
    throw new Error(access?.message ?? `Could not load report access (${response.status}).`);
  }
  if (!access) throw new Error('The report access response was empty.');
  if (access.access_granted && access.hub_id) {
    await AsyncStorage.setItem('bawatpieza_hub_id', access.hub_id);
    if (access.can_unlink === false) {
      await AsyncStorage.setItem('bawatpieza_shared_access', '1');
    } else {
      await AsyncStorage.removeItem('bawatpieza_shared_access');
    }
    return { hubId: access.hub_id, historyOnly: false };
  }
  if (access.history_hub_id) {
    await AsyncStorage.setItem(HISTORY_HUB_STORAGE_KEY, access.history_hub_id);
    return { hubId: access.history_hub_id, historyOnly: true };
  }
  return {
    hubId: null,
    historyOnly: true,
  };
}

type EnergyAnalytics = {
  total_consumption_kwh: number;
  battery_consumption_kwh: number;
  grid_consumption_kwh: number;
  dynamo_generated_kwh: number;
  piezo_generated_kwh: number;
  grid_offset_percent: number;
  actual_grid_bill_php: number;
  saved_bill_php: number;
  baseline_bill_without_piezo_php: number;
  breakdown: Record<string, unknown>[];
  available_years: number[];
  utility_provider_code: string | null;
  utility_provider_name: string | null;
  rate_per_kwh: number | null;
  utility_logo_url: string | null;
  utility_synced_at: string | null;
};

function formatEnergy(kwh: number, unit: 'Wh' | 'kWh'): string {
  const amount = Number.isFinite(kwh) && kwh > 0
    ? unit === 'Wh' ? kwh * 1000 : kwh
    : 0;
  const formatted = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: unit === 'Wh' ? 2 : 6,
  }).format(amount);
  return `${formatted} ${unit}`;
}

function positiveEnergyValue(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function nextDateKey(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return localDateKey(date);
}

function getReportDateRange(
  range: ReportRange,
  selectedDate: string,
  selectedMonth: number,
  selectedYear: number,
): { start: string | null; end: string | null } {
  if (range === 'day') return { start: selectedDate, end: nextDateKey(selectedDate) };
  if (range === 'month') {
    const start = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`;
    const endDate = new Date(selectedYear, selectedMonth, 1);
    return { start, end: localDateKey(endDate) };
  }
  if (range === 'year') {
    return { start: `${selectedYear}-01-01`, end: `${selectedYear + 1}-01-01` };
  }
  return { start: null, end: null };
}

type TileGenerationTotals = {
  dynamoKwh: number;
  piezoKwh: number;
};

type TileGenerationSnapshot = {
  rangeKey: string;
  totals: TileGenerationTotals;
};

type TileGenerationFailure = {
  rangeKey: string;
  message: string;
};

async function loadTileGenerationTotals(
  hubId: string,
  start: string | null,
  end: string | null,
): Promise<TileGenerationTotals> {
  const pageSize = 1000;
  const todayKey = localDateKey(new Date());
  const includesToday = (!start || start <= todayKey) && (!end || todayKey < end);
  let offset = 0;
  let dynamoWh = 0;
  let piezoWh = 0;
  let todayRollupDynamoWh = 0;
  let todayRollupPiezoWh = 0;

  while (true) {
    let query = supabase
      .from('system_energy_logs')
      .select('log_date,daily_total_dynamo_wh,daily_total_piezo_wh')
      .eq('hub_id', hubId)
      .order('log_date', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (start) query = query.gte('log_date', start);
    if (end) query = query.lt('log_date', end);

    const { data, error } = await query;
    if (error) throw error;

    for (const row of data ?? []) {
      const rowDynamoWh = positiveEnergyValue(row.daily_total_dynamo_wh);
      const rowPiezoWh = positiveEnergyValue(row.daily_total_piezo_wh);
      dynamoWh += rowDynamoWh;
      piezoWh += rowPiezoWh;
      if (row.log_date === todayKey) {
        todayRollupDynamoWh = rowDynamoWh;
        todayRollupPiezoWh = rowPiezoWh;
      }
    }

    if ((data?.length ?? 0) < pageSize) break;
    offset += pageSize;
  }

  if (includesToday) {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tomorrow = new Date(todayStart);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const { data: logs, error } = await supabase
      .from('kinetic_logs')
      .select('id,event_id,created_at,energy_j,duration_ms,piezo_power_mw')
      .eq('hub_id', hubId)
      .gte('created_at', todayStart.toISOString())
      .lt('created_at', tomorrow.toISOString())
      .order('created_at', { ascending: true })
      .limit(5000);
    if (error) throw error;

    const seenEvents = new Set<string>();
    let eventDynamoWh = 0;
    let eventPiezoWh = 0;
    for (const log of logs ?? []) {
      const eventKey = log.event_id ? `${hubId}:${log.event_id}` : String(log.id);
      if (seenEvents.has(eventKey)) continue;
      seenEvents.add(eventKey);

      if (!Number.isFinite(new Date(log.created_at).getTime())) continue;
      const energyJ = Number(log.energy_j);
      const durationMs = Number(log.duration_ms);
      const piezoPowerMw = Number(log.piezo_power_mw);
      const dynamoJ = Number.isFinite(energyJ) && energyJ > 0 && energyJ <= 6 ? energyJ : 0;
      const piezoJ =
        Number.isFinite(durationMs) &&
        durationMs > 0 &&
        Number.isFinite(piezoPowerMw) &&
        piezoPowerMw >= 0.3 &&
        piezoPowerMw <= 2
          ? (piezoPowerMw * durationMs) / 1_000_000
          : 0;
      eventDynamoWh += dynamoJ / 3600;
      eventPiezoWh += piezoJ / 3600;
    }

    dynamoWh += Math.max(0, eventDynamoWh - todayRollupDynamoWh);
    piezoWh += Math.max(0, eventPiezoWh - todayRollupPiezoWh);
  }

  return { dynamoKwh: dynamoWh / 1000, piezoKwh: piezoWh / 1000 };
}

/** Short form for tight SVG labels (full precision stays in the KPI cards). */
function formatEnergyCompact(kwh: number, unit: 'Wh' | 'kWh'): string {
  const amount = Number.isFinite(kwh) && kwh > 0 ? (unit === 'Wh' ? kwh * 1000 : kwh) : 0;
  const formatted = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: unit === 'Wh' ? (amount >= 100 ? 0 : 2) : 3,
  }).format(amount);
  return `${formatted} ${unit}`;
}

function formatTileGeneration(kwh: number, unit: 'Wh' | 'kWh'): string {
  const amount = Number.isFinite(kwh) && kwh > 0
    ? unit === 'Wh' ? kwh * 1000 : kwh
    : 0;
  const fractionDigits =
    unit === 'Wh'
      ? amount > 0 && amount < 0.01 ? 4 : 2
      : amount > 0 && amount < 0.001 ? 7 : 3;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(amount);
  return `${formatted} ${unit}`;
}

export function ReportsRedesign() {
  const { colors: c, mode, holidayThemeEnabled } = useTheme();
  const now = new Date();
  const [range, setRange] = useState<ReportRange>('all');
  const [selectedDate, setSelectedDate] = useState(localDateKey(now));
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [analytics, setAnalytics] = useState<EnergyAnalytics | null>(null);
  const [tileGenerationSnapshot, setTileGenerationSnapshot] = useState<TileGenerationSnapshot | null>(null);
  const [tileGenerationFailure, setTileGenerationFailure] = useState<TileGenerationFailure | null>(null);
  const [loading, setLoading] = useState(true);
  const [historyOnly, setHistoryOnly] = useState(false);
  const [initialAnalyticsReady, setInitialAnalyticsReady] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [energyUnit, setEnergyUnit] = useState<'Wh' | 'kWh'>('Wh');
  const [zones, setZones] = useState<DashboardZone[]>([]);
  const [installedTileCount, setInstalledTileCount] = useState(0);
  const [tilePlacements, setTilePlacements] = useState<TilePlacement[]>([]);
  const [tileGridDimensions, setTileGridDimensions] =
    useState<TileGridDimensions>({ columns: 1, rows: 1 });
  const [sceneConfigReady, setSceneConfigReady] = useState(false);
  const [weatherClockMs, setWeatherClockMs] = useState(() => Date.now());
  const [skyPreview, setSkyPreview] = useState<SkyKind | null>(null);
  const [holidayPreview, setHolidayPreview] = useState<HolidayKind | 'off' | null>(null);
  const [billInfoOpen, setBillInfoOpen] = useState(false);
  const analyticsRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const generationRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const weather = useDashboardWeather();

  useEffect(() => {
    const timer = setInterval(() => setWeatherClockMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let latestRequestId = 0;
    const loadSceneConfiguration = async () => {
      const requestId = ++latestRequestId;
      try {
        const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
        const [configuredZones, tileCount] = await Promise.all([
          loadConfiguredDashboardZones(hubId),
          loadInstalledDashboardTileCount(hubId),
        ]);
        const tileLayout = await loadDashboardTileLayout(hubId, tileCount);
        if (!cancelled && requestId === latestRequestId) {
          setZones(configuredZones);
          setInstalledTileCount(tileCount);
          setTilePlacements(tileLayout.tilePlacements);
          setTileGridDimensions(tileLayout.tileGridDimensions);
        }
      } catch (error) {
        if (!cancelled && requestId === latestRequestId) {
          console.warn('[reports] failed to load dashboard scene configuration', error);
        }
      } finally {
        if (!cancelled && requestId === latestRequestId) setSceneConfigReady(true);
      }
    };

    const subscription = DeviceEventEmitter.addListener(
      DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
      () => void loadSceneConfiguration(),
    );
    void loadSceneConfiguration();
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let requestActive = false;
    let hasLoaded = false;
    const loadAnalytics = async () => {
      if (requestActive) return;
      requestActive = true;
      if (!hasLoaded) setLoading(true);
      try {
        const { hubId, historyOnly: isHistoryOnly } = await getReportsHub();
        const token = (await supabase.auth.getSession()).data.session?.access_token;
        if (!hubId) throw new Error('No paired or archived hub is available.');
        if (!token) throw new Error('Sign in to load energy analytics.');
        if (!cancelled) setHistoryOnly(isHistoryOnly);
        const params = new URLSearchParams({ mode: range });
        if (range === 'day') params.set('date', selectedDate);
        if (range === 'month') {
          params.set('month', String(selectedMonth));
          params.set('year', String(selectedYear));
        }
        if (range === 'year') params.set('year', String(selectedYear));
        const response = await apiFetch(
          `/api/v1/telemetry/hubs/${encodeURIComponent(hubId)}/energy-analytics?${params}`,
          { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 8_000, cacheTtlMs: 0 },
        );
        const json = await response.json().catch(() => null) as
          | (Omit<
              EnergyAnalytics,
              | 'utility_provider_code'
              | 'utility_provider_name'
              | 'rate_per_kwh'
              | 'utility_logo_url'
              | 'utility_synced_at'
            > & {
              ok?: boolean;
              message?: string;
              error?: string;
              utility_provider_code?: unknown;
              utility_provider_name?: unknown;
              rate_per_kwh?: unknown;
              utility_logo_url?: unknown;
              utility_synced_at?: unknown;
              active_utility_rate?: {
                code?: unknown;
                name?: unknown;
                rate_per_kwh?: unknown;
                logo_url?: unknown;
                synced_at?: unknown;
              } | null;
            })
          | null;
        if (!response.ok) {
          throw new Error(json?.message ?? json?.error ?? `Analytics request failed (${response.status}).`);
        }
        if (!json) throw new Error('The analytics response was empty.');
        const activeRate = json.active_utility_rate;
        const rawRate = json.rate_per_kwh ?? activeRate?.rate_per_kwh;
        const parsedRate =
          typeof rawRate === 'number' || typeof rawRate === 'string'
            ? Number(rawRate)
            : Number.NaN;
        const ratePerKwh =
          Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : null;
        const readString = (value: unknown) =>
          typeof value === 'string' && value.trim() ? value : null;
        const normalizedAnalytics: EnergyAnalytics = {
          ...json,
          rate_per_kwh: ratePerKwh,
          utility_provider_code:
            readString(json.utility_provider_code) ??
            readString(activeRate?.code),
          utility_provider_name:
            readString(json.utility_provider_name) ??
            readString(activeRate?.name),
          utility_logo_url:
            readString(json.utility_logo_url) ??
            readString(activeRate?.logo_url),
          utility_synced_at:
            readString(json.utility_synced_at) ??
            readString(activeRate?.synced_at),
        };
        if (!cancelled) {
          setAnalytics(normalizedAnalytics);
          setAnalyticsError(
            ratePerKwh === null
              ? 'Energy report loaded, but the backend did not provide an active utility rate. Cost estimates are unavailable.'
              : null,
          );
        }
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error);
          setAnalyticsError(message);
          console.warn('[reports] failed to load energy analytics', error);
        }
      } finally {
        requestActive = false;
        hasLoaded = true;
        if (!cancelled) {
          setLoading(false);
          setInitialAnalyticsReady(true);
        }
      }
    };

    analyticsRefreshRef.current = loadAnalytics;
    void loadAnalytics();
    const refreshInterval = setInterval(() => void loadAnalytics(), 5_000);
    const providerSubscription = DeviceEventEmitter.addListener(
      UTILITY_PROVIDER_CHANGED_EVENT,
      () => void loadAnalytics(),
    );
    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
      providerSubscription.remove();
      if (analyticsRefreshRef.current === loadAnalytics) {
        analyticsRefreshRef.current = null;
      }
    };
  }, [range, selectedDate, selectedMonth, selectedYear]);

  useEffect(() => {
    let cancelled = false;
    let requestActive = false;
    const { start, end } = getReportDateRange(range, selectedDate, selectedMonth, selectedYear);
    const rangeKey = `${range}:${start ?? ''}:${end ?? ''}`;
    const loadDirectGeneration = async () => {
      if (requestActive) return;
      requestActive = true;
      try {
        const { hubId, historyOnly: isHistoryOnly } = await getReportsHub();
        if (!hubId) throw new Error('No paired or archived hub is available.');
        if (!cancelled) setHistoryOnly(isHistoryOnly);
        const totals = await loadTileGenerationTotals(hubId, start, end);
        if (!cancelled) {
          setTileGenerationSnapshot({ rangeKey, totals });
          setTileGenerationFailure(null);
        }
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error);
          setTileGenerationFailure({ rangeKey, message });
          console.warn('[reports] failed to load dashboard tile generation', error);
        }
      } finally {
        requestActive = false;
      }
    };

    generationRefreshRef.current = loadDirectGeneration;
    void loadDirectGeneration();
    const refreshInterval = setInterval(() => void loadDirectGeneration(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
      if (generationRefreshRef.current === loadDirectGeneration) {
        generationRefreshRef.current = null;
      }
    };
  }, [range, selectedDate, selectedMonth, selectedYear]);

  const refreshAnalytics = useCallback(async () => {
    await Promise.all([
      analyticsRefreshRef.current?.(),
      generationRefreshRef.current?.(),
    ]);
  }, []);

  // Hero header colours use the dashboard's warm ink palette in both themes.
  const heroInk = mode === 'dark' ? '#FFFFFF' : '#2B1205';
  const heroInkSoft = mode === 'dark' ? 'rgba(255,255,255,0.70)' : 'rgba(43,18,5,0.72)';
  const breakdown = analytics?.breakdown ?? [];
  const batteryKwh = analytics?.battery_consumption_kwh ?? 0;
  const gridKwh = analytics?.grid_consumption_kwh ?? 0;
  const offsetPct = Math.min(100, Math.max(0, analytics?.grid_offset_percent ?? 0));
  const totalKwh = batteryKwh + gridKwh;
  const { start: generationStart, end: generationEnd } =
    getReportDateRange(range, selectedDate, selectedMonth, selectedYear);
  const generationRangeKey = `${range}:${generationStart ?? ''}:${generationEnd ?? ''}`;
  const directGeneration = tileGenerationSnapshot?.rangeKey === generationRangeKey
    ? tileGenerationSnapshot.totals
    : null;
  const tileGenerationError = tileGenerationFailure?.rangeKey === generationRangeKey
    ? tileGenerationFailure.message
    : null;
  const dynamoKwh = directGeneration?.dynamoKwh ?? analytics?.dynamo_generated_kwh ?? 0;
  const piezoKwh = directGeneration?.piezoKwh ?? analytics?.piezo_generated_kwh ?? 0;
  const tileGenerationKwh = dynamoKwh + piezoKwh;
  const pctOf = (v: number) => (totalKwh > 0 ? `${Math.round((v / totalKwh) * 100)}% of load` : undefined);
  const batteryShare = totalKwh > 0 ? batteryKwh / totalKwh : undefined;
  const reportPowerMode = totalKwh > 0
    ? batteryKwh >= gridKwh ? 'battery' : 'grid'
    : null;
  const liveWeatherReport = weather.status === 'ready' ? weather.report : null;
  const activeSky = skyPreview ?? liveWeatherReport?.sky ?? null;
  const autoHoliday = getActiveHoliday(
    weatherClockMs,
    liveWeatherReport?.timeZone ?? null,
  );
  const activeHoliday = holidayThemeEnabled
    ? holidayPreview === 'off'
      ? null
      : holidayPreview ?? autoHoliday
    : null;
  const solarClock = liveWeatherReport
    ? getSolarClockState(
        weatherClockMs,
        liveWeatherReport.timeZone,
        liveWeatherReport.sunriseTime,
        liveWeatherReport.sunsetTime,
        liveWeatherReport.isDay,
      )
    : null;
  const hasActiveUtilityRate =
    typeof analytics?.rate_per_kwh === 'number' &&
    Number.isFinite(analytics.rate_per_kwh) &&
    analytics.rate_per_kwh > 0;
  const baselineBill = hasActiveUtilityRate
    ? analytics?.baseline_bill_without_piezo_php ?? 0
    : 0;
  const billRatio = (value: number) => (baselineBill > 0 ? value / baselineBill : 0);
  const breakdownPoints = breakdown.slice(0, 31).map((item, index) => {
      const key = String(item.date ?? item.month ?? index);
      const date = typeof item.date === 'string' ? item.date : null;
      const label =
        range === 'month' && date
          ? date.slice(-2)
          : String(item.label ?? key).slice(0, 3).toUpperCase();
      return {
        key,
        label,
        battery: positiveEnergyValue(item.battery_kwh),
        grid: positiveEnergyValue(item.grid_kwh),
      };
    });
  const chartPoints =
    range === 'all' || breakdownPoints.length === 0
      ? [{
          key: range === 'all' ? 'all' : `${range}:${selectedDate}`,
          label: range === 'day' ? selectedDate.slice(-2) : 'TOTAL',
          battery: batteryKwh,
          grid: gridKwh,
        }]
      : breakdownPoints;

  if (!initialAnalyticsReady || !sceneConfigReady) {
    return (
      <ScreenShell title="Reports" scroll={false} showNoDeviceNotice>
        <View style={styles.initialLoading}>
          <TileLoader label="Loading your energy report..." size="md" />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell showNoDeviceNotice onRefresh={refreshAnalytics}>
      {/* ============ PERIOD FILTERS + 3D ENERGY SIMULATION ============ */}
      <View style={styles.hero}>
        <TopBar gutter={0} title="Reports" glass />

        {/* Period and unit filters share a row; the date navigator sits below. */}
        <View style={styles.filterControlRow}>
          <View style={styles.periodFilter}>
            <Text style={[styles.heroPeriodLabel, { color: heroInkSoft }]}>PERIOD</Text>
            <HeroDropdown
              selected={range}
              options={[
                { key: 'all', label: 'All time' },
                { key: 'day', label: 'Daily' },
                { key: 'month', label: 'Monthly' },
                { key: 'year', label: 'Yearly' },
              ]}
              onSelect={(key) => setRange(key as ReportRange)}
              dark={mode === 'dark'}
              ink={heroInk}
              inkSoft={heroInkSoft}
            />
          </View>
          <HeroDropdown
            prefix="Unit"
            align="left"
            selected={energyUnit}
            options={[
              { key: 'Wh', label: 'Watt-hour (Wh)' },
              { key: 'kWh', label: 'Kilowatt-hour (kWh)' },
            ]}
            onSelect={(key) => setEnergyUnit(key as 'Wh' | 'kWh')}
            dark={mode === 'dark'}
            ink={heroInk}
            inkSoft={heroInkSoft}
          />
        </View>

        <View style={styles.dateNavRow}>
          <View style={styles.dateNav}>
            {range === 'all' ? (
              <Text style={[styles.filterValue, { color: heroInk }]}>All records</Text>
            ) : range === 'day' ? (
              <>
                <Pressable
                  onPress={() => {
                    const date = new Date(`${selectedDate}T00:00:00`);
                    date.setDate(date.getDate() - 1);
                    setSelectedDate(localDateKey(date));
                  }}
                  style={styles.filterArrow}
                  hitSlop={scale(6)}
                >
                  <Ionicons name="chevron-back" size={scale(14)} color={heroInk} />
                </Pressable>
                <Text style={[styles.filterValue, { color: heroInk, minWidth: scale(66) }]}>{selectedDate}</Text>
                <Pressable
                  onPress={() => {
                    const date = new Date(`${selectedDate}T00:00:00`);
                    date.setDate(date.getDate() + 1);
                    setSelectedDate(localDateKey(date));
                  }}
                  style={styles.filterArrow}
                  hitSlop={scale(6)}
                >
                  <Ionicons name="chevron-forward" size={scale(14)} color={heroInk} />
                </Pressable>
              </>
            ) : (
              <>
                {range === 'month' ? (
                  <>
                    <Pressable onPress={() => setSelectedMonth((selectedMonth + 10) % 12 + 1)} style={styles.filterArrow} hitSlop={scale(6)}>
                      <Ionicons name="chevron-back" size={scale(14)} color={heroInk} />
                    </Pressable>
                    <Text style={[styles.filterValue, { color: heroInk }]}>
                      {['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][selectedMonth - 1]}
                    </Text>
                    <Pressable onPress={() => setSelectedMonth((selectedMonth % 12) + 1)} style={styles.filterArrow} hitSlop={scale(6)}>
                      <Ionicons name="chevron-forward" size={scale(14)} color={heroInk} />
                    </Pressable>
                    <View style={styles.dateSep} />
                  </>
                ) : null}
                <Pressable onPress={() => setSelectedYear((year) => year - 1)} style={styles.filterArrow} hitSlop={scale(6)}>
                  <Ionicons name="chevron-back" size={scale(14)} color={heroInk} />
                </Pressable>
                <Text style={[styles.filterValue, { color: heroInk }]}>{selectedYear}</Text>
                <Pressable onPress={() => setSelectedYear((year) => year + 1)} style={styles.filterArrow} hitSlop={scale(6)}>
                  <Ionicons name="chevron-forward" size={scale(14)} color={heroInk} />
                </Pressable>
              </>
            )}
          </View>
        </View>

        <View style={styles.simulationCard}>
          <View style={styles.simulationHeader}>
            <View style={styles.simulationHeading}>
              <Text style={[styles.cardTitle, { color: c.text }]}>Energy Flow Simulation</Text>
              <Text style={[styles.cardSubtitle, { color: c.muted }]}>
                Tiles, battery and grid · current local weather
              </Text>
            </View>
            <View style={[styles.simulationBadge, { backgroundColor: mode === 'dark' ? '#1D2937' : '#EEF3F8' }]}>
              <Text style={[styles.simulationBadgeText, { color: c.muted }]}>
                {reportPowerMode === 'battery' ? 'BATTERY' : reportPowerMode === 'grid' ? 'GRID' : 'NO DATA'}
              </Text>
            </View>
          </View>
          <View style={styles.sceneWrapper}>
            <View pointerEvents="none" style={styles.weatherSkyLayer}>
              <WeatherSky
                sky={activeSky}
                dark={mode === 'dark'}
                isDay={solarClock?.isDay ?? liveWeatherReport?.isDay ?? true}
                dayProgress={solarClock?.dayProgress ?? 0.85}
                nightProgress={solarClock?.nightProgress ?? 0.15}
                moonPhase={getMoonPhaseFraction(weatherClockMs)}
                cloudCoverPct={liveWeatherReport?.cloudCoverPct ?? 0}
                windSpeedKmh={
                  skyPreview === 'breezy'
                    ? Math.max(liveWeatherReport?.windSpeedKmh ?? 0, 28)
                    : (liveWeatherReport?.windSpeedKmh ?? 0)
                }
                rainChancePct={
                  skyPreview === 'rainy'
                    ? Math.max(liveWeatherReport?.precipitationProbability ?? 0, 70)
                    : (liveWeatherReport?.precipitationProbability ?? 60)
                }
                stormy={
                  activeSky === 'rainy' && (liveWeatherReport?.isThunderstorm ?? false)
                }
                holiday={activeHoliday}
              />
            </View>
            {sceneConfigReady ? (
              <View pointerEvents="none">
                <TileHeatScene
                  mode={mode}
                  isActive={totalKwh > 0}
                  deviceStatus="Connecting..."
                  visualizationOnly
                  installedTileCount={installedTileCount}
                  tilePlacements={tilePlacements}
                  tileGridDimensions={tileGridDimensions}
                  footsteps={0}
                  batteryPct={null}
                  activeTile={null}
                  bulbs={zones.map((zone) => zone.on)}
                  roomNames={zones.map((zone) => zone.name)}
                  roomSites={zones.map((zone) => zone.site)}
                  powerMode={reportPowerMode}
                  holiday={activeHoliday}
                  callouts={{
                    tiles: {
                      label: 'TILES GENERATED',
                      value: formatTileGeneration(tileGenerationKwh, energyUnit),
                      sub: tileGenerationError
                        ? `Live dashboard sync unavailable: ${tileGenerationError}`
                        : `Dynamo ${formatTileGeneration(dynamoKwh, energyUnit)} · Piezo ${(piezoKwh * 1_000_000).toFixed(6)} mWh`,
                    },
                    battery: {
                      label: batteryKwh > 0 ? 'DISCHARGING' : 'BATTERY',
                      value: formatEnergyCompact(batteryKwh, energyUnit),
                      sub: pctOf(batteryKwh),
                      tone: '#F5A220',
                    },
                    grid: {
                      label: gridKwh > 0 ? 'GRID IMPORTING' : 'GRID',
                      value: formatEnergyCompact(gridKwh, energyUnit),
                      sub: pctOf(gridKwh),
                      tone: '#22C55E',
                    },
                    home: {
                      label: 'ROOM LOAD',
                      value: formatEnergyCompact(totalKwh, energyUnit),
                      sub: totalKwh > 0 ? `${offsetPct.toFixed(0)}% battery offset` : undefined,
                    },
                  }}
                />
              </View>
            ) : (
              <View
                style={[styles.sceneLoading, { backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.025)' : 'rgba(15,23,42,0.025)' }]}
                accessibilityRole="progressbar"
                accessibilityLabel="Loading room layout"
              >
                <ActivityIndicator size="small" color={c.muted} />
                <Text style={[styles.sceneLoadingText, { color: c.muted }]}>Loading room layout…</Text>
              </View>
            )}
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
        </View>
      </View>

      <View style={styles.forecastCard}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.billTitleLine}>
              <Text style={[styles.cardTitle, { color: c.text }]}>Bill Overview</Text>
              <Pressable
                onPress={() => setBillInfoOpen((open) => !open)}
                style={[styles.billInfoButton, { backgroundColor: c.surface, borderColor: billInfoOpen ? c.orange : c.line }]}
                accessibilityRole="button"
                accessibilityLabel="Bill overview details"
                accessibilityState={{ expanded: billInfoOpen }}
              >
                <Ionicons name="wallet-outline" size={scale(14)} color={c.orange} />
              </Pressable>
            </View>
            <Text style={[styles.cardSubtitle, { color: analyticsError ? '#F97316' : c.muted }]}>
              {analyticsError ?? (historyOnly ? 'Saved energy history · hub disconnected' : loading ? 'Loading live analytics...' : 'Battery and grid consumption · refreshed every 5 sec')}
            </Text>
          </View>
          <Text style={[styles.todayBadge, { color: mode === 'dark' ? '#FDBA74' : '#C17D17', backgroundColor: mode === 'dark' ? 'rgba(249,115,22,0.16)' : '#FFF1D8' }]}>{historyOnly ? 'HISTORY' : 'LIVE'}</Text>
        </View>
        {billInfoOpen ? (
          <>
            <View style={[styles.billExplanation, { backgroundColor: mode === 'dark' ? '#171F28' : '#FFF8EF', borderColor: mode === 'dark' ? '#3A332B' : '#F3D9BB' }]}>
              <View style={styles.billExplanationIcon}>
                <Ionicons name="calculator-outline" size={scale(15)} color={c.orange} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.billExplanationTitle, { color: c.text }]}>How your bill is calculated</Text>
                <Text style={[styles.billExplanationCopy, { color: c.muted }]}>
                  Estimated grid bill = grid consumption (kWh) × the current utility provider&apos;s residential rate. Estimated savings = Dynamo and Piezo generation plus battery consumption, valued at that same rate.
                </Text>
              </View>
            </View>
            <View style={[styles.utilityProviderCard, { backgroundColor: c.surface, borderColor: c.line }]}>
              <View style={styles.utilityProviderHeader}>
                <Text style={[styles.utilityProviderLabel, { color: c.muted }]}>Current utility provider</Text>
                <Text style={[styles.utilityProviderRate, { color: c.accent }]}>
                  {formatUtilityRate(analytics?.rate_per_kwh)}
                </Text>
              </View>
              <View
                style={[
                  styles.utilityProviderSummary,
                  { borderColor: c.line },
                ]}
                accessibilityLabel={`Current utility provider: ${analytics?.utility_provider_name ?? 'not available'}, ${formatUtilityRate(analytics?.rate_per_kwh)}`}
              >
                {analytics ? (
                  <UtilityProviderLogo
                    code={analytics.utility_provider_code ?? ''}
                    logoUrl={analytics.utility_logo_url}
                    size={34}
                  />
                ) : null}
                <View style={styles.utilityProviderDetails}>
                  <Text style={[styles.utilityProviderName, { color: c.text }]} numberOfLines={1}>
                    {analytics?.utility_provider_name ?? 'Utility provider unavailable'}
                  </Text>
                  <Text style={[styles.cardSubtitle, { color: c.muted }]}>
                    {analytics?.utility_provider_code ?? 'Provider unavailable'} · Current residential rate
                  </Text>
                </View>
              </View>
            </View>
          </>
        ) : null}
        <View style={styles.kpiGrid}>
          <BillKpi
            kind="consumption"
            label="Total Consumption"
            value={analytics ? formatEnergy(analytics.total_consumption_kwh, energyUnit) : '—'}
            share={batteryShare}
            meter={totalKwh > 0 ? 1 : 0}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="offset"
            label="Battery Offset"
            value={analytics ? `${offsetPct.toFixed(1)}%` : '—'}
            level={offsetPct / 100}
            meter={offsetPct / 100}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="grid"
            label="Grid Consumption"
            value={analytics ? formatEnergy(analytics.grid_consumption_kwh, energyUnit) : '—'}
            meter={totalKwh > 0 ? gridKwh / totalKwh : 0}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="bill"
            label="Actual Grid Bill"
            value={analytics && hasActiveUtilityRate ? `\u20B1${analytics.actual_grid_bill_php.toFixed(2)}` : '—'}
            meter={billRatio(analytics?.actual_grid_bill_php ?? 0)}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="saved"
            label="Total Bill Saved"
            value={analytics && hasActiveUtilityRate ? `\u20B1${analytics.saved_bill_php.toFixed(2)}` : '—'}
            meter={billRatio(analytics?.saved_bill_php ?? 0)}
            c={c}
            dark={mode === 'dark'}
            accent
          />
          <BillKpi
            kind="baseline"
            label="Baseline Bill"
            value={analytics && hasActiveUtilityRate ? `\u20B1${baselineBill.toFixed(2)}` : '—'}
            meter={baselineBill > 0 ? 1 : 0}
            c={c}
            dark={mode === 'dark'}
          />
        </View>
      </View>

      <Card mode={mode} style={styles.trendCard}>
        <Text style={[styles.cardTitle, { color: c.text }]}>Battery vs. Grid Consumption</Text>
        <Text style={[styles.cardSubtitle, { color: c.muted }]}>
          {range === 'all'
            ? 'Total across all recorded data'
            : range === 'day'
              ? 'Selected day totals'
              : `Grouped by ${range === 'year' ? 'month' : 'day'}`}
        </Text>
        <View style={[styles.chartFrame, { backgroundColor: mode === 'dark' ? '#111923' : '#F8FAFC', borderColor: mode === 'dark' ? '#263341' : '#E8EDF3' }]}>
          <View style={styles.trendChart}>
            <ConsumptionChart
              points={chartPoints}
              unit={energyUnit}
              gridColor={mode === 'dark' ? '#34404D' : '#DCE3EC'}
              mutedColor={c.muted}
              dark={mode === 'dark'}
            />
          </View>
          <View style={styles.legend}>
            <Legend color="#F97316" label="Battery" value={formatEnergyCompact(batteryKwh, energyUnit)} c={c} />
            <Legend color="#60A5FA" label="Grid" value={formatEnergyCompact(gridKwh, energyUnit)} c={c} />
          </View>
        </View>
      </Card>

      <Card mode={mode} style={styles.mixCard}>
        <Text style={[styles.cardTitle, { color: c.text }]}>Power Source Mix</Text>
        <Text style={[styles.cardSubtitle, { color: c.muted }]}>Aggregate source usage across all zones</Text>
        <View style={styles.mixVisual}>
          <PowerMixVisual
            batteryKwh={batteryKwh}
            gridKwh={gridKwh}
            dark={mode === 'dark'}
            inkColor={c.text}
            mutedColor={c.muted}
            formatValue={(kwh) => formatEnergyCompact(kwh, energyUnit)}
          />
        </View>
      </Card>
      <ReportAIForecastSection />
    </ScreenShell>
  );
}

function HeroDropdown({
  prefix,
  selected,
  options,
  onSelect,
  dark,
  ink,
  inkSoft,
  align = 'right',
}: {
  prefix?: string;
  selected: string;
  options: { key: string; label: string }[];
  onSelect: (key: string) => void;
  dark: boolean;
  ink: string;
  inkSoft: string;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const holder = useRef<View>(null);
  const { width: winW } = useWindowDimensions();
  const border = dark ? 'rgba(255,255,255,0.22)' : 'rgba(43,18,5,0.18)';
  const fill = dark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.7)';
  const current = options.find((o) => o.key === selected);
  const buttonText = prefix ? selected : (current?.label ?? selected);

  const openMenu = () => {
    holder.current?.measureInWindow((x, y, w, h) => {
      setAnchor({ x, y, w, h });
      setOpen(true);
    });
  };

  return (
    <>
      <View ref={holder} collapsable={false}>
        <Pressable
          onPress={openMenu}
          style={[styles.ddButton, { borderColor: border, backgroundColor: fill }]}
          accessibilityRole="button"
          accessibilityLabel={`${prefix ?? 'Period'}: ${current?.label ?? selected}. Change`}
          accessibilityState={{ expanded: open }}
        >
          {prefix ? <Text style={[styles.ddPrefix, { color: inkSoft }]}>{prefix}</Text> : null}
          <Text style={[styles.ddText, { color: ink }]}>{buttonText}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={scale(11)} color={inkSoft} />
        </Pressable>
      </View>
      <Modal visible={open} transparent animationType="fade" statusBarTranslucent onRequestClose={() => setOpen(false)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)}>
          {anchor ? (
            <View
              style={[
                styles.ddMenu,
                {
                  top: anchor.y + anchor.h + 4,
                  backgroundColor: dark ? '#1B242D' : '#FFFFFF',
                  borderColor: dark ? '#3A4753' : '#D8DEE8',
                },
                align === 'left' ? { left: anchor.x } : { right: Math.max(8, winW - (anchor.x + anchor.w)) },
              ]}
            >
              {options.map((option) => {
                const active = option.key === selected;
                return (
                  <Pressable
                    key={option.key}
                    onPress={() => {
                      onSelect(option.key);
                      setOpen(false);
                    }}
                    style={[styles.ddOption, active && { backgroundColor: dark ? 'rgba(96,165,250,0.22)' : '#DBEAFE' }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.ddOptionText, { color: active ? (dark ? '#BFDBFE' : '#1D4ED8') : dark ? '#FFFFFF' : '#0F172A' }]}>
                      {option.label}
                    </Text>
                    {active ? <Ionicons name="checkmark" size={scale(12)} color={dark ? '#BFDBFE' : '#1D4ED8'} /> : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

function BillKpi({
  kind,
  label,
  value,
  c,
  dark,
  meter,
  level,
  share,
  accent = false,
}: {
  kind: KpiKind;
  label: string;
  value: string;
  c: ThemeColors;
  dark: boolean;
  meter: number;
  level?: number;
  share?: number;
  accent?: boolean;
}) {
  return (
    <View style={[styles.kpiCard, { backgroundColor: dark ? 'rgba(255,255,255,0.025)' : '#FFFFFF' }, accent && styles.kpiCardAccent]}>
      <View style={styles.kpiTop}>
        <View style={styles.kpiText}>
          <Text style={[styles.kpiLabel, { color: c.muted }]}>{label}</Text>
          <Text style={[styles.kpiValue, { color: accent ? (dark ? '#4ADE80' : '#15803D') : c.text }]} numberOfLines={1} adjustsFontSizeToFit>
            {value}
          </Text>
        </View>
        <ReportKpiIcon kind={kind} level={level} share={share} size={scale(64)} />
      </View>
      <View style={styles.kpiMeter}>
        <KpiMeter value={meter} kind={kind} dark={dark} />
      </View>
    </View>
  );
}

function Legend({ color, label, value, c }: { color: string; label: string; value?: string; c: ThemeColors }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={[styles.legendText, { color: c.muted }]}>{label}</Text>
      {value ? <Text style={[styles.legendValue, { color: c.text }]}>{value}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Report header: period controls followed by the dashboard simulation.
  hero: {
    marginHorizontal: -20,
    paddingHorizontal: 20,
    paddingBottom: scale(18),
    position: 'relative',
    zIndex: 10,
  },
  // No card chrome: the scene sits directly on the page.
  simulationCard: {
    marginTop: scale(8),
    marginBottom: scale(4),
  },
  simulationHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: scale(4) },
  simulationHeading: { flex: 1 },
  simulationBadge: { borderRadius: scale(10), paddingHorizontal: scale(8), paddingVertical: scale(4) },
  simulationBadgeText: { fontSize: scale(8), fontFamily: fonts.bold, letterSpacing: 0.4 },
  sceneWrapper: { position: 'relative' },
  weatherSkyLayer: { position: 'absolute', top: '12%', right: 0, bottom: 0, left: 0, overflow: 'hidden' },
  initialLoading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  sceneLoading: { width: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', gap: scale(8), borderRadius: scale(14) },
  sceneLoadingText: { fontSize: scale(9), fontFamily: fonts.medium },
  filterControlRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: scale(8), marginTop: scale(6), zIndex: 2 },
  periodFilter: { flexDirection: 'row', alignItems: 'center', gap: scale(7) },
  dateNavRow: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginTop: scale(4), zIndex: 1 },
  ddButton: { flexDirection: 'row', alignItems: 'center', gap: scale(5), borderWidth: 1, borderRadius: scale(8), paddingHorizontal: scale(8), paddingVertical: scale(4) },
  ddPrefix: { fontSize: scale(8), fontFamily: fonts.medium },
  ddText: { fontSize: scale(10), fontFamily: fonts.bold },
  ddMenu: { position: 'absolute', minWidth: scale(128), borderWidth: 1, borderRadius: scale(10), padding: scale(3), shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: scale(8), shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  ddOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: scale(10), borderRadius: scale(7), paddingHorizontal: scale(9), paddingVertical: scale(7) },
  ddOptionText: { fontSize: scale(10), fontFamily: fonts.bold },
  dateNav: { flexDirection: 'row', alignItems: 'center', gap: scale(2) },
  dateSep: { width: 1, height: scale(12), backgroundColor: 'rgba(148,163,184,0.45)', marginHorizontal: scale(4) },
  filterArrow: { width: scale(24), height: scale(24), borderRadius: scale(12), alignItems: 'center', justifyContent: 'center' },
  filterValue: { minWidth: scale(34), textAlign: 'center', fontSize: scale(10), fontFamily: fonts.bold },
  heroPeriodLabel: { fontSize: scale(10), letterSpacing: 1.1, fontFamily: fonts.extrabold },

  forecastCard: { marginBottom: scale(14) },
  billTitleLine: { flexDirection: 'row', alignItems: 'center', gap: scale(6) },
  billInfoButton: { width: scale(25), height: scale(25), borderRadius: scale(13), borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  billExplanation: { flexDirection: 'row', alignItems: 'flex-start', gap: scale(9), padding: scale(11), borderWidth: 1, borderRadius: scale(13), marginTop: scale(10) },
  billExplanationIcon: { width: scale(27), height: scale(27), borderRadius: scale(14), alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(249,115,22,0.12)' },
  billExplanationTitle: { fontSize: scale(9.5), fontFamily: fonts.bold },
  billExplanationCopy: { fontSize: scale(8.5), lineHeight: scale(12), fontFamily: fonts.medium, marginTop: scale(3) },
  utilityProviderCard: { borderWidth: 1, borderRadius: scale(13), padding: scale(10), marginTop: scale(9) },
  utilityProviderHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: scale(8), marginBottom: scale(6) },
  utilityProviderLabel: { fontSize: scale(8.5), fontFamily: fonts.semibold },
  utilityProviderRate: { fontSize: scale(9), fontFamily: fonts.extrabold },
  utilityProviderSummary: { minHeight: scale(48), flexDirection: 'row', alignItems: 'center', gap: scale(8), borderWidth: 1, borderRadius: scale(10), paddingHorizontal: scale(8), paddingVertical: scale(6) },
  utilityProviderDetails: { flex: 1 },
  utilityProviderName: { fontSize: scale(9.5), fontFamily: fonts.bold },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: scale(8), marginTop: scale(12) },
  kpiCard: { width: '48.3%', borderRadius: scale(14), padding: scale(11), borderWidth: 1, borderColor: 'rgba(148,163,184,0.18)', overflow: 'hidden' },
  kpiCardAccent: { borderColor: 'rgba(34,197,94,0.32)' },
  kpiTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  kpiText: { flex: 1, paddingRight: scale(2) },
  kpiMeter: { marginTop: scale(6) },
  kpiLabel: { fontSize: scale(8.5), fontFamily: fonts.medium },
  kpiValue: { fontSize: scale(15), marginTop: scale(4), fontFamily: fonts.extrabold },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  cardTitle: { fontSize: scale(12), fontFamily: fonts.bold },
  cardSubtitle: { fontSize: scale(9), fontFamily: fonts.medium, marginTop: scale(2) },
  todayBadge: { color: '#C17D17', backgroundColor: '#FFF1D8', borderRadius: scale(10), paddingHorizontal: scale(8), paddingVertical: scale(4), fontSize: scale(8), fontFamily: fonts.bold },
  statusPill: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: scale(5), backgroundColor: '#E7E8F0', borderRadius: scale(10), paddingHorizontal: scale(8), paddingVertical: scale(5), marginTop: scale(9) },
  statusDot: { width: scale(6), height: scale(6), borderRadius: scale(3), backgroundColor: '#0B63B7' },
  statusText: { color: '#26385E', fontSize: scale(8), fontFamily: fonts.bold },
  forecastChart: { flexDirection: 'row', height: scale(123), marginTop: scale(10), borderRadius: scale(12), padding: scale(9), paddingBottom: scale(5) },
  yAxis: { justifyContent: 'space-between', paddingBottom: scale(20), paddingRight: scale(7) },
  forecastBars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: scale(3) },
  forecastColumn: { flex: 1, height: '100%', justifyContent: 'flex-end', alignItems: 'center' },
  forecastBar: { width: '100%', maxHeight: scale(86), minHeight: scale(8), borderRadius: scale(5), shadowColor: '#60A5FA', shadowOpacity: 0.28, shadowRadius: scale(5), elevation: 2 },
  axisLabel: { fontSize: scale(7), fontFamily: fonts.medium },

  trendCard: { padding: scale(14), marginTop: scale(6), marginBottom: scale(22) },
  chartFrame: { marginTop: scale(11), paddingHorizontal: scale(7), paddingTop: scale(7), paddingBottom: scale(10), borderWidth: 1, borderRadius: scale(15) },
  trendChart: {},

  mixCard: { padding: scale(14), marginBottom: scale(20) },
  mixVisual: { marginTop: scale(10) },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: scale(18), marginTop: scale(8) },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: scale(4) },
  legendDot: { width: scale(7), height: scale(7), borderRadius: scale(4) },
  legendText: { fontSize: scale(8), fontFamily: fonts.medium },
  legendValue: { fontSize: scale(9), fontFamily: fonts.extrabold, marginLeft: scale(2) },
});