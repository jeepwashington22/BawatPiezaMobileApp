import AsyncStorage from "@react-native-async-storage/async-storage";
import { DeviceEventEmitter } from "react-native";

import { installedTileCountKey } from "../../lib/device-setup";
import { supabase } from "../../lib/supabase";
import { ZONES_STORAGE_KEY } from "../zone-management-screen";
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
