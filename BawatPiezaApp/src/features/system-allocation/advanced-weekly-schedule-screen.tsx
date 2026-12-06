import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Modal,
  Pressable,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { AppText as Text } from "../../components/app-text";
import { scale } from "../../components/glass-ui";
import { RoomPreview } from "../../components/home-dashboard/room-preview";
import {
  FLOOR_ORDER,
  ROOM_KIND_ORDER,
  type FloorKind,
  type RoomKind,
  type SiteSpec,
} from "../../components/home-dashboard/room-kind";
import { loadSystemAllocationStatus } from "../../lib/system-allocation-status";
import { supabase } from "../../lib/supabase";
import { fonts, useTheme } from "../../theme";
import {
  getSystemAllocationAccess,
  getAdvancedWeeklySchedule,
  requestSystemAllocationAccess,
  saveAdvancedWeeklySchedule,
  type AllocationAccessStatus,
  type AdvancedWeeklyRoomSchedule,
} from "./allocation-api";

type ScheduleRoom = AdvancedWeeklyRoomSchedule & {
  site: SiteSpec | null;
};

type ScheduleDraft = {
  weekdays: number[];
  startTime: string;
  endTime: string;
};

type DatePickerTarget = "start" | "end";

const WEEKDAY_OPTIONS = [
  { day: 1, label: "Mon" },
  { day: 2, label: "Tue" },
  { day: 3, label: "Wed" },
  { day: 4, label: "Thu" },
  { day: 5, label: "Fri" },
  { day: 6, label: "Sat" },
  { day: 7, label: "Sun" },
];

function formatDateKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateFromKey(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function formatScheduleDate(value: string | null): string {
  if (!value) return "Choose date";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(dateFromKey(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRoomKind(value: unknown): value is RoomKind {
  return ROOM_KIND_ORDER.some((kind) => kind === value);
}

function isFloorKind(value: unknown): value is FloorKind {
  return FLOOR_ORDER.some((floor) => floor === value);
}

function readSiteSpec(room: Record<string, unknown>): SiteSpec | null {
  const rawSite = isRecord(room.site) ? room.site : {};
  const rawKind = rawSite.kind ?? room.place_type;
  const spec: SiteSpec = {};
  if (rawKind === "auto" || isRoomKind(rawKind)) spec.kind = rawKind;
  if (isFloorKind(rawSite.floor)) spec.floor = rawSite.floor;
  if (typeof rawSite.open === "boolean") spec.open = rawSite.open;
  return Object.keys(spec).length > 0 ? spec : null;
}

function readConfiguredRooms(value: unknown): ScheduleRoom[] {
  if (!isRecord(value) || !Array.isArray(value.channels)) {
    throw new Error("The paired hub has no valid configured rooms.");
  }
  const usedChannels = new Set<number>();
  return value.channels.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`Configured room ${index + 1} is invalid.`);
    }
    const channel = entry.channel;
    if (
      typeof channel !== "number" ||
      !Number.isInteger(channel) ||
      channel < 1 ||
      channel > 8 ||
      usedChannels.has(channel)
    ) {
      throw new Error(`Configured room ${index + 1} has an invalid relay channel.`);
    }
    usedChannels.add(channel);
    const rawRooms = Array.isArray(entry.rooms) ? entry.rooms : [];
    const room = rawRooms[0];
    if (!isRecord(room) || typeof room.name !== "string" || !room.name.trim()) {
      throw new Error(`Relay channel ${channel} has no configured room name.`);
    }
    return {
      channel,
      roomName: room.name.trim(),
      weekdays: [],
      startTime: "20:00",
      endTime: "22:00",
      site: readSiteSpec(room),
    };
  });
}

function getLocalTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function AdvancedWeeklyScheduleScreen({
  onBack,
}: {
  onBack: () => void;
}) {
  const { colors: c } = useTheme();
  const [rooms, setRooms] = useState<ScheduleRoom[]>([]);
  const [drafts, setDrafts] = useState<Record<number, ScheduleDraft>>({});
  const [timeZone, setTimeZone] = useState(getLocalTimeZone);
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [datePickerTarget, setDatePickerTarget] =
    useState<DatePickerTarget | null>(null);
  const [calendarMonth, setCalendarMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const [enabled, setEnabled] = useState(false);
  const [activeNow, setActiveNow] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [infoExpanded, setInfoExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [accessOwner, setAccessOwner] = useState(false);
  const [accessStatus, setAccessStatus] =
    useState<AllocationAccessStatus | null>(null);
  const [accessError, setAccessError] = useState("");
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [scheduleSavedModalVisible, setScheduleSavedModalVisible] = useState(false);
  const [stopConfirmationVisible, setStopConfirmationVisible] = useState(false);
  const [stopCompleted, setStopCompleted] = useState(false);
  const saveInFlightRef = useRef(false);
  const scheduleStatusVersionRef = useRef(0);
  const stopRequestedRef = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const loadSchedule = async () => {
      const requestVersion = scheduleStatusVersionRef.current;
      setLoading(true);
      setLoaded(false);
      setError("");
      setStatus("");
      setAccessError("");
      setAccessStatus(null);
      setAccessOwner(false);
      let accessResolved = false;
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (!hubId) throw new Error("No paired hub was found on this device.");
        const access = await getSystemAllocationAccess(hubId, "schedule");
        if (cancelled) return;
        accessResolved = true;
        setAccessOwner(access.isOwner);
        setAccessStatus(access.status);
        if (!access.isOwner && access.status !== "approved") return;

        const [savedSchedule, setupResponse] = await Promise.all([
          getAdvancedWeeklySchedule(hubId),
          supabase
            .from("device_setups")
            .select("setup_payload")
            .eq("hub_id", hubId)
            .maybeSingle(),
        ]);
        if (setupResponse.error) {
          throw new Error(`Could not load configured rooms: ${setupResponse.error.message}`);
        }
        let scheduleToDisplay = savedSchedule;
        let correctedTimeZone: string | null = null;
        const deviceTimeZone = getLocalTimeZone();
        if (
          savedSchedule.enabled &&
          savedSchedule.timeZone === "UTC" &&
          deviceTimeZone !== "UTC" &&
          savedSchedule.startDate &&
          savedSchedule.endDate &&
          savedSchedule.rooms.length > 0
        ) {
          scheduleToDisplay = await saveAdvancedWeeklySchedule(hubId, {
            enabled: true,
            timeZone: deviceTimeZone,
            startDate: savedSchedule.startDate,
            endDate: savedSchedule.endDate,
            rooms: savedSchedule.rooms,
          });
          correctedTimeZone = scheduleToDisplay.timeZone;
        }
        const configuredRooms = readConfiguredRooms(setupResponse.data?.setup_payload);
        const scheduleByChannel = new Map(
          scheduleToDisplay.rooms.map((room) => [room.channel, room]),
        );
        const nextRooms = configuredRooms.map((room) => {
          const savedRoom = scheduleByChannel.get(room.channel);
          return {
            ...room,
            weekdays: savedRoom ? [...savedRoom.weekdays] : [],
            startTime: savedRoom?.startTime ?? "20:00",
            endTime: savedRoom?.endTime ?? "22:00",
          };
        });
        if (
          cancelled ||
          requestVersion !== scheduleStatusVersionRef.current
        ) {
          return;
        }
        const nextDrafts: Record<number, ScheduleDraft> = {};
        nextRooms.forEach((room) => {
          nextDrafts[room.channel] = {
            weekdays: room.weekdays,
            startTime: room.startTime,
            endTime: room.endTime,
          };
        });
        setRooms(nextRooms);
        setDrafts(nextDrafts);
        setEnabled(scheduleToDisplay.enabled);
        setActiveNow(scheduleToDisplay.activeNow);
        setStopping(scheduleToDisplay.stopping);
        stopRequestedRef.current = scheduleToDisplay.stopping;
        setTimeZone(scheduleToDisplay.timeZone || deviceTimeZone);
        setStartDate(scheduleToDisplay.startDate);
        setEndDate(scheduleToDisplay.endDate);
        if (correctedTimeZone) {
          setStatus(`Schedule time zone corrected to ${correctedTimeZone}.`);
        }
        setLoaded(true);
      } catch (loadError) {
        if (!cancelled) {
          const message =
            loadError instanceof Error
              ? loadError.message
              : "Could not load the advanced weekly schedule.";
          if (accessResolved) setError(message);
          else setAccessError(message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadSchedule();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const requestAllocationAccess = async () => {
    setRequestingAccess(true);
    setAccessError("");
    try {
      const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
      if (!hubId) throw new Error("No paired hub was found on this device.");
      const nextStatus = await requestSystemAllocationAccess(hubId, "schedule");
      setAccessStatus(nextStatus);
      if (nextStatus === "approved") setReloadKey((current) => current + 1);
    } catch (requestError) {
      setAccessError(
        requestError instanceof Error
          ? requestError.message
          : "Could not request allocation access.",
      );
    } finally {
      setRequestingAccess(false);
    }
  };

  const checkAllocationAccess = async () => {
    setRequestingAccess(true);
    setAccessError("");
    try {
      const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
      if (!hubId) throw new Error("No paired hub was found on this device.");
      const access = await getSystemAllocationAccess(hubId, "schedule");
      setAccessOwner(access.isOwner);
      setAccessStatus(access.status);
      if (access.isOwner || access.status === "approved") {
        setReloadKey((current) => current + 1);
      }
    } catch (checkError) {
      setAccessError(
        checkError instanceof Error
          ? checkError.message
          : "Could not check allocation access.",
      );
    } finally {
      setRequestingAccess(false);
    }
  };

  useEffect(() => {
    if (accessOwner || accessStatus !== "pending") return;
    let cancelled = false;
    let checking = false;
    const refreshAccess = async () => {
      if (checking) return;
      checking = true;
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (!hubId) throw new Error("No paired hub was found on this device.");
        const access = await getSystemAllocationAccess(hubId, "schedule");
        if (cancelled) return;
        setAccessError("");
        setAccessOwner(access.isOwner);
        setAccessStatus(access.status);
        if (access.isOwner || access.status === "approved") {
          setReloadKey((current) => current + 1);
        }
      } catch (refreshError) {
        if (!cancelled) {
          const message =
            refreshError instanceof Error
              ? refreshError.message
              : "Could not refresh allocation access.";
          setAccessError(`Could not refresh approval status: ${message}`);
          console.warn("[weekly-schedule] Access approval refresh failed:", refreshError);
        }
      } finally {
        checking = false;
      }
    };
    const interval = setInterval(() => void refreshAccess(), 5_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [accessOwner, accessStatus]);

  useEffect(() => {
    if (!stopping) return;
    let cancelled = false;
    let refreshing = false;
    const refreshStopState = async () => {
      if (refreshing || saveInFlightRef.current) return;
      refreshing = true;
      const requestVersion = scheduleStatusVersionRef.current;
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (!hubId) return;
        const schedule = await getAdvancedWeeklySchedule(hubId);
        if (
          cancelled ||
          saveInFlightRef.current ||
          requestVersion !== scheduleStatusVersionRef.current ||
          (stopRequestedRef.current && schedule.enabled)
        ) {
          return;
        }
        const userRequestedStop = stopRequestedRef.current;
        if (!schedule.stopping && !schedule.enabled) {
          stopRequestedRef.current = false;
        }
        setEnabled(schedule.enabled);
        setActiveNow(schedule.activeNow);
        setStopping(schedule.stopping);
        if (!schedule.stopping && !schedule.enabled) {
          if (schedule.rooms.length === 0 && !userRequestedStop) {
            const emptyDrafts: Record<number, ScheduleDraft> = {};
            rooms.forEach((room) => {
              emptyDrafts[room.channel] = {
                weekdays: [],
                startTime: "20:00",
                endTime: "22:00",
              };
            });
            setDrafts(emptyDrafts);
            setStartDate(null);
            setEndDate(null);
            setStatus("Schedule completed. Set a new schedule to run again.");
          } else {
            setStatus("Scheduled room shutdown is confirmed.");
          }
        }
      } catch (refreshError) {
        if (!cancelled) {
          setError(
            refreshError instanceof Error
              ? refreshError.message
              : "Could not confirm the weekly schedule stop.",
          );
        }
      } finally {
        refreshing = false;
      }
    };
    void refreshStopState();
    const interval = setInterval(() => void refreshStopState(), 5_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [rooms, stopping]);

  useEffect(() => {
    if (!enabled || stopping) return;
    let cancelled = false;
    let refreshing = false;
    const refreshScheduleActivity = async () => {
      if (refreshing || saveInFlightRef.current || stopRequestedRef.current) {
        return;
      }
      refreshing = true;
      const requestVersion = scheduleStatusVersionRef.current;
      try {
        const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
        if (!hubId) return;
        const schedule = await getAdvancedWeeklySchedule(hubId);
        if (
          cancelled ||
          saveInFlightRef.current ||
          requestVersion !== scheduleStatusVersionRef.current ||
          (stopRequestedRef.current && schedule.enabled)
        ) {
          return;
        }
        if (!schedule.stopping && !schedule.enabled) {
          stopRequestedRef.current = false;
        }
        setEnabled(schedule.enabled);
        setActiveNow(schedule.activeNow);
        setStopping(schedule.stopping);
      } catch (refreshError) {
        if (!cancelled) {
          setError(
            refreshError instanceof Error
              ? refreshError.message
              : "Could not refresh the weekly schedule status.",
          );
        }
      } finally {
        refreshing = false;
      }
    };
    void refreshScheduleActivity();
    const interval = setInterval(() => void refreshScheduleActivity(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, stopping]);

  const updateDraft = (channel: number, updates: Partial<ScheduleDraft>) => {
    setError("");
    setStatus("");
    setDrafts((current) => ({
      ...current,
      [channel]: { ...current[channel], ...updates },
    }));
  };

  const openDatePicker = (target: DatePickerTarget) => {
    const selectedDate = target === "start" ? startDate : endDate;
    const initialDate = selectedDate ? dateFromKey(selectedDate) : new Date();
    setCalendarMonth(
      new Date(initialDate.getFullYear(), initialDate.getMonth(), 1),
    );
    setDatePickerTarget(target);
  };

  const selectScheduleDate = (value: string) => {
    if (datePickerTarget === "start") setStartDate(value);
    if (datePickerTarget === "end") setEndDate(value);
    setDatePickerTarget(null);
    setError("");
    setStatus("");
  };

  const saveSchedule = async (
    enableSchedule: boolean,
    timeZoneOverride = timeZone,
  ) => {
    if (!loaded || saveInFlightRef.current) return;
    const previousScheduleState = { enabled, activeNow, stopping };
    saveInFlightRef.current = true;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const hubId = await AsyncStorage.getItem("bawatpieza_hub_id");
      if (!hubId) {
        setError("No paired hub was found on this device.");
        return;
      }
      if (enableSchedule) {
        if (!startDate || !endDate) {
          setError("Choose a start date and an end date for the schedule.");
          return;
        }
        if (startDate > endDate) {
          setError("The end date must be on or after the start date.");
          return;
        }
        const oneTimeStatus = await loadSystemAllocationStatus(hubId);
        if (oneTimeStatus?.rooms.some((room) => Date.parse(room.endAt) > Date.now())) {
          setError(
            "Stop or wait for the current one-time allocation before enabling the weekly schedule.",
          );
          return;
        }
      }

      const scheduleRooms: AdvancedWeeklyRoomSchedule[] = rooms.map((room) => {
        const draft = drafts[room.channel] ?? {
          weekdays: [],
          startTime: "20:00",
          endTime: "22:00",
        };
        return {
          channel: room.channel,
          roomName: room.roomName,
          weekdays: [...draft.weekdays].sort((a, b) => a - b),
          startTime: draft.startTime,
          endTime: draft.endTime,
        };
      });

      for (const room of scheduleRooms) {
        if (
          !/^([01]\d|2[0-3]):([0-5]\d)$/.test(room.startTime) ||
          !/^([01]\d|2[0-3]):([0-5]\d)$/.test(room.endTime) ||
          room.startTime === room.endTime
        ) {
          if (enableSchedule) {
            setError(
              `Enter different valid 24-hour start and end times for ${room.roomName}.`,
            );
            return;
          }
          room.startTime = "20:00";
          room.endTime = "22:00";
        }
      }

      scheduleStatusVersionRef.current += 1;
      if (!enableSchedule) {
        stopRequestedRef.current = true;
        setEnabled(false);
        setActiveNow(false);
        setStopping(true);
      }
      const saved = await saveAdvancedWeeklySchedule(hubId, {
        enabled: enableSchedule,
        timeZone: timeZoneOverride,
        startDate: enableSchedule ? startDate : null,
        endDate: enableSchedule ? endDate : null,
        rooms: scheduleRooms,
      });
      setEnabled(saved.enabled);
      setActiveNow(saved.activeNow);
      setStopping(saved.stopping);
      stopRequestedRef.current = saved.stopping;
      setTimeZone(saved.timeZone);
      setStartDate(saved.startDate);
      setEndDate(saved.endDate);
      setScheduleSavedModalVisible(saved.enabled);
      if (!enableSchedule && !saved.enabled) {
        setStopCompleted(true);
      }
      setStatus(
        saved.enabled
          ? ""
          : "Weekly schedule stopped.",
      );
    } catch (saveError) {
      if (!enableSchedule) {
        stopRequestedRef.current = false;
        setEnabled(previousScheduleState.enabled);
        setActiveNow(previousScheduleState.activeNow);
        setStopping(previousScheduleState.stopping);
      }
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save the advanced weekly schedule.",
      );
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const calendarYear = calendarMonth.getFullYear();
  const calendarMonthIndex = calendarMonth.getMonth();
  const calendarDayOffset = new Date(
    calendarYear,
    calendarMonthIndex,
    1,
  ).getDay();
  const calendarDayCount = new Date(
    calendarYear,
    calendarMonthIndex + 1,
    0,
  ).getDate();
  const calendarDates: (number | null)[] = [
    ...Array.from({ length: calendarDayOffset }, () => null),
    ...Array.from({ length: calendarDayCount }, (_, index) => index + 1),
  ];
  const calendarWeeks = Array.from(
    { length: Math.ceil(calendarDates.length / 7) },
    (_, index) =>
      Array.from(
        { length: 7 },
        (_unused, dayIndex) => calendarDates[index * 7 + dayIndex] ?? null,
      ),
  );
  const todayDateKey = formatDateKey(new Date());

  if (
    loading ||
    (!accessOwner && accessStatus !== "approved")
  ) {
    const checkingAccess = loading;
    const accessMessage = checkingAccess
      ? "Checking access to Schedule Allocation."
      : accessStatus === "pending"
        ? "Your request is waiting for the device owner to approve it. This page will open automatically when approved."
        : accessStatus === "rejected"
          ? "Your previous request was declined. You can request access again."
          : accessStatus === null
            ? "Allocation access could not be verified. Check your connection and try again."
            : "Request permission from the device owner to manage Schedule Allocation.";
    return (
      <View
        style={{
          minHeight: Math.max(
            scale(420),
            Dimensions.get("window").height - scale(250),
          ),
          justifyContent: "space-between",
          gap: scale(14),
        }}
      >
        <Pressable
          onPress={onBack}
          style={{
            flexDirection: "row",
            alignItems: "center",
            alignSelf: "flex-start",
            gap: scale(6),
            paddingVertical: scale(6),
          }}
          accessibilityRole="button"
          accessibilityLabel="Back to allocation options"
        >
          <Ionicons name="chevron-back" size={scale(19)} color={c.accent} />
          <Text style={{ color: c.accent, fontFamily: fonts.semibold }}>
            Allocation options
          </Text>
        </Pressable>
        <View
          style={{
            flex: 1,
            minHeight: scale(280),
            justifyContent: "center",
            alignItems: "center",
            gap: scale(10),
            paddingHorizontal: scale(18),
          }}
        >
          <Ionicons
            name={checkingAccess ? "time-outline" : "lock-closed-outline"}
            size={scale(28)}
            color={c.orange}
          />
          <Text
            style={{
              color: c.text,
              fontSize: scale(16),
              fontFamily: fonts.bold,
              textAlign: "center",
            }}
          >
            {checkingAccess
              ? "Checking allocation access..."
              : "Owner approval required"}
          </Text>
          <Text
            style={{
              color: c.muted,
              fontSize: scale(12),
              lineHeight: scale(18),
              textAlign: "center",
            }}
          >
            {accessMessage}
          </Text>
          {accessStatus === "pending" ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: scale(8),
                paddingTop: scale(4),
              }}
            >
              <ActivityIndicator size="small" color={c.accent} />
              <Text style={{ color: c.muted, fontSize: scale(11) }}>
                Checking approval automatically
              </Text>
            </View>
          ) : accessStatus !== null && !checkingAccess ? (
            <Pressable
              disabled={requestingAccess}
              onPress={() => void requestAllocationAccess()}
              style={{
                alignSelf: "stretch",
                minHeight: scale(46),
                alignItems: "center",
                justifyContent: "center",
                borderRadius: scale(12),
                backgroundColor: c.accent,
                opacity: requestingAccess ? 0.6 : 1,
              }}
              accessibilityRole="button"
              accessibilityState={{
                busy: requestingAccess,
                disabled: requestingAccess,
              }}
            >
              {requestingAccess ? (
                <ActivityIndicator color={c.bg} />
              ) : (
                <Text style={{ color: c.bg, fontFamily: fonts.bold }}>
                  {accessStatus === "rejected"
                    ? "Request access again"
                    : "Request Schedule Allocation access"}
                </Text>
              )}
            </Pressable>
          ) : !checkingAccess ? (
            <Pressable
              disabled={requestingAccess}
              onPress={() => void checkAllocationAccess()}
              style={{
                alignSelf: "stretch",
                minHeight: scale(46),
                alignItems: "center",
                justifyContent: "center",
                borderRadius: scale(12),
                backgroundColor: c.accent,
                opacity: requestingAccess ? 0.6 : 1,
              }}
              accessibilityRole="button"
              accessibilityState={{
                busy: requestingAccess,
                disabled: requestingAccess,
              }}
            >
              {requestingAccess ? (
                <ActivityIndicator color={c.bg} />
              ) : (
                <Text style={{ color: c.bg, fontFamily: fonts.bold }}>
                  Retry access check
                </Text>
              )}
            </Pressable>
          ) : null}
          {accessError ? (
            <Text
              style={{
                color: c.danger,
                fontSize: scale(11),
                textAlign: "center",
              }}
            >
              {accessError}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={{ gap: scale(14) }}>
      <Pressable
        onPress={onBack}
        style={{
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "flex-start",
          gap: scale(6),
          paddingVertical: scale(6),
        }}
        accessibilityRole="button"
        accessibilityLabel="Back to allocation options"
      >
        <Ionicons name="chevron-back" size={scale(19)} color={c.accent} />
        <Text style={{ color: c.accent, fontFamily: fonts.semibold }}>
          Allocation options
        </Text>
      </Pressable>

      <View style={{ gap: scale(5) }}>
        <Text
          style={{
            color: c.text,
            fontSize: scale(22),
            fontFamily: fonts.extrabold,
          }}
        >
          Schedule Allocation
        </Text>
        <Text style={{ color: c.muted, fontSize: scale(12), lineHeight: scale(18) }}>
          Set a recurring schedule for each configured room. These schedules
          cannot run alongside System Allocation.
        </Text>
      </View>
      {enabled ? (
        <View
          style={{
            alignSelf: "flex-start",
            flexDirection: "row",
            alignItems: "center",
            gap: scale(6),
            paddingHorizontal: scale(10),
            paddingVertical: scale(6),
            borderRadius: 999,
            backgroundColor: c.accentSoft,
          }}
        >
          <Ionicons
            name={activeNow ? "checkmark-circle" : "time-outline"}
            size={scale(15)}
            color={c.accent}
          />
          <Text style={{ color: c.accent, fontSize: scale(11), fontFamily: fonts.semibold }}>
            {activeNow ? "Active now" : "Scheduled — waiting for its start time"}
          </Text>
        </View>
      ) : null}
      {loaded && timeZone !== getLocalTimeZone() ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: c.orange,
            borderRadius: scale(14),
            backgroundColor: c.surface,
            padding: scale(14),
            gap: scale(8),
          }}
        >
          <Text style={{ color: c.orange, fontSize: scale(12), fontFamily: fonts.semibold }}>
            This schedule uses {timeZone}, but this device uses {getLocalTimeZone()}.
            Scheduled times follow the schedule time zone.
          </Text>
          <Pressable
            disabled={saving}
            onPress={() => {
              const deviceTimeZone = getLocalTimeZone();
              if (enabled) {
                void saveSchedule(true, deviceTimeZone);
              } else {
                setTimeZone(deviceTimeZone);
                setStatus(
                  `Schedule time zone changed to ${deviceTimeZone}. Enable the schedule to save this change.`,
                );
              }
            }}
            style={{
              alignSelf: "flex-start",
              paddingVertical: scale(5),
              opacity: saving ? 0.55 : 1,
            }}
            accessibilityRole="button"
            accessibilityLabel="Use this device's time zone for the schedule"
          >
            <Text style={{ color: c.accent, fontSize: scale(12), fontFamily: fonts.bold }}>
              Use device time zone
            </Text>
          </Pressable>
        </View>
      ) : null}

      <View
        style={{
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: scale(16),
          backgroundColor: c.surface,
          padding: scale(14),
          gap: scale(10),
        }}
      >
        <Text style={{ color: c.text, fontSize: scale(13), fontFamily: fonts.bold }}>
          Schedule date range
        </Text>
        <Text style={{ color: c.muted, fontSize: scale(11), lineHeight: scale(16) }}>
          Selected weekdays repeat between these dates, inclusive.
        </Text>
        <View style={{ flexDirection: "row", gap: scale(10) }}>
          {(["start", "end"] as const).map((target) => {
            const value = target === "start" ? startDate : endDate;
            return (
              <Pressable
                key={target}
                onPress={() => openDatePicker(target)}
                style={{
                  flex: 1,
                  minHeight: scale(56),
                  justifyContent: "center",
                  gap: scale(4),
                  paddingHorizontal: scale(11),
                  borderWidth: 1,
                  borderColor: c.line,
                  borderRadius: scale(12),
                  backgroundColor: c.bg,
                }}
                accessibilityRole="button"
                accessibilityLabel={`Choose schedule ${target} date`}
              >
                <Text style={{ color: c.muted, fontSize: scale(10) }}>
                  {target === "start" ? "START DATE" : "END DATE"}
                </Text>
                <Text
                  style={{
                    color: value ? c.text : c.accent,
                    fontSize: scale(12),
                    fontFamily: fonts.semibold,
                  }}
                >
                  {formatScheduleDate(value)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {enabled && (!startDate || !endDate) ? (
          <Text style={{ color: c.orange, fontSize: scale(11), lineHeight: scale(16) }}>
            This saved schedule has no date range yet. Choose both dates and save
            to add one.
          </Text>
        ) : null}
      </View>

      <View
        style={{
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: scale(16),
          backgroundColor: c.surface,
          padding: scale(14),
          gap: scale(10),
        }}
      >
        <Pressable
          onPress={() => setInfoExpanded((current) => !current)}
          style={{
            minHeight: scale(34),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: scale(8),
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: infoExpanded }}
          accessibilityLabel="Schedule Allocation information"
        >
          <Text style={{ color: c.text, fontSize: scale(12), fontFamily: fonts.semibold }}>
            How Schedule Allocation works
          </Text>
          <Ionicons
            name={infoExpanded ? "chevron-up" : "chevron-down"}
            size={scale(18)}
            color={c.muted}
          />
        </Pressable>
        {infoExpanded ? (
          <View style={{ gap: scale(8) }}>
            <Text style={{ color: c.muted, fontSize: scale(11), lineHeight: scale(16) }}>
              Schedules work in Grid or Battery mode. If the hub is shut down,
              it wakes at the scheduled start using Grid when available,
              otherwise Battery above 20%. If neither source is safe, rooms stay
              off. Rooms turn off outside their windows, but the power mode
              remains on. Overnight schedules end the next day; test mode uses
              its simulated clock and battery.
            </Text>
            <Text style={{ color: c.muted, fontSize: scale(10) }}>
              Time zone: {timeZone}. A room with no selected weekdays remains
              off while this schedule is set.
            </Text>
          </View>
        ) : null}
      </View>

      {loading ? (
        <View style={{ alignItems: "center", padding: scale(20), gap: scale(8) }}>
          <ActivityIndicator color={c.accent} />
          <Text style={{ color: c.muted }}>Loading configured rooms...</Text>
        </View>
      ) : null}

      {error ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: c.danger,
            borderRadius: scale(14),
            backgroundColor: c.surface,
            padding: scale(14),
            gap: scale(10),
          }}
        >
          <Text style={{ color: c.danger, fontFamily: fonts.semibold }}>{error}</Text>
          {!loaded ? (
            <Pressable
              onPress={() => {
                setReloadKey((current) => current + 1);
              }}
              style={{ alignSelf: "flex-start", paddingVertical: scale(4) }}
              accessibilityRole="button"
            >
              <Text style={{ color: c.accent, fontFamily: fonts.semibold }}>
                Reload this page
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {loaded
        ? rooms.map((room) => {
            const draft = drafts[room.channel] ?? {
              weekdays: [],
              startTime: "20:00",
              endTime: "22:00",
            };
            const roomIsScheduled = draft.weekdays.length > 0 && enabled;
            return (
              <View
                key={room.channel}
                style={{
                  borderWidth: 1,
                  borderColor: c.line,
                  borderRadius: scale(16),
                  backgroundColor: c.surface,
                  padding: scale(12),
                  gap: scale(10),
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: scale(8),
                  }}
                >
                  <Text style={{ color: c.text, fontSize: scale(15), fontFamily: fonts.bold }}>
                    {room.roomName}
                  </Text>
                  {roomIsScheduled ? (
                    <Ionicons name="calendar" size={scale(17)} color={c.accent} />
                  ) : null}
                </View>
                <RoomPreview
                  name={room.roomName}
                  spec={room.site}
                  on={roomIsScheduled}
                  backgroundColor={c.surfaceMuted}
                  labelColor={c.muted}
                />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: scale(6) }}>
                  {WEEKDAY_OPTIONS.map(({ day, label }) => {
                    const selected = draft.weekdays.includes(day);
                    return (
                      <Pressable
                        key={day}
                        onPress={() => {
                          const weekdays = selected
                            ? draft.weekdays.filter((value) => value !== day)
                            : [...draft.weekdays, day].sort((a, b) => a - b);
                          updateDraft(room.channel, { weekdays });
                        }}
                        style={{
                          paddingHorizontal: scale(9),
                          paddingVertical: scale(6),
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: selected ? c.accent : c.line,
                          backgroundColor: selected ? c.accentSoft : c.bg,
                        }}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: selected }}
                        accessibilityLabel={`${room.roomName}, ${label}`}
                      >
                        <Text
                          style={{
                            color: selected ? c.accent : c.muted,
                            fontFamily: fonts.semibold,
                            fontSize: scale(11),
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <View style={{ flexDirection: "row", gap: scale(10) }}>
                  <View style={{ flex: 1, gap: scale(5) }}>
                    <Text style={{ color: c.text, fontSize: scale(11), fontFamily: fonts.semibold }}>
                      Start (24-hour)
                    </Text>
                    <TextInput
                      value={draft.startTime}
                      onChangeText={(startTime) => updateDraft(room.channel, { startTime })}
                      placeholder="20:00"
                      maxLength={5}
                      keyboardType="numbers-and-punctuation"
                      autoCorrect={false}
                      style={{
                        minHeight: scale(42),
                        borderWidth: 1,
                        borderColor: c.line,
                        borderRadius: scale(10),
                        paddingHorizontal: scale(10),
                        color: c.text,
                        backgroundColor: c.bg,
                      }}
                      accessibilityLabel={`${room.roomName} weekly start time`}
                    />
                  </View>
                  <View style={{ flex: 1, gap: scale(5) }}>
                    <Text style={{ color: c.text, fontSize: scale(11), fontFamily: fonts.semibold }}>
                      End
                    </Text>
                    <TextInput
                      value={draft.endTime}
                      onChangeText={(endTime) => updateDraft(room.channel, { endTime })}
                      placeholder="22:00"
                      maxLength={5}
                      keyboardType="numbers-and-punctuation"
                      autoCorrect={false}
                      style={{
                        minHeight: scale(42),
                        borderWidth: 1,
                        borderColor: c.line,
                        borderRadius: scale(10),
                        paddingHorizontal: scale(10),
                        color: c.text,
                        backgroundColor: c.bg,
                      }}
                      accessibilityLabel={`${room.roomName} weekly end time`}
                    />
                  </View>
                </View>
              </View>
            );
          })
        : null}

      {status ? (
        <Text style={{ color: c.accent, fontSize: scale(11) }}>{status}</Text>
      ) : null}

      {loaded ? (
        <>
          {stopping ? (
            <View
              style={{
                minHeight: scale(48),
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: scale(8),
                borderRadius: scale(13),
                backgroundColor: c.surfaceMuted,
              }}
              accessibilityRole="progressbar"
              accessibilityLabel="Stopping Schedule Allocation"
            >
              <ActivityIndicator color={c.accent} />
              <Text style={{ color: c.muted, fontFamily: fonts.semibold }}>
                Stopping Schedule Allocation...
              </Text>
            </View>
          ) : enabled ? (
            <Pressable
              disabled={saving}
              onPress={() => {
                setError("");
                setStatus("");
                setStopCompleted(false);
                setStopConfirmationVisible(true);
              }}
              style={{
                minHeight: scale(48),
                borderRadius: scale(13),
                backgroundColor: c.danger,
                justifyContent: "center",
                alignItems: "center",
                opacity: saving ? 0.55 : 1,
              }}
              accessibilityRole="button"
              accessibilityLabel="Stop Schedule Allocation"
            >
              <Text style={{ color: "#FFFFFF", fontFamily: fonts.bold }}>
                Stop Schedule Allocation
              </Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={saving || rooms.length === 0}
              onPress={() => void saveSchedule(true)}
              style={{
                minHeight: scale(48),
                borderRadius: scale(13),
                backgroundColor: c.accent,
                justifyContent: "center",
                alignItems: "center",
                opacity: saving || rooms.length === 0 ? 0.55 : 1,
              }}
              accessibilityRole="button"
            >
              {saving ? (
                <ActivityIndicator color={c.bg} />
              ) : (
                <Text style={{ color: c.bg, fontFamily: fonts.bold }}>
                  Save and enable schedule
                </Text>
              )}
            </Pressable>
          )}
        </>
      ) : null}
      <Modal
        visible={stopConfirmationVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (saving) return;
          setStopConfirmationVisible(false);
          setStopCompleted(false);
        }}
      >
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: scale(24),
            backgroundColor: "rgba(0, 0, 0, 0.55)",
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: scale(360),
              alignItems: "center",
              gap: scale(12),
              padding: scale(22),
              borderWidth: 1,
              borderColor: c.line,
              borderRadius: scale(20),
              backgroundColor: c.surface,
            }}
            accessibilityViewIsModal
          >
            <View
              style={{
                width: scale(58),
                height: scale(58),
                alignItems: "center",
                justifyContent: "center",
                borderRadius: scale(29),
                backgroundColor: stopCompleted ? c.accentSoft : `${c.danger}18`,
              }}
            >
              <Ionicons
                name={stopCompleted ? "checkmark-circle" : "pause-circle-outline"}
                size={scale(34)}
                color={stopCompleted ? c.accent : c.danger}
              />
            </View>
            <Text
              style={{
                color: c.text,
                fontSize: scale(18),
                fontFamily: fonts.extrabold,
                textAlign: "center",
              }}
            >
              {stopCompleted ? "Schedule stopped" : "Stop this schedule?"}
            </Text>
            <Text
              style={{
                color: c.muted,
                fontSize: scale(12),
                lineHeight: scale(18),
                textAlign: "center",
              }}
            >
              {stopCompleted
                ? "The schedule is disabled. Any scheduled room relays that still need to turn off will be handled when the hub is available."
                : "This disables future schedule actions immediately. If the hub is offline, any scheduled room relays that need to turn off will be handled when it reconnects."}
            </Text>
            {error ? (
              <Text
                style={{
                  color: c.danger,
                  fontSize: scale(12),
                  lineHeight: scale(18),
                  textAlign: "center",
                }}
              >
                {error}
              </Text>
            ) : null}
            {stopCompleted ? (
              <Pressable
                onPress={() => {
                  setStopConfirmationVisible(false);
                  setStopCompleted(false);
                }}
                style={{
                  width: "100%",
                  minHeight: scale(46),
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: scale(12),
                  backgroundColor: c.accent,
                }}
                accessibilityRole="button"
                accessibilityLabel="Close schedule stopped confirmation"
              >
                <Text style={{ color: c.bg, fontFamily: fonts.bold }}>Done</Text>
              </Pressable>
            ) : (
              <View style={{ width: "100%", flexDirection: "row", gap: scale(10) }}>
                <Pressable
                  disabled={saving}
                  onPress={() => {
                    setStopConfirmationVisible(false);
                    setError("");
                  }}
                  style={{
                    flex: 1,
                    minHeight: scale(46),
                    alignItems: "center",
                    justifyContent: "center",
                    borderWidth: 1,
                    borderColor: c.line,
                    borderRadius: scale(12),
                    backgroundColor: c.surface,
                    opacity: saving ? 0.55 : 1,
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Keep schedule running"
                >
                  <Text style={{ color: c.text, fontFamily: fonts.semibold }}>
                    Keep schedule
                  </Text>
                </Pressable>
                <Pressable
                  disabled={saving}
                  onPress={() => void saveSchedule(false)}
                  style={{
                    flex: 1,
                    minHeight: scale(46),
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: scale(12),
                    backgroundColor: c.danger,
                    opacity: saving ? 0.55 : 1,
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Confirm stop schedule"
                >
                  {saving ? (
                    <ActivityIndicator color={c.bg} />
                  ) : (
                    <Text style={{ color: c.bg, fontFamily: fonts.bold }}>
                      Stop schedule
                    </Text>
                  )}
                </Pressable>
              </View>
            )}
          </View>
        </View>
      </Modal>
      <Modal
        visible={datePickerTarget !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setDatePickerTarget(null)}
      >
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: scale(20),
            backgroundColor: "rgba(0, 0, 0, 0.55)",
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: scale(380),
              gap: scale(14),
              padding: scale(18),
              borderWidth: 1,
              borderColor: c.line,
              borderRadius: scale(18),
              backgroundColor: c.surface,
            }}
            accessibilityViewIsModal
          >
            <Text
              style={{
                color: c.text,
                fontSize: scale(17),
                fontFamily: fonts.bold,
              }}
            >
              Choose schedule {datePickerTarget} date
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Pressable
                onPress={() =>
                  setCalendarMonth(
                    new Date(calendarYear, calendarMonthIndex - 1, 1),
                  )
                }
                accessibilityRole="button"
                accessibilityLabel="Previous month"
                hitSlop={8}
              >
                <Ionicons name="chevron-back" size={scale(22)} color={c.text} />
              </Pressable>
              <Text style={{ color: c.text, fontFamily: fonts.semibold }}>
                {new Intl.DateTimeFormat(undefined, {
                  month: "long",
                  year: "numeric",
                }).format(calendarMonth)}
              </Text>
              <Pressable
                onPress={() =>
                  setCalendarMonth(
                    new Date(calendarYear, calendarMonthIndex + 1, 1),
                  )
                }
                accessibilityRole="button"
                accessibilityLabel="Next month"
                hitSlop={8}
              >
                <Ionicons
                  name="chevron-forward"
                  size={scale(22)}
                  color={c.text}
                />
              </Pressable>
            </View>
            <View style={{ flexDirection: "row", gap: scale(4) }}>
              {["S", "M", "T", "W", "T", "F", "S"].map((weekday, index) => (
                <View
                  key={`${weekday}-${index}`}
                  style={{
                    flex: 1,
                    alignItems: "center",
                    paddingVertical: scale(4),
                  }}
                >
                  <Text style={{ color: c.muted, fontSize: scale(10) }}>
                    {weekday}
                  </Text>
                </View>
              ))}
            </View>
            <View style={{ gap: scale(4) }}>
              {calendarWeeks.map((week, weekIndex) => (
                <View
                  key={`week-${weekIndex}`}
                  style={{ flexDirection: "row", gap: scale(4) }}
                >
                  {week.map((day, dayIndex) => {
                    if (day === null) {
                      return (
                        <View
                          key={`blank-${weekIndex}-${dayIndex}`}
                          style={{ flex: 1, aspectRatio: 1 }}
                        />
                      );
                    }
                    const dateKey = formatDateKey(
                      new Date(calendarYear, calendarMonthIndex, day),
                    );
                    const selectedDate =
                      datePickerTarget === "start" ? startDate : endDate;
                    const violatesRange =
                      (datePickerTarget === "start" &&
                        endDate !== null &&
                        dateKey > endDate) ||
                      (datePickerTarget === "end" &&
                        startDate !== null &&
                        dateKey < startDate);
                    const disabled = dateKey < todayDateKey || violatesRange;
                    const selected = dateKey === selectedDate;
                    return (
                      <Pressable
                        key={dateKey}
                        disabled={disabled}
                        onPress={() => selectScheduleDate(dateKey)}
                        style={{
                          flex: 1,
                          aspectRatio: 1,
                          alignItems: "center",
                          justifyContent: "center",
                          borderWidth: 1,
                          borderColor: selected ? c.accent : c.line,
                          borderRadius: 999,
                          backgroundColor: selected ? c.accent : c.surfaceMuted,
                          opacity: disabled ? 0.35 : 1,
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected, disabled }}
                        accessibilityLabel={formatScheduleDate(dateKey)}
                      >
                        <Text
                          style={{
                            color: selected ? c.bg : c.text,
                            fontSize: scale(11),
                            fontFamily: selected ? fonts.bold : fonts.regular,
                          }}
                        >
                          {day}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
            <Text style={{ color: c.muted, fontSize: scale(11), lineHeight: scale(16) }}>
              Choose an inclusive date range for the selected weekdays.
            </Text>
            <Pressable
              onPress={() => setDatePickerTarget(null)}
              style={{
                minHeight: scale(42),
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
                borderColor: c.line,
                borderRadius: scale(12),
              }}
              accessibilityRole="button"
            >
              <Text style={{ color: c.text, fontFamily: fonts.semibold }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <Modal
        visible={scheduleSavedModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setScheduleSavedModalVisible(false)}
      >
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: scale(24),
            backgroundColor: "rgba(0, 0, 0, 0.55)",
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: scale(360),
              alignItems: "center",
              gap: scale(12),
              padding: scale(22),
              borderWidth: 1,
              borderColor: c.line,
              borderRadius: scale(20),
              backgroundColor: c.surface,
            }}
            accessibilityViewIsModal
          >
            <View
              style={{
                width: scale(58),
                height: scale(58),
                alignItems: "center",
                justifyContent: "center",
                borderRadius: scale(29),
                backgroundColor: c.accentSoft,
              }}
            >
              <Ionicons
                name="checkmark-circle"
                size={scale(36)}
                color={c.accent}
              />
            </View>
            <Text
              style={{
                color: c.text,
                fontSize: scale(19),
                fontFamily: fonts.extrabold,
                textAlign: "center",
              }}
            >
              Schedule saved!
            </Text>
            <Text
              style={{
                color: c.muted,
                fontSize: scale(12),
                lineHeight: scale(18),
                textAlign: "center",
              }}
            >
              Your rooms will follow the selected weekdays from{" "}
              {formatScheduleDate(startDate)} through {formatScheduleDate(endDate)}
              , in either Grid or Battery mode.
            </Text>
            <Pressable
              onPress={() => setScheduleSavedModalVisible(false)}
              style={{
                width: "100%",
                minHeight: scale(46),
                alignItems: "center",
                justifyContent: "center",
                marginTop: scale(2),
                borderRadius: scale(12),
                backgroundColor: c.accent,
              }}
              accessibilityRole="button"
              accessibilityLabel="Close schedule saved confirmation"
            >
              <Text style={{ color: c.bg, fontFamily: fonts.bold }}>Done</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}
