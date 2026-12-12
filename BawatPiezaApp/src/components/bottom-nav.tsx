import { DeviceEventEmitter, Pressable, StyleSheet, Text, View } from 'react-native';
import React from 'react';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../theme';
import { apiFetch } from '../lib/api';
import { supabase } from '../lib/supabase';
import { QuickOverridesModal } from './quick-overrides-modal';
import { VoiceCommandButton } from './VoiceCommandButton';
import { usePowerOverride } from '../hooks/use-power-override';
import { useAppTour } from '../hooks/use-app-tour';
import {
  DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
  loadConfiguredDashboardZones,
} from './home-dashboard/dashboard-scene-config';
import { resolveSite } from './home-dashboard/room-kind';
import type {
  VoicePowerMode,
  VoicePowerSource,
  VoiceRoomAction,
  VoiceRoomTarget,
} from '../utils/voiceCommandParser';

const HUB_STORAGE_KEY = 'bawatpieza_hub_id';

function normalizeHubId(hubId: string): string {
  return hubId.trim().replace(/[:-]/g, '').toLowerCase();
}

/**
 * BottomNav — four destinations with a raised center Quick Overrides action.
 * Theme-aware (light/dark) with Poppins labels.
 */

type IconName = keyof typeof Ionicons.glyphMap;

type NavItem = {
  label: string;
  href: string;
  icon: IconName;
  activeIcon: IconName;
};

// Order matters: [left items…] center action [right items…]
const LEFT: NavItem[] = [
  { label: 'Home', href: '/home', icon: 'home-outline', activeIcon: 'home' },
  { label: 'Power', href: '/pages/power-management', icon: 'power-outline', activeIcon: 'power' },
];
const RIGHT: NavItem[] = [
  { label: 'Reports', href: '/pages/reports', icon: 'bar-chart-outline', activeIcon: 'bar-chart' },
  { label: 'Profile', href: '/pages/profile', icon: 'person-outline', activeIcon: 'person' },
];
const CENTER = { label: 'Quick overrides' };

/** Power-mode colors drive active tabs and the raised Quick Overrides action. */
const ORANGE = '#F97316';
const ORANGE_DEEP = '#EA580C';
const GRID_GREEN = '#16A34A';
const GRID_GREEN_DARK = '#15803D';
const SHUTDOWN_RED_DARK = '#B91C1C';

export function BottomNav({ hasDevice }: { hasDevice: boolean | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const { colors: c, fonts: f } = useTheme();
  const {
    usingGrid,
    override,
    setOverride,
    setAvailablePowerFallback,
    voiceRoomControl,
    roomRelayStates,
    runWithAllocationInterlock,
    sendRoomRelayCommand,
  } = usePowerOverride();
  const { registerTarget, unregisterTarget } = useAppTour();
  const insets = useSafeAreaInsets();
  const [showOverrides, setShowOverrides] = React.useState(false);
  const [configuredVoiceRooms, setConfiguredVoiceRooms] = React.useState<VoiceRoomTarget[]>([]);
  const navRef = React.useRef<View>(null);

  const ensureVoiceHubAccess = React.useCallback(async () => {
    if (hasDevice !== true) {
      throw new Error('Connect a hub or accept a shared-hub invitation before using voice controls.');
    }

    const [hubId, sessionResult] = await Promise.all([
      AsyncStorage.getItem(HUB_STORAGE_KEY),
      supabase.auth.getSession(),
    ]);
    if (sessionResult.error) throw sessionResult.error;
    const accessToken = sessionResult.data.session?.access_token;
    if (!accessToken) throw new Error('Sign in to use voice controls.');
    if (!hubId) throw new Error('The active hub is unavailable. Reconnect your hub to continue.');

    const response = await apiFetch('/accounts/device-access', {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeoutMs: 8_000,
      cacheTtlMs: 0,
    });
    if (!response.ok) {
      throw new Error(`Could not verify hub access (${response.status}).`);
    }
    const access = (await response.json()) as {
      access_granted?: unknown;
      hub_id?: unknown;
    };
    if (
      access.access_granted !== true ||
      typeof access.hub_id !== 'string' ||
      normalizeHubId(access.hub_id) !== normalizeHubId(hubId)
    ) {
      throw new Error('You do not have access to this hub. Connect your own hub or accept a shared-user invitation.');
    }
  }, [hasDevice]);

  React.useEffect(() => {
    registerTarget('nav', navRef);
    return () => unregisterTarget('nav');
  }, [registerTarget, unregisterTarget]);

  React.useEffect(() => {
    let active = true;
    const refreshConfiguredRooms = async () => {
      try {
        const zones = await loadConfiguredDashboardZones();
        if (!active) return;
        setConfiguredVoiceRooms(
          zones
            .filter((zone) => zone.channel !== undefined)
            .map((zone) => ({
              id: zone.id,
              name: zone.name,
              channel: zone.channel,
              placeType: resolveSite(zone.name, zone.site).kind,
            })),
        );
      } catch (error) {
        console.error('[voice-command] failed to load configured rooms', error);
      }
    };
    const subscription = DeviceEventEmitter.addListener(
      DASHBOARD_SCENE_CONFIGURATION_CHANGED_EVENT,
      () => void refreshConfiguredRooms(),
    );
    void refreshConfiguredRooms();
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  const voiceRooms = React.useMemo(() => {
    const registeredRooms = voiceRoomControl?.rooms ?? [];
    const registeredIds = new Set(registeredRooms.map((room) => room.id));
    const withLiveRelayState = (room: VoiceRoomTarget) => {
      const isOn = room.channel === undefined ? undefined : roomRelayStates[room.channel];
      return isOn === undefined ? room : { ...room, isOn };
    };
    return [
      ...registeredRooms.map(withLiveRelayState),
      ...configuredVoiceRooms
        .filter((room) => !registeredIds.has(room.id))
        .map(withLiveRelayState),
    ];
  }, [configuredVoiceRooms, roomRelayStates, voiceRoomControl]);

  const handleVoiceRoomSelection = React.useCallback(
    async (roomId: string, action: VoiceRoomAction) => {
      await ensureVoiceHubAccess();
      const registeredRoom = voiceRoomControl?.rooms.some(
        (room) => room.id === roomId,
      );
      if (registeredRoom && voiceRoomControl) {
        if (action === 'turn_on') {
          await voiceRoomControl.turnOnRoom(roomId);
        } else {
          await voiceRoomControl.turnOffRoom(roomId);
        }
        return;
      }

      const room = configuredVoiceRooms.find((item) => item.id === roomId);
      const channel = room?.channel;
      if (channel === undefined) {
        throw new Error('That configured room is no longer available.');
      }

      const applyRelayCommand = async () => {
        await sendRoomRelayCommand(channel, action === 'turn_on');
      };

      if (action === 'turn_off') {
        await runWithAllocationInterlock(
          'turning off a room bulb',
          applyRelayCommand,
        );
      } else {
        await applyRelayCommand();
      }
    },
    [
      configuredVoiceRooms,
      ensureVoiceHubAccess,
      runWithAllocationInterlock,
      sendRoomRelayCommand,
      voiceRoomControl,
    ],
  );

  const handleVoiceRoomsSelection = React.useCallback(
    async (roomIds: readonly string[]) => {
      await ensureVoiceHubAccess();
      await Promise.all(
        roomIds.map((roomId) => handleVoiceRoomSelection(roomId, 'turn_on')),
      );
    },
    [ensureVoiceHubAccess, handleVoiceRoomSelection],
  );

  const handleVoicePowerMode = React.useCallback(
    async (mode: VoicePowerMode) => {
      await ensureVoiceHubAccess();
      await setOverride(mode);
    },
    [ensureVoiceHubAccess, setOverride],
  );

  const handleVoiceAvailablePower = React.useCallback(
    async (excludedSources: readonly VoicePowerSource[]) => {
      await ensureVoiceHubAccess();
      await setAvailablePowerFallback(excludedSources);
    },
    [ensureVoiceHubAccess, setAvailablePowerFallback],
  );

  const isActive = (href: string) =>
    href === '/home'
      ? pathname === '/home'
      : pathname === href || pathname.startsWith(`${href}/`);
  const shutdownActive = override === 'shutdown';
  const activeColor = shutdownActive ? c.danger : usingGrid ? GRID_GREEN : ORANGE;
  const centerShadow = shutdownActive
    ? SHUTDOWN_RED_DARK
    : usingGrid
      ? GRID_GREEN_DARK
      : ORANGE_DEEP;

  const renderItem = ({ label, href, icon, activeIcon }: NavItem) => {
    const active = isActive(href);
    return (
      <Pressable
        key={href}
        onPress={() => {
          if (!isActive(href)) {
            router.replace(href as Href);
          }
        }}
        style={styles.item}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityLabel={label}
      >
        <Ionicons name={active ? activeIcon : icon} size={22} color={active ? activeColor : c.muted} />
        <Text
          numberOfLines={2}
          style={[styles.label, { color: active ? activeColor : c.muted, fontFamily: active ? f.bold : f.medium }]}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View
        ref={navRef}
        style={[
          styles.wrap,
          {
            bottom: 0,
            paddingTop: 4,
            paddingBottom: Math.max(insets.bottom - 1, 6),
            backgroundColor: c.tabBar,
            borderTopColor: c.line,
          },
        ]}
      >
        {LEFT.map(renderItem)}

        {hasDevice === true && (
          <Pressable
            onPress={() => setShowOverrides(true)}
            style={({ pressed }) => [
              styles.centerBtn,
              {
                borderColor: c.tabBar,
                backgroundColor: activeColor,
                shadowColor: centerShadow,
              },
              pressed && styles.centerBtnPressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={CENTER.label}
          >
            <Ionicons name="flash" size={26} color="#FFFFFF" />
          </Pressable>
        )}

        {RIGHT.map(renderItem)}
        <QuickOverridesModal
          visible={showOverrides && hasDevice === true}
          onClose={() => setShowOverrides(false)}
        />
      </View>

      {hasDevice === true && (
        <VoiceCommandButton
          c={c}
          bottomOffset={Math.max(insets.bottom + 56, 64)}
          ensureHubAccess={ensureVoiceHubAccess}
          onSelectPowerMode={handleVoicePowerMode}
          onSelectAvailablePower={handleVoiceAvailablePower}
          rooms={voiceRooms}
          onSelectRoom={handleVoiceRoomSelection}
          onSelectRooms={handleVoiceRoomsSelection}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    borderTopWidth: 1,
    paddingTop: 2,
    paddingBottom: 2,
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: -4 },
    elevation: 12,
  },
  item: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    flex: 1,
    paddingVertical: 2,
  },
  label: {
    fontSize: 8,
    textAlign: 'center',
  },
  centerBtn: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: '#F97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -34,
    borderWidth: 4,
    shadowColor: '#EA580C',
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  centerBtnPressed: { transform: [{ scale: 0.94 }], opacity: 0.9 },
});