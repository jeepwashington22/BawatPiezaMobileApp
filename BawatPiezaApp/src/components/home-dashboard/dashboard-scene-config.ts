import AsyncStorage from "@react-native-async-storage/async-storage";
import { DeviceEventEmitter } from "react-native";

import {
  installedTileCountKey,
  normalizeTileGridDimensions,
  normalizeTilePlacements,
  type TileGridDimensions,
  type TilePlacement,
} from "../../lib/device-setup";
import { supabase } from "../../lib/supabase";
import { ZONES_STORAGE_KEY } from "../../lib/zone-storage";
import {
  SITE_SPECS_STORAGE_KEY,
  siteKey,
  type RoomKind,
  type SiteSpec,
} from "./room-kind";
import type { DashboardZone } from "./dashboard-actions";

export const DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT =
  "bawatpieza:dashboard-scene-configuration-changed";

export function notifyDashboardSceneConfigurationChanged() {
  DeviceEventEmitter.emit(DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT);
}

type SetupChannel = {
  channel: number;
  rooms?: {
    name?: string;
    bulbs?: number;
    place_type?: RoomKind | "auto";
    site?: SiteSpec;
  }[];
};

export async function loadConfiguredDashboardZones(
  hubId?: string | null,
): Promise<DashboardZone[]> {
  const selectedHubId =
    hubId === undefined
      ? await AsyncStorage.getItem("bawatpieza_hub_id")
      : hubId;
  if (!selectedHubId) return [];

  let savedSiteSpecs: Record<string, SiteSpec> = {};
  try {
    const rawSiteSpecs = await AsyncStorage.getItem(SITE_SPECS_STORAGE_KEY);
    if (rawSiteSpecs) {
      savedSiteSpecs = JSON.parse(rawSiteSpecs) as Record<string, SiteSpec>;
    }
  } catch (error) {
    console.warn("[dashboard] Could not load saved place types", error);
  }

  let fetchedZones: DashboardZone[] = [];
  const { data, error } = await supabase
    .from("device_setups")
    .select("setup_payload")
    .eq("hub_id", selectedHubId)
    .maybeSingle();

  if (error) {
    console.warn("[dashboard] Could not load configured room setup", error);
  } else if (data?.setup_payload?.channels) {
    const payloadChannels = data.setup_payload.channels as SetupChannel[];
    fetchedZones = payloadChannels.map((channel) => {
      const room = channel.rooms?.[0];
      const roomName = room?.name || `Room Channel ${channel.channel}`;
      const bulbs = room?.bulbs || 1;
      const site =
        room?.site || room?.place_type
          ? {
              ...room?.site,
              kind: room?.place_type ?? room?.site?.kind,
            }
          : savedSiteSpecs[siteKey(roomName)];

      return {
        id: `ch-${channel.channel}`,
        name: roomName,
        source: "Battery",
        detail: `Relay CH${channel.channel} · ${bulbs} bulb${bulbs > 1 ? "s" : ""}`,
        on: false,
        channel: channel.channel,
        site,
      };
    });
  }

  if (fetchedZones.length === 0) {
    const localZonesValue = await AsyncStorage.getItem(ZONES_STORAGE_KEY);
    if (localZonesValue) {
      const localZones = JSON.parse(localZonesValue) as {
        id?: string;
        name?: string;
        channel?: number;
        installedBulbs?: number;
        site?: SiteSpec;
      }[];
      if (Array.isArray(localZones) && localZones.length > 0) {
        fetchedZones = localZones.map((zone, index) => {
          const channel = zone.channel || index + 1;
          const name = zone.name || `Room ${index + 1}`;
          const bulbs = zone.installedBulbs || 1;
          return {
            id: zone.id || `ch-${channel}`,
            name,
            source: "Battery",
            detail: `Relay CH${channel} · ${bulbs} bulb${bulbs > 1 ? "s" : ""}`,
            on: false,
            channel,
            site: zone.site ?? savedSiteSpecs[siteKey(zone.name)],
          };
        });
      }
    }
  }

  return fetchedZones;
}

export async function loadInstalledDashboardTileCount(
  hubId: string | null,
): Promise<number> {
  if (!hubId) return 0;

  try {
    const { data, error } = await supabase
      .from("device_setups")
      .select("installed_tile_count")
      .eq("hub_id", hubId)
      .maybeSingle();
    if (error) throw error;

    if (
      typeof data?.installed_tile_count === "number" &&
      Number.isSafeInteger(data.installed_tile_count) &&
      data.installed_tile_count >= 1
    ) {
      return data.installed_tile_count;
    }
  } catch (error) {
    console.error("[dashboard] failed to load installed tile setup", error);
  }

  const localCount = Number(
    await AsyncStorage.getItem(installedTileCountKey(hubId)),
  );
  return Number.isSafeInteger(localCount) && localCount >= 1 ? localCount : 0;
}

export type DashboardTileLayout = {
  tilePlacements: TilePlacement[];
  tileGridDimensions: TileGridDimensions;
};

export async function loadDashboardTileLayout(
  hubId: string | null,
  tileCount: number,
): Promise<DashboardTileLayout> {
  let savedTilePlacements: unknown = null;
  let savedGridDimensions: unknown = null;

  if (hubId) {
    try {
      const { data, error } = await supabase
        .from("device_setups")
        .select("setup_payload")
        .eq("hub_id", hubId)
        .maybeSingle();
      if (error) throw error;
      savedTilePlacements = data?.setup_payload?.tile_placements;
      savedGridDimensions = data?.setup_payload?.tile_grid_dimensions;
    } catch (error) {
      console.warn("[dashboard] Could not load saved tile placement", error);
    }
  }

  const tilePlacements = normalizeTilePlacements(
    savedTilePlacements,
    tileCount,
  );
  return {
    tilePlacements,
    tileGridDimensions: normalizeTileGridDimensions(
      savedGridDimensions,
      tileCount,
      tilePlacements,
    ),
  };
}

export async function loadDetectedDashboardTileCount(
  hubId: string | null,
): Promise<number> {
  if (!hubId) return 0;

  try {
    const { data, error } = await supabase
      .from("device_setups")
      .select("detected_tile_count,installed_tile_count")
      .eq("hub_id", hubId)
      .maybeSingle();
    if (error) throw error;

    const detectedCount = Number(data?.detected_tile_count);
    if (Number.isSafeInteger(detectedCount) && detectedCount >= 0) {
      return detectedCount;
    }

    const installedCount = Number(data?.installed_tile_count);
    if (Number.isSafeInteger(installedCount) && installedCount >= 0) {
      return installedCount;
    }
  } catch (error) {
    console.warn("[dashboard] failed to load live detected tile count", error);
  }

  return loadInstalledDashboardTileCount(hubId);
}

export type LiveTileDetection = {
  installedTileCount: number;
  detectedTileCount: number;
  activeTileChannels: number[];
};

export type DashboardTileHealth = {
  channelNumber: number | null;
  healthStatus: string;
};

let tileDetectionSubscriptionSequence = 0;

export async function loadDashboardTileHealth(
  hubId: string | null,
): Promise<DashboardTileHealth[]> {
  if (!hubId) return [];

  try {
    const { data, error } = await supabase
      .from("tiles")
      .select("channel_number,health_status")
      .eq("hub_id", hubId)
      .order("channel_number", { ascending: true });
    if (error) throw error;

    return (data ?? []).map((tile) => ({
      channelNumber:
        typeof tile.channel_number === "number" ? tile.channel_number : null,
      healthStatus: tile.health_status ?? "unknown",
    }));
  } catch (error) {
    console.warn("[dashboard] failed to load tile health", error);
    return [];
  }
}

export function subscribeToLiveDashboardTileHealth(
  hubId: string,
  onChange: (tiles: DashboardTileHealth[]) => void,
): () => void {
  const channel = supabase
    .channel(`dashboard-tile-health:${hubId}:${++tileDetectionSubscriptionSequence}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "tiles",
        filter: `hub_id=eq.${hubId}`,
      },
      () => {
        void loadDashboardTileHealth(hubId).then(onChange);
      },
    )
    .subscribe((status, error) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn("[dashboard] live tile health subscription failed", error);
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
}

export function subscribeToLiveTileDetection(
  hubId: string,
  onChange: (detection: LiveTileDetection) => void,
): () => void {
  const channel = supabase
    .channel(`tile-detection:${hubId}:${++tileDetectionSubscriptionSequence}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "device_setups",
        filter: `hub_id=eq.${hubId}`,
      },
      (payload) => {
        const row = payload.new as {
          installed_tile_count?: unknown;
          detected_tile_count?: unknown;
          setup_payload?: { tile_channels?: unknown } | null;
        };
        const installedTileCount = Number(row.installed_tile_count);
        const detectedTileCount = Number(row.detected_tile_count);
        const rawChannels = row.setup_payload?.tile_channels;
        if (
          !Number.isSafeInteger(installedTileCount) ||
          installedTileCount < 0 ||
          !Number.isSafeInteger(detectedTileCount) ||
          detectedTileCount < 0 ||
          !Array.isArray(rawChannels)
        ) {
          return;
        }
        const activeTileChannels = rawChannels
          .map(Number)
          .filter((channelNumber) =>
            Number.isSafeInteger(channelNumber) &&
            channelNumber >= 1 &&
            channelNumber <= 7,
          );
        onChange({ installedTileCount, detectedTileCount, activeTileChannels });
      },
    )
    .subscribe((status, error) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn("[dashboard] live tile detection subscription failed", error);
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
}
