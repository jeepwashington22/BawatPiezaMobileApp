import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import Paho from "paho-mqtt";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AppText as Text } from "../../components/app-text";
import { ScreenShell } from "../../components/screen-shell";
import { scale } from "../../components/glass-ui";
import { RoomPreview } from "../../components/home-dashboard/room-preview";
import {
  ROOM_KIND_ORDER,
  ROOM_LABEL,
  SITE_SPECS_STORAGE_KEY,
  resolveSite,
  siteKey,
  roomKind,
  type RoomKind,
  type SiteSpec,
} from "../../components/home-dashboard/room-kind";
import { ZONES_STORAGE_KEY } from "../../lib/zone-storage";
import {
  notifyDashboardSceneConfigurationChanged,
  subscribeToLiveTileDetection,
} from "../../components/home-dashboard/dashboard-scene-config";
import { useAuth } from "../../hooks/use-auth";
import {
  deviceSetupRequiredKey,
  installedTileCountKey,
} from "../../lib/device-setup";
import {
  CHANNEL_PRIORITIES,
  type ChannelPriority,
} from "../../lib/device-priority";
import { supabase } from "../../lib/supabase";
import { apiFetch } from "../../lib/api";
import { notifyDeviceAccessChanged } from "../../components/device-status-banner";
import { fonts, useTheme } from "../../theme";

const MAX_BULBS_PER_ROOM = 1;

type RoomSetup = {
  name: string;
  bulbs: number;
  /** place type; "auto" / undefined = guess from the name */
  kind?: RoomKind | "auto";
  /** true = open-air (no walls / ceiling), undefined = the place type's default */
  open?: boolean;
};

const specOf = (room: RoomSetup): SiteSpec => ({
  kind: room.kind ?? "auto",
  open: room.open,
});

type ActiveChannelSetup = {
  channelNumber: number;
  room: RoomSetup;
  priority: ChannelPriority;
};

function parseActiveTileChannels(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const channels = value.map(Number);
  if (
    channels.some(
      (channel) =>
        !Number.isSafeInteger(channel) || channel < 1 || channel > 7,
    )
  ) {
    return null;
  }
  return [...new Set(channels)].sort((first, second) => first - second);
}

type StoredZone = {
  id: string;
  name: string;
  priority: ChannelPriority;
  watts: number;
  channel: number;
  installedBulbs: number;
  roomType: string;
  /** place type / flooring / open-air chosen in setup */
  site?: SiteSpec;
};

export default function DeviceSetupScreen() {
  const router = useRouter();
  const { hubId: routeHubId, returnTo } = useLocalSearchParams<{
    hubId?: string;
    returnTo?: string;
  }>();
  const { user } = useAuth();
  const { colors: c } = useTheme();

  const [activeChannels, setActiveChannels] = useState<ActiveChannelSetup[]>(
    [],
  );
  const [detectedTiles, setDetectedTiles] = useState<number>(0);
  const [liveDetectedTiles, setLiveDetectedTiles] = useState<number>(0);
  const [detectedTileChannels, setDetectedTileChannels] = useState<number[]>([]);
  const [loadingSetup, setLoadingSetup] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [setupComplete, setSetupComplete] = useState(false);
  const [activeHubId, setActiveHubId] = useState<string>("");
  const [navigationError, setNavigationError] = useState("");
  const [navigatingAfterSetup, setNavigatingAfterSetup] = useState(false);

  const continueAfterSetup = async (
    destination: "allocation" | "dashboard" | "heatmap",
  ) => {
    if (navigatingAfterSetup) return;
    setNavigatingAfterSetup(true);
    setNavigationError("");
    try {
      if (user?.id) {
        await AsyncStorage.removeItem(deviceSetupRequiredKey(user.id));
      }
      if (destination === "heatmap") {
        router.back();
      } else if (destination === "allocation") {
        router.replace({
          pathname: "/pages/power-management",
          params: { tab: "allocation", allocationIntro: "true" },
        });
      } else {
        router.replace("/home");
      }
    } catch (navigationErr) {
      console.error("[device-setup] Post-setup navigation failed:", navigationErr);
      setNavigationError("Setup was saved, but the selected screen could not be opened.");
    } finally {
      setNavigatingAfterSetup(false);
    }
  };

  useEffect(() => {
    void loadLocalHardwareConfiguration();
  }, [routeHubId]);

  const loadLocalHardwareConfiguration = async () => {
    setLoadingSetup(true);
    setError("");
    try {
      let targetHubId = "";

      // 1. Check for route parameter passed from provisioning
      if (
        routeHubId &&
        typeof routeHubId === "string" &&
        !routeHubId.startsWith("hub-f1-")
      ) {
        targetHubId = routeHubId.replace(/:/g, "").toLowerCase();
        await AsyncStorage.setItem("bawatpieza_hub_id", targetHubId);
      } else {
        // 2. Fall back to cached ID only if it is NOT a dummy "hub-f1-" string
        const cachedHubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (cachedHubId && !cachedHubId.startsWith("hub-f1-")) {
          targetHubId = cachedHubId.replace(/:/g, "").toLowerCase();
        } else if (cachedHubId?.startsWith("hub-f1-")) {
          // Clear legacy dummy ID from AsyncStorage
          await AsyncStorage.removeItem("bawatpieza_hub_id");
        }
      }

      const cachedTiles = await AsyncStorage.getItem("bawatpieza_temp_tiles");
      const cachedChannels = await AsyncStorage.getItem(
        "bawatpieza_temp_channels",
      );
      const cachedTileChannels = await AsyncStorage.getItem(
        "bawatpieza_temp_tile_channels",
      );

      const tileChannels: number[] = cachedTileChannels
        ? [...new Set(
            (JSON.parse(cachedTileChannels) as unknown[])
              .map(Number)
              .filter((channel) =>
                Number.isSafeInteger(channel) && channel >= 1 && channel <= 7,
              ),
          )]
        : [];
      const reportedTiles = cachedTiles ? Number(cachedTiles) : 0;
      const tilesCount = Math.max(
        tileChannels.length,
        Number.isSafeInteger(reportedTiles) && reportedTiles >= 1 && reportedTiles <= 7
          ? reportedTiles
          : 0,
      );
      const detectedChannels: number[] = cachedChannels
        ? JSON.parse(cachedChannels)
        : [1, 2];
      let configuredTileCount = tilesCount;
      let liveTileChannels = tileChannels;
      let liveTileCount = cachedTileChannels === null
        ? tilesCount
        : tileChannels.length;
      if (targetHubId) {
        try {
          const { data: savedSetup, error: setupError } = await supabase
            .from("device_setups")
            .select("installed_tile_count,detected_tile_count,setup_payload")
            .eq("hub_id", targetHubId)
            .maybeSingle();
          if (setupError) throw setupError;
          if (savedSetup) {
            const savedInstalledCount = Number(savedSetup.installed_tile_count);
            if (
              Number.isSafeInteger(savedInstalledCount) &&
              savedInstalledCount >= 0
            ) {
              configuredTileCount = Math.max(
                configuredTileCount,
                savedInstalledCount,
              );
            }
            const savedDetectedCount = Number(savedSetup.detected_tile_count);
            if (Number.isSafeInteger(savedDetectedCount) && savedDetectedCount >= 0) {
              liveTileCount = savedDetectedCount;
              configuredTileCount = Math.max(configuredTileCount, savedDetectedCount);
            }
            const savedChannels = savedSetup.setup_payload?.tile_channels;
            if (Array.isArray(savedChannels)) {
              liveTileChannels = [...new Set(
                savedChannels
                  .map(Number)
                  .filter((channel) =>
                    Number.isSafeInteger(channel) && channel >= 1 && channel <= 7,
                  ),
              )];
            }
          }
        } catch (setupError) {
          console.warn("[device-setup] Could not load live tile detection", setupError);
        }
      }

      const schoolNames = [
        "F1 Hallway",
        "F1 Room 101",
        "F1 Laboratory",
        "F1 Faculty Room",
      ];

      let savedSpecs: Record<string, SiteSpec> = {};
      try {
        const rawSpecs = await AsyncStorage.getItem(SITE_SPECS_STORAGE_KEY);
        if (rawSpecs) savedSpecs = JSON.parse(rawSpecs);
      } catch {
        // ignore a corrupt cache: fall back to auto-detect
      }

      const mappedChannels: ActiveChannelSetup[] = detectedChannels.map(
        (chNum, idx) => {
          const name = schoolNames[idx] ?? `F1 Room 10${chNum}`;
          const saved = savedSpecs[siteKey(name)];
          return {
            channelNumber: chNum,
            room: {
              name,
              bulbs: 1,
              kind: saved?.kind ?? "auto",
              open: saved?.open,
            },
            priority: "low" as const,
          };
        },
      );

      setActiveChannels(mappedChannels);
      setDetectedTiles(configuredTileCount);
      setLiveDetectedTiles(liveTileCount);
      setDetectedTileChannels(liveTileChannels);
      setActiveHubId(targetHubId);
    } catch (err: any) {
      console.error("[device-setup] Local configuration load failed:", err);
      setError("Could not load local hardware configuration. Using defaults.");
      setActiveChannels([
        {
          channelNumber: 1,
          room: { name: "F1 Hallway", bulbs: 1 },
          priority: "low",
        },
        {
          channelNumber: 2,
          room: { name: "F1 Room 101", bulbs: 1 },
          priority: "low",
        },
      ]);
      setDetectedTiles(0);
      setLiveDetectedTiles(0);
      setDetectedTileChannels([]);
    } finally {
      setLoadingSetup(false);
    }
  };

  useEffect(() => {
    if (!activeHubId) return undefined;
    let active = true;
    let hasLoggedRefreshError = false;
    let lastTelemetryAtMs = 0;
    let connecting = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const applyDetection = (detection: {
      installedTileCount: number;
      detectedTileCount: number;
      activeTileChannels: number[];
    }) => {
      if (Date.now() - lastTelemetryAtMs < 10_000) return;
      setDetectedTiles((current) =>
        current === detection.installedTileCount
          ? current
          : detection.installedTileCount,
      );
      setLiveDetectedTiles((current) =>
        current === detection.detectedTileCount
          ? current
          : detection.detectedTileCount,
      );
      setDetectedTileChannels((current) =>
        current.join(",") === detection.activeTileChannels.join(",")
          ? current
          : detection.activeTileChannels,
      );
    };
    const applyTelemetryDetection = (activeTileChannels: number[]) => {
      setLiveDetectedTiles((current) =>
        current === activeTileChannels.length
          ? current
          : activeTileChannels.length,
      );
      setDetectedTileChannels((current) =>
        current.join(",") === activeTileChannels.join(",")
          ? current
          : activeTileChannels,
      );
      setDetectedTiles((current) =>
        current >= activeTileChannels.length
          ? current
          : activeTileChannels.length,
      );
    };
    const cleanHubId = activeHubId.replace(/:/g, "").toLowerCase();
    const telemetryTopic = `bawatpieza/devices/${cleanHubId}/telemetry`;
    const client = new Paho.Client(
      "broker.hivemq.com",
      8884,
      "/mqtt",
      `app-setup-${Math.random().toString(16).slice(2, 10)}`,
    );
    let connectMQTT = () => {};
    const scheduleReconnect = () => {
      if (!active || reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectMQTT();
      }, 3_000);
    };
    connectMQTT = () => {
      if (!active || connecting || client.isConnected()) return;
      connecting = true;
      client.connect({
        useSSL: true,
        timeout: 5,
        onSuccess: () => {
          connecting = false;
          if (!active) {
            if (client.isConnected()) client.disconnect();
            return;
          }
          try {
            client.subscribe(telemetryTopic);
          } catch (error) {
            console.warn("[device-setup] MQTT telemetry subscription failed", error);
            if (client.isConnected()) client.disconnect();
            scheduleReconnect();
          }
        },
        onFailure: (error: unknown) => {
          connecting = false;
          if (!active) return;
          console.warn("[device-setup] MQTT telemetry connection failed", error);
          scheduleReconnect();
        },
      });
    };
    client.onConnectionLost = () => {
      connecting = false;
      scheduleReconnect();
    };
    client.onMessageArrived = (message: Paho.Message) => {
      if (!active || message.destinationName !== telemetryTopic) return;
      try {
        const telemetry = JSON.parse(message.payloadString) as {
          active_tile_channels?: unknown;
        };
        const activeTileChannels = parseActiveTileChannels(
          telemetry.active_tile_channels,
        );
        if (activeTileChannels === null) return;
        lastTelemetryAtMs = Date.now();
        applyTelemetryDetection(activeTileChannels);
      } catch (error) {
        console.warn("[device-setup] Could not parse live tile telemetry", error);
      }
    };
    const refreshDetection = async () => {
      try {
        const { data, error } = await supabase
          .from("device_setups")
          .select("installed_tile_count,detected_tile_count,setup_payload")
          .eq("hub_id", activeHubId)
          .maybeSingle();
        if (error) throw error;
        if (!active || !data) return;

        const detectedCount = Number(data.detected_tile_count);
        const installedCount = Number(data.installed_tile_count);
        const activeTileChannels = parseActiveTileChannels(
          data.setup_payload?.tile_channels,
        );
        if (
          !Number.isSafeInteger(installedCount) ||
          installedCount < 0 ||
          !Number.isSafeInteger(detectedCount) ||
          detectedCount < 0 ||
          activeTileChannels === null
        ) {
          return;
        }
        applyDetection({
          installedTileCount: installedCount,
          detectedTileCount: detectedCount,
          activeTileChannels,
        });
        hasLoggedRefreshError = false;
      } catch (error) {
        if (!hasLoggedRefreshError) {
          console.warn("[device-setup] Could not refresh live tile detection", error);
          hasLoggedRefreshError = true;
        }
      }
    };
    const unsubscribe = subscribeToLiveTileDetection(activeHubId, applyDetection);
    connectMQTT();
    void refreshDetection();
    const refreshInterval = setInterval(() => void refreshDetection(), 5_000);

    return () => {
      active = false;
      clearInterval(refreshInterval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (client.isConnected()) client.disconnect();
      unsubscribe();
    };
  }, [activeHubId]);

  const updateChannelRoom = (index: number, updates: Partial<RoomSetup>) => {
    setActiveChannels((prev) =>
      prev.map((item, i) =>
        i === index ? { ...item, room: { ...item.room, ...updates } } : item,
      ),
    );
  };

  const updateChannelPriority = (index: number, priority: ChannelPriority) => {
    setActiveChannels((prev) =>
      prev.map((item, i) => (i === index ? { ...item, priority } : item)),
    );
  };

  const finishSetup = async () => {
    if (!user?.id) {
      setError("User session missing. Please sign in again.");
      return;
    }

    if (!Number.isSafeInteger(detectedTiles) || detectedTiles < 1 || detectedTiles > 7) {
      setError("No valid tile count was received from the hub. Reconnect to the hub and scan its multiplexer again.");
      return;
    }

    if (activeChannels.some((item) => !item.room.name.trim())) {
      setError("Please assign a valid name for each detected channel.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      let rawHubId =
        activeHubId || (await AsyncStorage.getItem("bawatpieza_hub_id"));

      if (!rawHubId && routeHubId && typeof routeHubId === "string") {
        rawHubId = routeHubId;
      }

      // Reject empty or legacy hub-f1- dummy IDs
      if (!rawHubId || rawHubId.startsWith("hub-f1-")) {
        throw new Error(
          "ESP32 MAC address missing. Please return to the Provisioning screen and pair your hub.",
        );
      }

      const hubId = rawHubId.replace(/:/g, "").toLowerCase();
      await AsyncStorage.setItem("bawatpieza_hub_id", hubId);

      console.log(
        "[device-setup] Saving pairing & setup for MAC hubId:",
        hubId,
        "userId:",
        user.id,
      );

      // Pair first through the backend so an existing owner's hub can never
      // be reassigned, and do not write hub setup until ownership is verified.
      const { data: authData, error: authError } =
        await supabase.auth.getSession();
      if (authError) {
        throw new Error(`Could not verify your session: ${authError.message}`);
      }
      let token = authData.session?.access_token;
      if (!token) {
        const { data: refreshedAuth, error: refreshError } =
          await supabase.auth.refreshSession();
        if (refreshError) {
          throw new Error("Your session expired. Please sign in again.");
        }
        token = refreshedAuth.session?.access_token;
      }
      if (!token) throw new Error("Your session expired. Please sign in again.");
      let pairingResponse = await apiFetch("/accounts/device-pairing", {
        method: "POST",
        headers: {
          Authorization: `******`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ hub_id: hubId }),
        timeoutMs: 8_000,
      });
      if (pairingResponse.status === 401) {
        const { data: refreshedAuth, error: refreshError } =
          await supabase.auth.refreshSession();
        const refreshedToken = refreshedAuth.session?.access_token;
        if (refreshError || !refreshedToken) {
          throw new Error("Your session expired. Please sign in again.");
        }
        pairingResponse = await apiFetch("/accounts/device-pairing", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${refreshedToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ hub_id: hubId }),
          timeoutMs: 8_000,
        });
      }
      const pairingResult = (await pairingResponse.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      if (!pairingResponse.ok) {
        throw new Error(
          pairingResult?.message ||
            pairingResult?.error ||
            `Failed to pair device (${pairingResponse.status}).`,
        );
      }

      // Save hub configuration only after the backend confirms pairing access.
      const { error: hubErr } = await supabase.from("hubs").upsert({
        id: hubId,
        name: "F1 Energy Hub",
        status: "online",
        installed_tiles: detectedTiles,
        active_room_channels: activeChannels.map((ch) => ch.channelNumber),
      });
      if (hubErr) {
        throw new Error(`Failed to save hub record: ${hubErr.message}`);
      }

      // 3. Insert/Upsert Device Setups Row (THROWS ERROR ON FAILURE)
      const setupPayload = {
        version: 1,
        tile_channels: detectedTileChannels,
        channels: activeChannels.map((ch) => ({
          channel: ch.channelNumber,
          priority_status: ch.priority,
          watts: null,
          rooms: [
            {
              name: ch.room.name.trim(),
              bulbs: ch.room.bulbs,
              place_type: specOf(ch.room).kind,
              site: specOf(ch.room),
            },
          ],
        })),
      };

      const { error: saveError } = await supabase.from("device_setups").upsert(
        {
          hub_id: hubId,
          installed_tile_count: detectedTiles,
          detected_tile_count: liveDetectedTiles,
          channel_count: activeChannels.length,
          room_count: activeChannels.length,
          setup_payload: setupPayload,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "hub_id" },
      );
      if (saveError) {
        throw new Error(`Failed to save channel setup: ${saveError.message}`);
      }

      // 4. Save hardware zones locally
      const stored = await AsyncStorage.getItem(ZONES_STORAGE_KEY);
      const existingZones = stored ? (JSON.parse(stored) as StoredZone[]) : [];

      const newZones: StoredZone[] = activeChannels.map((ch) => ({
        id: `setup-${user.id}-${ch.channelNumber}`,
        name: ch.room.name.trim(),
        priority: ch.priority,
        watts: 0,
        channel: ch.channelNumber,
        installedBulbs: ch.room.bulbs,
        roomType: "F1 School Zone",
        site: specOf(ch.room),
      }));

      // remember the place type / flooring per zone name so the dashboard
      // scene can draw the same site that was previewed here
      let specMap: Record<string, SiteSpec> = {};
      try {
        const rawSpecs = await AsyncStorage.getItem(SITE_SPECS_STORAGE_KEY);
        if (rawSpecs) specMap = JSON.parse(rawSpecs);
      } catch {
        specMap = {};
      }
      activeChannels.forEach((ch) => {
        specMap[siteKey(ch.room.name)] = specOf(ch.room);
      });

      const retained = existingZones.filter(
        (z) => !z.id.startsWith(`setup-${user.id}-`),
      );

      await Promise.all([
        AsyncStorage.setItem(
          installedTileCountKey(hubId),
          String(detectedTiles),
        ),
        AsyncStorage.setItem(
          ZONES_STORAGE_KEY,
          JSON.stringify([...retained, ...newZones]),
        ),
        AsyncStorage.setItem(SITE_SPECS_STORAGE_KEY, JSON.stringify(specMap)),
        AsyncStorage.removeItem(deviceSetupRequiredKey(user.id)),
      ]);

      console.log("[device-setup] Setup completed successfully!");
      notifyDashboardSceneConfigurationChanged();
      notifyDeviceAccessChanged(true);
      setSetupComplete(true);
    } catch (err: any) {
      console.error("[device-setup] FATAL Error during setup:", err);
      setError(err?.message || "Could not finish setup. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ScreenShell scroll title="Device Setup" showNoDeviceNotice={false}>
        <View style={styles.header}>
          <View style={styles.headerIcon}>
            <Ionicons
              name="hardware-chip-outline"
              size={scale(23)}
              color="#F97316"
            />
          </View>
          <View style={styles.headerCopy}>
            <Text style={[styles.eyebrow, { color: c.muted }]}>
              FIRST FLOOR (F1) HARDWARE SETUP
            </Text>
            <Text style={[styles.heading, { color: c.text }]}>
              Configure F1 School Zones
            </Text>
            <Text style={[styles.subtitle, { color: c.muted }]}>
              Assigned relay channels and kinetic tile arrays for building 1st
              floor.
            </Text>
          </View>
        </View>

        {loadingSetup ? (
          <View
            style={{
              padding: scale(20),
              alignItems: "center",
              marginTop: scale(40),
            }}
          >
            <ActivityIndicator size="large" color="#F97316" />
            <Text
              style={{
                marginTop: 10,
                color: c.muted,
                fontFamily: fonts.medium,
              }}
            >
              Loading F1 hardware configuration...
            </Text>
          </View>
        ) : (
          <>
            <View
              style={[
                styles.statusCard,
                { backgroundColor: c.surface, borderColor: c.line },
              ]}
            >
              <View style={styles.statusRow}>
                <View style={styles.statusItem}>
                  <Ionicons name="triangle" size={scale(20)} color="#FDBA74" />
                  <View style={styles.statusTextCol}>
                    <Text style={[styles.statusLabel, { color: c.muted }]}>
                      DETECTED TILES
                    </Text>
                    <Text style={[styles.statusValue, { color: c.text }]}>
                      {liveDetectedTiles}
                    </Text>
                    <Text style={[styles.statusLabel, { color: c.muted }]}>
                      of {detectedTiles} configured
                    </Text>
                  </View>
                </View>
                <View style={styles.statusDivider} />
                <View style={styles.statusItem}>
                  <Ionicons
                    name="flash-outline"
                    size={scale(20)}
                    color="#FDBA74"
                  />
                  <View style={styles.statusTextCol}>
                    <Text style={[styles.statusLabel, { color: c.muted }]}>
                      ACTIVE RELAYS
                    </Text>
                    <Text style={[styles.statusValue, { color: c.text }]}>
                      {activeChannels.length}
                    </Text>
                  </View>
                </View>
              </View>
              <Pressable
                onPress={loadLocalHardwareConfiguration}
                style={styles.refreshButton}
              >
                <Ionicons name="refresh" size={scale(14)} color="#F97316" />
                <Text style={styles.refreshText}>Reload Configuration</Text>
              </Pressable>
            </View>

            {activeChannels.map((item, index) => (
              <View
                key={`ch-${item.channelNumber}`}
                style={[
                  styles.channelCard,
                  { backgroundColor: c.surface, borderColor: c.line },
                ]}
              >
                <View style={styles.channelHeader}>
                  <View>
                    <Text style={[styles.channelLabel, { color: c.muted }]}>
                      ACTIVE RELAY PIN
                    </Text>
                    <Text style={[styles.channelTitle, { color: c.text }]}>
                      Channel {item.channelNumber}
                    </Text>
                  </View>
                </View>

                <View style={[styles.roomCard, { borderColor: c.line }]}>
                  <Text style={[styles.roomTitle, { color: c.text }]}>
                    Assigned F1 Location Name
                  </Text>
                  <TextInput
                    value={item.room.name}
                    onChangeText={(name) => updateChannelRoom(index, { name })}
                    placeholder="e.g. F1 Hallway, Main Sidewalk, Covered Walkway"
                    placeholderTextColor={c.muted}
                    style={[
                      styles.roomNameInput,
                      {
                        color: c.text,
                        borderColor: c.line,
                        backgroundColor: c.surfaceMuted,
                      },
                    ]}
                  />
                  <Text style={[styles.roomTitle, styles.sectionGap, { color: c.text }]}>
                    Place type
                  </Text>
                  <View style={styles.chipRow}>
                    {(["auto", ...ROOM_KIND_ORDER] as const).map((k) => {
                      const selected = (item.room.kind ?? "auto") === k;
                      const label =
                        k === "auto"
                          ? `Auto · ${ROOM_LABEL[roomKind(item.room.name)]}`
                          : ROOM_LABEL[k];
                      return (
                        <Pressable
                          key={k}
                          onPress={() =>
                            updateChannelRoom(index, {
                              kind: k,
                              open: undefined,
                            })
                          }
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          style={[
                            styles.chip,
                            {
                              borderColor: selected ? "#F97316" : c.line,
                              backgroundColor: selected
                                ? "rgba(249,115,22,0.14)"
                                : c.surfaceMuted,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              { color: selected ? "#F97316" : c.text },
                            ]}
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {item.room.kind === "custom" && (
                    <Text style={[styles.hint, { color: c.muted }]}>
                      Other: type the place&apos;s name above (e.g. “Jeepney Terminal
                      Ramp”), then choose whether it is indoors or open-air.
                    </Text>
                  )}

                  {item.room.kind === "custom" && (
                  <View style={styles.chipRow}>
                    {[
                      { label: "Indoor (walls)", value: false },
                      { label: "Open-air (outdoor)", value: true },
                    ].map((opt) => {
                      const selected =
                        resolveSite(item.room.name, specOf(item.room)).open === opt.value;
                      return (
                        <Pressable
                          key={opt.label}
                          onPress={() => updateChannelRoom(index, { open: opt.value })}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          style={[
                            styles.chip,
                            {
                              borderColor: selected ? "#F97316" : c.line,
                              backgroundColor: selected
                                ? "rgba(249,115,22,0.14)"
                                : c.surfaceMuted,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              { color: selected ? "#F97316" : c.text },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  )}

                  <RoomPreview
                    name={item.room.name}
                    spec={specOf(item.room)}
                    on
                    backgroundColor={c.surfaceMuted}
                    labelColor={c.muted}
                    style={{ marginTop: scale(10) }}
                  />
                  <View style={styles.bulbRow}>
                    <Text style={[styles.bulbLabel, { color: c.muted }]}>
                      Connected Bulbs
                    </Text>
                    <View style={styles.bulbStepper}>
                      <Pressable
                        onPress={() =>
                          updateChannelRoom(index, {
                            bulbs: Math.max(1, item.room.bulbs - 1),
                          })
                        }
                        disabled={item.room.bulbs <= 1}
                        style={styles.bulbButton}
                      >
                        <Ionicons
                          name="remove"
                          size={scale(16)}
                          color="#F97316"
                        />
                      </Pressable>
                      <Text style={[styles.bulbValue, { color: c.text }]}>
                        {item.room.bulbs}
                      </Text>
                      <Pressable
                        onPress={() =>
                          updateChannelRoom(index, {
                            bulbs: Math.min(
                              MAX_BULBS_PER_ROOM,
                              item.room.bulbs + 1,
                            ),
                          })
                        }
                        disabled={item.room.bulbs >= MAX_BULBS_PER_ROOM}
                        style={styles.bulbButton}
                      >
                        <Ionicons name="add" size={scale(16)} color="#F97316" />
                      </Pressable>
                    </View>
                  </View>
                  <Text style={[styles.roomTitle, styles.priorityTitle, { color: c.text }]}>
                    CHANNEL PRIORITY STATUS
                  </Text>
                  <View style={styles.priorityOptions}>
                    {CHANNEL_PRIORITIES.map((option) => {
                      const selected = item.priority === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          accessibilityLabel={`${option.label} priority, ${option.percentage}%`}
                          onPress={() =>
                            updateChannelPriority(index, option.value)
                          }
                          style={[
                            styles.priorityOption,
                            {
                              backgroundColor: selected
                                ? "#F97316"
                                : c.surfaceMuted,
                              borderColor: selected ? "#F97316" : c.line,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.priorityLabel,
                              { color: selected ? "#FFFFFF" : c.text },
                            ]}
                          >
                            {option.label}
                          </Text>
                          <Text
                            style={[
                              styles.priorityPercent,
                              { color: selected ? "#FFFFFF" : c.muted },
                            ]}
                          >
                            {option.percentage}%
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </View>
            ))}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <View style={styles.roomActions}>
              <Pressable
                onPress={() => void finishSetup()}
                disabled={saving}
                style={[
                  styles.continueButton,
                  styles.saveButton,
                  saving && { opacity: 0.65 },
                ]}
              >
                <Text style={styles.continueText}>
                  {saving ? "Saving Setup..." : "Complete Setup"}
                </Text>
                <Ionicons
                  name="checkmark-circle"
                  size={scale(17)}
                  color="#FFFFFF"
                />
              </Pressable>
            </View>
          </>
        )}
      </ScreenShell>

      <Modal
        visible={setupComplete}
        transparent
        animationType="fade"
        onRequestClose={() => {
          void continueAfterSetup(returnTo === "heatmap" ? "heatmap" : "dashboard");
        }}
      >
        <View style={styles.successOverlay}>
          <View
            style={[
              styles.successCard,
              { backgroundColor: c.surface, borderColor: c.line },
            ]}
          >
            <Ionicons
              name="checkmark-circle"
              size={scale(46)}
              color="#16A34A"
              style={styles.successIcon}
            />
            <Text style={[styles.successTitle, { color: c.text }]}>
              Setup Complete
            </Text>
            <Text style={[styles.successCopy, { color: c.muted }]}>
              {returnTo === "heatmap"
                ? "Your F1 hub and hardware configuration are saved. Return to Heatmap when you are ready."
                : "Your F1 hub pairing and room configuration are saved. Choose whether to set up an allocation or go straight to the dashboard. Allocation setup lets you choose System Allocation or Schedule Allocation."}
            </Text>
            {navigationError ? (
              <Text style={styles.navigationError}>{navigationError}</Text>
            ) : null}
            <View style={styles.successActions}>
              {returnTo === "heatmap" ? (
                <Pressable
                  onPress={() => void continueAfterSetup("heatmap")}
                  disabled={navigatingAfterSetup}
                  style={[
                    styles.successPrimaryButton,
                    navigatingAfterSetup && { opacity: 0.65 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Return to Heatmap"
                >
                  {navigatingAfterSetup ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <Ionicons name="arrow-back" size={scale(16)} color="#FFFFFF" />
                  )}
                  <Text style={styles.successPrimaryText}>Return to Heatmap</Text>
                </Pressable>
              ) : (
                <>
                  <Pressable
                    onPress={() => void continueAfterSetup("allocation")}
                    disabled={navigatingAfterSetup}
                    style={[
                      styles.successPrimaryButton,
                      navigatingAfterSetup && { opacity: 0.65 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Set up allocation"
                  >
                    {navigatingAfterSetup ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <Ionicons name="options-outline" size={scale(16)} color="#FFFFFF" />
                    )}
                    <Text style={styles.successPrimaryText}>Set up Allocation</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void continueAfterSetup("dashboard")}
                    disabled={navigatingAfterSetup}
                    style={[
                      styles.successSecondaryButton,
                      { borderColor: c.line },
                      navigatingAfterSetup && { opacity: 0.65 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Go to Dashboard"
                  >
                    <Text style={[styles.successSecondaryText, { color: c.text }]}>
                      Go to Dashboard
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(12),
    paddingVertical: scale(8),
    marginBottom: scale(10),
  },
  headerIcon: {
    width: scale(48),
    height: scale(48),
    borderRadius: scale(16),
    backgroundColor: "rgba(249,115,22,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerCopy: { flex: 1 },
  eyebrow: {
    fontSize: scale(8),
    letterSpacing: 1.2,
    fontFamily: fonts.extrabold,
  },
  heading: {
    fontSize: scale(20),
    fontFamily: fonts.extrabold,
    marginTop: scale(2),
  },
  subtitle: {
    fontSize: scale(9),
    fontFamily: fonts.medium,
    lineHeight: scale(14),
    marginTop: scale(3),
  },

  statusCard: {
    borderWidth: 1,
    borderRadius: scale(16),
    padding: scale(16),
    marginBottom: scale(16),
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
  },
  statusItem: { flexDirection: "row", alignItems: "center", gap: scale(10) },
  statusTextCol: { alignItems: "flex-start" },
  statusLabel: {
    fontSize: scale(8),
    fontFamily: fonts.bold,
    letterSpacing: 0.8,
  },
  statusValue: { fontSize: scale(16), fontFamily: fonts.extrabold },
  statusDivider: {
    width: 1,
    height: scale(24),
    backgroundColor: "rgba(150,150,150,0.3)",
  },
  refreshButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(6),
    marginTop: scale(14),
    paddingTop: scale(12),
    borderTopWidth: 1,
    borderTopColor: "rgba(150,150,150,0.2)",
  },
  refreshText: {
    color: "#F97316",
    fontSize: scale(10),
    fontFamily: fonts.bold,
  },

  channelCard: {
    borderWidth: 1,
    borderRadius: scale(16),
    padding: scale(12),
    marginBottom: scale(10),
  },
  channelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  channelLabel: {
    fontSize: scale(8),
    letterSpacing: 1,
    fontFamily: fonts.extrabold,
  },
  channelTitle: {
    fontSize: scale(14),
    fontFamily: fonts.extrabold,
    marginTop: scale(2),
  },
  roomCard: { borderTopWidth: 1, paddingTop: scale(9), marginTop: scale(7) },
  roomTitle: {
    fontSize: scale(10),
    fontFamily: fonts.extrabold,
    marginBottom: scale(6),
  },
  roomNameInput: {
    minHeight: scale(40),
    borderWidth: 1,
    borderRadius: scale(11),
    paddingHorizontal: scale(11),
    fontSize: scale(10),
    fontFamily: fonts.medium,
  },
  sectionGap: { marginTop: scale(10) },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: scale(6),
    marginTop: scale(2),
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(5),
    borderWidth: 1,
    borderRadius: scale(999),
    paddingHorizontal: scale(10),
    paddingVertical: scale(6),
  },
  chipText: { fontSize: scale(9), fontFamily: fonts.bold },
  hint: {
    fontSize: scale(9),
    fontFamily: fonts.medium,
    marginTop: scale(6),
    lineHeight: scale(13),
  },
  bulbRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: scale(8),
  },
  bulbLabel: { fontSize: scale(9), fontFamily: fonts.bold },
  bulbStepper: { flexDirection: "row", alignItems: "center", gap: scale(10) },
  bulbButton: {
    width: scale(28),
    height: scale(28),
    borderRadius: scale(8),
    backgroundColor: "rgba(249,115,22,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  bulbValue: {
    minWidth: scale(16),
    textAlign: "center",
    fontSize: scale(12),
    fontFamily: fonts.extrabold,
  },
  priorityTitle: { marginTop: scale(13) },
  priorityOptions: { flexDirection: "row", gap: scale(7) },
  priorityOption: {
    flex: 1,
    minHeight: scale(42),
    borderWidth: 1,
    borderRadius: scale(10),
    alignItems: "center",
    justifyContent: "center",
  },
  priorityLabel: { fontSize: scale(9), fontFamily: fonts.extrabold },
  priorityPercent: { fontSize: scale(8), fontFamily: fonts.medium, marginTop: 1 },
  error: {
    color: "#C2410C",
    fontSize: scale(9),
    fontFamily: fonts.bold,
    marginBottom: scale(9),
  },
  roomActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(9),
    marginTop: scale(5),
    marginBottom: scale(24),
  },
  continueButton: {
    minHeight: scale(49),
    borderRadius: scale(15),
    backgroundColor: "#F97316",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(8),
    paddingHorizontal: scale(16),
  },
  saveButton: { flex: 1, marginBottom: 0 },
  continueText: {
    color: "#FFFFFF",
    fontSize: scale(12),
    fontFamily: fonts.extrabold,
  },
  successOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    padding: scale(24),
  },
  successCard: {
    width: "100%",
    maxWidth: scale(380),
    alignItems: "center",
    borderWidth: 1,
    borderRadius: scale(22),
    padding: scale(24),
  },
  successIcon: { marginBottom: scale(10) },
  successTitle: {
    fontSize: scale(17),
    fontFamily: fonts.extrabold,
    textAlign: "center",
  },
  successCopy: {
    fontSize: scale(11),
    fontFamily: fonts.medium,
    lineHeight: scale(17),
    textAlign: "center",
    marginTop: scale(8),
  },
  successActions: {
    alignSelf: "stretch",
    gap: scale(9),
    marginTop: scale(18),
  },
  successPrimaryButton: {
    minHeight: scale(46),
    borderRadius: scale(14),
    backgroundColor: "#F97316",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(8),
    paddingHorizontal: scale(14),
  },
  successPrimaryText: {
    color: "#FFFFFF",
    fontSize: scale(11),
    fontFamily: fonts.extrabold,
  },
  successSecondaryButton: {
    minHeight: scale(44),
    borderRadius: scale(14),
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: scale(14),
  },
  successSecondaryText: {
    fontSize: scale(11),
    fontFamily: fonts.extrabold,
  },
  navigationError: {
    color: "#DC2626",
    fontSize: scale(10),
    fontFamily: fonts.semibold,
    lineHeight: scale(15),
    textAlign: "center",
    marginTop: scale(8),
  },
});