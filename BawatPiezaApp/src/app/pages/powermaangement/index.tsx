import { useCallback, useEffect, useState } from "react";
import { DeviceEventEmitter, Pressable, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Paho from "paho-mqtt";
import { AppText as Text } from "../../../components/app-text";
import { ScreenShell } from "../../../components/screen-shell";
import { fonts, useTheme } from "../../../theme";
import { Monitor } from "../../../components/power-management-subtab/monitor";
import { Configure } from "../../../components/power-management-subtab/configure";
import { Allocation } from "../../../components/power-management-subtab/allocation";
import { Override } from "../../../components/power-management-subtab/override";
import { styles } from "../../../components/power-management-subtab/styles";
import { useDeviceConnection } from "../../../components/device-status-banner";
import { fetchHardwareTestSettings } from "../../../lib/hardware-test-settings";
import {
  isSystemAllocationActive,
  loadSystemAllocationStatus,
  SYSTEM_ALLOCATION_STATUS_CHANGED,
} from "../../../lib/system-allocation-status";

type PowerTab = "monitor" | "configure" | "allocation" | "override";
type TelemetryConnection = "connecting" | "live" | "offline";

export function PowerManagementScreen() {
  const router = useRouter();
  const { colors: c, mode } = useTheme();
  const {
    tab: requestedTab,
    allocationIntro: requestedAllocationIntro,
    allocationDestination: requestedAllocationDestination,
  } = useLocalSearchParams<{
    tab?: string | string[];
    allocationIntro?: string | string[];
    allocationDestination?: string | string[];
  }>();
  const requestedTabValue = Array.isArray(requestedTab)
    ? requestedTab[0]
    : requestedTab;
  const initialTab: PowerTab =
    requestedTabValue === "monitor" ||
    requestedTabValue === "configure" ||
    requestedTabValue === "allocation" ||
    requestedTabValue === "override"
      ? requestedTabValue
      : "monitor";
  const showAllocationIntro =
      (Array.isArray(requestedAllocationIntro)
        ? requestedAllocationIntro[0]
        : requestedAllocationIntro) === "true";
  const allocationDestination = Array.isArray(
    requestedAllocationDestination,
  )
    ? requestedAllocationDestination[0]
    : requestedAllocationDestination;
  const initialAllocationDestination =
    allocationDestination === "system" || allocationDestination === "schedule"
      ? allocationDestination
      : undefined;
  const tab = initialTab;
  const [hasMountedAllocationTab, setHasMountedAllocationTab] = useState(
    initialTab === "allocation",
  );
  const allocationTabMounted =
    hasMountedAllocationTab || initialTab === "allocation";
  const [allocationStarted, setAllocationStarted] = useState(false);
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [testBatteryPct, setTestBatteryPct] = useState<number | null>(null);
  const [batteryV, setBatteryV] = useState<number | null>(null);
  const [telemetryConnection, setTelemetryConnection] =
    useState<TelemetryConnection>("connecting");
  const [systemAllocationActive, setSystemAllocationActive] = useState<
    boolean | null
  >(null);
  const [allocationStatusError, setAllocationStatusError] = useState("");
  const hasDevice = useDeviceConnection();

  useFocusEffect(
    useCallback(() => {
      let active = true;
      let refreshing = false;
      let hasLoggedError = false;
      const loadTestBattery = async () => {
        if (!active || refreshing) return;
        refreshing = true;
        try {
          const settings = await fetchHardwareTestSettings();
          if (!active) return;
          setTestBatteryPct(
            settings.enabled ? settings.battery_percentage : null,
          );
          hasLoggedError = false;
        } catch (error) {
          if (!active) return;
          if (!hasLoggedError) {
            console.error("[power-management] failed to load test battery", error);
            hasLoggedError = true;
          }
        } finally {
          refreshing = false;
        }
      };

      void loadTestBattery();
      const interval = setInterval(() => void loadTestBattery(), 2_000);
      return () => {
        active = false;
        clearInterval(interval);
      };
    }, []),
  );

  useEffect(() => {
    let cancelled = false;
    let refreshing = false;
    let refreshRequested = false;
    const refreshAllocationStatus = async () => {
      if (refreshing) {
        refreshRequested = true;
        return;
      }
      refreshing = true;
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        const allocationStatus = hubId
          ? await loadSystemAllocationStatus(hubId)
          : null;
        if (cancelled) return;
        setSystemAllocationActive(
          isSystemAllocationActive(allocationStatus),
        );
        setAllocationStatusError("");
      } catch (error) {
        console.error(
          "[power-management] Could not verify System Allocation status:",
          error,
        );
        if (!cancelled) {
          setSystemAllocationActive(null);
          setAllocationStatusError(
            error instanceof Error
              ? error.message
              : "Could not verify System Allocation status.",
          );
        }
      } finally {
        refreshing = false;
        if (refreshRequested && !cancelled) {
          refreshRequested = false;
          void refreshAllocationStatus();
        }
      }
    };
    const subscription = DeviceEventEmitter.addListener(
      SYSTEM_ALLOCATION_STATUS_CHANGED,
      () => void refreshAllocationStatus(),
    );
    void refreshAllocationStatus();
    const interval = setInterval(() => void refreshAllocationStatus(), 5_000);
    return () => {
      cancelled = true;
      subscription.remove();
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    let activeClient: Paho.Client | null = null;
    let cancelled = false;
    if (hasDevice !== true) {
      void Promise.resolve().then(() => {
        if (cancelled) return;
        setBatteryPct(null);
        setBatteryV(null);
        setTelemetryConnection(
          hasDevice === false ? "offline" : "connecting",
        );
      });
      return () => {
        cancelled = true;
      };
    }

    const connectMqtt = async () => {
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (!hubId || cancelled) {
          if (!cancelled) setTelemetryConnection("offline");
          return;
        }
        setBatteryPct(null);
        setBatteryV(null);
        setTelemetryConnection("connecting");
        const clientId = `app-power-${Math.random().toString(16).substring(2, 8)}`;
        const client = new Paho.Client("broker.hivemq.com", 8884, clientId);
        client.onMessageArrived = (message: Paho.Message) => {
          try {
            const data: unknown = JSON.parse(message.payloadString);
            if (typeof data !== "object" || data === null) return;
            const telemetry = data as Record<string, unknown>;
            const rawPct = telemetry.bat_pct;
            const rawVoltage = telemetry.bat_v;
            const pct =
              (typeof rawPct === "number" || typeof rawPct === "string") &&
              String(rawPct).trim() !== ""
                ? Number(rawPct)
                : Number.NaN;
            const voltage =
              (typeof rawVoltage === "number" ||
                typeof rawVoltage === "string") &&
              String(rawVoltage).trim() !== ""
                ? Number(rawVoltage)
                : Number.NaN;
            if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
              setBatteryPct(pct);
              setTelemetryConnection("live");
            }
            if (Number.isFinite(voltage) && voltage > 0) setBatteryV(voltage);
          } catch (error) {
            console.warn("[power-management] Ignoring invalid telemetry", error);
          }
        };
        client.onConnectionLost = () => {
          if (!cancelled) {
            setBatteryPct(null);
            setBatteryV(null);
            setTelemetryConnection("offline");
          }
        };
        client.connect({
          useSSL: true,
          onSuccess: () => {
            if (cancelled) {
              client.disconnect();
              return;
            }
            client.subscribe(`bawatpieza/devices/${hubId}/telemetry`);
          },
          onFailure: () => {
            console.error("[power-management] MQTT connection failed");
            if (!cancelled) setTelemetryConnection("offline");
          },
        });
        activeClient = client;
      } catch (error) {
        console.error("[power-management] MQTT setup failed", error);
        if (!cancelled) setTelemetryConnection("offline");
      }
    };
    void connectMqtt();
    return () => {
      cancelled = true;
      if (activeClient?.isConnected()) activeClient.disconnect();
    };
  }, [hasDevice]);

  return (
    <ScreenShell scroll title="Power Management" showNoDeviceNotice>
      <View style={[styles.tabs, { backgroundColor: c.surface }]}>
        {(["monitor", "configure", "allocation", "override"] as PowerTab[]).map((item) => {
          const active = tab === item;
          return (
            <Pressable
              key={item}
              onPress={() => {
                router.setParams({
                  tab: item,
                  allocationDestination: "menu",
                });
                if (item === "allocation") setHasMountedAllocationTab(true);
              }}
              style={[
                styles.tab,
                {
                  backgroundColor: active ? c.accent : c.surfaceMuted,
                  borderColor: active ? c.accent : c.line,
                },
                active && styles.activeTab,
              ]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text
                style={[
                  styles.tabText,
                  { color: active ? c.onAccent : c.muted },
                ]}
              >
                {item[0].toUpperCase()}
                {item.slice(1)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {systemAllocationActive === true ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
            padding: 12,
            borderWidth: 1,
            borderColor: c.orange,
            borderRadius: 12,
            backgroundColor: c.accentSoft,
          }}
          accessibilityRole="alert"
        >
          <Ionicons name="flash" size={18} color={c.orange} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: c.text, fontFamily: fonts.semibold }}>
              System Allocation active
            </Text>
            <Text style={{ color: c.muted, fontSize: 12 }}>
              Force stop the active allocation before setting up a new runtime
              plan.
            </Text>
          </View>
        </View>
      ) : systemAllocationActive === null && allocationStatusError ? (
        <View
          style={{
            marginBottom: 12,
            padding: 12,
            borderWidth: 1,
            borderColor: c.danger,
            borderRadius: 12,
            backgroundColor: c.surfaceMuted,
          }}
          accessibilityRole="alert"
        >
          <Text style={{ color: c.danger, fontFamily: fonts.semibold }}>
            Allocation status unavailable
          </Text>
          <Text style={{ color: c.muted, fontSize: 12 }}>
            Runtime calculations stay blocked until allocation status can be verified.
          </Text>
        </View>
      ) : null}
      {tab === "monitor" && (
        <Monitor
          c={c}
          mode={mode}
          batteryPct={testBatteryPct ?? batteryPct}
          batteryV={batteryV}
        />
      )}
      {tab === "configure" && <Configure c={c} mode={mode} />}
      {allocationTabMounted ? (
        <View
          style={{
            display: tab === "allocation" ? "flex" : "none",
          }}
        >
          <Allocation
            key={initialAllocationDestination ?? "menu"}
            c={c}
            mode={mode}
            showAllocationIntro={showAllocationIntro}
            initialDestination={initialAllocationDestination}
            batteryPct={batteryPct}
            batteryV={batteryV}
            telemetryConnection={telemetryConnection}
            systemAllocationActive={systemAllocationActive}
            onSystemAllocationStatusChange={(active, error) => {
              setSystemAllocationActive(active);
              setAllocationStatusError(error ?? "");
            }}
            allocationStarted={allocationStarted}
            onAllocationStartedChange={setAllocationStarted}
          />
        </View>
      ) : null}
      {tab === "override" && <Override c={c} />}
    </ScreenShell>
  );
}

export default PowerManagementScreen;
