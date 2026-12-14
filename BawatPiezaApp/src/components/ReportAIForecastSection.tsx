import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';

import { AppText as Text } from './app-text';
import { Card, scale } from './glass-ui';
import { supabase } from '../lib/supabase';
import { fonts, useTheme } from '../theme';

type PeakWindow = {
  target_time: string;
  time_span_label: string | null;
  predicted_footsteps: number | null;
  predicted_dynamo_generation_wh: number | null;
  predicted_piezo_generation_wh: number | null;
};

type BatteryForecast = {
  estimated_hours_to_full: number | null;
  predicted_full_at: string | null;
};

function formatCountdown(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return 'Not forecast within 7 days';
  if (hours <= 0) return 'Battery is full';
  if (hours < 1) return `About ${Math.max(1, Math.round(hours * 60))} minutes`;
  const days = Math.floor(hours / 24);
  const remainingHours = Math.round(hours % 24);
  if (days > 0) return `${days}d ${remainingHours}h`;
  return `${Math.max(1, Math.round(hours))} hours`;
}

function formatFullAt(value: string | null): string {
  if (!value) return 'No full-charge time is available yet.';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Predicted time unavailable.';
  return `Expected ${new Intl.DateTimeFormat('en-PH', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  }).format(date)}`;
}

function formatGenerationWh(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 6,
    maximumFractionDigits: 9,
  });
}

export function ReportAIForecastSection() {
  const { colors: c, mode } = useTheme();
  const [battery, setBattery] = useState<BatteryForecast | null>(null);
  const [windows, setWindows] = useState<PeakWindow[]>([]);
  const [recommendation, setRecommendation] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadForecast = useCallback(async () => {
    try {
      const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
      if (!hubId) throw new Error('Select a paired hub to view its forecast.');
      const now = new Date().toISOString();
      const [batteryResult, windowResult, recommendationResult] = await Promise.all([
        supabase
          .from('ai_predictions')
          .select('estimated_hours_to_full,predicted_full_at')
          .eq('hub_id', hubId)
          .eq('prediction_kind', 'hourly')
          .gte('target_time', now)
          .order('target_time', { ascending: true })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('ai_predictions')
          .select('target_time,time_span_label,predicted_footsteps,predicted_dynamo_generation_wh,predicted_piezo_generation_wh')
          .eq('hub_id', hubId)
          .eq('prediction_kind', 'peak_window')
          .eq('is_peak_window', true)
          .gte('target_time', now)
          .order('target_time', { ascending: true })
          .limit(20),
        supabase
          .from('ai_recommendations')
          .select('recommendation')
          .eq('hub_id', hubId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (batteryResult.error) throw batteryResult.error;
      if (windowResult.error) throw windowResult.error;
      if (recommendationResult.error) throw recommendationResult.error;
      setBattery(batteryResult.data);
      setWindows((windowResult.data ?? []) as PeakWindow[]);
      setRecommendation(recommendationResult.data?.recommendation ?? '');
      setError(null);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : String(loadError);
      setError(message);
      console.warn('[reports] AI forecast could not be loaded', loadError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(loadForecast);
    const interval = setInterval(() => void loadForecast(), 5 * 60_000);
    return () => clearInterval(interval);
  }, [loadForecast, refreshKey]);

  const cardBackground = mode === 'dark' ? '#171F28' : '#FFF8EF';
  const accent = mode === 'dark' ? '#FDBA74' : '#C75B12';

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.eyebrow, { color: accent }]}>MACHINE LEARNING</Text>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Foot Traffic & Battery Forecast</Text>
        </View>
        <Pressable
          onPress={() => {
            setLoading(true);
            setRefreshKey((key) => key + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel="Refresh AI forecast"
          style={[styles.refreshButton, { backgroundColor: c.surface, borderColor: c.line }]}
        >
          <Ionicons name="refresh" size={scale(14)} color={c.accent} />
        </Pressable>
      </View>

      <Card mode={mode} style={[styles.card, { backgroundColor: cardBackground, borderColor: c.line }]}>
        <View style={styles.cardHeader}>
          <View style={[styles.iconBadge, { backgroundColor: 'rgba(249,115,22,0.14)' }]}>
            <Ionicons name="battery-charging-outline" size={scale(17)} color={accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.cardTitle, { color: c.text }]}>Battery full-charge countdown</Text>
            <Text style={[styles.cardSubtitle, { color: c.muted }]}>
              Hour-by-hour estimate against the 768 Wh battery capacity
            </Text>
          </View>
        </View>
        {loading ? (
          <ActivityIndicator color={c.accent} style={styles.loading} />
        ) : (
          <>
            <Text style={[styles.countdown, { color: accent }]}>
              {formatCountdown(battery?.estimated_hours_to_full ?? null)}
            </Text>
            <Text style={[styles.detail, { color: c.muted }]}>
              {formatFullAt(battery?.predicted_full_at ?? null)}
            </Text>
          </>
        )}
      </Card>

      <Card mode={mode} style={[styles.card, { backgroundColor: c.surface, borderColor: c.line }]}>
        <View style={styles.cardHeader}>
          <View style={[styles.iconBadge, { backgroundColor: 'rgba(96,165,250,0.14)' }]}>
            <Ionicons name="footsteps-outline" size={scale(17)} color="#60A5FA" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.cardTitle, { color: c.text }]}>Dynamic peak foot-traffic windows</Text>
            <Text style={[styles.cardSubtitle, { color: c.muted }]}>
              Contiguous high-traffic hours, learned from this hub’s history
            </Text>
          </View>
        </View>
        {loading ? (
          <ActivityIndicator color={c.accent} style={styles.loading} />
        ) : windows.length > 0 ? (
          windows.map((window) => (
            <View key={`${window.target_time}-${window.time_span_label}`} style={[styles.windowRow, { borderTopColor: c.line }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.windowLabel, { color: c.text }]}>
                  {window.time_span_label ?? 'Peak traffic window'}
                </Text>
                <Text style={[styles.detail, { color: c.muted }]}>
                  {Number(window.predicted_footsteps ?? 0).toLocaleString()} expected footsteps
                </Text>
                <Text style={[styles.detail, { color: c.muted }]}>
                  {typeof window.predicted_dynamo_generation_wh === 'number' &&
                  typeof window.predicted_piezo_generation_wh === 'number'
                    ? `Dynamo ${formatGenerationWh(window.predicted_dynamo_generation_wh)} Wh · Piezo ${formatGenerationWh(window.predicted_piezo_generation_wh)} Wh`
                    : 'Source-separated generation will appear after the next model refresh.'}
                </Text>
              </View>
              <Text style={[styles.windowEnergy, { color: c.accent }]}>
                {typeof window.predicted_dynamo_generation_wh === 'number' &&
                typeof window.predicted_piezo_generation_wh === 'number'
                  ? `${formatGenerationWh(window.predicted_dynamo_generation_wh + window.predicted_piezo_generation_wh)} Wh`
                  : '— Wh'}
              </Text>
            </View>
          ))
        ) : (
          <Text style={[styles.detail, { color: error ? c.orange : c.muted }]}>
            {error ?? 'No peak windows are forecast yet. The forecast refreshes daily.'}
          </Text>
        )}
        {recommendation ? (
          <Text style={[styles.recommendation, { color: c.muted }]}>{recommendation}</Text>
        ) : null}
      </Card>
      {error && windows.length > 0 ? (
        <Text style={[styles.error, { color: c.orange }]}>{error}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: scale(10), marginTop: scale(14) },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: scale(8) },
  eyebrow: { fontSize: scale(7), fontFamily: fonts.extrabold, letterSpacing: 1.5 },
  sectionTitle: { fontSize: scale(14), fontFamily: fonts.extrabold, marginTop: scale(2) },
  refreshButton: {
    width: scale(34), height: scale(34), borderRadius: scale(11), borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  card: { padding: scale(14), borderWidth: 1, gap: scale(10) },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: scale(10) },
  iconBadge: { width: scale(34), height: scale(34), borderRadius: scale(11), alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: scale(11), fontFamily: fonts.bold },
  cardSubtitle: { fontSize: scale(8), fontFamily: fonts.medium, marginTop: scale(2), lineHeight: scale(12) },
  countdown: { fontSize: scale(24), fontFamily: fonts.extrabold, letterSpacing: -0.5 },
  detail: { fontSize: scale(8.5), fontFamily: fonts.medium, lineHeight: scale(13) },
  loading: { paddingVertical: scale(12) },
  windowRow: { flexDirection: 'row', alignItems: 'center', gap: scale(10), borderTopWidth: StyleSheet.hairlineWidth, paddingTop: scale(9) },
  windowLabel: { fontSize: scale(9), fontFamily: fonts.bold },
  windowEnergy: { fontSize: scale(9), fontFamily: fonts.extrabold },
  recommendation: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(128,128,128,0.25)', paddingTop: scale(8), fontSize: scale(8), lineHeight: scale(12) },
  error: { fontSize: scale(8), fontFamily: fonts.medium },
});
