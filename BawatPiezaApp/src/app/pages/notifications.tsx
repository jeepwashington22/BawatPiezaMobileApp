  import { useCallback, useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter, Pressable, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppText as Text } from '../../components/app-text';
import { useUiAlert } from '../../components/ui-alert';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { ScreenShell } from '../../components/screen-shell';
import { TileLoader } from '../../components/tile-loader';
import { ContentCard } from '../../components/content-card';
import {
  notifyDeviceAccessChanged,
  refreshSharedDeviceAccess,
} from '../../components/device-status-banner';
import {
  InviteResponseModal,
  type InviteResponseAction,
  type InviteResponseStage,
} from '../../components/invite-response-modal';
import { useAuth } from '../../hooks/use-auth';
import { supabase } from '../../lib/supabase';
import { apiFetch } from '../../lib/api';
import { describeApiFailure } from '../../lib/network';
import {
  getLocalNotifications,
  markLocalNotificationsRead,
  mergeLocalNotifications,
} from '../../lib/local-notifications';
import {
  decideSystemAllocationAccessRequest,
  type AllocationType,
} from '../../features/system-allocation/allocation-api';
import { fonts, useTheme, type ThemeColors } from '../../theme';

/**
 * Notifications page — the full in-app feed behind the bell.
 *
 * Data comes from `GET /notifications` (newest first, with an `unread`
 * count). Invite rows (`type === 'share_invite'`, `reference_id` = the
 * `share_invites` id) carry inline Accept / Decline buttons that hit
 * `POST /accounts/invites/:id/accept|decline` — the same handshake the
 * Shared Users screen uses.
 *
 * Where the invited-user notification lives: `POST /accounts/invite`
 * (backend `routes/accounts.ts`) inserts a `notifications` row addressed to
 * the INVITEE with `type='share_invite'` + `reference_id=<invite id>`. The
 * inviter instead gets `share_accepted` / `share_declined` once the invitee
 * responds. So the person who was invited is the one who sees the
 * `share_invite` row — here and in the bell dropdown.
 */
type Tone = 'danger' | 'warning' | 'notice' | 'success';

type Item = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  payload?: Record<string, unknown> | null;
  time: string;
  tone: Tone;
  icon: keyof typeof Ionicons.glyphMap;
  refId: string | null;
  read: boolean;
};

type ApiNotification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  payload?: Record<string, unknown> | null;
  reference_id: string | null;
  read_at: string | null;
  created_at: string;
};

type NotificationCache = {
  notifications: ApiNotification[];
  unread: number;
  cachedAt: string;
};

const NOTIFICATION_CACHE_PREFIX = 'bawatpieza:notifications:';

function mapNotifications(notifications: ApiNotification[]): Item[] {
  return notifications.map((n) => {
    const mapped = toneForType(n.type);
    return {
      id: n.id, kind: n.type, title: n.title, detail: n.body ?? '',
      payload: n.payload,
      time: timeAgo(n.created_at), tone: mapped.tone, icon: mapped.icon,
      refId: n.reference_id, read: n.read_at !== null,
    };
  });
}

function toneForType(type: string): { icon: keyof typeof Ionicons.glyphMap; tone: Tone } {
  switch (type) {
    case 'app_announcement':
      return { icon: 'megaphone-outline', tone: 'notice' };
    case 'share_invite':
      return { icon: 'person-add-outline', tone: 'notice' };
    case 'share_accepted':
      return { icon: 'people-outline', tone: 'success' };
    case 'share_declined':
      return { icon: 'close-circle-outline', tone: 'warning' };
    case 'device_access_changed':
      return { icon: 'link-outline', tone: 'warning' };
    case 'system_allocation_access_revoked':
    case 'schedule_allocation_access_revoked':
      return { icon: 'people-outline', tone: 'warning' };
    case 'battery_full':
      return { icon: 'battery-full-outline', tone: 'success' };
    case 'battery_usable':
      return { icon: 'battery-half-outline', tone: 'success' };
    case 'battery_low':
      return { icon: 'battery-dead-outline', tone: 'warning' };
    case 'hub_offline':
      return { icon: 'cloud-offline-outline', tone: 'danger' };
    case 'hub_online':
      return { icon: 'cloud-done-outline', tone: 'success' };
    case 'power_mode_changed':
      return { icon: 'flash-outline', tone: 'notice' };
    case 'system_allocation_battery_insufficient':
      return { icon: 'battery-dead-outline', tone: 'warning' };
    case 'system_allocation_started':
      return { icon: 'time-outline', tone: 'notice' };
    case 'system_allocation_ended':
      return { icon: 'checkmark-circle-outline', tone: 'success' };
    case 'schedule_allocation_started':
      return { icon: 'play-circle-outline', tone: 'success' };
    case 'schedule_allocation_ended':
      return { icon: 'checkmark-circle-outline', tone: 'success' };
    case 'schedule_allocation_changed':
      return { icon: 'calendar-outline', tone: 'notice' };
    case 'schedule_power_unavailable':
      return { icon: 'battery-dead-outline', tone: 'danger' };
    case 'system_allocation_access_request':
    case 'schedule_allocation_access_request':
      return { icon: 'people-outline', tone: 'notice' };
    case 'smoke_detected':
      return { icon: 'warning-outline', tone: 'danger' };
    case 'short_circuit_detected':
      return { icon: 'flash-off', tone: 'danger' };
    default:
      return { icon: 'notifications-outline', tone: 'notice' };
  }
}

function isAllocationAccessRequestKind(kind: string): boolean {
  return (
    kind === 'system_allocation_access_request' ||
    kind === 'schedule_allocation_access_request'
  );
}

function isScheduleAccessRequest(item: Item): boolean {
  return (
    item.kind === 'schedule_allocation_access_request' ||
    item.payload?.allocationType === 'schedule'
  );
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'Yesterday';
  return `${d} days ago`;
}

const PALETTE: Record<Tone, { background: string; icon: string; label: string }> = {
  danger: { background: '#FCE4E4', icon: '#D14343', label: 'Emergency' },
  warning: { background: '#FCEDE4', icon: '#F06421', label: 'Warning' },
  notice: { background: '#FFF3DE', icon: '#F5A313', label: 'Update' },
  success: { background: '#E5F5E5', icon: '#16A34A', label: 'Success' },
};

export default function NotificationsScreen() {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const router = useRouter();
  const showUiAlert = useUiAlert();

  const { session } = useAuth();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [allocationRequestActionId, setAllocationRequestActionId] = useState<string | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [inviteDialog, setInviteDialog] = useState<{
    item: Item;
    action: InviteResponseAction;
    stage: InviteResponseStage;
    message?: string;
  } | null>(null);

  /** Bearer token for the Express API, or null when signed out. */
  const getToken = useCallback(async () => {
    if (session?.access_token) return session.access_token;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, [session]);

  /* Initial loading is handled by the database-first `load` callback below. */
  /*
    useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const token = session?.access_token ?? (await supabase.auth.getSession()).data.session?.access_token;
        if (!token) throw new Error('Not signed in');
        const res = await apiFetch('/notifications', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = (await res.json().catch(() => null)) as {
          notifications?: {
            id: string; type: string; title: string; body: string | null;
            reference_id: string | null; read_at: string | null; created_at: string;
          }[];
          unread?: number; message?: string;
        } | null;
        if (!res.ok) throw new Error(json?.message || `Backend responded ${res.status}`);
        if (cancelled) return;
        setItems(
          (json?.notifications ?? []).map((n) => {
            const mapped = toneForType(n.type);
            return {
              id: n.id, kind: n.type, title: n.title, detail: n.body ?? '',
              time: timeAgo(n.created_at), tone: mapped.tone, icon: mapped.icon,
              refId: n.reference_id, read: n.read_at !== null,
            };
          }),
        );
        setUnread(json?.unread ?? 0);
      } catch (e) {
        if (!cancelled) setError(describeApiFailure(e, 'Failed to load notifications'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.access_token]);
  */

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const cacheKey = session?.user?.id ? `${NOTIFICATION_CACHE_PREFIX}${session.user.id}` : null;
    let hasCachedFeed = false;
    if (cacheKey) {
      try {
        const cachedValue = await AsyncStorage.getItem(cacheKey);
        if (cachedValue) {
          const cached = JSON.parse(cachedValue) as NotificationCache;
          if (Array.isArray(cached.notifications)) {
            hasCachedFeed = true;
            const nonInviteNotifications = cached.notifications.filter(
              (notification) => notification.type !== 'share_invite',
            );
            setItems(mapNotifications(nonInviteNotifications));
            setUnread(nonInviteNotifications.filter((notification) => notification.read_at === null).length);
            setLoading(false);
          }
        }
      } catch {
        // A corrupt or unavailable cache must not block the live request.
      }
    }
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const res = await apiFetch('/notifications', { timeoutMs: 8_000, silent: true,
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json().catch(() => null)) as {
        notifications?: ApiNotification[];
        unread?: number; message?: string;
      } | null;
      if (!res.ok) throw new Error(json?.message || `Backend responded ${res.status}`);
      const invitesRes = await apiFetch('/accounts/invites', {
        timeoutMs: 8_000,
        silent: true,
        headers: { Authorization: `Bearer ${token}` },
      });
      const invitesJson = invitesRes.ok
        ? (await invitesRes.json().catch(() => null)) as {
            received?: { id: string }[];
          } | null
        : null;
      const pendingInviteIds = new Set((invitesJson?.received ?? []).map((invite) => invite.id));
      const serverNotifications = invitesRes.ok
        ? (json?.notifications ?? []).filter(
            (notification) =>
              notification.type !== 'share_invite' ||
              (notification.reference_id !== null && pendingInviteIds.has(notification.reference_id)),
          )
        : (json?.notifications ?? []);
      const notifications = cacheKey && session?.user?.id
        ? await mergeLocalNotifications(session.user.id, serverNotifications)
        : serverNotifications;
      setItems(mapNotifications(notifications));
      setUnread(notifications.filter((notification) => notification.read_at === null).length);
      if (cacheKey) {
        try {
          await AsyncStorage.setItem(cacheKey, JSON.stringify({
            notifications,
            unread: notifications.filter((notification) => notification.read_at === null).length,
            cachedAt: new Date().toISOString(),
          } satisfies NotificationCache));
        } catch (cacheError) {
          console.warn('[notifications] Could not update local cache:', cacheError);
        }
      }
    } catch (e) {
      if (cacheKey) {
        try {
          const cachedValue = await AsyncStorage.getItem(cacheKey);
          if (cachedValue) {
            const cached = JSON.parse(cachedValue) as NotificationCache;
            if (Array.isArray(cached.notifications)) {
              const cachedNotifications = cached.notifications.filter(
                (notification) => notification.type !== 'share_invite',
              );
              const mergedNotifications = session?.user?.id
                ? await mergeLocalNotifications(session.user.id, cachedNotifications)
                : cachedNotifications;
              setItems(mapNotifications(mergedNotifications));
              setUnread(mergedNotifications.filter((notification) => notification.read_at === null).length);
              setError('Showing cached notifications. We could not check for new updates.');
              return;
            }
          }
        } catch {
          // A corrupt or unavailable cache must not hide the original error.
        }
      }
      if (session?.user?.id) {
        try {
          const localNotifications = await getLocalNotifications(session.user.id);
          if (localNotifications.length) {
            setItems(mapNotifications(localNotifications));
            setUnread(localNotifications.filter((notification) => notification.read_at === null).length);
            setError('Showing saved notifications. We could not check for new updates.');
            return;
          }
        } catch (localError) {
          console.warn('[notifications] Could not load saved local notifications:', localError);
        }
      }
      if (!hasCachedFeed) {
        setError(describeApiFailure(e, 'Failed to load notifications'));
      }
    } finally {
      setLoading(false);
    }
  }, [getToken, session?.user?.id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      'bawatpieza:refresh-notifications',
      () => void load(),
    );
    return () => subscription.remove();
  }, [load]);

  const invites = useMemo(() => items.filter((i) => i.kind === 'share_invite'), [items]);
  const allocationRequests = useMemo(
    () =>
      items.filter(
        (item) =>
          isAllocationAccessRequestKind(item.kind) &&
          item.payload?.status !== 'approved' &&
          item.payload?.status !== 'rejected',
      ),
    [items],
  );
  const systemAllocationRequests = useMemo(
    () => allocationRequests.filter((item) => !isScheduleAccessRequest(item)),
    [allocationRequests],
  );
  const scheduleAllocationRequests = useMemo(
    () => allocationRequests.filter(isScheduleAccessRequest),
    [allocationRequests],
  );
  const others = useMemo(
    () =>
      items.filter(
        (item) =>
          item.kind !== 'share_invite' &&
          (!isAllocationAccessRequestKind(item.kind) ||
            item.payload?.status === 'approved' ||
            item.payload?.status === 'rejected'),
      ),
    [items],
  );

  async function respond(item: Item, action: 'accept' | 'decline') {
    if (!item.refId || respondingId) return;
    setRespondingId(item.refId);
    setInviteDialog((current) =>
      current
        ? {
            ...current,
            stage: 'processing',
            message: action === 'accept' ? 'Accepting invitation…' : 'Saving your response…',
          }
        : current,
    );
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const res = await apiFetch(`/accounts/invites/${item.refId}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) throw new Error(json?.message || `Backend responded ${res.status}`);
      DeviceEventEmitter.emit('bawatpieza:refresh-notifications');
      setItems((current) => current.filter((notification) => notification.refId !== item.refId));
      setUnread((current) => Math.max(0, current - (item.read ? 0 : 1)));
      if (session?.user?.id) {
        try {
          await AsyncStorage.removeItem(`${NOTIFICATION_CACHE_PREFIX}${session.user.id}`);
        } catch (cacheError) {
          console.warn('[notifications] Could not clear answered invite from cache:', cacheError);
        }
      }
      if (action === 'accept') {
        notifyDeviceAccessChanged(null);
      }
      if (action === 'accept') {
        setInviteDialog((current) =>
          current
            ? { ...current, stage: 'processing', message: 'Connecting to the shared device…' }
            : current,
        );
        void refreshSharedDeviceAccess(token).catch((accessError) => {
          console.warn('[notifications] Shared device is still loading:', accessError);
        });
      }
      void load();
      setInviteDialog((current) =>
        current
          ? {
              ...current,
              stage: 'success',
              message:
                action === 'accept'
                  ? 'Invitation accepted. Continue to your device while it connects.'
                  : json?.message ?? 'Your response has been saved.',
            }
          : current,
      );
    } catch (e) {
      setInviteDialog((current) =>
        current
          ? { ...current, stage: 'error', message: describeApiFailure(e, 'Could not respond to the invite') }
          : current,
      );
    } finally {
      setRespondingId(null);
    }
  }

  async function reviewAllocationAccessRequest(
    item: Item,
    decision: 'approve' | 'reject',
  ) {
    const hubId = item.payload?.hubId;
    const allocationType: AllocationType =
      item.kind === 'schedule_allocation_access_request' ||
      item.payload?.allocationType === 'schedule'
        ? 'schedule'
        : 'system';
    const featureName =
      allocationType === 'system' ? 'System Allocation' : 'Schedule Allocation';
    if (!item.refId || typeof hubId !== 'string') {
      setError('This allocation access request is missing its hub details.');
      return;
    }
    if (allocationRequestActionId) return;
    setAllocationRequestActionId(item.refId);
    setError(null);
    try {
      await decideSystemAllocationAccessRequest(
        hubId,
        item.refId,
        decision,
        allocationType,
      );
      const requesterName =
        typeof item.payload?.requesterName === 'string'
          ? item.payload.requesterName
          : 'The shared user';
      showUiAlert(
        decision === 'approve' ? 'Access approved' : 'Request declined',
        decision === 'approve'
          ? `${requesterName} can now manage ${featureName}.`
          : `You declined ${requesterName}'s ${featureName} access request.`,
      );
      DeviceEventEmitter.emit('bawatpieza:refresh-notifications');
      await load();
    } catch (requestError) {
      setError(
        describeApiFailure(
          requestError,
          'Could not update the allocation access request',
        ),
      );
    } finally {
      setAllocationRequestActionId(null);
    }
  }

  function confirmResponse(item: Item, action: 'accept' | 'decline') {
    setInviteDialog({ item, action, stage: 'confirm' });
  }

  async function markAllRead() {
    if (unread === 0 || markingRead) return;
    setMarkingRead(true);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      await apiFetch('/notifications/read', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (session?.user?.id) await markLocalNotificationsRead(session.user.id);
      await load();
    } catch (e) {
      setError(describeApiFailure(e, 'Could not mark notifications as read'));
    } finally {
      setMarkingRead(false);
    }
  }

  return (
    <ScreenShell title="Notifications" showBack onRefresh={load}>
      {loading ? (
        <View style={styles.loaderWrap}>
          <TileLoader label="Loading notifications" size="md" />
        </View>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
      <ContentCard
        style={styles.notificationsCard}
        eyebrow="Inbox"
        title={
          unread > 0
            ? `${unread} unread of ${items.length}`
            : items.length > 0
              ? `${items.length} — all caught up`
              : 'No notifications yet'
        }
        action={unread > 0 ? (
          <Pressable
            onPress={() => void markAllRead()}
            disabled={markingRead}
            style={({ pressed }) => [styles.readAllBtn, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Mark all notifications as read"
          >
            <Text style={styles.readAllText}>{markingRead ? 'Marking...' : 'Mark all read'}</Text>
          </Pressable>
        ) : undefined}
      >
        {items.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Ionicons name="notifications-off-outline" size={28} color={c.muted} />
            <Text style={[styles.emptyText, { color: c.muted }]}>
              You are all caught up — invites and updates will appear here.
            </Text>
          </View>
        ) : (
          <>
            {invites.length > 0 && (
              <Text style={[styles.sectionLabel, { color: c.muted }]}>
                Shared-user invites ({invites.length})
              </Text>
            )}
            {invites.map((item) => (
              <NotifRow
                key={item.id}
                item={item}
                styles={styles}
                busy={respondingId === item.refId}
                disabled={respondingId !== null}
                onAccept={() => confirmResponse(item, 'accept')}
                onDecline={() => confirmResponse(item, 'decline')}
              />
            ))}
            {systemAllocationRequests.length > 0 && (
              <Text style={[styles.sectionLabel, { color: c.muted }]}>
                System Allocation access requests ({systemAllocationRequests.length})
              </Text>
            )}
            {systemAllocationRequests.map((item) => (
              <NotifRow
                key={item.id}
                item={item}
                styles={styles}
                busy={allocationRequestActionId === item.refId}
                disabled={allocationRequestActionId !== null}
                onApprove={() => void reviewAllocationAccessRequest(item, 'approve')}
                onReject={() => void reviewAllocationAccessRequest(item, 'reject')}
              />
            ))}
            {scheduleAllocationRequests.length > 0 && (
              <Text style={[styles.sectionLabel, { color: c.muted }]}>
                Schedule Allocation access requests ({scheduleAllocationRequests.length})
              </Text>
            )}
            {scheduleAllocationRequests.map((item) => (
              <NotifRow
                key={item.id}
                item={item}
                styles={styles}
                busy={allocationRequestActionId === item.refId}
                disabled={allocationRequestActionId !== null}
                onApprove={() => void reviewAllocationAccessRequest(item, 'approve')}
                onReject={() => void reviewAllocationAccessRequest(item, 'reject')}
              />
            ))}
            {others.length > 0 &&
              (invites.length > 0 ||
                systemAllocationRequests.length > 0 ||
                scheduleAllocationRequests.length > 0) && (
                <Text style={[styles.sectionLabel, { color: c.muted }]}>
                  Other updates
                </Text>
              )}
            {others.map((item) => (
              <NotifRow key={item.id} item={item} styles={styles} />
            ))}
          </>
        )}
      </ContentCard>
      {inviteDialog && (
        <InviteResponseModal
          visible
          inviterName={inviteDialog.item.title}
          action={inviteDialog.action}
          stage={inviteDialog.stage}
          message={inviteDialog.message}
          onCancel={() => {
            if (inviteDialog.stage !== 'processing') setInviteDialog(null);
          }}
          onConfirm={() => void respond(inviteDialog.item, inviteDialog.action)}
          onContinue={() => {
            const shouldOpenHome = inviteDialog.action === 'accept' && inviteDialog.stage === 'success';
            setInviteDialog(null);
            if (shouldOpenHome) router.replace('/home');
          }}
        />
      )}
    </ScreenShell>
  );
}

function NotifRow({
  item, styles, busy = false, disabled = false, onAccept, onDecline, onApprove, onReject,
}: {
  item: Item;
  styles: ReturnType<typeof makeStyles>;
  busy?: boolean;
  disabled?: boolean;
  onAccept?: () => void;
  onDecline?: () => void;
  onApprove?: () => void;
  onReject?: () => void;
}) {
  const palette = PALETTE[item.tone];
  const isInvite = item.kind === 'share_invite' && !!item.refId;
  return (
    <View style={[styles.row, { borderLeftColor: palette.icon }]}>
      <View style={[styles.icon, { backgroundColor: palette.background }]}>
        <Ionicons name={item.icon} size={20} color={palette.icon} />
      </View>
      <View style={styles.copy}>
        <View style={styles.titleLine}>
          <View style={styles.titleCopy}>
            <Text style={[styles.typeLabel, { color: palette.icon, fontFamily: fonts.bold }]}>
              {palette.label}
            </Text>
            <Text numberOfLines={2} style={styles.title}>{item.title}</Text>
          </View>
          {!item.read && <View style={styles.unreadDot} />}
        </View>
        {item.detail ? (
          <Text numberOfLines={3} style={styles.detail}>{item.detail}</Text>
        ) : null}
        <Text style={styles.time}>{item.time}</Text>
        {isInvite && onAccept && onDecline ? (
          <View style={styles.inviteActions}>
            <Pressable
              disabled={disabled}
              onPress={onAccept}
              style={({ pressed }) => [
                styles.inviteBtn, styles.inviteAccept,
                pressed && { opacity: 0.75 }, disabled && { opacity: 0.6 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Accept invite: ${item.title}`}
            >
              <Text style={styles.inviteAcceptText}>{busy ? 'Accepting...' : 'Accept'}</Text>
            </Pressable>
            <Pressable
              disabled={disabled}
              onPress={onDecline}
              style={({ pressed }) => [
                styles.inviteBtn, styles.inviteDecline,
                { borderColor: '#D14343' },
                pressed && { opacity: 0.75 }, disabled && { opacity: 0.6 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Decline invite: ${item.title}`}
            >
              <Text style={[styles.inviteDeclineText, { color: '#D14343' }]}>{busy ? 'Working...' : 'Decline'}</Text>
            </Pressable>
          </View>
        ) : null}
        {isAllocationAccessRequestKind(item.kind) && onApprove && onReject ? (
          <View style={styles.inviteActions}>
            <Pressable
              disabled={disabled}
              onPress={onApprove}
              style={({ pressed }) => [
                styles.inviteBtn, styles.inviteAccept,
                pressed && { opacity: 0.75 }, disabled && { opacity: 0.6 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Approve allocation access: ${item.title}`}
            >
              <Text style={styles.inviteAcceptText}>{busy ? 'Approving...' : 'Approve'}</Text>
            </Pressable>
            <Pressable
              disabled={disabled}
              onPress={onReject}
              style={({ pressed }) => [
                styles.inviteBtn, styles.inviteDecline,
                { borderColor: '#D14343' },
                pressed && { opacity: 0.75 }, disabled && { opacity: 0.6 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Reject allocation access: ${item.title}`}
            >
              <Text style={[styles.inviteDeclineText, { color: '#D14343' }]}>
                {busy ? 'Working...' : 'Reject'}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function makeStyles(c: ThemeColors) {
  return StyleSheet.create({
    loaderWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
    notificationsCard: { padding: 12, borderRadius: 14, marginBottom: 10 },
    hint: { color: c.muted, fontSize: 12, fontFamily: fonts.medium },
    errorText: { color: '#C33D3D', fontSize: 12, fontFamily: fonts.bold, marginBottom: 8 },
    readAllBtn: {
      alignSelf: 'flex-end', borderRadius: 999, backgroundColor: c.accentSoft,
      paddingHorizontal: 11, paddingVertical: 6, marginBottom: 2,
    },
    readAllText: { color: c.accent, fontSize: 12, fontFamily: fonts.bold },
    emptyWrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 20, gap: 6 },
    emptyText: { fontSize: 11, textAlign: 'center', fontFamily: fonts.medium, lineHeight: 16 },
    sectionLabel: {
      fontSize: 11, letterSpacing: 1, textTransform: 'uppercase',
      fontFamily: fonts.extrabold, marginTop: 7, marginBottom: 2,
    },
    row: {
      flexDirection: 'row',
      gap: 9,
      paddingVertical: 10,
      paddingLeft: 8,
      borderLeftWidth: 3,
      borderBottomWidth: 1,
      borderBottomColor: c.line,
    },
    icon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
    copy: { flex: 1 },
    titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    titleCopy: { flex: 1 },
    typeLabel: { fontSize: 10, lineHeight: 14, textTransform: 'uppercase', letterSpacing: 0.6 },
    title: { color: c.text, fontSize: 14, lineHeight: 19, fontFamily: fonts.extrabold },
    unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.orange },
    detail: { color: c.muted, fontSize: 13, lineHeight: 18, marginTop: 3, fontFamily: fonts.medium },
    time: { color: c.muted, fontSize: 11, marginTop: 4, fontFamily: fonts.medium, opacity: 0.85 },
    inviteActions: { flexDirection: 'row', gap: 6, marginTop: 7 },
    inviteBtn: {
      flex: 1, borderRadius: 8, paddingVertical: 7,
      alignItems: 'center', justifyContent: 'center',
    },
    inviteAccept: { backgroundColor: '#16A34A' },
    inviteAcceptText: { color: '#FFFFFF', fontSize: 12, fontFamily: fonts.extrabold },
    inviteDecline: { backgroundColor: 'transparent', borderWidth: 1, borderColor: c.line },
    inviteDeclineText: { color: c.muted, fontSize: 12, fontFamily: fonts.bold },
  });
}
