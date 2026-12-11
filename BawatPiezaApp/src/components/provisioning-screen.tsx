import { useState, useEffect } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { AppText as Text } from "./app-text";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  Circle,
  Defs,
  G,
  LinearGradient as SvgGradient,
  Path,
  Stop,
  Svg,
} from "react-native-svg";

import { scale } from "./glass-ui";
import { fonts, useTheme, type Mode, type ThemeColors } from "../theme";
import type { IoniconName } from "../lib/network";

import { useAuth } from "../hooks/use-auth";
import { deviceSetupRequiredKey } from "../lib/device-setup";
import { notifyDeviceAccessChanged } from "./device-status-banner";

/* ---------------------------------- model --------------------------------- */

type Step = {
  number: string;
  short: string;
  title: string;
  copy: string;
  icon: IoniconName;
};

const STEPS: Step[] = [
  {
    number: "01",
    short: "Power on",
    title: "Power on the IoT hub",
    copy: "Connect the hub to power and wait for the status light to pulse blue.",
    icon: "power-outline",
  },
  {
    number: "02",
    short: "Join network",
    title: "Join the same network",
    copy: "Keep your phone and hub on the facility Wi-Fi during setup.",
    icon: "wifi-outline",
  },
  {
    number: "03",
    short: "Scan code",
    title: "Scan the device code",
    copy: "Find the QR label on the hub or enter its code manually below.",
    icon: "scan-outline",
  },
];

const ACTIVE_STEP = 0;

const fs = (v: number) => Math.max(scale(v), v * 0.9);
const COLUMN_MAX = 560;

type HubHardwareInfo = {
  installedTileCount: number;
  activeTileChannels: number[];
  activeRoomChannels: number[];
};

function parseHubHardwareInfo(value: unknown): HubHardwareInfo | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const activeTileChannels = Array.isArray(data.active_tile_channels)
    ? [...new Set(data.active_tile_channels.map(Number).filter(
        (channel) => Number.isSafeInteger(channel) && channel >= 1 && channel <= 7,
      ))]
    : [];
  const reportedCount = Number(data.installed_tile_count ?? data.installed_tiles);
  const installedTileCount = Math.max(
    activeTileChannels.length,
    Number.isSafeInteger(reportedCount) && reportedCount >= 1 && reportedCount <= 7
      ? reportedCount
      : 0,
  );
  if (installedTileCount < 1 || installedTileCount > 7) return null;

  const activeRoomChannels = Array.isArray(data.active_room_channels)
    ? data.active_room_channels.map(Number).filter(Number.isSafeInteger)
    : [];
  return { installedTileCount, activeTileChannels, activeRoomChannels };
}

function isFetchCancellation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
  if (candidate.name === "AbortError" || candidate.code === "ABORT_ERR") {
    return true;
  }
  return (
    typeof candidate.message === "string" &&
    /fetch request has been canceled|request was canceled|request was cancelled|aborted/i.test(
      candidate.message,
    )
  );
}

function themePalette(mode: Mode, c: ThemeColors) {
  const dark = mode === "dark";
  return {
    liveDot: dark ? "#FFFFFF" : "#5CE08A",
    liveDotRing: dark ? "#000000" : "#12406E",
    cta: ["#0A2A4A", "#123E68"] as [string, string],
    ctaInk: "#FFFFFF",
    ctaShadow: "#061A30",
    scanCorner: dark ? "#FFFFFF" : c.butter,
  };
}

export function ProvisioningScreen() {
  const router = useRouter();
  const { colors: c, mode } = useTheme();
  const { width, height } = useWindowDimensions();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const { user } = useAuth();

  const [ssid, setSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [showWifiPassword, setShowWifiPassword] = useState(false);
  const [focusedField, setFocusedField] = useState<"ssid" | "password" | null>(
    null,
  );

  const [scannerVisible, setScannerVisible] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // TOUR GUIDE STATE
  const [tourVisible, setTourVisible] = useState(false);
  const [wifiConfirmationVisible, setWifiConfirmationVisible] = useState(false);

  const [isConnecting, setIsConnecting] = useState(false);
  const [modalConfig, setModalConfig] = useState<{
    visible: boolean;
    title: string;
    message: string;
    type: "error" | "success" | "info" | "warning";
    onConfirm?: () => void;
  }>({
    visible: false,
    title: "",
    message: "",
    type: "info",
  });

  const p = themePalette(mode, c);

  const compact = width < 375;
  const wide = width >= 700;
  const gutter = wide ? 24 : compact ? 14 : 20;
  const scanFrame = Math.round(Math.min(width - 76, height * 0.38, 272));

  useEffect(() => {
    let isMounted = true;
    AsyncStorage.getItem("bawatpieza_tour_seen_modal").then((seen) => {
      if (isMounted && !seen) {
        setTourVisible(true);
      }
    });
    return () => {
      isMounted = false;
    };
  }, []);

  const dismissTour = () => {
    setTourVisible(false);
    AsyncStorage.setItem("bawatpieza_tour_seen_modal", "true");
  };

  const handleSsidChange = (text: string) => {
    setSsid(text);
  };

  const handlePasswordChange = (text: string) => {
    setWifiPassword(text);
  };

  const showModal = (
    title: string,
    message: string,
    type: "error" | "success" | "info" | "warning",
    onConfirm?: () => void,
  ) => {
    setModalConfig({ visible: true, title, message, type, onConfirm });
  };

  const closeModal = () => {
    const { onConfirm } = modalConfig;
    setModalConfig((prev) => ({ ...prev, visible: false }));
    if (onConfirm) onConfirm();
  };

  // Safe local-only processing during offline hub connection
  const proceedToDeviceSetup = async (hubId: string) => {
    const cleanHubId = hubId.replace(/:/g, "").toLowerCase();
    console.log(
      "[provisioning] Caching hub configuration locally for hubId:",
      cleanHubId,
    );
    try {
      await AsyncStorage.setItem("bawatpieza_hub_id", cleanHubId);
      if (user?.id) {
        await AsyncStorage.setItem(deviceSetupRequiredKey(user.id), "1");
      }
      notifyDeviceAccessChanged(true);

      console.log("[provisioning] Navigating to device setup screen...");
      router.replace({
        pathname: "/pages/device-setup",
        params: { hubId: cleanHubId, newDevice: "true" },
      });
    } catch (err) {
      console.error("[provisioning] Error caching local pairing data:", err);
      showModal(
        "Setup Error",
        "Could not store local device configuration. Please try again.",
        "error",
      );
    }
  };

  const openWifiSettings = () => {
    const open =
      Platform.OS === "android"
        ? Linking.sendIntent("android.settings.WIFI_SETTINGS")
        : Linking.openSettings();
    void open.catch(() => Linking.openSettings().catch(() => undefined));
  };

  const skipProvisioning = async () => {
    try {
      const cacheKeys = [
        "bawatpieza_hub_id",
        "bawatpieza_shared_access",
        ...(user?.id ? [deviceSetupRequiredKey(user.id)] : []),
      ];
      await AsyncStorage.multiRemove(cacheKeys);
      notifyDeviceAccessChanged(false);
      router.replace("/home");
    } catch (error) {
      console.error("[provisioning] Could not skip device setup:", error);
      showModal(
        "Could Not Skip Setup",
        "The device setup state could not be cleared. Please try again.",
        "error",
      );
    }
  };

  const connectToHub = () => {
    if (!ssid || !wifiPassword) {
      showModal(
        "Missing Details",
        "Please enter your Wi-Fi name and password.",
        "error",
      );
      return;
    }

    setWifiConfirmationVisible(true);
  };

  const submitWifiCredentials = async () => {
    setWifiConfirmationVisible(false);
    setIsConnecting(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const requestBody = `ssid=${encodeURIComponent(ssid)}&pass=${encodeURIComponent(wifiPassword)}`;

      let preflightHardware: HubHardwareInfo | null = null;
      const infoController = new AbortController();
      const infoTimeout = setTimeout(() => infoController.abort(), 4000);
      try {
        const infoResponse = await fetch("http://192.168.4.1/device-info", {
          signal: infoController.signal,
        });
        if (infoResponse.ok) {
          preflightHardware = parseHubHardwareInfo(await infoResponse.json());
        }
      } catch (infoError) {
        console.warn(
          "[provisioning] Could not read hub hardware before Wi-Fi setup:",
          infoError,
        );
      } finally {
        clearTimeout(infoTimeout);
      }

      console.log(
        "[provisioning] Sending Wi-Fi credentials to ESP32 hub (192.168.4.1)...",
      );
      const response = await fetch("http://192.168.4.1/connect-hub", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: requestBody,
        signal: controller.signal,
      });

      if (response.ok) {
        const data = await response.json() as Record<string, unknown>;
        console.log("[provisioning] Hub response received:", data);
        if (data.status === "success" && data.hub_id) {
          const hardware = parseHubHardwareInfo(data) ?? preflightHardware;
          if (!hardware) {
            clearTimeout(timeout);
            setIsConnecting(false);
            showModal(
              "Tile Detection Unavailable",
              "The hub did not report its detected tile count. Keep the phone connected to BawatPieza-Setup and try again after the firmware finishes scanning the multiplexer.",
              "error",
            );
            return;
          }

          const rawHubId = String(data.hub_id);
          const cleanHubId = rawHubId.replace(/:/g, "").toLowerCase();
          await AsyncStorage.setItem(
            "bawatpieza_temp_tiles",
            String(hardware.installedTileCount),
          );
          await AsyncStorage.setItem(
            "bawatpieza_temp_tile_channels",
            JSON.stringify(hardware.activeTileChannels),
          );
          await AsyncStorage.setItem(
            "bawatpieza_temp_channels",
            JSON.stringify(
              hardware.activeRoomChannels.length > 0
                ? hardware.activeRoomChannels
                : [1, 2],
            ),
          );

          clearTimeout(timeout);
          setIsConnecting(false);

          // Prompt user to switch back to internet Wi-Fi before moving to setup
          showModal(
            "Hub Configured!",
            "The hub is successfully restarting to join your network.\n\nIMPORTANT: You must open your phone's Wi-Fi settings and reconnect to a network with internet BEFORE you tap Continue.",
            "warning",
            () => void proceedToDeviceSetup(cleanHubId),
          );
        } else {
          clearTimeout(timeout);
          setIsConnecting(false);
          showModal(
            "Error",
            "The hub rejected the connection or returned invalid data. Try again.",
            "error",
          );
        }
      } else {
        clearTimeout(timeout);
        setIsConnecting(false);
        showModal(
          "Error",
          "The hub rejected the connection. Try again.",
          "error",
        );
      }
    } catch (error) {
      clearTimeout(timeout);
      setIsConnecting(false);
      if (!isFetchCancellation(error)) {
        console.error("[provisioning] Connection to hub failed:", error);
      }
      showModal(
        "Connection Failed",
        "Could not reach the hub. Your phone may have switched back to its saved Wi-Fi. Reconnect to 'BawatPieza-Setup', choose 'Stay connected' or 'Use without internet' if prompted, then try again.",
        "error",
      );
    }
  };

  const closeScanner = () => {
    setScannerVisible(false);
    setTorchOn(false);
  };

  const openScanner = async () => {
    setScanLocked(false);
    setTorchOn(false);
    if (!cameraPermission?.granted) {
      const permission = await requestCameraPermission();
      if (!permission.granted) return;
    }
    setScannerVisible(true);
  };

  const handleBarcodeScanned = ({ data }: BarcodeScanningResult) => {
    if (scanLocked) return;
    const wifi = parseWifiQr(data);

    if (!wifi) {
      setScanLocked(true);
      showModal(
        "Not a Wi-Fi QR code",
        "Scan a Wi-Fi sharing QR code or enter the network details manually.",
        "error",
        () => {
          setScanLocked(false);
          closeScanner();
        },
      );
      return;
    }

    if (wifi.isRaw) {
      showModal(
        "Notice",
        "Could not read full credentials. Raw data set as Wi-Fi Name.",
        "info",
      );
    }

    setSsid(wifi.ssid);
    setWifiPassword(wifi.password);
    closeScanner();
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: c.bg }]}>
      <KeyboardAvoidingView
        style={styles.safeArea}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingHorizontal: gutter, paddingBottom: scale(30) },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.column}>
            <View style={styles.topRow}>
              <Pressable
                onPress={() => router.back()}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                hitSlop={8}
                style={({ pressed }) => [
                  styles.backButton,
                  { borderColor: c.line, backgroundColor: c.surface },
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="arrow-back" size={fs(17)} color={c.text} />
              </Pressable>
              <View style={styles.headerSpacer} />
              <Pressable
                onPress={() => void skipProvisioning()}
                accessibilityRole="button"
                accessibilityLabel="Skip device setup"
                style={({ pressed }) => [
                  styles.skipPill,
                  { borderColor: c.line, backgroundColor: c.surface },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.skipText, { color: c.text }]}>Skip</Text>
                <Ionicons name="arrow-forward" size={fs(13)} color={c.text} />
              </Pressable>
            </View>

            <View style={styles.intro}>
              <Text style={[styles.eyebrow, { color: c.orange }]}>
                WELCOME TO BAWATPIEZA
              </Text>
              <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
                Connect your hub
              </Text>
              <Text style={[styles.subtitle, { color: c.muted }]}>
                Follow these quick steps to get connected.
              </Text>
            </View>

            <View
              style={[
                styles.heroVisual,
                { backgroundColor: c.surfaceMuted, borderColor: c.line },
              ]}
              accessible
              accessibilityLabel="Illustration of an energy hub connecting to a Wi-Fi network"
            >
              <Svg
                width="100%"
                height={scale(88)}
                viewBox="0 0 360 132"
                fill="none"
              >
                <Defs>
                  <SvgGradient id="hubTop" x1="0" y1="0" x2="1" y2="1">
                    <Stop offset="0" stopColor={c.accent} />
                    <Stop offset="1" stopColor={c.orange} />
                  </SvgGradient>
                  <SvgGradient id="hubSide" x1="0" y1="0" x2="1" y2="1">
                    <Stop offset="0" stopColor={c.accentSoft} />
                    <Stop offset="1" stopColor={c.accent} />
                  </SvgGradient>
                  <SvgGradient id="hubFront" x1="0" y1="0" x2="0" y2="1">
                    <Stop offset="0" stopColor={c.surface} />
                    <Stop offset="1" stopColor={c.surfaceMuted} />
                  </SvgGradient>
                </Defs>
                <Path d="M64 103c45 15 184 15 232-1" stroke={c.line} strokeWidth="2" strokeLinecap="round" opacity={0.8} />
                <G opacity={0.9}>
                  <Path d="M73 48 111 29l38 19-38 20-38-20Z" fill="url(#hubTop)" stroke={c.text} strokeOpacity={0.12} />
                  <Path d="M73 48v34l38 21V68L73 48Z" fill="url(#hubFront)" stroke={c.text} strokeOpacity={0.12} />
                  <Path d="m149 48-38 20v55l38-22V48Z" fill="url(#hubSide)" stroke={c.text} strokeOpacity={0.12} />
                  <Path d="m92 57 19 10 19-10" stroke={c.text} strokeOpacity={0.2} strokeWidth="2" />
                  <Circle cx="111" cy="83" r="5" fill={p.liveDot} />
                  <Circle cx="111" cy="83" r="10" stroke={p.liveDot} strokeOpacity={0.25} />
                </G>
                <Path d="M169 62c20-22 45-22 64 0 12 14 27 14 42 2" stroke={c.accent} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="5 7" />
                <Circle cx="174" cy="60" r="5" fill={c.accent} />
                <Circle cx="281" cy="64" r="5" fill={c.orange} />
                <Circle cx="249" cy="35" r="17" fill={c.surface} stroke={c.line} />
                <Path d="M241 35c4-7 12-7 16 0M244 40c2-4 8-4 10 0" stroke={c.accent} strokeWidth="2" strokeLinecap="round" />
                <Circle cx="249" cy="44" r="1.8" fill={c.accent} />
                <Path d="M292 87c7-7 17-7 24 0M296 93c5-5 11-5 16 0M303 99h2" stroke={c.muted} strokeWidth="2" strokeLinecap="round" />
              </Svg>
            </View>

            <Text style={[styles.quickStepsLabel, { color: c.orange }]}>QUICK STEPS TO CONNECT</Text>
            <View style={styles.steps}>
              {STEPS.map((step, index) => {
                const active = index === ACTIVE_STEP;
                const done = index < ACTIVE_STEP;
                return (
                  <View
                    key={step.number}
                    style={styles.stepItem}
                    accessibilityRole="text"
                    accessibilityLabel={`Step ${step.number} of ${STEPS.length}. ${step.title}. ${step.copy}`}
                  >
                    <View style={styles.stepRail}>
                      {index < STEPS.length - 1 && (
                        <View
                          style={[styles.stepLine, { backgroundColor: c.line }]}
                        />
                      )}
                      <View
                        style={[
                          styles.stepBadge,
                          active
                            ? {
                                backgroundColor: c.accent,
                                borderColor: c.accent,
                              }
                            : {
                                backgroundColor: c.surfaceMuted,
                                borderColor: c.line,
                              },
                        ]}
                      >
                        <Ionicons
                          name={done ? "checkmark" : step.icon}
                          size={fs(15)}
                          color={active ? c.onAccent : c.muted}
                        />
                      </View>
                    </View>
                    <Text
                      style={[
                        styles.stepNumber,
                        { color: active ? c.orange : c.muted },
                      ]}
                    >
                      {step.number}
                    </Text>
                    <Text
                      style={[
                        styles.stepLabel,
                        { color: active ? c.text : c.muted },
                      ]}
                      numberOfLines={2}
                    >
                      {step.short}
                    </Text>
                  </View>
                );
              })}
            </View>

            <View
              style={[
                styles.formSection,
                { backgroundColor: c.surface, borderColor: c.line },
              ]}
            >
              <View style={styles.cardHead}>
                <View style={styles.cardHeadCopy}>
                  <Text style={[styles.cardEyebrow, { color: c.orange }]}>
                    NETWORK DETAILS
                  </Text>
                  <Text style={[styles.cardTitle, { color: c.text }]}>
                    Finish your connection
                  </Text>
                </View>
                <View
                  style={[
                    styles.secureBadge,
                    { backgroundColor: c.accentSoft },
                  ]}
                >
                  <Ionicons
                    name="shield-checkmark-outline"
                    size={fs(17)}
                    color={c.onAccentSoft}
                  />
                </View>
              </View>
              <Text style={[styles.cardCopy, { color: c.muted }]}>
                Use the same Wi-Fi network your hub will use.
              </Text>

              <View
                style={[
                  styles.disclaimerBox,
                  { backgroundColor: c.surfaceMuted, borderColor: c.line },
                ]}
              >
                <Ionicons
                  name="information-circle"
                  size={14}
                  color={c.accent}
                />
                <Text style={[styles.disclaimerText, { color: c.muted }]}>
                  Stay connected to BawatPieza-Setup when your phone warns that
                  this network has no internet.
                </Text>
              </View>

              <Pressable
                onPress={openWifiSettings}
                accessibilityRole="button"
                accessibilityLabel="Open Wi-Fi settings"
                style={({ pressed }) => [
                  styles.outlineButton,
                  { borderColor: c.accent, backgroundColor: c.surfaceMuted },
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name="settings-outline"
                  size={fs(16)}
                  color={c.accent}
                />
                <Text style={[styles.outlineText, { color: c.accent }]}>
                  Open Wi-Fi Settings
                </Text>
              </Pressable>

              <Text style={[styles.fieldLabel, { color: c.muted }]}>
                HOME WI-FI NAME
              </Text>
              <View
                style={[
                  styles.inputRow,
                  {
                    backgroundColor: c.surfaceMuted,
                    borderColor: focusedField === "ssid" ? c.accent : c.line,
                  },
                ]}
              >
                <TextInput
                  value={ssid}
                  onChangeText={handleSsidChange}
                  onFocus={() => setFocusedField("ssid")}
                  onBlur={() => setFocusedField(null)}
                  placeholder="e.g. UCC-Staff-5G"
                  placeholderTextColor={c.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: c.text }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Scan Wi-Fi QR code"
                  onPress={openScanner}
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.inputAction,
                    { backgroundColor: c.accentSoft },
                    pressed && styles.pressed,
                  ]}
                >
                  <Ionicons
                    name="qr-code-outline"
                    size={fs(16)}
                    color={c.onAccentSoft}
                  />
                </Pressable>
              </View>
              <Text style={[styles.fieldLabel, { color: c.muted }]}>
                WI-FI PASSWORD
              </Text>
              <View
                style={[
                  styles.inputRow,
                  {
                    backgroundColor: c.surfaceMuted,
                    borderColor:
                      focusedField === "password" ? c.accent : c.line,
                  },
                ]}
              >
                <TextInput
                  value={wifiPassword}
                  onChangeText={handlePasswordChange}
                  onFocus={() => setFocusedField("password")}
                  onBlur={() => setFocusedField(null)}
                  placeholder="Enter password"
                  placeholderTextColor={c.muted}
                  secureTextEntry={!showWifiPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: c.text }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showWifiPassword
                      ? "Hide Wi-Fi password"
                      : "Show Wi-Fi password"
                  }
                  onPress={() => setShowWifiPassword((value) => !value)}
                  hitSlop={8}
                  style={styles.eyeButton}
                >
                  <Ionicons
                    name={showWifiPassword ? "eye-off-outline" : "eye-outline"}
                    size={fs(18)}
                    color={c.muted}
                  />
                </Pressable>
              </View>

              <Pressable
                onPress={connectToHub}
                disabled={isConnecting}
                accessibilityRole="button"
                accessibilityLabel="Connect hub"
                style={({ pressed }) => [
                  styles.cta,
                  { shadowColor: p.ctaShadow },
                  pressed && !isConnecting && styles.ctaPressed,
                  isConnecting && { opacity: 0.7 },
                ]}
              >
                <LinearGradient
                  colors={p.cta}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={StyleSheet.absoluteFill}
                />
                {isConnecting ? (
                  <ActivityIndicator size="small" color={p.ctaInk} />
                ) : (
                  <>
                    <Ionicons
                      name="arrow-forward-circle-outline"
                      size={fs(19)}
                      color={p.ctaInk}
                    />
                    <Text style={[styles.ctaText, { color: p.ctaInk }]}>
                      Connect hub
                    </Text>
                  </>
                )}
              </Pressable>

              <View style={styles.noteRow}>
                <Ionicons
                  name="lock-closed-outline"
                  size={fs(13)}
                  color={c.muted}
                />
                <Text style={[styles.note, { color: c.muted }]}>
                  Your network details stay securely on this device.
                </Text>
              </View>
            </View>

            <View style={styles.helperRow}>
              <Ionicons
                name="information-circle-outline"
                size={fs(16)}
                color={c.muted}
              />
              <Text style={[styles.helperText, { color: c.muted }]}>
                Hub not showing up? Confirm its status light is pulsing blue,
                then run the scan again.
              </Text>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal
        visible={tourVisible}
        transparent
        animationType="fade"
        onRequestClose={dismissTour}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: c.surface }]}>
            <View style={styles.modalHeader}>
              <View
                style={[
                  styles.modalIconBox,
                  { backgroundColor: "rgba(249, 115, 22, 0.15)" },
                ]}
              >
                <Ionicons name="map" size={28} color="#F97316" />
              </View>
              <Text style={[styles.modalTitle, { color: c.text }]}>
                Setup Guide
              </Text>
            </View>
            <Text style={[styles.modalMessage, { color: c.muted }]}>
              Welcome! To view your dashboard, you need to pair your first hub.
              Join the hub&apos;s Wi-Fi network, then enter your home network details
              below.
            </Text>
            <Pressable
              style={({ pressed }) => [
                styles.modalButton,
                { backgroundColor: "#F97316" },
                pressed && { opacity: 0.8 },
              ]}
              onPress={dismissTour}
            >
              <Text style={[styles.modalButtonText, { color: "#FFFFFF" }]}>
                Got it
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={wifiConfirmationVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setWifiConfirmationVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: c.surface }]}>
            <View style={styles.modalHeader}>
              <View
                style={[
                  styles.modalIconBox,
                  { backgroundColor: "rgba(234, 179, 8, 0.15)" },
                ]}
              >
                <Ionicons name="wifi" size={26} color="#EAB308" />
              </View>
              <Text style={[styles.modalTitle, { color: c.text }]}>
                Check Hub Wi-Fi
              </Text>
            </View>
            <Text style={[styles.modalMessage, { color: c.muted }]}>
              Before continuing, make sure your phone is connected to
              BawatPieza-Setup. If Android warns that it has no internet, choose
              Stay connected or Use without internet. If your phone switched
              back to saved Wi-Fi, reconnect to BawatPieza-Setup first.
            </Text>
            <Pressable
              style={({ pressed }) => [
                styles.outlineButton,
                {
                  borderColor: c.line,
                  backgroundColor: c.bg,
                  marginTop: 0,
                  marginBottom: 12,
                  width: "100%",
                },
                pressed && styles.pressed,
              ]}
              onPress={openWifiSettings}
              accessibilityRole="button"
              accessibilityLabel="Open Wi-Fi settings to connect to the hub"
            >
              <Ionicons name="settings" size={fs(14)} color={c.text} />
              <Text
                style={{
                  color: c.text,
                  fontFamily: fonts.bold,
                  fontSize: fs(11),
                }}
              >
                Open Wi-Fi Settings
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.modalButton,
                { backgroundColor: c.accent },
                pressed && { opacity: 0.8 },
              ]}
              onPress={() => void submitWifiCredentials()}
              accessibilityRole="button"
              accessibilityLabel="Confirm connected to hub Wi-Fi and continue"
            >
              <Text style={[styles.modalButtonText, { color: c.onAccent }]}>
                I&apos;m Connected, Continue
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setWifiConfirmationVisible(false)}
              accessibilityRole="button"
              style={{ marginTop: 12, padding: 6 }}
            >
              <Text style={{ color: c.muted, fontFamily: fonts.bold }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={modalConfig.visible}
        transparent
        animationType="fade"
        onRequestClose={closeModal}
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
                        : modalConfig.type === "warning"
                          ? "rgba(234, 179, 8, 0.15)"
                          : modalConfig.type === "success"
                            ? "rgba(34, 197, 94, 0.1)"
                            : "rgba(59, 130, 246, 0.1)",
                  },
                ]}
              >
                <Ionicons
                  name={
                    modalConfig.type === "error"
                      ? "close-circle"
                      : modalConfig.type === "warning"
                        ? "warning"
                        : modalConfig.type === "success"
                          ? "checkmark-circle"
                          : "information-circle"
                  }
                  size={26}
                  color={
                    modalConfig.type === "error"
                      ? "#EF4444"
                      : modalConfig.type === "warning"
                        ? "#EAB308"
                        : modalConfig.type === "success"
                          ? "#22C55E"
                          : "#3B82F6"
                  }
                />
              </View>
              <Text style={[styles.modalTitle, { color: c.text }]}>
                {modalConfig.title}
              </Text>
            </View>
            <Text
              style={[
                styles.modalMessage,
                { color: c.muted },
                modalConfig.type === "warning" && {
                  fontFamily: fonts.bold,
                  color: mode === "dark" ? "#FCA5A5" : "#B91C1C",
                },
              ]}
            >
              {modalConfig.message}
            </Text>

            {modalConfig.type === "warning" && (
              <Pressable
                style={({ pressed }) => [
                  styles.outlineButton,
                  {
                    borderColor: c.line,
                    backgroundColor: c.bg,
                    marginTop: 0,
                    marginBottom: 16,
                    width: "100%",
                  },
                  pressed && styles.pressed,
                ]}
                onPress={openWifiSettings}
              >
                <Ionicons name="settings" size={fs(14)} color={c.text} />
                <Text
                  style={{
                    color: c.text,
                    fontFamily: fonts.bold,
                    fontSize: fs(11),
                  }}
                >
                  Open Wi-Fi Settings
                </Text>
              </Pressable>
            )}

            <Pressable
              style={({ pressed }) => [
                styles.modalButton,
                { backgroundColor: c.accent },
                pressed && { opacity: 0.8 },
              ]}
              onPress={closeModal}
            >
              <Text style={[styles.modalButtonText, { color: c.onAccent }]}>
                {modalConfig.type === "warning" ||
                modalConfig.type === "success"
                  ? "Continue to Device Setup"
                  : modalConfig.onConfirm
                    ? "Retry"
                    : "Got it"}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={scannerVisible}
        animationType="fade"
        onRequestClose={closeScanner}
        statusBarTranslucent
      >
        <View style={styles.scannerScreen}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={torchOn}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={scanLocked ? undefined : handleBarcodeScanned}
          />

          <View style={styles.scannerBands} pointerEvents="none">
            <View style={styles.scannerBand} />
            <View style={styles.scannerMiddleRow}>
              <View style={styles.scannerBand} />
              <View style={{ width: scanFrame, height: scanFrame }}>
                {(["tl", "tr", "bl", "br"] as const).map((corner) => (
                  <View
                    key={corner}
                    style={[
                      styles.corner,
                      CORNERS[corner],
                      { borderColor: p.scanCorner },
                    ]}
                  />
                ))}
              </View>
              <View style={styles.scannerBand} />
            </View>
            <View style={styles.scannerBand} />
          </View>
          <SafeAreaView style={styles.scannerChrome} pointerEvents="box-none">
            <View style={styles.scannerHeader}>
              <Pressable
                onPress={closeScanner}
                accessibilityRole="button"
                accessibilityLabel="Close QR scanner"
                hitSlop={8}
                style={({ pressed }) => [
                  styles.scannerIconButton,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="close" size={fs(19)} color="#FFFFFF" />
              </Pressable>
              <Text style={styles.scannerTitle}>Scan Wi-Fi QR code</Text>
              <Pressable
                onPress={() => setTorchOn((value) => !value)}
                accessibilityRole="button"
                accessibilityLabel={
                  torchOn ? "Turn off flashlight" : "Turn on flashlight"
                }
                hitSlop={8}
                style={({ pressed }) => [
                  styles.scannerIconButton,
                  torchOn && {
                    backgroundColor: p.scanCorner,
                    borderColor: p.scanCorner,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name="flashlight-outline"
                  size={fs(18)}
                  color={torchOn ? "#000000" : "#FFFFFF"}
                />
              </Pressable>
            </View>

            <View style={styles.scannerFooter}>
              <View style={styles.hintChip}>
                <Ionicons name="scan-outline" size={fs(14)} color="#FFFFFF" />
                <Text style={styles.scannerHint}>
                  Center the Wi-Fi QR code in the frame
                </Text>
              </View>
              <Text style={styles.scannerSubHint}>
                Wi-Fi share codes begin with WIFI:
              </Text>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

/* -------------------------------- utilities ------------------------------- */

function parseWifiQr(
  data: string,
): { ssid: string; password: string; isRaw?: boolean } | null {
  const raw = data.trim();
  let ssid = "";
  let password = "";

  const ssidMatch = raw.match(/S:(.*?)(?:;|$)/i);
  const passMatch = raw.match(/P:(.*?)(?:;|$)/i);

  if (ssidMatch) {
    ssid = ssidMatch[1];
    if (passMatch) password = passMatch[1];
  } else if (raw.includes(",")) {
    const parts = raw.split(",");
    if (parts.length >= 2) {
      ssid = parts[0].trim();
      password = parts[1].trim();
    }
  } else if (raw.includes(" ")) {
    const lastSpaceIndex = raw.lastIndexOf(" ");
    if (lastSpaceIndex > 0) {
      ssid = raw.substring(0, lastSpaceIndex).trim();
      password = raw.substring(lastSpaceIndex + 1).trim();
    }
  }

  if (ssid) {
    return { ssid, password };
  } else if (raw) {
    return { ssid: raw, password: "", isRaw: true };
  }

  return null;
}

/* --------------------------------- styles --------------------------------- */

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  column: { width: "100%", maxWidth: COLUMN_MAX, alignSelf: "center" },
  pressed: { opacity: 0.7 },

  /* header */
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(11),
    paddingTop: scale(8),
    marginBottom: scale(20),
  },
  backButton: {
    width: scale(32),
    height: scale(32),
    borderWidth: 1,
    borderRadius: scale(10),
    alignItems: "center",
    justifyContent: "center",
  },
  brandMark: {
    width: scale(40),
    height: scale(40),
    borderRadius: scale(14),
    alignItems: "center",
    justifyContent: "center",
  },
  topLabelWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: scale(7),
  },
  liveDot: { width: scale(7), height: scale(7), borderRadius: 99 },
  topLabel: {
    fontSize: fs(10),
    letterSpacing: 1.6,
    fontFamily: fonts.extrabold,
  },
  headerSpacer: { flex: 1 },
  skipPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(6),
    borderWidth: 1,
    borderRadius: 99,
    paddingHorizontal: scale(13),
    paddingVertical: scale(8),
  },
  skipText: { fontSize: fs(12), fontFamily: fonts.bold },

  /* centered visual anchor */
  heroVisual: {
    height: scale(88),
    borderRadius: scale(24),
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: scale(12),
  },

  /* intro */
  intro: {
    marginBottom: scale(18),
    paddingHorizontal: scale(2),
  },
  eyebrow: { fontSize: fs(11), letterSpacing: 2, fontFamily: fonts.extrabold },
  title: {
    fontSize: fs(20),
    lineHeight: fs(24),
    letterSpacing: -0.5,
    marginTop: scale(6),
    fontFamily: fonts.extrabold,
  },
  subtitle: {
    fontSize: fs(12),
    lineHeight: fs(17),
    marginTop: scale(4),
    fontFamily: fonts.medium,
  },

  /* step indicator */
  steps: {
    flexDirection: "row",
    marginTop: scale(6),
    marginBottom: scale(10),
  },
  quickStepsLabel: {
    fontSize: fs(9),
    letterSpacing: 1.3,
    marginTop: scale(2),
    fontFamily: fonts.extrabold,
  },
  stepItem: { flex: 1, alignItems: "center", paddingHorizontal: scale(2) },
  stepRail: { width: "100%", alignItems: "center" },
  stepLine: {
    position: "absolute",
    top: scale(15),
    left: "50%",
    width: "100%",
    height: StyleSheet.hairlineWidth,
  },
  stepBadge: {
    width: scale(26),
    height: scale(26),
    borderRadius: 99,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepNumber: {
    fontSize: fs(9),
    letterSpacing: 1.2,
    marginTop: scale(4),
    fontFamily: fonts.extrabold,
  },
  stepLabel: {
    fontSize: fs(9.5),
    lineHeight: fs(12),
    marginTop: scale(2),
    textAlign: "center",
    fontFamily: fonts.bold,
  },

  /* network form */
  formSection: {
    paddingHorizontal: scale(12),
    paddingVertical: scale(10),
    borderWidth: 1,
    borderRadius: scale(24),
  },
  cardHead: { flexDirection: "row", alignItems: "flex-start", gap: scale(12) },
  cardHeadCopy: { flex: 1 },
  cardEyebrow: {
    fontSize: fs(10),
    letterSpacing: 1.4,
    fontFamily: fonts.extrabold,
  },
  cardTitle: {
    fontSize: fs(15),
    marginTop: scale(3),
    fontFamily: fonts.extrabold,
  },
  secureBadge: {
    width: scale(32),
    height: scale(32),
    borderRadius: scale(13),
    alignItems: "center",
    justifyContent: "center",
  },
  cardCopy: {
    fontSize: fs(10),
    lineHeight: fs(14),
    marginTop: scale(5),
    fontFamily: fonts.medium,
  },

  /* Disclaimer Box */
  disclaimerBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(8),
    marginTop: scale(10),
    padding: scale(8),
    borderWidth: 1,
    borderRadius: scale(10),
  },
  disclaimerText: {
    flex: 1,
    fontSize: fs(9),
    fontFamily: fonts.medium,
    lineHeight: fs(12),
  },

  outlineButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(8),
    height: scale(42),
    borderRadius: scale(13),
    borderWidth: 1,
    marginTop: scale(16),
  },
  outlineText: { fontSize: fs(12.5), fontFamily: fonts.bold },

  /* fields */
  fieldLabel: {
    fontSize: fs(9),
    letterSpacing: 1.2,
    marginTop: scale(12),
    marginBottom: scale(5),
    fontFamily: fonts.extrabold,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: scale(46),
    borderRadius: scale(13),
    borderWidth: 1,
    paddingLeft: scale(14),
    paddingRight: scale(8),
    gap: scale(8),
  },
  input: {
    flex: 1,
    fontSize: fs(12),
    paddingVertical: scale(9),
    fontFamily: fonts.medium,
  },
  inputAction: {
    width: scale(38),
    height: scale(38),
    borderRadius: scale(12),
    alignItems: "center",
    justifyContent: "center",
  },
  eyeButton: {
    width: scale(38),
    height: scale(38),
    alignItems: "center",
    justifyContent: "center",
  },

  /* primary action */
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(9),
    height: scale(48),
    borderRadius: scale(14),
    overflow: "hidden",
    marginTop: scale(14),
    shadowOpacity: 0.28,
    shadowRadius: scale(12),
    shadowOffset: { width: 0, height: scale(6) },
    elevation: 4,
  },
  ctaPressed: { transform: [{ scale: 0.985 }] },
  ctaText: { fontSize: fs(14), fontFamily: fonts.extrabold },
  noteRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: scale(6),
    marginTop: scale(9),
  },
  note: { fontSize: fs(10), fontFamily: fonts.medium },

  /* footer hint */
  helperRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: scale(8),
    marginTop: scale(10),
    paddingHorizontal: scale(2),
  },
  helperText: {
    flex: 1,
    fontSize: fs(11),
    lineHeight: fs(16),
    fontFamily: fonts.medium,
  },

  /* scanner sheet */
  scannerScreen: { flex: 1, backgroundColor: "#000000" },
  scannerBands: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  scannerBand: { flex: 1, backgroundColor: "rgba(0,0,0,0.62)" },
  scannerMiddleRow: { flexDirection: "row" },
  corner: {
    position: "absolute",
    width: scale(28),
    height: scale(28),
    borderWidth: scale(3.5),
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderTopLeftRadius: scale(18),
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
    borderTopRightRadius: scale(18),
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
    borderBottomLeftRadius: scale(18),
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
    borderBottomRightRadius: scale(18),
  },
  scannerChrome: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "space-between",
  },
  scannerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(12),
    paddingHorizontal: scale(18),
    paddingTop: scale(10),
  },
  scannerTitle: {
    flex: 1,
    color: "#FFFFFF",
    fontSize: fs(16),
    textAlign: "center",
    fontFamily: fonts.extrabold,
  },
  scannerIconButton: {
    width: scale(42),
    height: scale(42),
    borderRadius: 99,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.20)",
  },
  scannerFooter: {
    alignItems: "center",
    gap: scale(9),
    paddingHorizontal: scale(24),
    paddingBottom: scale(28),
  },
  hintChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(7),
    paddingHorizontal: scale(14),
    paddingVertical: scale(9),
    borderRadius: 99,
    backgroundColor: "rgba(255,255,255,0.14)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.20)",
  },
  scannerHint: { color: "#FFFFFF", fontSize: fs(12), fontFamily: fonts.bold },
  scannerSubHint: {
    color: "rgba(255,255,255,0.62)",
    fontSize: fs(10.5),
    textAlign: "center",
    fontFamily: fonts.medium,
  },

  /* CUSTOM FEEDBACK MODALS */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  modalCard: {
    width: "85%",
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
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 17,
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
  modalButton: {
    width: "100%",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  modalButtonText: {
    fontSize: 14,
    fontFamily: fonts.extrabold,
  },
});

const CORNERS = {
  tl: styles.cornerTL,
  tr: styles.cornerTR,
  bl: styles.cornerBL,
  br: styles.cornerBR,
} as const;
