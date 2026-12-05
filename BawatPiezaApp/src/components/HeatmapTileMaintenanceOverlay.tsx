import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { AppText as Text } from './app-text';
import { scale } from './glass-ui';
import { supabase } from '../lib/supabase';
import { fonts, useTheme } from '../theme';

export type MaintenanceTile = {
  tile_id: string;
  display_label?: string;
  marker_label?: string;
  channel_number: number | null;
  x_coord: number;
  y_coord: number;
  health_status: 'healthy' | 'degraded' | 'offline' | 'unknown';
  maintenance_reason: string | null;
  last_harvest_at: string | null;
  anomaly_score: number | null;
};

type ConfiguredTile = {
  id: number;
  label: string;
};

type Props = {
  configuredTiles: readonly ConfiguredTile[];
  onTileHealthChange: (tiles: MaintenanceTile[]) => void;
};

let tileHealthSubscriptionSequence = 0;

function statusColor(status: MaintenanceTile['health_status']): string {
  if (status === 'offline') return '#EF4444';
  if (status === 'degraded') return '#F59E0B';
  if (status === 'unknown') return '#94A3B8';
  return '#22C55E';
}

function lastHarvestLabel(tile: MaintenanceTile): string {
  if (tile.health_status === 'unknown') {
    return 'Harvest history is not linked to this configured tile yet.';
  }
  const value = tile.last_harvest_at;
  if (!value) return 'No harvest has been recorded yet.';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Last-harvest time unavailable.';
  return `Last harvested ${new Intl.DateTimeFormat('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Manila',
  }).format(date)}`;
}

export function HeatmapTileMaintenanceOverlay({
  configuredTiles,
  onTileHealthChange,
}: Props) {
  const { colors: c, mode } = useTheme();
  const [tiles, setTiles] = useState<MaintenanceTile[]>([]);
  const [selected, setSelected] = useState<MaintenanceTile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadTiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
      if (!hubId) {
        setTiles([]);
        onTileHealthChange([]);
        return;
      }
      const { data, error: queryError } = await supabase
        .from('tiles')
        .select('tile_id,channel_number,x_coord,y_coord,health_status,maintenance_reason,last_harvest_at,anomaly_score')
        .eq('hub_id', hubId)
        .order('y_coord', { ascending: true })
        .order('x_coord', { ascending: true });
      if (queryError) throw queryError;
      const loadedTiles = (data ?? []).map((tile, index) => tile.channel_number === null
        ? {
            ...tile,
            display_label: `Tile ${index + 1}`,
            marker_label: String(index + 1),
            health_status: 'unknown' as const,
          }
        : tile) as MaintenanceTile[];
      setTiles(loadedTiles);
      onTileHealthChange(loadedTiles);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : String(loadError);
      setError(message);
      console.warn('[heatmap] tile maintenance overlay could not be loaded', loadError);
    } finally {
      setLoading(false);
    }
  }, [onTileHealthChange]);

  useFocusEffect(useCallback(() => {
    let cancelled = false;
    let subscription: ReturnType<typeof supabase.channel> | undefined;

    const watchTileHealth = async () => {
      const hubId = await AsyncStorage.getItem('bawatpieza_hub_id');
      if (cancelled || !hubId) {
        void loadTiles();
        return;
      }

      subscription = supabase
        .channel(`tile-health:${hubId}:${++tileHealthSubscriptionSequence}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'tiles',
            filter: `hub_id=eq.${hubId}`,
          },
          () => void loadTiles(),
        )
        .subscribe((status, subscribeError) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn('[heatmap] live tile-health subscription failed', subscribeError);
          }
        });
      void loadTiles();
    };

    void watchTileHealth().catch((watchError) => {
      console.warn('[heatmap] could not start live tile-health updates', watchError);
      void loadTiles();
    });

    return () => {
      cancelled = true;
      if (subscription) void supabase.removeChannel(subscription);
    };
  }, [loadTiles]));

  const flagged = useMemo(
    () => tiles.filter((tile) =>
      tile.health_status === 'degraded' || tile.health_status === 'offline',
    ),
    [tiles],
  );
  const statusText = `${flagged.length} tile${flagged.length === 1 ? '' : 's'} need attention`;

  return (
    <View style={[styles.inlineContainer, { borderTopColor: c.line }]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.eyebrow, { color: c.accent }]}>TILE HEALTH</Text>
          <Text style={[styles.title, { color: c.text }]}>Live maintenance status</Text>
        </View>
        <Pressable
          onPress={() => void loadTiles()}
          accessibilityRole="button"
          accessibilityLabel="Refresh tile maintenance status"
          style={[styles.refresh, { backgroundColor: c.surfaceMuted, borderColor: c.line }]}
        >
          <Ionicons name="refresh" size={scale(14)} color={c.accent} />
        </Pressable>
      </View>

      {loading ? <ActivityIndicator color={c.accent} /> : null}
      {!loading && tiles.length === 0 && configuredTiles.length > 0 ? (
        <Text style={[styles.detail, { color: c.muted }]}>
          Tile health data is not linked yet. Traffic heat remains available above.
        </Text>
      ) : null}
      {flagged.length > 0 ? (
        <Pressable
          onPress={() => setSelected(flagged[0] ?? null)}
          accessibilityRole="button"
          accessibilityLabel={`Maintenance alert for channel ${flagged[0]?.channel_number ?? 'unknown'}`}
          style={[styles.banner, { backgroundColor: mode === 'dark' ? '#3A2116' : '#FFF2E5', borderColor: '#F59E0B' }]}
        >
          <Ionicons name="warning" size={scale(16)} color={statusColor(flagged[0]?.health_status ?? 'degraded')} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.bannerTitle, { color: c.text }]}>{statusText}</Text>
            <Text numberOfLines={2} style={[styles.bannerCopy, { color: c.textSoft }]}>
              Channel {flagged[0]?.channel_number ?? 'unassigned'}: {flagged[0]?.maintenance_reason ?? 'Inspect this tile and its wiring.'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={scale(13)} color={c.muted} />
        </Pressable>
      ) : null}

      <View style={styles.legend}>
        {([
          ['#22C55E', 'Healthy'],
          ['#F59E0B', 'Degraded'],
          ['#EF4444', 'Offline'],
          ['#94A3B8', 'Unknown'],
        ] as const).map(([color, label]) => (
          <View key={label} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: color }]} />
            <Text style={[styles.legendText, { color: c.muted }]}>{label}</Text>
          </View>
        ))}
        <Text style={[styles.hint, { color: c.muted }]}>
          Status dots appear on each tile above
        </Text>
      </View>
      {error ? <Text style={[styles.error, { color: c.orange }]}>{error}</Text> : null}

      <Modal
        visible={selected !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelected(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: c.surface, borderColor: c.line }]}>
            <View style={styles.modalHeader}>
              <View style={[styles.modalIcon, { backgroundColor: selected ? `${statusColor(selected.health_status)}22` : c.surfaceMuted }]}>
                <Ionicons name="construct-outline" size={scale(18)} color={selected ? statusColor(selected.health_status) : c.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.modalTitle, { color: c.text }]}>
                  {selected?.display_label ?? `Tile channel ${selected?.channel_number ?? 'unassigned'}`}
                </Text>
                <Text style={[styles.detail, { color: selected ? statusColor(selected.health_status) : c.muted }]}>
                  {selected?.health_status.toUpperCase()}
                </Text>
              </View>
              <Pressable onPress={() => setSelected(null)} accessibilityRole="button" accessibilityLabel="Close maintenance details">
                <Ionicons name="close" size={scale(20)} color={c.muted} />
              </Pressable>
            </View>
            <Text style={[styles.modalReason, { color: c.text }]}>
              {selected?.maintenance_reason ?? (
                selected?.health_status === 'unknown'
                  ? 'This configured tile is visible, but it does not have a linked database record for health monitoring yet.'
                  : 'No current maintenance issue is reported.'
              )}
            </Text>
            <Text style={[styles.detail, { color: c.muted }]}>
              {selected ? lastHarvestLabel(selected) : ''}
            </Text>
            <Text style={[styles.action, { color: c.accent }]}>
              {selected?.health_status === 'unknown'
                ? 'Link this configured tile to a database tile record and hardware channel to enable maintenance detection.'
                : selected?.health_status === 'healthy'
                  ? 'No inspection is currently required.'
                  : 'Inspect the tile mechanism, its channel wiring, and the battery charge path before returning it to service.'}
            </Text>
            <Pressable
              onPress={() => setSelected(null)}
              style={[styles.doneButton, { backgroundColor: c.accent }]}
              accessibilityRole="button"
            >
              <Text style={[styles.doneText, { color: c.onAccent }]}>Done</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  inlineContainer: { marginTop: scale(8), paddingTop: scale(8), borderTopWidth: StyleSheet.hairlineWidth, gap: scale(8) },
  header: { flexDirection: 'row', alignItems: 'center', gap: scale(8) },
  eyebrow: { fontSize: scale(7), letterSpacing: 1.4, fontFamily: fonts.extrabold },
  title: { fontSize: scale(12), fontFamily: fonts.extrabold, marginTop: scale(2) },
  refresh: { width: scale(32), height: scale(32), alignItems: 'center', justifyContent: 'center', borderRadius: scale(10), borderWidth: 1 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: scale(8), borderWidth: 1, borderRadius: scale(11), padding: scale(10) },
  bannerTitle: { fontSize: scale(9), fontFamily: fonts.bold },
  bannerCopy: { fontSize: scale(8), fontFamily: fonts.medium, lineHeight: scale(12), marginTop: scale(2) },
  legend: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: scale(9) },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: scale(4) },
  legendDot: { width: scale(7), height: scale(7), borderRadius: scale(4) },
  legendText: { fontSize: scale(7), fontFamily: fonts.medium },
  hint: { marginLeft: 'auto', fontSize: scale(7), fontFamily: fonts.medium },
  error: { fontSize: scale(8), fontFamily: fonts.medium },
  modalBackdrop: { flex: 1, padding: scale(20), justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.62)' },
  modalCard: { borderRadius: scale(17), borderWidth: 1, padding: scale(16), gap: scale(12) },
  modalHeader: { flexDirection: 'row', alignItems: 'center', gap: scale(9) },
  modalIcon: { width: scale(36), height: scale(36), borderRadius: scale(12), alignItems: 'center', justifyContent: 'center' },
  modalTitle: { fontSize: scale(12), fontFamily: fonts.extrabold },
  detail: { fontSize: scale(8), fontFamily: fonts.medium, lineHeight: scale(13) },
  modalReason: { fontSize: scale(9), fontFamily: fonts.semibold, lineHeight: scale(15) },
  action: { fontSize: scale(8), fontFamily: fonts.medium, lineHeight: scale(13) },
  doneButton: { borderRadius: scale(10), alignItems: 'center', justifyContent: 'center', paddingVertical: scale(9), marginTop: scale(2) },
  doneText: { fontSize: scale(9), fontFamily: fonts.bold },
});
