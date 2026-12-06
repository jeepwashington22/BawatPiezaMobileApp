import { useEffect, useRef, useState } from "react";
import { DeviceEventEmitter, Modal, Pressable, StyleSheet, View } from "react-native";
import { Stack, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { Ionicons } from "@expo/vector-icons";
import {
  useFonts,
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
  Poppins_800ExtraBold,
} from "@expo-google-fonts/poppins";

import { ThemeProvider, useTheme } from "../theme";
import { AuthProvider, useAuth } from "../hooks/use-auth";
import { PowerOverrideProvider, usePowerOverride } from "../hooks/use-power-override";
import { AuthGate } from "../hooks/use-auth-gate";
import { AppTourProvider } from "../hooks/use-app-tour";
import { NetworkBanner } from "../components/network-banner";
import { QuickOverridesModal } from "../components/quick-overrides-modal";
import { SmokeEmergencyModal } from "../components/smoke-emergency-modal";
import { ShortCircuitEmergencyModal } from "../components/short-circuit-emergency-modal";
import { BatteryReserveModal } from "../components/battery-reserve-modal";
import { AppTourOverlay } from "../components/app-tour-overlay";
import { AppText as Text } from "../components/app-text";
import { UiAlertProvider } from "../components/ui-alert";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../lib/supabase";
import { apiFetch } from "../lib/api";
import { isDeviceSetupPending } from "../lib/device-setup";
import { DEVICE_ACCESS_CHANGED_EVENT } from "../components/device-status-banner";
import {
  registerPushNotifications,
  subscribeToScheduleAllocationEndedAlert,
  subscribeToScheduleAllocationStartedAlert,
  subscribeToSchedulePowerUnavailableAlert,
  subscribeToSystemAllocationBatteryInsufficientAlert,
  subscribeToSystemAllocationEndedAlert,
  subscribeToSystemAllocationStartedAlert,
} from "../lib/push-notifications";

/** AsyncStorage key written once a hub is successfully paired (provisioning). */
const DEVICE_STORAGE_KEY = "bawatpieza_hub_id";

/** AsyncStorage flag set when this account has an accepted shared-user relationship. */
const SHARED_ACCESS_KEY = "bawatpieza_shared_access";

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
    Poppins_800ExtraBold,
  });

  if (!fontsLoaded) return null;

  return (
    <ThemeProvider>
      <UiAlertProvider>
        <AuthProvider>
          <PowerOverrideProvider>
            <AppTourProvider>
              <AuthGate>
                <AuthedShell fontsLoaded={fontsLoaded} />
              </AuthGate>
            </AppTourProvider>
          </PowerOverrideProvider>
        </AuthProvider>
      </UiAlertProvider>
    </ThemeProvider>
  );
}

function AuthedShell({ fontsLoaded }: { fontsLoaded: boolean }) {
  const { ready, isLoggedIn, session } = useAuth();
  const pathname = usePathname();

  const currentRoute = pathname.toLowerCase();
  useEffect(() => {
    if (!ready || !isLoggedIn || !session?.access_token) return;
    void registerPushNotifications(session.access_token).catch((error) => {
      console.warn("[push-notifications] registration failed", error);
    });
  }, [ready, isLoggedIn, session?.access_token]);
  const isSetupScreen =
    currentRoute.includes("provisioning") ||
    currentRoute.includes("device") ||
    currentRoute.includes("setup");

  // ---- Device-access cache refresh --------------------------------------
  const [gateReady, setGateReady] = useState(false);
  const accessVersionRef = useRef(0);

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      DEVICE_ACCESS_CHANGED_EVENT,
      () => {
        accessVersionRef.current += 1;
      },
    );
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!ready) {
      setGateReady(false);
      return;
    }
    if (!isLoggedIn) {
      setGateReady(true);
      return;
    }

    let cancelled = false;
    let checking = false;
    let hasLoggedAccessRefreshError = false;
    const refreshAccess = async () => {
      if (checking) return;
      checking = true;
      const accessVersion = accessVersionRef.current;
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token ?? null;
        if (!token) {
          if (cancelled || accessVersion !== accessVersionRef.current) return;
          const setupPending = await isDeviceSetupPending(
            data.session?.user.id,
          );
          if (!setupPending) {
            await Promise.all([
              AsyncStorage.removeItem(DEVICE_STORAGE_KEY),
              AsyncStorage.removeItem(SHARED_ACCESS_KEY),
            ]);
          }
          return;
        }

        const res = await apiFetch("/accounts/device-access", {
          headers: { Authorization: `Bearer ${token}` },
          timeoutMs: 8_000,
          silent: true,
        });
        if (!res.ok) {
          throw new Error(`Device access check failed (${res.status})`);
        }
        const json = (await res.json()) as {
          hub_id?: string | null;
          access_granted?: boolean;
          can_unlink?: boolean;
        };
        const apiHubId = json.hub_id ?? null;
        if (cancelled || accessVersion !== accessVersionRef.current) return;
        hasLoggedAccessRefreshError = false;
        if (json.access_granted && apiHubId) {
          await AsyncStorage.setItem(DEVICE_STORAGE_KEY, apiHubId);
          if (json.can_unlink === false) {
            await AsyncStorage.setItem(SHARED_ACCESS_KEY, "1");
          } else {
            await AsyncStorage.removeItem(SHARED_ACCESS_KEY);
          }
        } else {
          const setupPending = await isDeviceSetupPending(
            data.session?.user.id,
          );
          if (!setupPending) {
            await Promise.all([
              AsyncStorage.removeItem(DEVICE_STORAGE_KEY),
              AsyncStorage.removeItem(SHARED_ACCESS_KEY),
            ]);
          }
        }
      } catch (error) {
        if (!hasLoggedAccessRefreshError) {
          console.warn("[device-access] failed to refresh access", error);
          hasLoggedAccessRefreshError = true;
        }
      } finally {
        if (!cancelled) setGateReady(true);
        checking = false;
      }
    };

    void refreshAccess();
    const interval = setInterval(() => void refreshAccess(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [ready, isLoggedIn]);

  // Hold the splash until fonts, auth, and the initial device-cache refresh resolve.
  const splashReady = fontsLoaded && ready && gateReady;
  useEffect(() => {
    if (splashReady) SplashScreen.hideAsync().catch(() => {});
  }, [splashReady]);

  if (!splashReady) return null;

  return (
    <View style={{ flex: 1 }}>
      {/* Only mount the Network & MQTT banner for logged-in, non-setup routes */}
      {isLoggedIn && !isSetupScreen && <NetworkBanner />}
      <Stack
        screenOptions={{
          headerShown: false,
          animation: "none",
          gestureEnabled: true,
        }}
      >
        <Stack.Screen
          name="(auth)/login"
          options={{
            animation: "slide_from_right",
            animationDuration: 280,
          }}
        />
        <Stack.Screen
          name="(auth)/forgot-password"
          options={{
            animation: "slide_from_right",
            animationDuration: 280,
          }}
        />
        <Stack.Screen
          name="(auth)/signup"
          options={{
            animation: "slide_from_right",
            animationDuration: 280,
          }}
        />
      </Stack>
      <GlobalOverridesSheet />
      <GlobalGridUnavailableConfirmation />
      <GlobalHubOfflineWarning />
      <GlobalAllocationStopConfirmation />
      <GlobalShutdownConfirmation />
      <GlobalShortCircuitEmergency />
      <GlobalSmokeEmergency />
      <GlobalBatteryReserveWarning />
      <GlobalSchedulePowerUnavailableAlert />
      <GlobalSystemAllocationBatteryInsufficientAlert />
      <GlobalSystemAllocationEndedAlert />
      <GlobalScheduleAllocationStartedAlert />
      <GlobalScheduleAllocationEndedAlert />
      <GlobalSystemAllocationStartedAlert />
      {isLoggedIn && (currentRoute === "/home" || currentRoute === "/") && (
        <AppTourOverlay />
      )}
    </View>
  );
}

function GlobalOverridesSheet() {
  const { overridesOpen, closeOverrides } = usePowerOverride();
  return <QuickOverridesModal visible={overridesOpen} onClose={closeOverrides} />;
}

function GlobalGridUnavailableConfirmation() {
  const { colors: c, fonts: f } = useTheme();
  const {
    gridUnavailableConfirmationOpen,
    cancelGridUnavailable,
  } = usePowerOverride();

  return (
    <Modal
      visible={gridUnavailableConfirmationOpen}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={cancelGridUnavailable}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View style={[confirmationStyles.iconWrap, { backgroundColor: `${c.orange}18` }]}>
            <Ionicons name="warning-outline" size={30} color={c.orange} />
          </View>
          <Text style={[confirmationStyles.title, { color: c.text, fontFamily: f.extrabold }]}>
            Grid power is unavailable
          </Text>
          <Text style={[confirmationStyles.message, { color: c.muted, fontFamily: f.regular }]}>
            The hub currently detects no grid input. Check the grid connection; Grid mode will be
            available when power is restored.
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={cancelGridUnavailable}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.orange },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>Okay, I get it</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalHubOfflineWarning() {
  const { colors: c, fonts: f } = useTheme();
  const { hubOfflineWarningOpen, closeHubOfflineWarning } = usePowerOverride();

  return (
    <Modal
      visible={hubOfflineWarningOpen}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={closeHubOfflineWarning}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View style={[confirmationStyles.iconWrap, { backgroundColor: `${c.danger}18` }]}>
            <Ionicons name="cloud-offline-outline" size={30} color={c.danger} />
          </View>
          <Text style={[confirmationStyles.title, { color: c.text, fontFamily: f.extrabold }]}>
            Hub is offline
          </Text>
          <Text style={[confirmationStyles.message, { color: c.muted, fontFamily: f.regular }]}>
            The hub is not sending recent telemetry. It may have lost power or network
            connectivity, so power mode cannot be changed until the connection is restored.
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={closeHubOfflineWarning}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.orange },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>Okay, I get it</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalShutdownConfirmation() {
  const { colors: c, fonts: f } = useTheme();
  const {
    shutdownConfirmationOpen,
    shutdownConfirmationPercentage,
    shutdownScheduleEnabled,
    shutdownScheduleActive,
    shutdownScheduleCheckFailed,
    confirmShutdown,
    cancelShutdown,
  } = usePowerOverride();
  const batteryLabel = shutdownConfirmationPercentage === null
    ? null
    : `${Math.round(shutdownConfirmationPercentage)}%`;

  return (
    <Modal
      visible={shutdownConfirmationOpen}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={cancelShutdown}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View style={[confirmationStyles.iconWrap, { backgroundColor: `${c.danger}18` }]}>
            <Ionicons name="power-outline" size={30} color={c.danger} />
          </View>
          <Text style={[confirmationStyles.title, { color: c.text, fontFamily: f.extrabold }]}>
            Confirm force shutdown
          </Text>
          <Text style={[confirmationStyles.message, { color: c.muted, fontFamily: f.regular }]}>
            {batteryLabel === null ? "" : `Battery is at ${batteryLabel}. `}
            {shutdownScheduleEnabled || shutdownScheduleCheckFailed
              ? "This will turn off both Grid and Battery outputs."
              : "This will turn off both Grid and Battery outputs. The hub will stay shut down until you choose another power mode."}
          </Text>
          {shutdownScheduleEnabled || shutdownScheduleCheckFailed ? (
            <View
              style={{
                width: "100%",
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                padding: 12,
                borderRadius: 12,
                backgroundColor: `${c.orange}18`,
              }}
            >
              <Ionicons name="alert-circle-outline" size={18} color={c.orange} />
              <Text
                style={{
                  flex: 1,
                  color: c.text,
                  fontSize: 12,
                  lineHeight: 18,
                  fontFamily: f.semibold,
                }}
              >
                {shutdownScheduleCheckFailed
                  ? "Could not verify Schedule Allocation. A saved schedule will still start at its configured room hours."
                  : shutdownScheduleActive
                    ? "A room's scheduled working hours are active now. Shutting down keeps the bulbs off for this working window."
                    : "Schedule Allocation is scheduled, but no room is in its working hours now. Shutting down now will not cancel its next start; the hub will switch to available Grid or Battery then."}
              </Text>
            </View>
          ) : null}
          {shutdownConfirmationPercentage !== null &&
            shutdownConfirmationPercentage <= 20 && (
              <Text style={[confirmationStyles.message, { color: c.danger, fontFamily: f.semibold }]}>
                The low-battery shutdown threshold is active.
              </Text>
            )}
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={cancelShutdown}
              style={({ pressed }) => [
                confirmationStyles.button,
                confirmationStyles.cancelButton,
                { borderColor: c.line },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: c.text, fontFamily: f.semibold }}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={confirmShutdown}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.danger },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>Force Shutdown</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalAllocationStopConfirmation() {
  const { colors: c, fonts: f } = useTheme();
  const {
    allocationStopConfirmationOpen,
    allocationStopActionLabel,
    allocationStopError,
    allocationStopInProgress,
    shutdownConfirmationPercentage,
    confirmAllocationForceStop,
    cancelAllocationForceStop,
  } = usePowerOverride();
  const stoppingForShutdown =
    /shutdown|shutting down/i.test(allocationStopActionLabel);
  const batteryLabel = shutdownConfirmationPercentage === null
    ? null
    : `${Math.round(shutdownConfirmationPercentage)}%`;

  return (
    <Modal
      visible={allocationStopConfirmationOpen}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={cancelAllocationForceStop}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              {
                backgroundColor: `${stoppingForShutdown ? c.danger : c.orange}18`,
              },
            ]}
          >
            <Ionicons
              name={stoppingForShutdown ? "power-outline" : "stop-circle-outline"}
              size={30}
              color={stoppingForShutdown ? c.danger : c.orange}
            />
          </View>
          <Text style={[confirmationStyles.title, { color: c.text, fontFamily: f.extrabold }]}>
            {stoppingForShutdown
              ? "Stop allocation and shut down?"
              : "Stop system allocation?"}
          </Text>
          <Text style={[confirmationStyles.message, { color: c.muted, fontFamily: f.regular }]}>
            {stoppingForShutdown
              ? batteryLabel === null
                ? "This will turn off both Grid and Battery outputs after all allocated room relays are confirmed off. The hub will stay shut down until you choose another power mode."
                : `Battery is at ${batteryLabel}. Both Grid and Battery outputs will turn off after all allocated room relays are confirmed off. The hub will stay shut down until you choose another power mode.`
              : `You are ${allocationStopActionLabel}. All allocated room relays must be confirmed off before that action continues. You will need to calculate a new allocation plan before starting again.`}
          </Text>
          {stoppingForShutdown &&
          shutdownConfirmationPercentage !== null &&
          shutdownConfirmationPercentage <= 20 ? (
            <Text style={[confirmationStyles.message, { color: c.danger, fontFamily: f.semibold }]}>
              The low-battery shutdown threshold is active.
            </Text>
          ) : null}
          {stoppingForShutdown ? (
            <Text style={[confirmationStyles.message, { color: c.muted, fontFamily: f.regular }]}>
              A new allocation plan will be required before starting another system allocation.
            </Text>
          ) : null}
          {allocationStopError ? (
            <Text style={[confirmationStyles.message, { color: c.danger, fontFamily: f.semibold }]}>
              {allocationStopError}
            </Text>
          ) : null}
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={cancelAllocationForceStop}
              disabled={allocationStopInProgress}
              style={({ pressed }) => [
                confirmationStyles.button,
                confirmationStyles.cancelButton,
                { borderColor: c.line },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: c.text, fontFamily: f.semibold }}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={() => void confirmAllocationForceStop()}
              disabled={allocationStopInProgress}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: stoppingForShutdown ? c.danger : c.orange },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                {allocationStopInProgress
                  ? stoppingForShutdown
                    ? "Stopping and shutting down..."
                    : "Stopping..."
                  : stoppingForShutdown
                    ? "Force Stop & Shutdown"
                    : "Force Stop & Continue"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalSmokeEmergency() {
  const { smokeEmergencyActive, smokeEmergencyZone } = usePowerOverride();
  return <SmokeEmergencyModal visible={smokeEmergencyActive} zone={smokeEmergencyZone} />;
}

function GlobalShortCircuitEmergency() {
  const { shortCircuitActive, shortCircuitZone } = usePowerOverride();
  return (
    <ShortCircuitEmergencyModal
      visible={shortCircuitActive}
      zone={shortCircuitZone}
    />
  );
}

function GlobalBatteryReserveWarning() {
  const {
    batteryReservePercentage,
    dismissBatteryReserveWarning,
  } = usePowerOverride();
  return (
    <BatteryReserveModal
      visible={batteryReservePercentage !== null}
      percentage={batteryReservePercentage}
      onDismiss={dismissBatteryReserveWarning}
    />
  );
}

function GlobalSchedulePowerUnavailableAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToSchedulePowerUnavailableAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.danger}18` },
            ]}
          >
            <Ionicons name="flash-off" size={30} color={c.danger} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "Schedule Allocation has no available power"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "Grid power is unavailable and the battery is at or below its safe reserve. Scheduled rooms will stay off until safe power is available."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.danger },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalSystemAllocationBatteryInsufficientAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToSystemAllocationBatteryInsufficientAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.danger },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.danger}18` },
            ]}
          >
            <Ionicons name="battery-dead" size={30} color={c.danger} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "System Allocation runtime requirement not met"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "The battery does not meet the calculated runtime requirement. The affected rooms were not started, and the hub's existing grid failover behavior is unchanged."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.danger },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalSystemAllocationEndedAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToSystemAllocationEndedAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.ok}18` },
            ]}
          >
            <Ionicons name="checkmark-circle" size={30} color={c.ok} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "System Allocation complete"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "The calculated System Allocation runtime is complete. All scheduled room relays are confirmed off."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.ok },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalScheduleAllocationStartedAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToScheduleAllocationStartedAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.ok}18` },
            ]}
          >
            <Ionicons name="play-circle" size={30} color={c.ok} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "Schedule Allocation started"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "The scheduled rooms are now receiving power."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.ok },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalScheduleAllocationEndedAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToScheduleAllocationEndedAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.ok}18` },
            ]}
          >
            <Ionicons name="checkmark-circle" size={30} color={c.ok} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "Schedule Allocation complete"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "The scheduled run has ended. The hub confirmed the scheduled room relays are off."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.ok },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function GlobalSystemAllocationStartedAlert() {
  const { colors: c, fonts: f } = useTheme();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(
    null,
  );

  useEffect(() => {
    return subscribeToSystemAllocationStartedAlert(setAlert);
  }, []);

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setAlert(null)}
    >
      <View style={confirmationStyles.overlay}>
        <View
          style={[
            confirmationStyles.card,
            { backgroundColor: c.surface, borderColor: c.line },
          ]}
          accessibilityViewIsModal
        >
          <View
            style={[
              confirmationStyles.iconWrap,
              { backgroundColor: `${c.orange}18` },
            ]}
          >
            <Ionicons name="time-outline" size={30} color={c.orange} />
          </View>
          <Text
            style={[
              confirmationStyles.title,
              { color: c.text, fontFamily: f.extrabold },
            ]}
          >
            {alert?.title ?? "System Allocation is starting"}
          </Text>
          <Text
            style={[
              confirmationStyles.message,
              { color: c.muted, fontFamily: f.regular },
            ]}
          >
            {alert?.body ??
              "The calculated start time has arrived. The app is preparing the room relays."}
          </Text>
          <View style={confirmationStyles.actions}>
            <Pressable
              onPress={() => setAlert(null)}
              style={({ pressed }) => [
                confirmationStyles.button,
                { backgroundColor: c.orange },
                pressed && confirmationStyles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: f.bold }}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const confirmationStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "rgba(10, 15, 20, 0.58)",
  },
  card: {
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 22,
    padding: 22,
  },
  iconWrap: {
    width: 58,
    height: 58,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  title: { fontSize: 18, textAlign: "center" },
  message: { fontSize: 14, lineHeight: 21, textAlign: "center", marginTop: 8 },
  actions: { flexDirection: "row", gap: 10, width: "100%", marginTop: 22 },
  button: {
    flex: 1,
    minHeight: 46,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  cancelButton: { backgroundColor: "transparent", borderWidth: 1 },
  pressed: { opacity: 0.75 },
});
