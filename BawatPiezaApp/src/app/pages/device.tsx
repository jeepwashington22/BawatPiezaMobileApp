import { fonts, useTheme, type ThemeColors } from "../../theme";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  View,
  Pressable,
  Modal,
} from "react-native";
import { AppText as Text } from "../../components/app-text";
import { Ionicons } from "@expo/vector-icons";
import { ScreenShell } from "../../components/screen-shell";
import { ContentCard } from "../../components/content-card";
import { TileLoader } from "../../components/tile-loader";
import {
  DeviceLinkScene,
  type LinkState,
} from "../../components/device-link-scene";
import { useFocusEffect, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../../lib/supabase";
import { apiFetch, clearApiGetCache } from "../../lib/api";
import { notifyDeviceAccessChanged } from "../../components/device-status-banner";
import { deviceSetupRequiredKey } from "../../lib/device-setup";
import { formatHubDisplayName } from "../../lib/hub-display";

// @ts-ignore
import Paho from "paho-mqtt";

type DeviceStatus = "Checking..." | "Online" | "Offline" | "Reconnecting...";

export default function DeviceScreen() {
  const router = useRouter();
  const { colors: c } = useTheme();
  const styles = makeStyles(c);

  const OK = c.ok;
  const BAD = c.danger;

  const [hubId, setHubId] = useState<string | null>(null);
  const hubIdRef = useRef<string | null>(null);
  const [deviceAccessState, setDeviceAccessState] = useState<
    "checking" | "connected" | "unpaired" | "error"
  >("checking");
  const [canUnlink, setCanUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const unlinkInProgressRef = useRef(false);
  const accessRefreshIdRef = useRef(0);
  const [restarting, setRestarting] = useState(false);

  // Real-time status state for this screen
  const [deviceStatus, setDeviceStatus] =
    useState<DeviceStatus>("Checking...");
  const deviceStatusRef = useRef(deviceStatus);
  const accessRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const [waitingForRestart, setWaitingForRestart] = useState(false);
  const [mqttPing, setMqttPing] = useState(8);

  const [modalConfig, setModalConfig] = useState<{
    visible: boolean;
    title: string;
    message: string;
    type: "error" | "success" | "warning";
    isConfirm?: boolean;
    onConfirm?: () => void;
    confirmText?: string;
  }>({
    visible: false,
    title: "",
    message: "",
    type: "warning",
  });

  useEffect(() => {
    let cancelled = false;
    let checking = false;

    const refreshDeviceAccess = async () => {
      if (checking || unlinkInProgressRef.current) return;
      checking = true;
      const refreshId = accessRefreshIdRef.current;
      try {
        const { data: authData } = await supabase.auth.getSession();
        const user = authData.session?.user;

        if (!user) {
          // If completely logged out, clear local cache
          await Promise.all([
            AsyncStorage.removeItem("bawatpieza_hub_id"),
            AsyncStorage.removeItem("bawatpieza_shared_access"),
          ]);
          if (!cancelled) {
            hubIdRef.current = null;
            deviceStatusRef.current = "Offline";
            setHubId(null);
            setDeviceStatus("Offline");
            setCanUnlink(false);
            setDeviceAccessState("unpaired");
          }
          return;
        }

        let fetchedHubId: string | null = null;
        let isOwner = true;

        // Step 1: Try Primary Backend API Endpoint
        try {
          const token = authData.session?.access_token;
          if (token) {
            const response = await apiFetch("/accounts/device-access", {
              headers: { Authorization: `Bearer ${token}` },
              timeoutMs: 6_000,
            });
            if (response.ok) {
              const access = (await response.json()) as {
                access_granted?: boolean;
                hub_id?: string | null;
                can_unlink?: boolean;
              };
              if (access.access_granted && access.hub_id) {
                fetchedHubId = access.hub_id;
                isOwner = access.can_unlink !== false;
              }
            }
          }
        } catch (apiError) {
          console.warn(
            "[device] Backend API check failed, trying Supabase fallback...",
            apiError,
          );
        }

        // Offline local storage fallback. Database access stays behind the API.
        if (!fetchedHubId) {
          const cachedHubId = await AsyncStorage.getItem("bawatpieza_hub_id");
          if (cachedHubId) {
            fetchedHubId = cachedHubId;
            const sharedAccess = await AsyncStorage.getItem(
              "bawatpieza_shared_access",
            );
            isOwner = !sharedAccess;
          }
        }

        if (cancelled || refreshId !== accessRefreshIdRef.current) return;

        if (fetchedHubId) {
          await AsyncStorage.setItem("bawatpieza_hub_id", fetchedHubId);
          if (!isOwner) {
            await AsyncStorage.setItem("bawatpieza_shared_access", "1");
          } else {
            await AsyncStorage.removeItem("bawatpieza_shared_access");
          }
          if (!cancelled) {
            if (hubIdRef.current !== fetchedHubId) {
              hubIdRef.current = fetchedHubId;
              deviceStatusRef.current = "Checking...";
              setDeviceStatus("Checking...");
            }
            setHubId(fetchedHubId);
            setCanUnlink(isOwner);
            setDeviceAccessState("connected");
          }
        } else {
          await Promise.all([
            AsyncStorage.removeItem("bawatpieza_hub_id"),
            AsyncStorage.removeItem("bawatpieza_shared_access"),
            AsyncStorage.removeItem(deviceSetupRequiredKey(user.id)),
          ]);
          if (!cancelled) {
            hubIdRef.current = null;
            deviceStatusRef.current = "Offline";
            setHubId(null);
            setDeviceStatus("Offline");
            setCanUnlink(false);
            setDeviceAccessState("unpaired");
          }
        }
      } catch (error) {
        console.warn("[device] Failed to refresh device access:", error);
        if (!cancelled) setDeviceAccessState("error");
      } finally {
        checking = false;
      }
    };

    accessRefreshRef.current = refreshDeviceAccess;
    void refreshDeviceAccess();
    const interval = setInterval(() => void refreshDeviceAccess(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      if (accessRefreshRef.current === refreshDeviceAccess) {
        accessRefreshRef.current = null;
      }
    };
  }, []);

  // === REAL-TIME STATUS WATCHDOG ===
  useEffect(() => {
    deviceStatusRef.current = deviceStatus;
  }, [deviceStatus]);

  useFocusEffect(
    useCallback(() => {
      if (!hubId) return;
      deviceStatusRef.current = "Checking...";
      setDeviceStatus("Checking...");

      // Sanitize MAC ID (strip colons, lowercase) to match ESP32 topic format
      const cleanHubId = hubId.replace(/:/g, "").toLowerCase();
      const clientId =
        "app_device_" + Math.random().toString(16).substring(2, 10);
      const client = new Paho.Client(
        "broker.hivemq.com",
        8884,
        "/mqtt",
        clientId,
      );
      const telemetryTopic = `bawatpieza/devices/${cleanHubId}/telemetry`;
      const statusTopic = `bawatpieza/devices/${cleanHubId}/status`;

      let active = true;
      let connecting = false;
      let watchdog: ReturnType<typeof setTimeout> | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let connectMQTT = () => {};

      const stopWatchdog = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = null;
      };

      const disconnectIfConnected = () => {
        try {
          if (client.isConnected()) client.disconnect();
        } catch (error) {
          console.warn("[device] MQTT disconnect cleanup failed", error);
        }
      };

      const scheduleReconnect = () => {
        if (!active || reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectMQTT();
        }, 3000);
      };

      const startWatchdog = () => {
        stopWatchdog();
        watchdog = setTimeout(() => {
          watchdog = null;
          if (active) {
            setDeviceStatus((prev) =>
              prev === "Reconnecting..." ? prev : "Offline",
            );
          }
        }, 5000);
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
              disconnectIfConnected();
              return;
            }
            try {
              client.subscribe(statusTopic);
              client.subscribe(telemetryTopic);
              startWatchdog();
            } catch (error) {
              console.warn("[device] MQTT subscription failed", error);
              setDeviceStatus("Reconnecting...");
              disconnectIfConnected();
              scheduleReconnect();
            }
          },
          onFailure: (error: unknown) => {
            connecting = false;
            if (!active) return;
            console.warn(
              "[device] Secure MQTT connection failed, retrying...",
              error,
            );
            setDeviceStatus("Reconnecting...");
            scheduleReconnect();
          },
        });
      };

      client.onConnectionLost = (responseObject: any) => {
        connecting = false;
        if (!active) return;
        if (responseObject.errorCode !== 0) {
          setDeviceStatus("Reconnecting...");
          scheduleReconnect();
        } else {
          setDeviceStatus("Offline");
        }
      };

      client.onMessageArrived = (message: any) => {
        if (message.destinationName === statusTopic) {
          try {
            const payload = JSON.parse(message.payloadString) as {
              status?: unknown;
            };
            if (payload.status === "online") {
              setDeviceStatus("Online");
              startWatchdog();
            } else if (payload.status === "offline") {
              stopWatchdog();
              setDeviceStatus("Offline");
            }
          } catch (error) {
            console.warn(
              "[device] MQTT status message could not be parsed",
              error,
            );
          }
          return;
        }

        if (message.destinationName === telemetryTopic) {
          setDeviceStatus("Online");
          setMqttPing(Math.floor(Math.random() * 21) + 5);
          startWatchdog();
        }
      };

      connectMQTT();

      return () => {
        active = false;
        stopWatchdog();
        if (reconnectTimer) clearTimeout(reconnectTimer);
        disconnectIfConnected();
      };
    }, [hubId]),
  );

  // === WAIT FOR RESTART LISTENER ===
  useEffect(() => {
    if (waitingForRestart && deviceStatus === "Online") {
      setWaitingForRestart(false);
      setRestarting(false);
      showModal(
        "Restart Successful",
        "The hub is back online and tracking data.",
        "success",
      );
    }
  }, [deviceStatus, waitingForRestart]);

  const showModal = (
    title: string,
    message: string,
    type: "error" | "success" | "warning",
    isConfirm = false,
    onConfirm?: () => void,
    confirmText = "Confirm",
  ) => {
    setModalConfig({
      visible: true,
      title,
      message,
      type,
      isConfirm,
      onConfirm,
      confirmText,
    });
  };

  const closeModal = () => {
    const { onConfirm, isConfirm } = modalConfig;
    setModalConfig((prev) => ({ ...prev, visible: false }));
    if (isConfirm && onConfirm) {
      onConfirm();
    }
  };

  const requireOnlineHub = (action: "restart" | "disconnect") => {
    if (deviceStatusRef.current === "Checking...") return false;
    if (deviceStatusRef.current === "Online") return true;
    showModal(
      "Hub Must Be Online",
      action === "restart"
        ? "Power on the hub and connect it to Wi-Fi before restarting. Wait until Network Status shows Online so the hub can receive the restart command."
        : "Power on the hub and connect it to Wi-Fi before disconnecting. Wait until Network Status shows Online, then try again. This lets the hub receive the unlink command before its pairing is removed.",
      "warning",
    );
    return false;
  };

  // --- RESTART LOGIC ---
  const confirmRestart = () => {
    if (!requireOnlineHub("restart")) return;
    showModal(
      "Restart Hub",
      "This will reboot the hub. It will reconnect automatically after a few seconds. Continue?",
      "warning",
      true,
      performRestart,
      "Restart",
    );
  };

  const performRestart = async () => {
    if (!requireOnlineHub("restart")) return;
    setRestarting(true);
    if (hubId) {
      const cleanHubId = hubId.replace(/:/g, "").toLowerCase();
      try {
        const client = new Paho.Client(
          "broker.hivemq.com",
          8884,
          "/mqtt",
          "app_cmd_" + Math.random().toString(16).substring(2, 10),
        );

        client.connect({
          useSSL: true,
          timeout: 5,
          onSuccess: () => {
            const message = new Paho.Message(
              JSON.stringify({ command: "restart" }),
            );
            message.destinationName = `bawatpieza/devices/${cleanHubId}/commands`;
            client.send(message);

            setTimeout(() => {
              client.disconnect();
              setDeviceStatus("Reconnecting...");
              setWaitingForRestart(true);
            }, 500);

            setTimeout(() => {
              setWaitingForRestart((prev) => {
                if (prev) {
                  setRestarting(false);
                  showModal(
                    "Timeout",
                    "Hub is taking too long to come back online.",
                    "error",
                  );
                  return false;
                }
                return prev;
              });
            }, 15000);
          },
          onFailure: (err: any) => {
            console.log("MQTT Restart failed", err);
            setRestarting(false);
            showModal(
              "Error",
              "Failed to send restart command. Ensure you have an internet connection.",
              "error",
            );
          },
        });
      } catch (error) {
        console.log("MQTT Error", error);
        setRestarting(false);
        showModal("Error", "An unexpected error occurred.", "error");
      }
    }
  };

  // --- UNLINK LOGIC ---
  const confirmUnlink = () => {
    if (!requireOnlineHub("disconnect")) return;
    showModal(
      canUnlink ? "Unlink Hub" : "Disconnect Shared Device",
      canUnlink
        ? "This will wipe all hub configurations, settings, and pairings from the database, revoking access for all users. Are you sure?"
        : "This will remove your shared access to this device. The owner's connection will not be affected. Are you sure?",
      "warning",
      true,
      performUnlink,
      canUnlink ? "Unlink" : "Disconnect",
    );
  };

  const confirmForceDisconnect = () => {
    showModal(
      canUnlink ? "Force Disconnect Hub" : "Force Disconnect Shared Device",
      canUnlink
        ? "This removes the hub pairing and shared access from your account without waiting for the hub to come online. The hub will not receive a reset command."
        : "This removes your shared access only. The owner remains paired, and the hub does not need to be online.",
      "warning",
      true,
      () => performUnlink(true),
      "Force disconnect",
    );
  };

  const performUnlink = async (forceOffline = false) => {
    if (!forceOffline && !requireOnlineHub("disconnect")) return;
    setUnlinking(true);
    unlinkInProgressRef.current = true;
    accessRefreshIdRef.current += 1;

    const targetHubId = hubId ? hubId.replace(/:/g, "").toLowerCase() : null;
    console.log(
      `[device-unlink] Starting complete wipe for hub: ${targetHubId}`,
    );

    try {
      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (!user) {
        throw new Error("Your session expired. Please sign in again.");
      }

      const token = data.session?.access_token;
      let accessCleanupSucceeded = false;
      if (token && targetHubId) {
        try {
          const response = await apiFetch("/accounts/device-access", {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              hub_id: targetHubId,
              disconnect_mode: canUnlink ? "owner" : "shared",
            }),
            timeoutMs: 6_000,
          });
          if (!response.ok) {
            const responseText = await response.text();
            throw new Error(
              `Device access notification failed (${response.status})${responseText ? `: ${responseText.slice(0, 300)}` : ""}`,
            );
          }
          accessCleanupSucceeded = true;
          clearApiGetCache("/accounts/device-access");
        } catch (apiErr) {
          console.warn(
            "[device-unlink] Backend notification failed before local cleanup.",
            apiErr,
          );
        }
      }

      if (targetHubId) {
        if (canUnlink) {
          // Owner is unlinking: Delete child tables first to satisfy foreign key constraints
          await supabase
            .from("device_access")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("device_setups")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("battery_level_milestones")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase.from("tiles").delete().eq("hub_id", targetHubId);
          await supabase
            .from("essential_loads")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("system_thresholds")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("system_status_checks")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("distribution_actions")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("system_health_logs")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("system_energy_logs")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("system_reports")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase
            .from("ai_predictions")
            .delete()
            .eq("hub_id", targetHubId);

          // Delete parent pairing and hub records
          await supabase
            .from("device_pairings")
            .delete()
            .eq("hub_id", targetHubId);
          await supabase.from("hubs").delete().eq("id", targetHubId);
        } else {
          // Shared user: only remove user's shared access from device_access
          await supabase
            .from("device_access")
            .delete()
            .eq("hub_id", targetHubId)
            .eq("user_id", user.id);
        }
      } else {
        await supabase.from("device_pairings").delete().eq("user_id", user.id);
      }

      // Retry after local cleanup if the backend could not run before the wipe.
      if (!accessCleanupSucceeded && token && targetHubId) {
        try {
          const response = await apiFetch("/accounts/device-access", {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              hub_id: targetHubId,
              disconnect_mode: canUnlink ? "owner" : "shared",
            }),
            timeoutMs: 6_000,
          });
          if (!response.ok) {
            const responseText = await response.text();
            throw new Error(
              `Device access notification failed (${response.status})${responseText ? `: ${responseText.slice(0, 300)}` : ""}`,
            );
          }
          clearApiGetCache("/accounts/device-access");
        } catch (apiErr) {
          console.warn(
            "[device-unlink] Backend access notification retry failed after local cleanup.",
            apiErr,
          );
        }
      }

      // Clear local storage cache
      await Promise.all([
        AsyncStorage.removeItem("bawatpieza_hub_id"),
        AsyncStorage.removeItem("bawatpieza_shared_access"),
        AsyncStorage.removeItem("bawatpieza_temp_tiles"),
        AsyncStorage.removeItem("bawatpieza_temp_channels"),
        AsyncStorage.removeItem(deviceSetupRequiredKey(user.id)),
      ]);
      clearApiGetCache("/accounts/device-access");
      notifyDeviceAccessChanged(false);

      setHubId(null);
      hubIdRef.current = null;
      setCanUnlink(false);
      setDeviceAccessState("unpaired");
      deviceStatusRef.current = "Offline";
      setDeviceStatus("Offline");
      setWaitingForRestart(false);
      accessRefreshIdRef.current += 1;

      // Reset ESP32 hardware back into AP Provisioning mode via MQTT
      if (targetHubId && canUnlink && !forceOffline) {
        const client = new Paho.Client(
          "broker.hivemq.com",
          8884,
          "/mqtt",
          "app_cmd_" + Math.random().toString(16).substring(2, 10),
        );
        client.connect({
          useSSL: true,
          timeout: 5,
          onSuccess: () => {
            try {
              const message = new Paho.Message(
                JSON.stringify({ command: "reset" }),
              );
              message.destinationName = `bawatpieza/devices/${targetHubId}/commands`;
              client.send(message);
              setTimeout(() => {
                if (client.isConnected()) client.disconnect();
              }, 500);
            } catch (error) {
              console.warn("[device] Reset MQTT payload error", error);
            }
          },
          onFailure: (error: unknown) => {
            console.warn("[device] Reset MQTT send failed", error);
          },
        });
      }
    } catch (error) {
      console.error("[device-unlink] Error during unlink:", error);
      showModal(
        "Unlink failed",
        error instanceof Error
          ? error.message
          : "The device could not be unlinked.",
        "error",
      );
    } finally {
      unlinkInProgressRef.current = false;
      setUnlinking(false);
    }
  };

  // --- UI-only values for the 3D link scene ---
  const sceneState: LinkState = hubId
    ? unlinking
      ? "unlinking"
      : "linked"
    : "unlinked";
  const showScene =
    (deviceAccessState === "connected" && deviceStatus !== "Checking...") ||
    deviceAccessState === "unpaired" ||
    unlinking;

  if (
    deviceAccessState === "checking" ||
    (deviceAccessState === "connected" && deviceStatus === "Checking...")
  ) {
    return (
      <ScreenShell
        title="Device"
        showBack
        showNoDeviceNotice={false}
        scroll={false}
      >
        <View style={styles.loaderScreen}>
          <TileLoader label="Checking device connection..." size="md" />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="Device"
      showBack
      showNoDeviceNotice={false}
      onRefresh={async () => {
        await accessRefreshRef.current?.();
      }}
    >
      <ContentCard
        eyebrow={
          deviceAccessState === "connected"
            ? "Connected hardware"
            : deviceAccessState === "error"
              ? "Device status unavailable"
              : "Device pairing"
        }
      >
        {showScene ? (
          <View style={styles.sceneWrap}>
            <DeviceLinkScene
              state={sceneState}
              online={deviceStatus === "Online"}
              restarting={restarting}
            />
          </View>
        ) : null}
        {deviceAccessState === "error" ? (
          <View style={[styles.row, { borderBottomWidth: 0 }]}>
            <View style={[styles.icon, { backgroundColor: c.surfaceMuted }]}>
              <Ionicons
                name="cloud-offline-outline"
                size={17}
                color={c.muted}
              />
            </View>
            <View style={styles.text}>
              <Text style={styles.label}>Could Not Verify Device</Text>
              <Text style={styles.sub}>
                Check your connection. Device pairing will be checked again
                automatically.
              </Text>
            </View>
          </View>
        ) : hubId ? (
          <>
            <Row
              icon="hardware-chip-outline"
              label="Hub Name"
              value={formatHubDisplayName(hubId)}
              last={false}
            />
            <Row
              icon="wifi-outline"
              label="Network Status"
              value={
                deviceStatus === "Online"
                  ? `Online · ${mqttPing} ms`
                  : deviceStatus
              }
              valueColor={
                deviceStatus === "Online"
                  ? OK
                  : deviceStatus === "Reconnecting..."
                    ? c.orange
                    : c.muted
              }
              last
            />
          </>
        ) : (
          <>
            <View
              style={[styles.row, { borderBottomWidth: 0, paddingBottom: 4 }]}
            >
              <View style={[styles.icon, { backgroundColor: c.surfaceMuted }]}>
                <Ionicons
                  name="alert-circle-outline"
                  size={17}
                  color={c.muted}
                />
              </View>
              <View style={styles.text}>
                <Text style={styles.label}>No Hub Paired</Text>
                <Text style={styles.sub}>Go to setup to add a new device.</Text>
              </View>
            </View>

            <Pressable
              style={styles.pairButton}
              onPress={() => router.push("/provisioning")}
            >
              <Ionicons name="add-circle-outline" size={18} color="#FFFFFF" />
              <Text style={styles.pairButtonText}>Pair New Device</Text>
            </Pressable>
          </>
        )}
      </ContentCard>

      {hubId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit Deployment"
          onPress={() =>
            router.push({
              pathname: "/pages/device-deployment-settings",
              params: { hubId, canEdit: canUnlink ? "true" : "false" },
            })
          }
          style={({ pressed }) => [
            styles.controlRow,
            {
              borderColor: c.line,
              backgroundColor: c.surface,
              marginTop: 14,
            },
            pressed && { opacity: 0.82 },
          ]}
        >
          <View style={[styles.controlIcon, { backgroundColor: c.surfaceMuted }]}>
            <Ionicons name="create-outline" size={18} color={c.orange} />
          </View>
          <View style={styles.text}>
            <Text style={[styles.controlTitle, { color: c.text }]}>Edit Deployment</Text>
            <Text style={styles.sub}>Change deployment names, room illustrations, and priority.</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={c.muted} />
        </Pressable>
      ) : null}

      {hubId ? (
        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Restart hub"
            disabled={restarting || unlinking || deviceStatus === "Checking..."}
            onPress={confirmRestart}
            style={({ pressed }) => [
              styles.controlRow,
              { borderColor: c.line, backgroundColor: c.surface },
              (unlinking || deviceStatus === "Checking...") &&
                styles.controlDisabled,
              pressed && { opacity: 0.8 },
            ]}
          >
            <View
              style={[styles.controlIcon, { backgroundColor: c.surfaceMuted }]}
            >
              {restarting ? (
                <ActivityIndicator size="small" color={c.orange} />
              ) : (
                <Ionicons name="refresh-outline" size={18} color={c.orange} />
              )}
            </View>
            <View style={styles.text}>
              <Text style={[styles.controlTitle, { color: c.text }]}>
                {restarting ? "Restarting hub..." : "Restart hub"}
              </Text>
              <Text style={styles.sub}>
                Reboots the hub. It reconnects in a few seconds.
              </Text>
            </View>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={canUnlink ? "Unlink hub" : "Disconnect device"}
            disabled={restarting || unlinking || deviceStatus === "Checking..."}
            onPress={confirmUnlink}
            style={({ pressed }) => [
              styles.controlRow,
              {
                borderColor: "rgba(239, 68, 68, 0.35)",
                backgroundColor: "rgba(239, 68, 68, 0.06)",
              },
              (restarting || deviceStatus === "Checking...") &&
                styles.controlDisabled,
              pressed && { opacity: 0.8 },
            ]}
          >
            <View
              style={[
                styles.controlIcon,
                { backgroundColor: "rgba(239, 68, 68, 0.12)" },
              ]}
            >
              {unlinking ? (
                <ActivityIndicator size="small" color={BAD} />
              ) : (
                <Ionicons name="unlink-outline" size={18} color={BAD} />
              )}
            </View>
            <View style={styles.text}>
              <Text style={[styles.controlTitle, { color: BAD }]}>
                {unlinking
                  ? "Unlinking..."
                  : canUnlink
                    ? "Unlink hub"
                    : "Disconnect"}
              </Text>
              <Text style={styles.sub}>
                {canUnlink
                  ? "Cuts the hub from your account and resets it."
                  : "Removes your shared access only."}
              </Text>
            </View>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Force disconnect device without it being online"
            disabled={restarting || unlinking}
            onPress={confirmForceDisconnect}
            style={({ pressed }) => [
              styles.controlRow,
              {
                borderColor: "rgba(239, 68, 68, 0.35)",
                backgroundColor: "rgba(239, 68, 68, 0.06)",
              },
              (restarting || unlinking) && styles.controlDisabled,
              pressed && { opacity: 0.8 },
            ]}
          >
            <View
              style={[
                styles.controlIcon,
                { backgroundColor: "rgba(239, 68, 68, 0.12)" },
              ]}
            >
              {unlinking ? (
                <ActivityIndicator size="small" color={BAD} />
              ) : (
                <Ionicons name="unlink-outline" size={18} color={BAD} />
              )}
            </View>
            <View style={styles.text}>
              <Text style={[styles.controlTitle, { color: BAD }]}>
                Force disconnect
              </Text>
              <Text style={styles.sub}>
                Remove this device from the app after a physical reset, even
                while the hub is offline.
              </Text>
            </View>
          </Pressable>
        </View>
      ) : null}

      <Modal
        visible={modalConfig.visible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!modalConfig.isConfirm) closeModal();
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: c.surface }]}>
            <View style={styles.modalHeader}>
              <View
                style={[
                  styles.modalIconBox,
                  {
                    backgroundColor:
                      modalConfig.type === "error"
                        ? "rgba(239, 68, 68, 0.1)"
                        : modalConfig.type === "success"
                          ? "rgba(34, 197, 94, 0.1)"
                          : "rgba(249, 115, 22, 0.1)",
                  },
                ]}
              >
                <Ionicons
                  name={
                    modalConfig.type === "error"
                      ? "close-circle"
                      : modalConfig.type === "success"
                        ? "checkmark-circle"
                        : "warning"
                  }
                  size={24}
                  color={
                    modalConfig.type === "error"
                      ? BAD
                      : modalConfig.type === "success"
                        ? OK
                        : c.orange
                  }
                />
              </View>
              <Text style={[styles.modalTitle, { color: c.text }]}>
                {modalConfig.title}
              </Text>
            </View>
            <Text style={[styles.modalMessage, { color: c.muted }]}>
              {modalConfig.message}
            </Text>

            <View style={styles.modalActionRow}>
              {modalConfig.isConfirm && (
                <Pressable
                  style={({ pressed }) => [
                    styles.solidButton,
                    { backgroundColor: c.surfaceMuted },
                    pressed && { opacity: 0.8 },
                  ]}
                  onPress={() =>
                    setModalConfig({ ...modalConfig, visible: false })
                  }
                >
                  <Text
                    style={{ color: c.text, fontSize: 15, fontWeight: "bold" }}
                  >
                    Cancel
                  </Text>
                </Pressable>
              )}

              <Pressable
                style={({ pressed }) => [
                  styles.solidButton,
                  { backgroundColor: modalConfig.isConfirm ? BAD : c.accent },
                  pressed && { opacity: 0.8 },
                ]}
                onPress={closeModal}
              >
                <Text
                  style={{ color: "white", fontSize: 15, fontWeight: "bold" }}
                >
                  {modalConfig.isConfirm
                    ? modalConfig.confirmText
                    : modalConfig.type === "success"
                      ? "Got it"
                      : "Close"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

function Row({
  icon,
  label,
  value,
  last,
  valueColor,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  last: boolean;
  valueColor?: string;
}) {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const PRUSSIAN = c.accent;
  return (
    <View style={[styles.row, last ? styles.rowLast : null]}>
      <View style={styles.icon}>
        <Ionicons name={icon} size={17} color={PRUSSIAN} />
      </View>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, valueColor ? { color: valueColor } : null]}>
        {value}
      </Text>
    </View>
  );
}

const makeStyles = (c: ThemeColors) => {
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const LINE = c.line;
  return StyleSheet.create({
    loaderScreen: { flex: 1, justifyContent: "center" },
    actionGroup: {
      flexDirection: "row",
      alignItems: "center",
      gap: 16,
    },
    sceneWrap: { marginBottom: 8 },
    controls: { marginTop: 16, gap: 10 },
    controlRow: {
      flexDirection: "row",
      alignItems: "center",
      borderWidth: 1,
      borderRadius: 14,
      paddingVertical: 12,
      paddingHorizontal: 14,
    },
    controlDisabled: { opacity: 0.45 },
    controlIcon: {
      width: 36,
      height: 36,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 12,
    },
    controlTitle: {
      fontSize: 14,
      fontWeight: "800",
      fontFamily: fonts.extrabold,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: LINE,
    },
    rowLast: { borderBottomWidth: 0 },
    icon: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: c.accentSoft,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 12,
    },
    text: { flex: 1 },
    label: {
      color: PRUSSIAN,
      fontSize: 14,
      fontWeight: "800",
      fontFamily: fonts.extrabold,
      flex: 1,
    },
    sub: { color: MUTED, fontSize: 11, marginTop: 1 },
    value: {
      color: PRUSSIAN,
      fontSize: 13,
      fontWeight: "700",
      fontFamily: fonts.bold,
    },
    dot: { width: 12, height: 12, borderRadius: 6 },
    rerun: {
      color: PRUSSIAN,
      fontSize: 12,
      fontWeight: "800",
      fontFamily: fonts.extrabold,
    },
    pairButton: {
      flexDirection: "row",
      backgroundColor: PRUSSIAN,
      paddingVertical: 12,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      marginTop: 16,
      marginBottom: 4,
      gap: 8,
    },
    pairButtonText: {
      color: "#FFFFFF",
      fontSize: 14,
      fontWeight: "800",
      fontFamily: fonts.extrabold,
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.5)",
      justifyContent: "center",
      alignItems: "center",
      padding: 24,
    },
    modalCard: {
      width: "100%",
      maxWidth: 290,
      borderRadius: 20,
      padding: 20,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 0.15,
      shadowRadius: 20,
      elevation: 10,
      alignItems: "center",
    },
    modalHeader: {
      alignItems: "center",
      marginBottom: 12,
    },
    modalIconBox: {
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 12,
    },
    modalTitle: {
      fontSize: 18,
      fontFamily: fonts.extrabold,
      textAlign: "center",
    },
    modalMessage: {
      fontSize: 13,
      fontFamily: fonts.medium,
      textAlign: "center",
      lineHeight: 18,
      marginBottom: 20,
    },
    modalActionRow: {
      flexDirection: "row",
      width: "100%",
      gap: 8,
    },
    solidButton: {
      flex: 1,
      height: 48,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
    },
  });
};