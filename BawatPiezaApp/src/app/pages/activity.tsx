import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { ScreenShell } from '../../components/screen-shell';
import { fonts, useTheme, type ThemeColors } from '../../theme';
import { scale } from '../../components/glass-ui';
import { useAuth } from '../../hooks/use-auth';
import { apiFetch } from '../../lib/api';
import { formatHubDisplayName } from '../../lib/hub-display';
import { TileLoader } from '../../components/tile-loader';

type Activity = {
  id: string;
  hub_id: string;
  actor_name: string;
  target_mode: 'grid' | 'battery' | 'shutdown';
  command_status: 'requested' | 'sent' | 'failed';
  created_at: string;
};

type HistoryRange = 'day' | 'week' | 'month' | 'year' | 'all';
type EnergyUnit = 'Wh' | 'kWh';
type EnergyHistoryBreakdown = Record<string, unknown> & {
  label?: string;
  date?: string;
  month?: number;
  year?: number;
};
type EnergyHistoryResponse = {
  battery_consumption_kwh?: unknown;
  grid_consumption_kwh?: unknown;
  breakdown?: unknown;
};
type EnergyHistoryData = {
  batteryKwh: number;
  gridKwh: number;
  breakdown: EnergyHistoryBreakdown[];
};
type EnergyHistoryRow = {
  key: string;
  label: string;
  date?: string;
  batteryKwh: number;
  gridKwh: number;
};

function formatEnergyValue(kwh: number, unit: EnergyUnit) {
  const value = unit === 'Wh' ? kwh * 1000 : kwh;
  const maximumFractionDigits = unit === 'Wh' ? 3 : 6;
  if (value > 0 && Math.round(value * 10 ** maximumFractionDigits) === 0) {
    return `<${unit === 'Wh' ? '0.001' : '0.000001'}`;
  }
  return value.toLocaleString(undefined, { maximumFractionDigits });
}

function formatEnergy(kwh: number, unit: EnergyUnit) {
  return `${formatEnergyValue(kwh, unit)} ${unit}`;
}

function positiveNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidDateFilter(value: string) {
  if (!value) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return (
    date.getFullYear() === Number(year) &&
    date.getMonth() === Number(month) - 1 &&
    date.getDate() === Number(day)
  );
}

function localDateKey(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function ActivityScreen() {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const { session } = useAuth();
  const [tab, setTab] = useState<'history' | 'activity'>('activity');
  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [auditEvents, setAuditEvents] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const auditRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const historyRefreshRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadAudit = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const token = session?.access_token;
        if (!token) throw new Error('You must be signed in to view the audit trail.');
        const response = await apiFetch('/api/v1/telemetry/power-mode-audit', {
          timeoutMs: 8_000,
          headers: { Authorization: `Bearer ${token}` },
        });
        const result = await response.json().catch(() => null) as {
          events?: Activity[];
          message?: string;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(result?.message || result?.error || `Audit log request failed (${response.status}).`);
        }
        if (!cancelled) setAuditEvents(result?.events ?? []);
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : 'Failed to load power-mode activity.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    auditRefreshRef.current = loadAudit;
    void loadAudit();
    return () => {
      cancelled = true;
      if (auditRefreshRef.current === loadAudit) {
        auditRefreshRef.current = null;
      }
    };
  }, [session?.access_token]);

  const refreshPage = async () => {
    if (tab === 'history') {
      await historyRefreshRef.current?.();
    } else {
      await auditRefreshRef.current?.();
    }
  };

  const dateFilterError = useMemo(() => {
    if (!isValidDateFilter(dateFrom) || !isValidDateFilter(dateTo)) {
      return 'Enter valid dates in YYYY-MM-DD format.';
    }
    if (dateFrom && dateTo && dateFrom > dateTo) {
      return 'Start date must be on or before end date.';
    }
    return null;
  }, [dateFrom, dateTo]);

  const activities = useMemo(() => {
    if (dateFilterError) return [];
    const value = query.trim().toLowerCase();
    return auditEvents.filter((item) => {
      const eventDate = localDateKey(item.created_at);
      const matchesDate =
        (!dateFrom || eventDate >= dateFrom) &&
        (!dateTo || eventDate <= dateTo);
      const matchesSearch =
        !value ||
        `${item.actor_name} ${item.target_mode} ${item.hub_id} ${formatHubDisplayName(item.hub_id)} ${item.command_status}`
          .toLowerCase()
          .includes(value);
      return matchesDate && matchesSearch;
    });
  }, [auditEvents, dateFilterError, dateFrom, dateTo, query]);

  return (
    <ScreenShell title="Audit Trail" showBack onRefresh={refreshPage}>
      <View style={styles.tabs}>
        <Pressable onPress={() => setTab('history')} style={[styles.tab, tab === 'history' && styles.tabActive]}>
          <Text style={[styles.tabText, tab === 'history' && styles.tabTextActive]}>History Log</Text>
        </Pressable>
        <Pressable onPress={() => setTab('activity')} style={[styles.tab, tab === 'activity' && styles.tabActive]}>
          <Text style={[styles.tabText, tab === 'activity' && styles.tabTextActive]}>Activity Log</Text>
        </Pressable>
      </View>

      {tab === 'history' ? <HistoryLog styles={styles} refreshRef={historyRefreshRef} /> : (
        <>
          <Text style={styles.intro}>Power-mode commands requested by you and other users with access. Automatic ATS changes are not attributed to a user.</Text>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={17} color={c.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Search activity..." placeholderTextColor={c.muted} style={styles.searchInput} accessibilityLabel="Search activity log" />
          </View>
          <View style={styles.dateFilter}>
            <View style={styles.dateFilterHeader}>
              <View style={styles.dateFilterTitleRow}>
                <Ionicons name="calendar-outline" size={16} color={c.muted} />
                <Text style={styles.dateFilterTitle}>Filter by date</Text>
              </View>
              <Pressable
                onPress={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                accessibilityRole="button"
                accessibilityLabel="Clear date filter"
              >
                <Text style={styles.clearFilter}>Clear</Text>
              </Pressable>
            </View>
            <View style={styles.dateInputs}>
              <TextInput
                value={dateFrom}
                onChangeText={setDateFrom}
                placeholder="From (YYYY-MM-DD)"
                placeholderTextColor={c.muted}
                style={styles.dateInput}
                accessibilityLabel="Audit trail start date"
                keyboardType="numbers-and-punctuation"
                maxLength={10}
              />
              <TextInput
                value={dateTo}
                onChangeText={setDateTo}
                placeholder="To (YYYY-MM-DD)"
                placeholderTextColor={c.muted}
                style={styles.dateInput}
                accessibilityLabel="Audit trail end date"
                keyboardType="numbers-and-punctuation"
                maxLength={10}
              />
            </View>
            {dateFilterError ? (
              <Text style={styles.errorText}>{dateFilterError}</Text>
            ) : null}
          </View>
          <View style={styles.listCard}>
            {loading ? (
              <View style={styles.loadingWrap}>
                <TileLoader label="Loading power-mode audit..." size="sm" />
              </View>
            ) : loadError ? (
              <Text style={styles.errorText}>{loadError}</Text>
            ) : activities.length ? activities.map((activity, index) => {
              const statusLabel = activity.command_status === 'failed'
                ? ' · Command failed to send'
                : activity.command_status === 'requested'
                  ? ' · Request recorded'
                  : '';
              const modeName = activity.target_mode.charAt(0).toUpperCase() + activity.target_mode.slice(1);
              return (
                <View key={activity.id} style={[styles.activityRow, index > 0 && styles.activityBorder]}>
                  <View style={[styles.activityIcon, { backgroundColor: '#FFF0DC' }]}><Ionicons name="flash-outline" size={17} color="#F59E0B" /></View>
                  <View style={styles.activityCopy}>
                    <Text style={styles.activityTitle}>{activity.actor_name} requested {modeName} mode</Text>
                    <Text style={styles.activityMeta}>{formatHubDisplayName(activity.hub_id)}{statusLabel}</Text>
                    <Text style={styles.activityTime}>{new Date(activity.created_at).toLocaleString()}</Text>
                  </View>
                </View>
              );
            }) : <Text style={styles.emptyText}>No activity matches your search.</Text>}
          </View>
        </>
      )}
    </ScreenShell>
  );
}

function HistoryLog({
  styles,
  refreshRef,
}: {
  styles: ReturnType<typeof makeStyles>;
  refreshRef: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const { session } = useAuth();
  const [range, setRange] = useState<HistoryRange>('month');
  const [energyUnit, setEnergyUnit] = useState<EnergyUnit>('Wh');
  const [selectedDate, setSelectedDate] = useState(() => dateKey(new Date()));
  const [history, setHistory] = useState<EnergyHistoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadHistory = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
        if (!hubId) throw new Error('No paired hub is selected.');
        const token = session?.access_token;
        if (!token) throw new Error('Sign in to view energy history.');

        const selected = new Date(`${selectedDate}T00:00:00`);
        const requestPeriods: { month?: number; year?: number }[] = [];
        if (range === 'week') {
          const weekStart = new Date(selected);
          weekStart.setDate(selected.getDate() - ((selected.getDay() + 6) % 7));
          const weekEnd = new Date(weekStart);
          weekEnd.setDate(weekStart.getDate() + 6);
          let cursor = new Date(weekStart);
          while (cursor <= weekEnd) {
          const period = {
            month: cursor.getMonth() + 1,
            year: cursor.getFullYear(),
          };
          if (
            !requestPeriods.some(
              (item) =>
                item.month === period.month && item.year === period.year,
            )
          ) {
            requestPeriods.push(period);
          }
          cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
          }
        } else {
          requestPeriods.push({
          month:
            range === 'month'
              ? selected.getMonth() + 1
              : undefined,
          year:
            range === 'month' || range === 'year'
              ? selected.getFullYear()
              : undefined,
          });
        }

        const results = await Promise.all(
          requestPeriods.map(async (period) => {
          const apiRange = range === 'week' ? 'month' : range;
          const params = new URLSearchParams({ mode: apiRange });
          if (range === 'day') params.set('date', selectedDate);
          if (range === 'week' || range === 'month') {
            params.set('month', String(period.month));
            params.set('year', String(period.year));
          }
          if (range === 'year') {
            params.set('year', String(period.year));
          }

          const response = await apiFetch(
            `/api/v1/telemetry/hubs/${encodeURIComponent(hubId)}/energy-analytics?${params}`,
            {
              timeoutMs: 8_000,
              cacheTtlMs: 0,
              headers: { Authorization: `Bearer ${token}` },
            },
          );
          const result = await response.json().catch(() => null) as
            | (EnergyHistoryResponse & {
                message?: string;
                error?: string;
              })
            | null;
          if (!response.ok) {
            throw new Error(
              result?.message ??
                result?.error ??
                `Energy history request failed (${response.status}).`,
            );
          }
          if (
            !result ||
            typeof result.battery_consumption_kwh !== 'number' ||
            !Number.isFinite(result.battery_consumption_kwh) ||
            typeof result.grid_consumption_kwh !== 'number' ||
            !Number.isFinite(result.grid_consumption_kwh)
          ) {
            throw new Error('The energy history response was invalid.');
          }
          return result;
          }),
        );
        const result = results[0];
        if (!result) throw new Error('The energy history response was empty.');

        const breakdown = results.flatMap((item) =>
          Array.isArray(item.breakdown)
          ? item.breakdown
              .filter(isRecord)
              .map((row) => row as EnergyHistoryBreakdown)
          : [],
        );
        if (!cancelled) {
          setHistory({
            batteryKwh: positiveNumber(result.battery_consumption_kwh),
            gridKwh: positiveNumber(result.grid_consumption_kwh),
            breakdown,
          });
        }
      } catch (error) {
        if (!cancelled) {
          setHistory(null);
          setLoadError(
            error instanceof Error ? error.message : String(error),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    refreshRef.current = loadHistory;
    void loadHistory();
    return () => {
      cancelled = true;
      if (refreshRef.current === loadHistory) {
        refreshRef.current = null;
      }
    };
  }, [range, selectedDate, session?.access_token, refreshRef]);

  const historyRows = useMemo((): EnergyHistoryRow[] => {
    if (!history) return [];
    if (range === 'day' || range === 'all') {
      return [{
        key: range === 'day' ? selectedDate : 'all-time',
        label: range === 'day' ? selectedDate : 'All time',
        date: range === 'day' ? selectedDate : undefined,
        batteryKwh: history.batteryKwh,
        gridKwh: history.gridKwh,
      }];
    }

    let rows = history.breakdown.map((item, index) => {
      const date = typeof item.date === 'string' ? item.date : undefined;
      const month = Number(item.month);
      const year = Number(item.year);
      return {
        key: date ?? `${year}-${month}-${index}`,
        label:
          typeof item.label === 'string'
            ? item.label
            : date ?? `Period ${index + 1}`,
        date,
        batteryKwh: positiveNumber(item.battery_kwh),
        gridKwh: positiveNumber(item.grid_kwh),
      };
    });

    if (range === 'week') {
      const selected = new Date(`${selectedDate}T00:00:00`);
      const weekStart = new Date(selected);
      weekStart.setDate(selected.getDate() - ((selected.getDay() + 6) % 7));
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      const startKey = dateKey(weekStart);
      const endKey = dateKey(weekEnd);
      rows = rows.filter(
        (row) => row.date && row.date >= startKey && row.date <= endKey,
      );
    }
    return rows;
  }, [history, range, selectedDate]);

  const summary = useMemo(() => {
    if (!history) return { batteryKwh: 0, gridKwh: 0 };
    if (range === 'day' || range === 'all') {
      return { batteryKwh: history.batteryKwh, gridKwh: history.gridKwh };
    }
    return historyRows.reduce(
      (total, row) => ({
        batteryKwh: total.batteryKwh + row.batteryKwh,
        gridKwh: total.gridKwh + row.gridKwh,
      }),
      { batteryKwh: 0, gridKwh: 0 },
    );
  }, [history, historyRows, range]);

  const selected = new Date(`${selectedDate}T00:00:00`);
  const today = new Date();
  const weekStart = (date: Date) => {
    const start = new Date(date);
    start.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    return start;
  };
  const isCurrentPeriod =
    range === 'day'
      ? selectedDate === dateKey(today)
      : range === 'week'
        ? dateKey(weekStart(selected)) === dateKey(weekStart(today))
        : range === 'month'
          ? selected.getFullYear() === today.getFullYear() &&
            selected.getMonth() === today.getMonth()
          : range === 'year'
            ? selected.getFullYear() === today.getFullYear()
            : true;

  const periodLabel =
    range === 'all'
      ? 'All time'
      : range === 'day'
        ? selected.toLocaleDateString()
        : range === 'week'
          ? `${weekStart(selected).toLocaleDateString()} – ${new Date(
              weekStart(selected).getTime() + 6 * 24 * 60 * 60 * 1000,
            ).toLocaleDateString()}`
          : range === 'month'
            ? selected.toLocaleDateString(undefined, {
                month: 'long',
                year: 'numeric',
              })
            : String(selected.getFullYear());

  const movePeriod = (direction: -1 | 1) => {
    const next = new Date(`${selectedDate}T00:00:00`);
    if (range === 'day') {
      next.setDate(next.getDate() + direction);
    } else if (range === 'week') {
      next.setDate(next.getDate() + direction * 7);
    } else {
      const originalDay = next.getDate();
      next.setDate(1);
      if (range === 'month') next.setMonth(next.getMonth() + direction);
      if (range === 'year') next.setFullYear(next.getFullYear() + direction);
      next.setDate(
        Math.min(
          originalDay,
          new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate(),
        ),
      );
    }
    setSelectedDate(dateKey(next));
  };

  const selectRange = (nextRange: HistoryRange) => {
    setRange(nextRange);
    if (nextRange !== 'all') setSelectedDate(dateKey(new Date()));
  };

  const maxEnergy = Math.max(
    0,
    ...historyRows.map((row) => row.batteryKwh + row.gridKwh),
  );
  const shareCsv = async () => {
    const unitLabel = energyUnit;
    const csvRows = [
      ['Date', `Battery ${unitLabel}`, `Grid ${unitLabel}`, `Total ${unitLabel}`],
      ...historyRows.map((row) => [
        row.label,
        formatEnergyValue(row.batteryKwh, energyUnit),
        formatEnergyValue(row.gridKwh, energyUnit),
        formatEnergyValue(row.batteryKwh + row.gridKwh, energyUnit),
      ]),
    ];
    const csv = csvRows
      .map((row) =>
        row
          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
          .join(','),
      )
      .join('\n');

    try {
      await Share.share({
        title: 'BawatPieza energy history',
        message: csv,
      });
      setShareError(null);
    } catch (error) {
      console.error('[audit-trail] failed to share energy history', error);
      setShareError('Could not share the energy history.');
    }
  };

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rangeTabs}
      >
        {([
          ['day', 'Today'],
          ['week', 'This Week'],
          ['month', 'This Month'],
          ['year', 'This Year'],
          ['all', 'All Time'],
        ] as const).map(([key, label]) => (
          <Pressable
            key={key}
            onPress={() => selectRange(key)}
            style={[
              styles.rangeTab,
              range === key && styles.rangeTabSelected,
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: range === key }}
          >
            <Text
              style={[
                styles.rangeText,
                range === key && styles.rangeSelected,
              ]}
            >
              {label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.historyPeriod}>
        <Pressable
          onPress={() => movePeriod(-1)}
          disabled={range === 'all'}
          style={styles.periodButton}
          accessibilityRole="button"
          accessibilityLabel="Previous period"
        >
          <Ionicons name="chevron-back" size={17} color="#F97316" />
        </Pressable>
        <Text style={styles.dateLabel}>{periodLabel}</Text>
        <Pressable
          onPress={() => movePeriod(1)}
          disabled={range === 'all' || isCurrentPeriod}
          style={[styles.periodButton, (range === 'all' || isCurrentPeriod) && styles.periodButtonDisabled]}
          accessibilityRole="button"
          accessibilityLabel="Next period"
        >
          <Ionicons
            name="chevron-forward"
            size={17}
            color={range === 'all' || isCurrentPeriod ? '#A1A1AA' : '#F97316'}
          />
        </Pressable>
      </View>

      <View style={styles.unitFilterRow}>
        <Text style={styles.unitFilterLabel}>ENERGY UNIT</Text>
        <View style={styles.unitToggle}>
          {(['Wh', 'kWh'] as const).map((unit) => (
            <Pressable
              key={unit}
              onPress={() => setEnergyUnit(unit)}
              style={[
                styles.unitOption,
                energyUnit === unit && styles.unitOptionSelected,
              ]}
              accessibilityRole="radio"
              accessibilityState={{ selected: energyUnit === unit }}
              accessibilityLabel={`Show energy in ${unit}`}
            >
              <Text
                style={[
                  styles.unitOptionText,
                  energyUnit === unit && styles.unitOptionTextSelected,
                ]}
              >
                {unit}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {loading ? (
        <View style={styles.historyLoading}>
          <TileLoader label="Loading energy history..." size="sm" />
        </View>
      ) : loadError ? (
        <View style={styles.historyMessage}>
          <Text style={styles.errorText}>{loadError}</Text>
        </View>
      ) : (
        <>
          <View style={styles.metricRow}>
            <View style={styles.historyMetric}>
              <Text style={styles.batteryValue}>
                {formatEnergy(summary.batteryKwh, energyUnit)}
              </Text>
              <Text style={styles.metricLabel}>Battery Energy</Text>
            </View>
            <View style={styles.historyMetric}>
              <Text style={styles.gridValue}>
                {formatEnergy(summary.gridKwh, energyUnit)}
              </Text>
              <Text style={styles.metricLabel}>Grid Energy</Text>
            </View>
          </View>

          <View style={styles.historySection}>
            <Text style={styles.sectionLabel}>ENERGY BREAKDOWN</Text>
          </View>
          <View style={styles.chartCard}>
            <View style={styles.legend}>
              <Text style={styles.batteryLegend}>● Battery</Text>
              <Text style={styles.gridLegend}>● Grid</Text>
            </View>
            {historyRows.length ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.bars}
              >
                {historyRows.map((row) => (
                  <View key={row.key} style={styles.barColumn}>
                    <View style={styles.barPair}>
                      <View
                        style={[
                          styles.bar,
                          {
                            height:
                              maxEnergy > 0
                                ? Math.max(
                                    2,
                                    (row.batteryKwh / maxEnergy) * scale(82),
                                  )
                                : 0,
                          },
                        ]}
                      />
                      <View
                        style={[
                          styles.bar,
                          styles.gridBar,
                          {
                            height:
                              maxEnergy > 0
                                ? Math.max(
                                    2,
                                    (row.gridKwh / maxEnergy) * scale(82),
                                  )
                                : 0,
                          },
                        ]}
                      />
                    </View>
                    <Text style={styles.chartLabel} numberOfLines={1}>
                      {row.label}
                    </Text>
                  </View>
                ))}
              </ScrollView>
            ) : (
              <Text style={styles.emptyText}>
                No energy data is available for this period.
              </Text>
            )}
          </View>

          <Text style={styles.sectionLabel}>DAILY / MONTHLY TOTALS</Text>
          <View style={styles.tableCard}>
            <View style={styles.tableHeader}>
              <Text style={[styles.tableHeaderText, styles.weekCell]}>PERIOD</Text>
              <Text style={[styles.tableHeaderText, styles.tableCell]}>BATTERY</Text>
              <Text style={[styles.tableHeaderText, styles.tableCell]}>GRID</Text>
              <Text style={[styles.tableHeaderText, styles.tableCell]}>TOTAL</Text>
            </View>
            {historyRows.length ? historyRows.map((row) => (
              <View key={row.key} style={styles.tableRow}>
                <Text style={styles.weekCell}>{row.label}</Text>
                <Text style={styles.tableCell}>
                  {formatEnergyValue(row.batteryKwh, energyUnit)}
                </Text>
                <Text style={styles.tableCell}>
                  {formatEnergyValue(row.gridKwh, energyUnit)}
                </Text>
                <Text style={styles.tableCell}>
                  {formatEnergyValue(row.batteryKwh + row.gridKwh, energyUnit)}
                </Text>
              </View>
            )) : (
              <Text style={styles.emptyText}>
                No energy history is available for this period.
              </Text>
            )}
            {historyRows.length ? (
              <Text style={styles.tableUnit}>Values in {energyUnit}</Text>
            ) : null}
          </View>

          <Text style={styles.sectionLabel}>SHARE HISTORY</Text>
          <View style={styles.exportRow}>
            <Pressable
              style={[
                styles.exportButton,
                !historyRows.length && styles.exportButtonDisabled,
              ]}
              onPress={() => void shareCsv()}
              disabled={!historyRows.length}
              accessibilityRole="button"
            >
              <Ionicons name="share-outline" size={15} color="#F97316" />
              <Text style={styles.exportText}>Share CSV</Text>
            </Pressable>
          </View>
          {shareError ? <Text style={styles.errorText}>{shareError}</Text> : null}
        </>
      )}
    </>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  tabs: { flexDirection: 'row', backgroundColor: c.surface, borderRadius: scale(12), padding: scale(4), marginBottom: scale(14) },
  tab: { flex: 1, alignItems: 'center', paddingVertical: scale(10), borderRadius: scale(9) },
  tabActive: { backgroundColor: '#F97316' },
  tabText: { color: c.muted, fontSize: scale(11), fontFamily: fonts.bold },
  tabTextActive: { color: '#FFFFFF' },
  intro: { color: c.muted, fontSize: scale(10), lineHeight: scale(15), marginHorizontal: scale(4), marginBottom: scale(10) },
  searchBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.surface, borderRadius: scale(12), paddingHorizontal: scale(12), minHeight: scale(44), marginBottom: scale(12) },
  searchInput: { flex: 1, color: c.text, fontSize: scale(12), fontFamily: fonts.medium, marginLeft: scale(8), paddingVertical: 0 },
  dateFilter: { backgroundColor: c.surface, borderRadius: scale(12), padding: scale(10), marginBottom: scale(12), borderWidth: 1, borderColor: c.line },
  dateFilterHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: scale(8) },
  dateFilterTitleRow: { flexDirection: 'row', alignItems: 'center', gap: scale(6) },
  dateFilterTitle: { color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
  clearFilter: { color: '#F97316', fontSize: scale(10), fontFamily: fonts.bold },
  dateInputs: { flexDirection: 'row', gap: scale(8) },
  dateInput: { flex: 1, minWidth: 0, minHeight: scale(38), borderWidth: 1, borderColor: c.line, borderRadius: scale(8), paddingHorizontal: scale(8), color: c.text, fontSize: scale(9), fontFamily: fonts.medium },
  listCard: { backgroundColor: c.surface, borderRadius: scale(16), paddingHorizontal: scale(12), paddingVertical: scale(4), borderWidth: 1, borderColor: c.line },
  activityRow: { flexDirection: 'row', alignItems: 'center', minHeight: scale(72), paddingVertical: scale(9) },
  activityBorder: { borderTopWidth: 1, borderTopColor: c.line },
  activityIcon: { width: scale(42), height: scale(42), borderRadius: scale(13), alignItems: 'center', justifyContent: 'center', marginRight: scale(12) },
  activityCopy: { flex: 1 },
  activityTitle: { color: c.text, fontSize: scale(12), lineHeight: scale(16), fontFamily: fonts.extrabold },
  activityMeta: { color: c.text, fontSize: scale(10), lineHeight: scale(14), fontFamily: fonts.medium, marginTop: scale(2) },
  activityTime: { color: c.muted, fontSize: scale(10), fontFamily: fonts.medium, marginTop: scale(2) },
  emptyText: { color: c.muted, textAlign: 'center', fontSize: scale(12), paddingVertical: scale(24), fontFamily: fonts.medium },
  errorText: { color: '#C33D3D', textAlign: 'center', fontSize: scale(11), paddingVertical: scale(20), fontFamily: fonts.medium },
  loadingWrap: { minHeight: scale(120), alignItems: 'center', justifyContent: 'center' },
  rangeTabs: { flexDirection: 'row', alignItems: 'center', gap: scale(4), backgroundColor: c.surface, borderRadius: scale(12), padding: scale(4), marginBottom: scale(8) },
  rangeTab: { paddingHorizontal: scale(9), paddingVertical: scale(8), borderRadius: scale(9) },
  rangeTabSelected: { backgroundColor: 'rgba(249,115,22,0.12)' },
  rangeText: { color: c.muted, fontSize: scale(9), fontFamily: fonts.bold },
  rangeSelected: { color: '#F97316' },
  historyPeriod: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: scale(8) },
  unitFilterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: scale(8) },
  unitFilterLabel: { color: c.muted, fontSize: scale(8), letterSpacing: 0.8, fontFamily: fonts.bold },
  unitToggle: { flexDirection: 'row', alignItems: 'center', gap: scale(3), backgroundColor: c.surface, borderRadius: scale(9), padding: scale(3) },
  unitOption: { minWidth: scale(40), alignItems: 'center', paddingHorizontal: scale(8), paddingVertical: scale(5), borderRadius: scale(7) },
  unitOptionSelected: { backgroundColor: 'rgba(249,115,22,0.14)' },
  unitOptionText: { color: c.muted, fontSize: scale(9), fontFamily: fonts.bold },
  unitOptionTextSelected: { color: '#F97316' },
  periodButton: { width: scale(34), height: scale(32), alignItems: 'center', justifyContent: 'center', borderRadius: scale(8), backgroundColor: c.surface },
  periodButtonDisabled: { opacity: 0.5 },
  metricRow: { flexDirection: 'row', gap: scale(8), marginBottom: scale(10) },
  historyMetric: { flex: 1, backgroundColor: c.surface, borderRadius: scale(15), padding: scale(14) },
  batteryValue: { color: '#F97316', fontSize: scale(12), fontFamily: fonts.extrabold },
  gridValue: { color: '#16A34A', fontSize: scale(12), fontFamily: fonts.extrabold },
  metricLabel: { color: c.muted, fontSize: scale(10), fontFamily: fonts.medium, marginTop: scale(2) },
  historySection: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: scale(2), marginBottom: scale(2) },
  historyLoading: { minHeight: scale(150), alignItems: 'center', justifyContent: 'center' },
  historyMessage: { backgroundColor: c.surface, borderRadius: scale(14), padding: scale(12) },
  sectionLabel: { color: c.muted, fontSize: scale(10), letterSpacing: 1.1, fontFamily: fonts.extrabold, marginTop: scale(10), marginBottom: scale(7) },
  dateLabel: { color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
  chartCard: { backgroundColor: c.surface, borderRadius: scale(17), padding: scale(14), marginBottom: scale(8) },
  legend: { flexDirection: 'row', gap: scale(14), marginBottom: scale(8) },
  batteryLegend: { color: '#F97316', fontSize: scale(10), fontFamily: fonts.bold },
  gridLegend: { color: '#16A34A', fontSize: scale(10), fontFamily: fonts.bold },
  bars: { height: scale(112), flexDirection: 'row', alignItems: 'flex-end', gap: scale(8), paddingHorizontal: scale(4) },
  barColumn: { width: scale(30), height: '100%', justifyContent: 'flex-end', alignItems: 'center' },
  barPair: { height: scale(88), flexDirection: 'row', alignItems: 'flex-end', gap: scale(3), marginBottom: scale(4) },
  bar: { width: scale(9), borderTopLeftRadius: scale(3), borderTopRightRadius: scale(3), backgroundColor: '#F97316' },
  gridBar: { backgroundColor: '#16A34A' },
  chartLabel: { width: scale(30), textAlign: 'center', color: c.muted, fontSize: scale(7), fontFamily: fonts.medium },
  tableCard: { backgroundColor: c.surface, borderRadius: scale(15), paddingHorizontal: scale(10), paddingVertical: scale(7) },
  tableHeader: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: scale(7), borderBottomWidth: 1, borderBottomColor: c.line },
  tableHeaderText: { color: c.muted, fontSize: scale(7), fontFamily: fonts.bold },
  tableUnit: { color: c.muted, textAlign: 'right', fontSize: scale(8), fontFamily: fonts.medium, marginTop: scale(5) },
  tableRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: scale(8), borderBottomWidth: 1, borderBottomColor: c.line },
  weekCell: { width: '34%', color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
  tableCell: { width: '22%', textAlign: 'right', color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
  exportRow: { flexDirection: 'row', gap: scale(8), marginBottom: scale(12) },
  exportButton: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: scale(6), backgroundColor: c.surface, borderRadius: scale(12), paddingVertical: scale(12) },
  exportButtonDisabled: { opacity: 0.5 },
  exportText: { color: c.text, fontSize: scale(11), fontFamily: fonts.bold },
});
