import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRouter } from "expo-router";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  Stop,
} from "react-native-svg";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "expo-speech-recognition";
import { AppText as Text } from "./app-text";
import { scale } from "./glass-ui";
import { fonts, type ThemeColors } from "../theme";
import {
  getVoiceRoomAliases,
  parseVoiceIntent,
  type ParsedVoiceIntent,
  type VoicePowerSource,
  type VoiceRoomAction,
  type VoiceRoomTarget,
  type VoicePowerMode,
} from "../utils/voiceCommandParser";

const HUB_STORAGE_KEY = "bawatpieza_hub_id";
const CONTEXTUAL_STRINGS = [
  "switch to grid",
  "use grid",
  "grid",
  "meralco",
  "gumamit ng kuryente",
  "lipat sa kuryente",
  "kuryente",
  "switch to battery",
  "use battery",
  "battery",
  "lumipat ng baterya",
  "gumamit ng baterya",
  "baterya",
  "shutdown",
  "shut down",
  "turn off",
  "papatay",
  "patayin",
  "patay",
  "dont use grid or battery",
  "do not use grid or battery",
  "don't use grid",
  "don't use battery",
  "avoid grid",
  "avoid battery",
  "grid unavailable",
  "grid not available",
  "battery unavailable",
  "battery not available",
  "use whichever power source is available",
  "grid first then battery",
  "huwag gumamit ng grid o baterya",
  "kung walang grid o baterya mag shutdown",
  "bill report",
  "savings report",
  "energy report",
  "show my bill",
  "how much did i save",
  "energy consumption",
  "gastos sa kuryente",
  "magkano ang natipid",
  "ulat ng konsumo",
  "start allocating",
  "allocation",
  "allocate",
  "simulan ang alokasyon",
  "alokasyon",
  "start schedule",
  "set schedule",
  "schedule",
  "simulan ang iskedyul",
  "iskedyul",
  "open home",
  "dashboard",
  "open energy",
  "pumunta sa enerhiya",
  "power management",
  "monitor tab",
  "configure tab",
  "allocation tab",
  "override tab",
  "open schedule",
  "pumunta sa iskedyul",
  "open profile",
  "my account",
  "shared users",
  "mga user",
  "notifications",
  "mga abiso",
  "device setup",
  "preferences",
  "about",
  "pumunta sa bahay",
  "tungkol sa",
  "open room",
  "open bulb",
  "open room two",
  "open room number two",
  "open the two",
  "open all rooms",
  "open all room bulbs",
  "turn on room",
  "turn on bulb",
  "buksan ang ilaw",
  "buksan lahat ng ilaw",
  "turn off room",
  "turn off bulb",
  "switch off room",
  "patayin ang ilaw sa",
];

type Props = {
  c: ThemeColors;
  onSelectPowerMode: (mode: VoicePowerMode) => void | Promise<void>;
  onSelectAvailablePower: (
    excludedSources: readonly VoicePowerSource[],
  ) => void | Promise<void>;
  rooms: readonly VoiceRoomTarget[];
  onSelectRoom?: (
    roomId: string,
    action: VoiceRoomAction,
  ) => void | Promise<void>;
  onSelectRooms?: (roomIds: readonly string[]) => void | Promise<void>;
  bottomOffset: number;
};

type Feedback = {
  message: string;
  kind: "info" | "success" | "error";
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function contextualStringsForRooms(rooms: readonly VoiceRoomTarget[]): string[] {
  const aliasesByRoom = rooms.map((room) => {
    const aliases = new Set(getVoiceRoomAliases(room));
    aliases.add(room.name);
    if (room.placeType) aliases.add(room.placeType);
    if (room.channel !== undefined) {
      aliases.add(`channel ${room.channel}`);
      aliases.add(`channel number ${room.channel}`);
      aliases.add(`room ${room.channel}`);
      aliases.add(`room number ${room.channel}`);
    }

    return [...aliases];
  });
  const roomPhrases: string[] = [];
  const maxAliases = Math.max(0, ...aliasesByRoom.map((aliases) => aliases.length));
  for (let aliasIndex = 0; aliasIndex < maxAliases; aliasIndex += 1) {
    for (const aliases of aliasesByRoom) {
      const target = aliases[aliasIndex];
      if (!target) continue;
      roomPhrases.push(
        target,
        `open ${target}`,
        `turn on ${target}`,
        `turn off ${target}`,
        `buksan ang ${target}`,
        `patayin ang ${target}`,
      );
    }
  }
  return [...new Set([...CONTEXTUAL_STRINGS, ...roomPhrases])].slice(0, 100);
}

export function VoiceCommandButton({
  c,
  onSelectPowerMode,
  onSelectAvailablePower,
  rooms,
  onSelectRoom,
  onSelectRooms,
  bottomOffset,
}: Props) {
  const router = useRouter();
  const handledFinalResultRef = useRef(false);
  const mountedRef = useRef(false);
  const recognitionActiveRef = useRef(false);
  const modalVisibleRef = useRef(false);
  const modalSessionRef = useRef(0);
  const isHoldingRef = useRef(false);
  const pendingFinalTranscriptRef = useRef<string | null>(null);
  const latestTranscriptRef = useRef("");
  const stopPromiseRef = useRef<Promise<void> | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [feedback, setFeedback] = useState<Feedback>({
    message: "Hold the microphone to speak; release to send.",
    kind: "info",
  });

  const stopSpeechRecognition = useCallback(async () => {
    if (stopPromiseRef.current) {
      await stopPromiseRef.current;
      return;
    }
    if (!recognitionActiveRef.current) return;

    const stopPromise = Promise.resolve().then(() => {
      ExpoSpeechRecognitionModule.stop();
      recognitionActiveRef.current = false;
    });
    stopPromiseRef.current = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (stopPromiseRef.current === stopPromise) {
        stopPromiseRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      isHoldingRef.current = false;
      if (!recognitionActiveRef.current) return;

      recognitionActiveRef.current = false;
      try {
        ExpoSpeechRecognitionModule.stop();
      } catch (error) {
        console.warn(
          "[voice-command] Could not stop recognition after closing:",
          error,
        );
      }
    };
  }, []);

  const openVoiceModal = useCallback(() => {
    modalSessionRef.current += 1;
    isHoldingRef.current = false;
    setIsHolding(false);
    pendingFinalTranscriptRef.current = null;
    setTranscript("");
    setFeedback({
      message: "Hold the microphone to speak; release to send.",
      kind: "info",
    });
    modalVisibleRef.current = true;
    setModalVisible(true);
  }, []);

  const closeVoiceModal = useCallback(async () => {
    modalSessionRef.current += 1;
    isHoldingRef.current = false;
    setIsHolding(false);
    modalVisibleRef.current = false;
    setModalVisible(false);
    setIsStarting(false);
    if (!recognitionActiveRef.current) {
      setIsListening(false);
      return;
    }

    try {
      await stopSpeechRecognition();
      setIsListening(false);
    } catch (error) {
      if (mountedRef.current) {
        modalSessionRef.current += 1;
        modalVisibleRef.current = true;
        setModalVisible(true);
        setIsListening(true);
        setFeedback({
          message: errorMessage(error, "Could not stop speech recognition."),
          kind: "error",
        });
      }
    }
  }, [stopSpeechRecognition]);

  const processIntent = useCallback(
    async (intent: ParsedVoiceIntent) => {
      setFeedback({ message: intent.feedback, kind: "success" });

      if (recognitionActiveRef.current) {
        try {
          await stopSpeechRecognition();
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(error, "Could not stop speech recognition."),
              kind: "error",
            });
          }
          return;
        }
      }

      if (intent.type === "hardware") {
        try {
          await onSelectPowerMode(intent.command);
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(error, "Could not apply that power command."),
              kind: "error",
            });
          }
        }
        return;
      }

      if (intent.type === "available-power") {
        try {
          await onSelectAvailablePower(intent.excludedSources);
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(
                error,
                "Could not determine which power source is available.",
              ),
              kind: "error",
            });
          }
        }
        return;
      }

      if (intent.type === "room-ambiguous") {
        if (mountedRef.current) {
          setFeedback({ message: intent.feedback, kind: "error" });
        }
        return;
      }

      if (intent.type === "room") {
        if (!onSelectRoom) {
          if (mountedRef.current) {
            setFeedback({
              message: "Room controls are not available right now.",
              kind: "error",
            });
          }
          return;
        }
        try {
          await onSelectRoom(intent.roomId, intent.action);
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(
                error,
                `Could not turn ${intent.action === "turn_on" ? "on" : "off"} that room's bulb.`,
              ),
              kind: "error",
            });
          }
        }
        return;
      }

      if (intent.type === "room-group") {
        if (!onSelectRooms) {
          if (mountedRef.current) {
            setFeedback({
              message: "Room controls are not available right now.",
              kind: "error",
            });
          }
          return;
        }
        try {
          await onSelectRooms(intent.roomIds);
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(
                error,
                "Could not turn on all configured room bulbs.",
              ),
              kind: "error",
            });
          }
        }
        return;
      }

      if (intent.target === "reports") {
        await closeVoiceModal();
        router.push("/pages/reports");
        return;
      }

      if (
        intent.target !== "system-allocation" &&
        intent.target !== "schedule-allocation"
      ) {
        await closeVoiceModal();

        if (intent.target === "power-management") {
          router.push({
            pathname: "/pages/power-management",
            params: {
              tab: intent.tab ?? "monitor",
              allocationDestination: "menu",
            },
          });
          return;
        }

        switch (intent.target) {
          case "home":
            router.push("/home");
            break;
          case "energy":
            router.push("/pages/energy");
            break;
          case "schedule":
            router.push("/pages/schedule");
            break;
          case "profile":
            router.push("/pages/profile");
            break;
          case "my-account":
            router.push("/pages/edit-profile");
            break;
          case "shared-users":
            router.push("/pages/accounts");
            break;
          case "notifications":
            router.push("/pages/notifications");
            break;
          case "device":
            router.push("/pages/device");
            break;
          case "preferences":
            router.push("/pages/preferences");
            break;
          case "about":
            router.push("/pages/about");
            break;
        }
        return;
      }

      let hubId: string | null;
      try {
        hubId = await AsyncStorage.getItem(HUB_STORAGE_KEY);
      } catch (error) {
        if (mountedRef.current) {
          setFeedback({
            message: errorMessage(error, "Could not read the active hub."),
            kind: "error",
          });
        }
        return;
      }

      if (!hubId) {
        if (mountedRef.current) {
          setFeedback({
            message: "Connect a hub before opening Allocation setup.",
            kind: "error",
          });
        }
        return;
      }

      await closeVoiceModal();
      router.push({
        pathname: "/pages/power-management",
        params: {
          tab: "allocation",
          allocationDestination:
            intent.target === "system-allocation" ? "system" : "schedule",
          hubId,
        },
      });
    },
    [
      closeVoiceModal,
      onSelectAvailablePower,
      onSelectPowerMode,
      onSelectRoom,
      onSelectRooms,
      router,
      stopSpeechRecognition,
    ],
  );

  const processFinalTranscript = useCallback(
    async (result: string) => {
      if (handledFinalResultRef.current) return;
      handledFinalResultRef.current = true;
      pendingFinalTranscriptRef.current = null;

      const intent = parseVoiceIntent(result, rooms);
      if (intent) {
        await processIntent(intent);
        return;
      }

      if (recognitionActiveRef.current) {
        try {
          await stopSpeechRecognition();
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(error, "Could not stop speech recognition."),
              kind: "error",
            });
          }
          return;
        }
      }

      setFeedback({
        message:
          "Command not recognized. Try a power command, room name or number, all rooms, page, or tab.",
        kind: "error",
      });
    },
    [processIntent, rooms, stopSpeechRecognition],
  );

  const stopListening = useCallback(async () => {
    isHoldingRef.current = false;
    setIsHolding(false);
    if (!recognitionActiveRef.current) {
      setIsListening(false);
      const pendingResult =
        pendingFinalTranscriptRef.current || latestTranscriptRef.current.trim();
      if (pendingResult) void processFinalTranscript(pendingResult);
      else if (!isStarting) {
        setFeedback({
          message:
            "No speech detected. Hold the microphone and try again. / Walang narinig. Pindutin nang matagal ang mikropono at subukan muli.",
          kind: "info",
        });
      }
      return;
    }

    try {
      await stopSpeechRecognition();
      setIsListening(false);
    } catch (error) {
      setFeedback({
        message: errorMessage(error, "Could not stop speech recognition."),
        kind: "error",
      });
      return;
    }

    const pendingResult =
      pendingFinalTranscriptRef.current || latestTranscriptRef.current.trim();
    if (pendingResult) void processFinalTranscript(pendingResult);
    else {
      setFeedback({
        message:
          "No speech detected. Hold the microphone and try again. / Walang narinig. Pindutin nang matagal ang mikropono at subukan muli.",
        kind: "info",
      });
    }
  }, [isStarting, processFinalTranscript, stopSpeechRecognition]);

  useSpeechRecognitionEvent("start", () => {
    recognitionActiveRef.current = true;
    setIsListening(true);
    latestTranscriptRef.current = "";
    setTranscript("");
    setFeedback({ message: "Listening... release to send.", kind: "info" });
  });

  useSpeechRecognitionEvent("end", () => {
    recognitionActiveRef.current = false;
    setIsListening(false);
    const pendingResult =
      pendingFinalTranscriptRef.current || latestTranscriptRef.current.trim();
    if (!isHoldingRef.current) {
      if (pendingResult) void processFinalTranscript(pendingResult);
      else {
        setFeedback({
          message:
            "No speech detected. Hold the microphone and try again. / Walang narinig. Pindutin nang matagal ang mikropono at subukan muli.",
          kind: "info",
        });
      }
    }
  });

  useSpeechRecognitionEvent("result", (event) => {
    const result = event.results?.[0]?.transcript ?? "";
    if (result.trim()) {
      latestTranscriptRef.current = result.trim();
      setTranscript(result);
    }
    if (!event.isFinal || handledFinalResultRef.current) return;

    pendingFinalTranscriptRef.current =
      result.trim() || latestTranscriptRef.current.trim();
    if (!isHoldingRef.current && !recognitionActiveRef.current) {
      const pendingResult = pendingFinalTranscriptRef.current;
      if (pendingResult) void processFinalTranscript(pendingResult);
    }
  });

  useSpeechRecognitionEvent("error", (event) => {
    recognitionActiveRef.current = false;
    setIsListening(false);
    setIsStarting(false);
    setFeedback({
      message: `Speech recognition error: ${event.error}`,
      kind: "error",
    });
  });

  const startListening = useCallback(async () => {
    if (
      isStarting ||
      isListening ||
      !modalVisibleRef.current ||
      !isHoldingRef.current
    ) {
      return;
    }
    const activeSession = modalSessionRef.current;
    setIsStarting(true);
    latestTranscriptRef.current = "";
    setTranscript("");
    setFeedback({ message: "Requesting microphone permission...", kind: "info" });
    handledFinalResultRef.current = false;
    pendingFinalTranscriptRef.current = null;

    try {
      const permissions =
        await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (
        !mountedRef.current ||
        !modalVisibleRef.current ||
        modalSessionRef.current !== activeSession ||
        !isHoldingRef.current
      ) {
        if (
          mountedRef.current &&
          modalVisibleRef.current &&
          modalSessionRef.current === activeSession &&
          !isHoldingRef.current
        ) {
          setFeedback({
            message: "Hold the microphone to try again.",
            kind: "info",
          });
        }
        return;
      }
      if (!permissions.granted) {
        setFeedback({
          message: "Microphone or speech recognition permission was denied.",
          kind: "error",
        });
        return;
      }

      recognitionActiveRef.current = true;
      await ExpoSpeechRecognitionModule.start({
        lang: "en-PH",
        interimResults: true,
        continuous: true,
        contextualStrings: contextualStringsForRooms(rooms),
      });
      if (
        !modalVisibleRef.current ||
        modalSessionRef.current !== activeSession ||
        !isHoldingRef.current
      ) {
        await stopSpeechRecognition();
        setIsListening(false);
      }
    } catch (error) {
      recognitionActiveRef.current = false;
      if (
        mountedRef.current &&
        modalSessionRef.current === activeSession
      ) {
        setFeedback({
          message: errorMessage(error, "Voice commands are unavailable."),
          kind: "error",
        });
      }
    } finally {
      if (
        mountedRef.current &&
        modalSessionRef.current === activeSession
      ) {
        setIsStarting(false);
      }
    }
  }, [isListening, isStarting, rooms, stopSpeechRecognition]);

  const feedbackColor =
    feedback.kind === "error"
      ? c.danger
      : feedback.kind === "success"
        ? c.ok
        : c.muted;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open voice commands"
        accessibilityState={{ expanded: modalVisible }}
        onPress={openVoiceModal}
        style={({ pressed }) => [
          localStyles.floatingButton,
          {
            bottom: bottomOffset,
            backgroundColor: isListening ? c.danger : c.accent,
            shadowColor: c.accent,
            opacity: pressed ? 0.86 : 1,
          },
        ]}
      >
        <Ionicons name="mic" size={scale(24)} color={c.onAccent} />
      </Pressable>

      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => void closeVoiceModal()}
      >
        <View style={localStyles.modalOverlay}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close voice commands"
            style={StyleSheet.absoluteFill}
            onPress={() => void closeVoiceModal()}
          />
          <View
            style={[
              localStyles.dialog,
              { backgroundColor: c.surface, borderColor: c.line },
            ]}
            accessibilityViewIsModal
          >
            <View style={localStyles.modalHeader}>
              <View style={localStyles.headingCopy}>
                <Text style={[localStyles.title, { color: c.text }]}>
                  Voice commands
                </Text>
                <Text style={[localStyles.description, { color: c.muted }]}>
                  English and Tagalog
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close voice commands"
                hitSlop={8}
                onPress={() => void closeVoiceModal()}
                style={[localStyles.closeButton, { borderColor: c.line }]}
              >
                <Ionicons name="close" size={scale(18)} color={c.muted} />
              </Pressable>
            </View>

            <View style={localStyles.micStage}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Hold to speak"
                accessibilityHint="Release the microphone to stop recording and send your command."
                onPressIn={() => {
                  isHoldingRef.current = true;
                  setIsHolding(true);
                  void startListening();
                }}
                onPressOut={() => void stopListening()}
                style={({ pressed }) => [
                  localStyles.micButton,
                  pressed && localStyles.micButtonPressed,
                ]}
              >
                <VoiceMicrophoneSvg
                  active={isStarting || isListening || isHolding}
                  accent={c.accent}
                  danger={c.danger}
                  soft={c.accentSoft}
                />
              </Pressable>
              <Text style={[localStyles.holdHint, { color: c.text }]}>
                {isStarting
                  ? "Starting microphone..."
                  : isListening || isHolding
                    ? "Listening... release to send"
                    : "Hold the microphone to speak"}
              </Text>
              <Text style={[localStyles.capabilityHint, { color: c.muted }]}>
                Power modes · rooms by name or number · all rooms · pages and tabs
              </Text>
              <Text style={[localStyles.capabilityHint, { color: c.muted }]}>
                Grid, Baterya, mga kuwarto, at mga page o tab
              </Text>
            </View>

            <View
              style={[
                localStyles.transcriptPanel,
                { backgroundColor: c.accentSoft },
              ]}
            >
              <Text style={[localStyles.transcript, { color: c.text }]}>
                {transcript ||
                  (isListening
                    ? "Speak now..."
                    : "Your spoken words will appear here.")}
              </Text>
            </View>

            <Text
              accessibilityRole={feedback.kind === "error" ? "alert" : undefined}
              style={[localStyles.feedback, { color: feedbackColor }]}
            >
              {isStarting ? "Starting microphone..." : feedback.message}
            </Text>

          </View>
        </View>
      </Modal>
    </>
  );
}

function VoiceMicrophoneSvg({
  active,
  accent,
  danger,
  soft,
}: {
  active: boolean;
  accent: string;
  danger: string;
  soft: string;
}) {
  const activeColor = active ? danger : accent;

  return (
    <Svg width={scale(220)} height={scale(220)} viewBox="0 0 220 220">
      <Defs>
        <LinearGradient id="voiceMicOrb" x1="0%" y1="0%" x2="100%" y2="100%">
          <Stop offset="0%" stopColor={activeColor} stopOpacity="0.24" />
          <Stop offset="100%" stopColor={activeColor} stopOpacity="0.06" />
        </LinearGradient>
        <LinearGradient id="voiceMicBody" x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop offset="0%" stopColor="#FFFFFF" />
          <Stop offset="48%" stopColor={activeColor} />
          <Stop offset="100%" stopColor={activeColor} stopOpacity="0.76" />
        </LinearGradient>
      </Defs>
      <Circle cx="110" cy="110" r="104" fill={soft} opacity="0.42" />
      <Circle cx="110" cy="110" r="88" fill="url(#voiceMicOrb)" />
      <Circle
        cx="110"
        cy="110"
        r="74"
        fill={activeColor}
        opacity={active ? "0.12" : "0.08"}
      />
      <Path
        d="M110 44c-17 0-30 13-30 30v45c0 17 13 31 30 31s30-14 30-31V74c0-17-13-30-30-30Z"
        fill="url(#voiceMicBody)"
        stroke={activeColor}
        strokeWidth="2"
      />
      <Path
        d="M88 83h44M83 96h54M81 109h58M84 122h52"
        fill="none"
        stroke="#FFFFFF"
        strokeLinecap="round"
        strokeWidth="3"
        opacity="0.76"
      />
      <Path
        d="M64 103v15c0 26 20 47 46 47s46-21 46-47v-15M110 165v19M89 185h42"
        fill="none"
        stroke={activeColor}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="7"
      />
      <Path
        d="M49 78c-8 9-12 20-12 32s4 23 12 32M171 78c8 9 12 20 12 32s-4 23-12 32"
        fill="none"
        stroke={activeColor}
        strokeLinecap="round"
        strokeWidth="5"
        opacity={active ? "0.9" : "0.56"}
      />
    </Svg>
  );
}

const localStyles = StyleSheet.create({
  floatingButton: {
    position: "absolute",
    right: scale(16),
    width: scale(54),
    height: scale(54),
    borderRadius: scale(27),
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.35,
    shadowRadius: scale(10),
    shadowOffset: { width: 0, height: scale(4) },
    elevation: 18,
    zIndex: 30,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: scale(20),
    backgroundColor: "rgba(0,0,0,0.58)",
  },
  dialog: {
    width: "100%",
    maxWidth: scale(420),
    padding: scale(18),
    borderRadius: scale(20),
    borderWidth: 1,
    elevation: 20,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(8),
  },
  headingCopy: {
    flex: 1,
  },
  micStage: {
    alignItems: "center",
    paddingTop: scale(8),
  },
  micButton: {
    width: scale(230),
    height: scale(230),
    alignItems: "center",
    justifyContent: "center",
  },
  micButtonPressed: {
    transform: [{ scale: 0.96 }],
  },
  title: {
    fontSize: scale(12),
    fontFamily: fonts.extrabold,
  },
  description: {
    fontSize: scale(10),
    fontFamily: fonts.medium,
    marginTop: scale(3),
  },
  holdHint: {
    fontSize: scale(12),
    fontFamily: fonts.bold,
    marginTop: scale(4),
  },
  capabilityHint: {
    fontSize: scale(9),
    fontFamily: fonts.medium,
    marginTop: scale(5),
    textAlign: "center",
  },
  closeButton: {
    width: scale(34),
    height: scale(34),
    borderRadius: scale(17),
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  transcriptPanel: {
    minHeight: scale(56),
    padding: scale(12),
    borderRadius: scale(14),
    justifyContent: "center",
    marginTop: scale(14),
  },
  feedback: {
    fontSize: scale(10),
    fontFamily: fonts.medium,
    marginTop: scale(10),
  },
  transcript: {
    fontSize: scale(12),
    fontFamily: fonts.semibold,
  },
});
