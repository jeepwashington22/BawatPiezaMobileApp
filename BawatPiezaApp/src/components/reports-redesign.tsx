import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, DeviceEventEmitter, Modal, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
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
import { UTILITY_PROVIDER_CHANGED_EVENT, formatUtilityRate, type UtilityProvider } from '../lib/utility-providers';


type ReportRange = 'all' | 'day' | 'month' | 'year';

type EnergyAnalytics = {
  total_consumption_kwh: number;
  battery_consumption_kwh: number;
  grid_consumption_kwh: number;
  piezo_generated_kwh: number;
  grid_offset_percent: number;
  actual_grid_bill_php: number;
  saved_bill_php: number;
  baseline_bill_without_piezo_php: number;
  breakdown: Record<string, unknown>[];
  available_years: number[];
  utility_provider_code: string;
  utility_provider_name: string;
  rate_per_kwh: number;
  utility_logo_url: string | null;
  utility_synced_at: string;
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

/** Short form for tight SVG labels (full precision stays in the KPI cards). */
function formatEnergyCompact(kwh: number, unit: 'Wh' | 'kWh'): string {
  const amount = Number.isFinite(kwh) && kwh > 0 ? (unit === 'Wh' ? kwh * 1000 : kwh) : 0;
  const formatted = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: unit === 'Wh' ? (amount >= 100 ? 0 : 2) : 3,
  }).format(amount);
  return `${formatted} ${unit}`;
}

export function ReportsRedesign() {
  const { colors: c, mode, holidayThemeEnabled } = useTheme();
  const now = new Date();
  const [range, setRange] = useState<ReportRange>('all');
  const [selectedDate, setSelectedDate] = useState(now.toISOString().slice(0, 10));
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [analytics, setAnalytics] = useState<EnergyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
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
  const [utilityProviders, setUtilityProviders] = useState<UtilityProvider[]>([]);
  const [utilityProvidersReady, setUtilityProvidersReady] = useState(false);
  const [utilityProviderError, setUtilityProviderError] = useState<string | null>(null);
  const [utilityProviderPickerOpen, setUtilityProviderPickerOpen] = useState(false);
  const [utilityProviderSearch, setUtilityProviderSearch] = useState('');
  const [utilityProviderSaving, setUtilityProviderSaving] = useState(false);
  const [sharedHubAccess, setSharedHubAccess] = useState<boolean | null>(null);
  const analyticsRefreshRef = useRef<(() => Promise<void>) | null>(null);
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
    const loadUtilityProviders = async () => {
      try {
        const [providerResult, sharedAccess] = await Promise.all([
          supabase
            .from('utility_providers')
            .select('code, name, grid_type, rate_per_kwh, logo_url, synced_at')
            .order('name', { ascending: true }),
          AsyncStorage.getItem('bawatpieza_shared_access'),
        ]);
        if (providerResult.error) throw providerResult.error;
        if (!cancelled) {
          const providers = (providerResult.data ?? []) as UtilityProvider[];
          setUtilityProviders(
            providers.sort((first, second) => {
              if (first.code === 'MERALCO') return -1;
              if (second.code === 'MERALCO') return 1;
              return first.name.localeCompare(second.name);
            }),
          );
          setSharedHubAccess(sharedAccess === '1');
        }
      } catch (error) {
        if (!cancelled) {
          setUtilityProviderError(
            error instanceof Error ? error.message : String(error),
          );
          setSharedHubAccess(null);
          console.warn('[reports] failed to load utility providers', error);
        }
      } finally {
        if (!cancelled) setUtilityProvidersReady(true);
      }
    };

    void loadUtilityProviders();
    return () => {
      cancelled = true;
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
        const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
        const token = (await supabase.auth.getSession()).data.session?.access_token;
        if (!hubId) throw new Error('No paired hub is selected.');
        if (!token) throw new Error('Sign in to load energy analytics.');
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
          | (EnergyAnalytics & { ok?: boolean; message?: string; error?: string })
          | null;
        if (!response.ok) {
          throw new Error(json?.message ?? json?.error ?? `Analytics request failed (${response.status}).`);
        }
        if (!json) throw new Error('The analytics response was empty.');
        if (
          typeof json.rate_per_kwh !== 'number' ||
          !Number.isFinite(json.rate_per_kwh) ||
          json.rate_per_kwh <= 0 ||
          typeof json.utility_provider_code !== 'string' ||
          typeof json.utility_provider_name !== 'string'
        ) {
          throw new Error('The analytics API did not include the active utility rate. Update the backend before viewing cost estimates.');
        }
        if (!cancelled) {
          setAnalytics(json);
          setAnalyticsError(null);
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

  const refreshAnalytics = useCallback(async () => {
    await analyticsRefreshRef.current?.();
  }, []);

  const filteredUtilityProviders = useMemo(() => {
    const query = utilityProviderSearch.trim().toLocaleLowerCase();
    if (!query) return utilityProviders;
    return utilityProviders.filter((provider) =>
      `${provider.code} ${provider.name} ${provider.grid_type}`
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [utilityProviderSearch, utilityProviders]);

  const selectUtilityProvider = async (provider: UtilityProvider) => {
    if (sharedHubAccess !== false || utilityProviderSaving) return;
    const rate = Number(provider.rate_per_kwh);
    if (!Number.isFinite(rate) || rate <= 0) {
      setUtilityProviderError('This provider does not have a valid residential rate.');
      return;
    }

    setUtilityProviderSaving(true);
    setUtilityProviderError(null);
    try {
      const { data: userResult, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userResult.user) throw new Error('Sign in to change the utility provider.');

      const { error: saveError } = await supabase
        .from('user_accounts')
        .update({
          utility_provider_code: provider.code,
          utility_updated_at: new Date().toISOString(),
        })
        .eq('id', userResult.user.id);
      if (saveError) throw saveError;

      setAnalytics((current) => {
        if (!current) return current;
        const gridBill = current.grid_consumption_kwh * rate;
        const billSavings =
          (current.piezo_generated_kwh + current.battery_consumption_kwh) * rate;
        return {
          ...current,
          utility_provider_code: provider.code,
          utility_provider_name: provider.name,
          utility_logo_url: provider.logo_url,
          utility_synced_at: provider.synced_at,
          rate_per_kwh: rate,
          actual_grid_bill_php: Number(gridBill.toFixed(2)),
          saved_bill_php: Number(billSavings.toFixed(2)),
          baseline_bill_without_piezo_php: Number(
            (gridBill + billSavings).toFixed(2),
          ),
        };
      });
      setUtilityProviderPickerOpen(false);
      setUtilityProviderSearch('');
      DeviceEventEmitter.emit(UTILITY_PROVIDER_CHANGED_EVENT, provider);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setUtilityProviderError(message);
      console.warn('[reports] failed to save utility provider', error);
    } finally {
      setUtilityProviderSaving(false);
    }
  };

  // Hero header colours use the dashboard's warm ink palette in both themes.
  const heroInk = mode === 'dark' ? '#FFFFFF' : '#2B1205';
  const heroInkSoft = mode === 'dark' ? 'rgba(255,255,255,0.70)' : 'rgba(43,18,5,0.72)';
  const breakdown = analytics?.breakdown ?? [];
  const batteryKwh = analytics?.battery_consumption_kwh ?? 0;
  const gridKwh = analytics?.grid_consumption_kwh ?? 0;
  const offsetPct = Math.min(100, Math.max(0, analytics?.grid_offset_percent ?? 0));
  const totalKwh = batteryKwh + gridKwh;
  const piezoKwh = analytics?.piezo_generated_kwh ?? 0;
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
  const baselineBill = analytics?.baseline_bill_without_piezo_php ?? 0;
  const billRatio = (value: number) => (baselineBill > 0 ? value / baselineBill : 0);
  const chartPoints = range === 'all'
    ? [{ key: 'all', label: 'TOTAL', battery: batteryKwh, grid: gridKwh }]
    : breakdown.slice(0, 31).map((item, index) => {
      const key = String(item.date ?? item.month ?? index);
      return {
        key,
        label: String(item.label ?? key).slice(0, 3).toUpperCase(),
        battery: positiveEnergyValue(item.battery_kwh),
        grid: positiveEnergyValue(item.grid_kwh),
      };
    });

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
                    setSelectedDate(date.toISOString().slice(0, 10));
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
                    setSelectedDate(date.toISOString().slice(0, 10));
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
                    tiles: { label: 'TILES GENERATED', value: formatEnergyCompact(piezoKwh, energyUnit) },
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
                accessibilityLabel="Bill overview details and utility selection"
                accessibilityState={{ expanded: billInfoOpen }}
              >
                <Ionicons name="wallet-outline" size={scale(14)} color={c.orange} />
              </Pressable>
            </View>
            <Text style={[styles.cardSubtitle, { color: analyticsError ? '#F97316' : c.muted }]}>
              {analyticsError ?? (loading ? 'Loading live analytics...' : 'Battery and grid consumption · refreshed every 5 sec')}
            </Text>
          </View>
          <Text style={[styles.todayBadge, { color: mode === 'dark' ? '#FDBA74' : '#C17D17', backgroundColor: mode === 'dark' ? 'rgba(249,115,22,0.16)' : '#FFF1D8' }]}>LIVE</Text>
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
                  Estimated grid bill = grid consumption (kWh) × the selected utility provider&apos;s current residential rate. Estimated savings = piezo generation plus battery consumption, valued at that same rate.
                </Text>
              </View>
            </View>
            <View style={[styles.utilityPicker, { backgroundColor: c.surface, borderColor: c.line }]}>
              <View style={styles.utilityPickerHeader}>
                <Text style={[styles.utilityPickerLabel, { color: c.muted }]}>Selected utility provider</Text>
                <Text style={[styles.utilityPickerRate, { color: c.accent }]}>
                  {formatUtilityRate(analytics?.rate_per_kwh)}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  setUtilityProviderSearch('');
                  setUtilityProviderPickerOpen(true);
                }}
                disabled={
                  sharedHubAccess !== false ||
                  !utilityProvidersReady ||
                  utilityProviders.length === 0 ||
                  utilityProviderSaving
                }
                style={[
                  styles.utilityPickerButton,
                  { borderColor: c.line, opacity: sharedHubAccess === false ? 1 : 0.65 },
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Selected utility ${analytics?.utility_provider_name ?? 'not available'}. Choose provider`}
              >
                {analytics ? (
                  <UtilityProviderLogo
                    code={analytics.utility_provider_code}
                    logoUrl={analytics.utility_logo_url}
                    size={34}
                  />
                ) : null}
                <View style={styles.utilityPickerDetails}>
                  <Text style={[styles.utilityPickerName, { color: c.text }]} numberOfLines={1}>
                    {analytics?.utility_provider_name ?? 'Utility provider unavailable'}
                  </Text>
                  <Text style={[styles.cardSubtitle, { color: c.muted }]}>
                    {analytics?.utility_provider_code ?? 'Select a provider'} · Residential rate
                  </Text>
                </View>
                {utilityProviderSaving ? (
                  <ActivityIndicator size="small" color={c.accent} />
                ) : (
                  <Ionicons name="chevron-down" size={scale(16)} color={c.muted} />
                )}
              </Pressable>
              {sharedHubAccess === true ? (
                <Text style={[styles.utilityPickerNote, { color: c.muted }]}>
                  The hub owner manages this utility provider.
                </Text>
              ) : null}
              {utilityProviderError ? (
                <Text style={[styles.utilityPickerError, { color: c.danger }]}>
                  {utilityProviderError}
                </Text>
              ) : null}
            </View>
          </>
        ) : null}
        <View style={styles.kpiGrid}>
          <BillKpi
            kind="consumption"
            label="Total Consumption"
            value={formatEnergy(analytics?.total_consumption_kwh ?? 0, energyUnit)}
            share={batteryShare}
            meter={totalKwh > 0 ? 1 : 0}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="offset"
            label="Battery Offset"
            value={`${offsetPct.toFixed(1)}%`}
            level={offsetPct / 100}
            meter={offsetPct / 100}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="grid"
            label="Grid Consumption"
            value={formatEnergy(analytics?.grid_consumption_kwh ?? 0, energyUnit)}
            meter={totalKwh > 0 ? gridKwh / totalKwh : 0}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="bill"
            label="Actual Grid Bill"
            value={`\u20B1${(analytics?.actual_grid_bill_php ?? 0).toFixed(2)}`}
            meter={billRatio(analytics?.actual_grid_bill_php ?? 0)}
            c={c}
            dark={mode === 'dark'}
          />
          <BillKpi
            kind="saved"
            label="Total Bill Saved"
            value={`\u20B1${(analytics?.saved_bill_php ?? 0).toFixed(2)}`}
            meter={billRatio(analytics?.saved_bill_php ?? 0)}
            c={c}
            dark={mode === 'dark'}
            accent
          />
          <BillKpi
            kind="baseline"
            label="Baseline Bill"
            value={`\u20B1${baselineBill.toFixed(2)}`}
            meter={baselineBill > 0 ? 1 : 0}
            c={c}
            dark={mode === 'dark'}
          />
        </View>
      </View>

      <Modal
        visible={utilityProviderPickerOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setUtilityProviderPickerOpen(false)}
      >
        <View style={styles.utilityModalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setUtilityProviderPickerOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close utility provider selector"
          />
          <View style={[styles.utilityModal, { backgroundColor: c.surface, borderColor: c.line }]}>
            <View style={styles.utilityModalHeader}>
              <Text style={[styles.utilityModalTitle, { color: c.text }]}>Select utility provider</Text>
              <Pressable
                onPress={() => setUtilityProviderPickerOpen(false)}
                hitSlop={scale(8)}
                accessibilityRole="button"
                accessibilityLabel="Close utility provider selector"
              >
                <Ionicons name="close" size={scale(19)} color={c.muted} />
              </Pressable>
            </View>
            <View style={[styles.utilitySearch, { backgroundColor: mode === 'dark' ? '#111923' : '#F8FAFC', borderColor: c.line }]}>
              <Ionicons name="search-outline" size={scale(15)} color={c.muted} />
              <TextInput
                value={utilityProviderSearch}
                onChangeText={setUtilityProviderSearch}
                placeholder="Search code, name, or grid type"
                placeholderTextColor={c.muted}
                style={[styles.utilitySearchInput, { color: c.text }]}
                autoCapitalize="none"
                accessibilityLabel="Search utility providers"
              />
            </View>
            <ScrollView
              style={styles.utilityProviderList}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {filteredUtilityProviders.length > 0 ? (
                filteredUtilityProviders.map((provider) => {
                  const selected =
                    provider.code === analytics?.utility_provider_code;
                  return (
                    <Pressable
                      key={provider.code}
                      onPress={() => void selectUtilityProvider(provider)}
                      disabled={utilityProviderSaving || sharedHubAccess !== false}
                      style={[
                        styles.utilityProviderOption,
                        {
                          backgroundColor: selected
                            ? mode === 'dark' ? '#253341' : '#EDF4FA'
                            : 'transparent',
                          borderColor: c.line,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${provider.code}, ${provider.name}, ${formatUtilityRate(Number(provider.rate_per_kwh))}`}
                    >
                      <UtilityProviderLogo
                        code={provider.code}
                        logoUrl={provider.logo_url}
                        size={34}
                      />
                      <View style={styles.utilityProviderOptionDetails}>
                        <Text style={[styles.utilityProviderOptionCode, { color: c.text }]}>
                          {provider.code}
                        </Text>
                        <Text
                          style={[styles.utilityProviderOptionName, { color: c.muted }]}
                          numberOfLines={1}
                        >
                          {provider.name}
                        </Text>
                        <Text style={[styles.utilityProviderOptionRate, { color: c.accent }]}>
                          {formatUtilityRate(Number(provider.rate_per_kwh))}
                        </Text>
                      </View>
                      {selected ? (
                        <Ionicons name="checkmark-circle" size={scale(18)} color={c.accent} />
                      ) : null}
                    </Pressable>
                  );
                })
              ) : (
                <Text style={[styles.utilityProviderEmpty, { color: c.muted }]}>
                  {utilityProviderError ?? 'No utility providers match your search.'}
                </Text>
              )}
            </ScrollView>
            {sharedHubAccess === true ? (
              <Text style={[styles.utilityPickerNote, { color: c.muted }]}>
                The hub owner manages this utility provider.
              </Text>
            ) : null}
          </View>
        </View>
      </Modal>

      <Card mode={mode} style={styles.trendCard}>
        <Text style={[styles.cardTitle, { color: c.text }]}>Battery vs. Grid Consumption</Text>
        <Text style={[styles.cardSubtitle, { color: c.muted }]}>
          {range === 'all' ? 'Total across all recorded data' : `Grouped by ${range === 'year' ? 'month' : 'day'}`}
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
  utilityPicker: { borderWidth: 1, borderRadius: scale(13), padding: scale(10), marginTop: scale(9) },
  utilityPickerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: scale(8), marginBottom: scale(6) },
  utilityPickerLabel: { fontSize: scale(8.5), fontFamily: fonts.semibold },
  utilityPickerRate: { fontSize: scale(9), fontFamily: fonts.extrabold },
  utilityPickerButton: { minHeight: scale(48), flexDirection: 'row', alignItems: 'center', gap: scale(8), borderWidth: 1, borderRadius: scale(10), paddingHorizontal: scale(8), paddingVertical: scale(6) },
  utilityPickerDetails: { flex: 1 },
  utilityPickerName: { fontSize: scale(9.5), fontFamily: fonts.bold },
  utilityPickerNote: { fontSize: scale(8), fontFamily: fonts.medium, marginTop: scale(5) },
  utilityPickerError: { fontSize: scale(8), fontFamily: fonts.medium, marginTop: scale(5) },
  utilityModalOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: scale(18), backgroundColor: 'rgba(0,0,0,0.55)' },
  utilityModal: { width: '100%', maxHeight: '82%', borderWidth: 1, borderRadius: scale(16), padding: scale(12), overflow: 'hidden' },
  utilityModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: scale(10) },
  utilityModalTitle: { fontSize: scale(12), fontFamily: fonts.bold },
  utilitySearch: { minHeight: scale(40), flexDirection: 'row', alignItems: 'center', gap: scale(7), borderWidth: 1, borderRadius: scale(10), paddingHorizontal: scale(9), marginBottom: scale(8) },
  utilitySearchInput: { flex: 1, fontSize: scale(9), paddingVertical: scale(8) },
  utilityProviderList: { maxHeight: scale(440) },
  utilityProviderOption: { minHeight: scale(52), flexDirection: 'row', alignItems: 'center', gap: scale(8), borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: scale(5), paddingVertical: scale(7) },
  utilityProviderOptionDetails: { flex: 1 },
  utilityProviderOptionCode: { fontSize: scale(9), fontFamily: fonts.bold },
  utilityProviderOptionName: { fontSize: scale(7.5), marginTop: scale(1) },
  utilityProviderOptionRate: { fontSize: scale(8), fontFamily: fonts.semibold, marginTop: scale(2) },
  utilityProviderEmpty: { textAlign: 'center', fontSize: scale(9), paddingVertical: scale(18) },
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