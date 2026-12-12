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
import * as Speech from "expo-speech";
import { AppText as Text } from "./app-text";
import { scale } from "./glass-ui";
import { fonts, type ThemeColors } from "../theme";
import { apiFetch } from "../lib/api";
import { supabase } from "../lib/supabase";
import { getCachedDashboardWeatherForPiezii } from "../hooks/use-dashboard-weather";
import {
  getVoiceRoomAliases,
  parseVoiceIntent,
  type ParsedVoiceIntent,
  type VoicePowerSource,
  type VoiceRoomAction,
  type VoiceRoomTarget,
  type VoicePowerMode,
  type VoiceNavigationTarget,
  type PowerManagementTab,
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
  "turn on all rooms",
  "turn on both rooms",
  "turn on both room bulbs",
  "buksan ang parehong kuwarto",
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
  ensureHubAccess: () => Promise<void>;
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

type PieziiHistoryTurn = { user: string; assistant: string };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isVoiceNavigationTarget(value: unknown): value is VoiceNavigationTarget {
  return [
    "home", "energy", "reports", "power-management", "schedule", "profile",
    "my-account", "shared-users", "notifications", "device", "preferences",
    "about", "system-allocation", "schedule-allocation",
  ].some((target) => target === value);
}

function isPowerManagementTab(value: unknown): value is PowerManagementTab {
  return ["monitor", "configure", "allocation", "override"].some((tab) => tab === value);
}

function intentFromPieziiAction(value: unknown, feedback: string): ParsedVoiceIntent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const action = value as Record<string, unknown>;
  switch (action.type) {
    case "hardware":
      if (action.command === "grid" || action.command === "battery" || action.command === "shutdown") {
        return { type: "hardware", command: action.command, feedback };
      }
      return null;
    case "available-power":
      if (Array.isArray(action.excludedSources)) {
        const excludedSources = action.excludedSources.filter(
          (source): source is VoicePowerSource => source === "grid" || source === "battery",
        );
        if (excludedSources.length !== action.excludedSources.length) return null;
        return {
          type: "available-power",
          excludedSources: [...new Set(excludedSources)],
          feedback,
        };
      }
      return null;
    case "room":
      if (
        typeof action.roomId === "string" &&
        (action.action === "turn_on" || action.action === "turn_off")
      ) {
        return {
          type: "room",
          roomId: action.roomId,
          action: action.action,
          feedback,
        };
      }
      return null;
    case "room-group":
      if (Array.isArray(action.roomIds) && action.roomIds.every((id) => typeof id === "string")) {
        return {
          type: "room-group",
          roomIds: action.roomIds.filter((id): id is string => typeof id === "string"),
          action: "turn_on",
          feedback,
        };
      }
      return null;
    case "navigate": {
      if (
        isVoiceNavigationTarget(action.target) &&
        (action.tab === undefined || isPowerManagementTab(action.tab))
      ) {
        return {
          type: "navigate",
          target: action.target,
          ...(action.tab === undefined ? {} : { tab: action.tab }),
          feedback,
        };
      }
      return null;
    }
    default:
      return null;
  }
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
  ensureHubAccess,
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
  const historyRef = useRef<PieziiHistoryTurn[]>([]);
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
      Speech.stop();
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
    async (intent: ParsedVoiceIntent): Promise<string> => {
      setFeedback({ message: intent.feedback, kind: "success" });
      let spokenReply = intent.feedback;

      if (recognitionActiveRef.current) {
        try {
          await stopSpeechRecognition();
        } catch (error) {
          if (mountedRef.current) {
            spokenReply = errorMessage(error, "Could not stop speech recognition.");
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
          return spokenReply;
        }
      }

      if (intent.type === "hardware") {
        try {
          await onSelectPowerMode(intent.command);
        } catch (error) {
          if (mountedRef.current) {
            spokenReply = errorMessage(error, "Could not apply that power command.");
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
        }
        return spokenReply;
      }

      if (intent.type === "available-power") {
        try {
          await onSelectAvailablePower(intent.excludedSources);
        } catch (error) {
          if (mountedRef.current) {
            spokenReply = errorMessage(
              error,
              "Could not determine which power source is available.",
            );
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
        }
        return spokenReply;
      }

      if (intent.type === "room-ambiguous") {
        if (mountedRef.current) {
          setFeedback({ message: intent.feedback, kind: "error" });
        }
        return intent.feedback;
      }

      if (intent.type === "room") {
        if (!onSelectRoom) {
          spokenReply = "Room controls are not available right now.";
          if (mountedRef.current) {
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
          return spokenReply;
        }
        try {
          await onSelectRoom(intent.roomId, intent.action);
        } catch (error) {
          if (mountedRef.current) {
            spokenReply = errorMessage(
              error,
              `Could not turn ${intent.action === "turn_on" ? "on" : "off"} that room's bulb.`,
            );
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
        }
        return spokenReply;
      }

      if (intent.type === "room-group") {
        if (!onSelectRooms) {
          spokenReply = "Room controls are not available right now.";
          if (mountedRef.current) {
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
          return spokenReply;
        }
        try {
          await onSelectRooms(intent.roomIds);
        } catch (error) {
          if (mountedRef.current) {
            spokenReply = errorMessage(
              error,
              "Could not turn on all configured room bulbs.",
            );
            setFeedback({
              message: spokenReply,
              kind: "error",
            });
          }
        }
        return spokenReply;
      }

      if (intent.target === "reports") {
        await closeVoiceModal();
        router.push("/pages/reports");
        return spokenReply;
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
          return spokenReply;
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
        return spokenReply;
      }

      let hubId: string | null;
      try {
        hubId = await AsyncStorage.getItem(HUB_STORAGE_KEY);
      } catch (error) {
        spokenReply = errorMessage(error, "Could not read the active hub.");
        if (mountedRef.current) {
          setFeedback({
            message: spokenReply,
            kind: "error",
          });
        }
        return spokenReply;
      }

      if (!hubId) {
        spokenReply = "Connect a hub before opening Allocation setup.";
        if (mountedRef.current) {
          setFeedback({
            message: spokenReply,
            kind: "error",
          });
        }
        return spokenReply;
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
      return spokenReply;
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

  const speakReply = useCallback(
    async (text: string) => {
      const spokenText = text.trim();
      if (!spokenText) return;
      if (recognitionActiveRef.current) {
        await stopSpeechRecognition();
      }
      await new Promise<void>((resolve) => {
        let finished = false;
        let usedDefaultVoice = false;
        const finishSpeech = () => {
          if (finished) return;
          finished = true;
          clearTimeout(speechTimeout);
          resolve();
        };
        const onSpeechError = (error: unknown) => {
          if (!usedDefaultVoice) {
            usedDefaultVoice = true;
            console.warn("[voice-command] en-PH speech failed; retrying with the device default voice:", error);
            try {
              Speech.speak(spokenText, {
                onDone: finishSpeech,
                onStopped: finishSpeech,
                onError: (fallbackError) => {
                  console.warn("[voice-command] Device-default speech failed:", fallbackError);
                  if (mountedRef.current) {
                    setFeedback({
                      message: "Piezii answered, but text-to-speech is unavailable on this device.",
                      kind: "error",
                    });
                  }
                  finishSpeech();
                },
              });
              return;
            } catch (fallbackError) {
              console.warn("[voice-command] Could not start device-default speech:", fallbackError);
            }
          }
          finishSpeech();
        };
        const speechTimeout = setTimeout(() => {
          console.warn("[voice-command] Speech output did not finish before timeout.");
          Speech.stop();
          finishSpeech();
        }, 15_000);
        try {
          Speech.speak(spokenText, {
            language: "en-PH",
            onDone: finishSpeech,
            onStopped: finishSpeech,
            onError: onSpeechError,
          });
        } catch (error) {
          if (mountedRef.current) {
            setFeedback({
              message: errorMessage(error, "Piezii could not speak the reply."),
              kind: "error",
            });
          }
          onSpeechError(error);
        }
      });
    },
    [stopSpeechRecognition],
  );

  const openVoiceModal = useCallback(() => {
    modalSessionRef.current += 1;
    isHoldingRef.current = false;
    setIsHolding(false);
    pendingFinalTranscriptRef.current = null;
    setTranscript("");
    setFeedback({
      message: "Hold the microphone to speak, then release to send.",
      kind: "info",
    });
    modalVisibleRef.current = true;
    setModalVisible(true);
  }, []);

  const processFinalTranscript = useCallback(
    async (result: string) => {
      if (handledFinalResultRef.current) return;
      handledFinalResultRef.current = true;
      pendingFinalTranscriptRef.current = null;

      const command = result.trim();
      if (!command) {
        handledFinalResultRef.current = false;
        return;
      }

      if (mountedRef.current) {
        setFeedback({ message: "Piezii heard you. Thinking...", kind: "info" });
      }
      let spokenReply = "";
      try {
        const intent = parseVoiceIntent(command, rooms);
        if (intent) {
          spokenReply = await processIntent(intent);
        } else {
          if (recognitionActiveRef.current) await stopSpeechRecognition();
          await ensureHubAccess();
          const hubId = await AsyncStorage.getItem(HUB_STORAGE_KEY);
          if (!hubId) throw new Error("Connect a hub before asking Piezii for account or device information.");
          const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          const accessToken = sessionData.session?.access_token;
          if (!accessToken) throw new Error("Sign in to use Piezii.");
          const asksWeather =
            /\b(?:weather|rain|raining|rainy|forecast|temperature|humid|humidity|wind|thunderstorm|hot|cold|panahon|ulan|uulan|maulan|temperatura|mahangin|bagyo)\b/i.test(
              command,
            );
          const weather = asksWeather
            ? await getCachedDashboardWeatherForPiezii()
            : null;

          const response = await apiFetch("/api/piezii", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              hubId,
              transcript: command.slice(0, 250),
              ...(weather ? { weather } : {}),
              rooms: rooms.map(({ id, name, channel, placeType, isOn }) => ({
                id,
                name,
                ...(channel === undefined ? {} : { channel }),
                ...(placeType === undefined ? {} : { placeType }),
                ...(isOn === undefined ? {} : { isOn }),
              })),
              history: historyRef.current.slice(-4),
            }),
            timeoutMs: 20_000,
            cacheTtlMs: 0,
          });
          const payload: unknown = await response.json();
          if (!response.ok) {
            const message =
              typeof payload === "object" &&
              payload !== null &&
              "error" in payload &&
              typeof payload.error === "string"
                ? payload.error
                : `Piezii request failed (HTTP ${response.status}).`;
            throw new Error(message);
          }
          if (typeof payload !== "object" || payload === null) {
            throw new Error("Piezii returned an invalid response.");
          }

          const reply =
            "spokenReply" in payload && typeof payload.spokenReply === "string"
              ? payload.spokenReply
              : "feedback" in payload && typeof payload.feedback === "string"
                ? payload.feedback
                : "";
          if (!reply.trim()) throw new Error("Piezii returned an empty response.");

          if ("action" in payload) {
            const actionIntent = intentFromPieziiAction(payload.action, reply);
            if (!actionIntent) throw new Error("Piezii returned an unsupported app action.");
            spokenReply = await processIntent(actionIntent);
          } else if (mountedRef.current) {
            setFeedback({ message: reply, kind: "success" });
          }
          if (!("action" in payload)) spokenReply = reply;
        }

        historyRef.current = [
          ...historyRef.current,
          { user: command.slice(0, 250), assistant: spokenReply.slice(0, 250) },
        ].slice(-4);
        await speakReply(spokenReply);
      } catch (error) {
        const message = errorMessage(error, "Piezii could not complete that request.");
        if (mountedRef.current) setFeedback({ message, kind: "error" });
        await speakReply(message);
      }
    },
    [ensureHubAccess, processIntent, rooms, speakReply, stopSpeechRecognition],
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
    handledFinalResultRef.current = false;
    pendingFinalTranscriptRef.current = null;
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
    const lastResult = event.results?.[event.results.length - 1];
    const result = lastResult?.transcript ?? "";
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
        continuous: false,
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
                  void (async () => {
                    try {
                      await startListening();
                    } catch (error) {
                      setFeedback({
                        message: errorMessage(error, "Could not start speech recognition."),
                        kind: "error",
                      });
                    }
                  })();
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
                Power modes · rooms by name or number · both/all rooms · pages and tabs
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
