import { fonts, useTheme, type ThemeColors } from '../../theme';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { AppText as Text } from '../../components/app-text';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ScreenShell } from '../../components/screen-shell';
import { TileLoader } from '../../components/tile-loader';
import { ContentCard } from '../../components/content-card';
import { useUiAlert } from '../../components/ui-alert';
import {
  notifyDeviceAccessChanged,
  refreshSharedDeviceAccess,
} from '../../components/device-status-banner';
import {
  InviteResponseModal,
  type InviteResponseAction,
  type InviteResponseStage,
} from '../../components/invite-response-modal';
import { supabase } from '../../lib/supabase';
import { apiFetch, describeApiBase } from '../../lib/api';
import { describeApiFailure } from '../../lib/network';
import { decideSystemAllocationAccessRequest } from '../../features/system-allocation/allocation-api';

/**
 * Shared Users (account tab). Three related jobs:
 *  1. Load THIS user's profile and accepted shared accounts — the screen calls
 *     `GET /accounts?shared=1`, which also provides device-owner and avatar data.
 *  2. "Invite user by email" is INLINE (no modal): the search bar at the top
 *     realtime-filters existing active accounts (`GET /accounts/invitable`)
 *     as you type -> tapping Invite on a row calls POST /accounts/invite,
 *     which creates a pending share invite and notifies the invitee in-app.
 *  3. Pending invites render in their own cards with Accept / Decline
 *     (received) and a "Pending" status list (sent); accepting makes this
 *     user a shared user of the inviter — the person then appears in the list.
 *
 * The Owner / Shared tabs distinguish connected device owners from users who
 * only have shared access. Search and invite controls follow the tabs.
 */

type Account = {
  id: string;
  email?: string | null;
  firstname?: string | null;
  lastname?: string | null;
  name?: string | null;
  avatar_url?: string | null;
  role?: string | null;
  status?: string | null;
  is_device_owner?: boolean;
  is_current_user?: boolean;
  /** When the invite was accepted — shown as "Shared since …". */
  shared_since?: string | null;
  hub_id?: string | null;
  allocation_access_status?: 'pending' | 'approved' | 'rejected' | 'not_requested' | 'not_shared';
  allocation_access_request_id?: string | null;
  schedule_allocation_access_status?: 'pending' | 'approved' | 'rejected' | 'not_requested' | 'not_shared';
  schedule_allocation_access_request_id?: string | null;
};

type Invite = {
  id: string;
  status: string;
  created_at: string;
  counterpart: { id: string; name: string; email: string | null };
};

/** Realtime match: does this user's name or email contain `q` (case-insensitive)? */
function matchesQuery(q: string, name: string, email?: string | null): boolean {
  if (!q) return true;
  return name.toLowerCase().includes(q) || (email ?? '').toLowerCase().includes(q);
}

/** Display name for a candidate/account row. */
function displayNameOf(u: Account): string {
  return u.name || [u.firstname, u.lastname].filter(Boolean).join(' ') || u.email || 'Unnamed';
}

/** The Owner tab is based on an actual device pairing, not the global role. */
type RoleTab = 'owner' | 'shared';

function isDeviceOwner(account: Account): boolean {
  return account.is_device_owner === true;
}

function roleLabel(account: Account): string {
  return isDeviceOwner(account) ? 'Owner' : 'Shared';
}

export default function AccountsScreen() {
  const router = useRouter();
  const showUiAlert = useUiAlert();
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const LINE = c.line;
  const WHITE = c.onAccent;
  const OK = c.ok;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [currentUserAccount, setCurrentUserAccount] = useState<Account | null>(null);
  const [failedAvatarUrls, setFailedAvatarUrls] = useState<Set<string>>(() => new Set());
  const [receivedInvites, setReceivedInvites] = useState<Invite[]>([]);
  const [sentInvites, setSentInvites] = useState<Invite[]>([]);
  const [canInvite, setCanInvite] = useState(false);
  const [activeHubId, setActiveHubId] = useState<string | null>(null);
  // Share-QR status is still refreshed by `load`; the QR itself now lives on /pages/hub-access.
  const [, setShareQrActive] = useState(false);
  const [, setShareQrStatusError] = useState<string | null>(null);
  const [, setShareQrToken] = useState<string | null>(null);

  // User-search results are loaded once and filtered locally as the user types.
  // Only device owners can invite; searching is available to every account.
  const [invitable, setInvitable] = useState<Account[]>([]);
  const [invitableLoading, setInvitableLoading] = useState(false);
  const [invitableError, setInvitableError] = useState<string | null>(null);
  const [invitingId, setInvitingId] = useState<string | null>(null);
  const [inviteSentMessage, setInviteSentMessage] = useState<string | null>(null);
  const [revokingAllocationAccessId, setRevokingAllocationAccessId] = useState<string | null>(null);

  // Accept / decline busy state (invite id currently in flight).
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [inviteDialog, setInviteDialog] = useState<{
    invite: Invite;
    action: InviteResponseAction;
    stage: InviteResponseStage;
    message?: string;
  } | null>(null);
  const loadInProgress = useRef(false);

  // Single realtime search — filters the shared list AND user-search results
  // below it, client-side on every keystroke.
  const [query, setQuery] = useState('');
  // Role tab under the list: 'owner' (admin role) or 'shared' (staff role).
  const [roleTab, setRoleTab] = useState<RoleTab>('shared');

  /** Bearer token for the Express API, or null when signed out. */
  const getToken = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, []);

  const load = useCallback(async (background = false) => {
    if (loadInProgress.current) return;
    loadInProgress.current = true;
    if (!background) setLoading(true);
    setError(null);
    if (!background) setInvitableLoading(true);
    setInvitableError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!authData.user) throw new Error('Not signed in');
      const user = authData.user;
      const metadata = user.user_metadata ?? {};
      const { data: ownProfile, error: ownProfileError } = await supabase
        .from('user_accounts')
        .select('firstname, middlename, lastname, email, avatar_url, role')
        .eq('id', user.id)
        .maybeSingle();
      if (ownProfileError) {
        console.warn('[accounts] Could not load the current user profile:', ownProfileError.message);
      }
      const firstName = ownProfile?.firstname
        || (typeof metadata.firstname === 'string' ? metadata.firstname : '')
        || (typeof metadata.given_name === 'string' ? metadata.given_name : '');
      const middleName = ownProfile?.middlename
        || (typeof metadata.middlename === 'string' ? metadata.middlename : '');
      const lastName = ownProfile?.lastname
        || (typeof metadata.lastname === 'string' ? metadata.lastname : '')
        || (typeof metadata.family_name === 'string' ? metadata.family_name : '');
      const profileName = [firstName, middleName, lastName].filter(Boolean).join(' ')
        || (typeof metadata.full_name === 'string' ? metadata.full_name : '')
        || (typeof metadata.name === 'string' ? metadata.name : '')
        || user.email
        || 'Your account';
      const profileAvatar = ownProfile?.avatar_url
        || (typeof metadata.avatar_url === 'string' ? metadata.avatar_url : '')
        || (typeof metadata.picture === 'string' ? metadata.picture : '')
        || null;

      // Accepted shared users (?shared=1) + invite context (received + sent)
      // + invitable candidates, all in parallel so the inline invite search
      // works without opening any popup.
      const auth = { headers: { Authorization: `Bearer ${token}` } };
      const deviceAccessPromise = apiFetch('/accounts/device-access', {
        ...auth,
        cacheTtlMs: 0,
      })
        .then(async (response) => {
          if (!response.ok) {
            throw new Error(`Device access request failed (${response.status}).`);
          }
          const accessJson = (await response.json().catch(() => null)) as {
            can_invite?: boolean;
            hub_id?: string | null;
          } | null;
          const ownerAccess = accessJson?.can_invite === true;
          const hubId = accessJson?.hub_id ?? null;
          setCanInvite(ownerAccess);
          setActiveHubId(hubId);
          if (!ownerAccess || !hubId) {
            setShareQrActive(false);
            setShareQrToken(null);
            setShareQrStatusError(null);
          } else if (!background) {
            try {
              const qrResponse = await apiFetch(
                `/accounts/share-qr?hubId=${encodeURIComponent(hubId)}`,
                auth,
              );
              const qrJson = (await qrResponse.json().catch(() => null)) as {
                active?: boolean;
                message?: string;
              } | null;
              if (!qrResponse.ok) {
                throw new Error(qrJson?.message || `Backend responded ${qrResponse.status}`);
              }
              setShareQrActive(qrJson?.active === true);
              if (!qrJson?.active) setShareQrToken(null);
              setShareQrStatusError(null);
            } catch (qrError) {
              console.warn('[accounts] Could not load share QR status:', qrError);
              setShareQrStatusError(
                describeApiFailure(qrError, 'Could not check the current QR code status.'),
              );
            }
          }
          return { ownerAccess, hubId };
        })
        .catch((deviceAccessError) => {
          console.warn('[accounts] Could not load device access:', deviceAccessError);
          setCanInvite(false);
          setActiveHubId(null);
          setShareQrActive(false);
          setShareQrToken(null);
          return { ownerAccess: false, hubId: null };
        });
      const [accountsResult, invitesResult, invitableResult] = await Promise.allSettled([
        apiFetch('/accounts?shared=1', { ...auth, cacheTtlMs: 0 }),
        apiFetch('/accounts/invites', auth),
        apiFetch('/accounts/invitable', auth),
      ]);
      if (accountsResult.status === 'fulfilled') {
        const res = accountsResult.value;
        const json = (await res.json().catch(() => null)) as (
          | { accounts?: Account[]; message?: string }
          | Account[]
          | null
        );
        if (res.ok) {
          setAccounts(Array.isArray(json) ? json : (json?.accounts ?? []));
        } else {
          const message = !Array.isArray(json) && json?.message;
          setError(message || `Backend responded ${res.status}`);
        }
      } else {
        setError(describeApiFailure(accountsResult.reason, 'Failed to load shared accounts'));
      }

      if (invitesResult.status === 'fulfilled' && invitesResult.value.ok) {
        const invitesRes = invitesResult.value;
        const invJson = (await invitesRes.json().catch(() => null)) as {
          received?: Invite[];
          sent?: Invite[];
        } | null;
        setReceivedInvites(invJson?.received ?? []);
        setSentInvites(invJson?.sent ?? []);
      } else {
        console.warn(
          '[accounts] Could not refresh invitations:',
          invitesResult.status === 'rejected'
            ? invitesResult.reason
            : `Backend responded ${invitesResult.value.status}`,
        );
      }
      // A failed invites call is non-fatal: the member list still renders.

      if (invitableResult.status === 'fulfilled') {
        const invitableRes = invitableResult.value;
        const invJson = (await invitableRes.json().catch(() => null)) as {
          accounts?: Account[];
          message?: string;
        } | null;
        if (!invitableRes.ok) {
          setInvitable([]);
          setInvitableError(invJson?.message || `User search failed (${invitableRes.status}).`);
        } else {
          setInvitable(invJson?.accounts ?? []);
        }
      } else {
        setInvitable([]);
        setInvitableError(describeApiFailure(invitableResult.reason, 'User search failed.'));
      }

      const deviceAccess = await deviceAccessPromise;
      setCurrentUserAccount({
        id: user.id,
        email: ownProfile?.email ?? user.email ?? null,
        firstname: firstName,
        lastname: lastName,
        name: profileName,
        avatar_url: profileAvatar,
        role: ownProfile?.role ?? (typeof metadata.role === 'string' ? metadata.role : null),
        is_device_owner: deviceAccess.ownerAccess,
        is_current_user: true,
        hub_id: deviceAccess.hubId,
      });
    } catch (e) {
      setError(describeApiFailure(e, 'Failed to load accounts'));
    } finally {
      if (!background) {
        setLoading(false);
        setInvitableLoading(false);
      }
      loadInProgress.current = false;
    }
  }, [getToken]);

  useEffect(() => {
    // Deferred past the mount commit: `load` flips `loading` and the rule
    // react-hooks/set-state-in-effect forbids doing that synchronously
    // inside the effect body. A 0 ms timer keeps first paint identical
    // (loading starts as `true`) while satisfying the linter.
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const interval = setInterval(() => void load(true), 15_000);
    return () => clearInterval(interval);
  }, [load]);

  /** Invite one account inline — triggered by the Invite button on its row. */
  const inviteUser = useCallback(
    async (invitee: Account) => {
      if (!canInvite) {
        showUiAlert('Device required', 'Only users who own a paired device can invite shared users.');
        return;
      }
      setInvitingId(invitee.id);
      try {
        const token = await getToken();
        if (!token) throw new Error('Not signed in');
        const res = await apiFetch('/accounts/invite', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ inviteeId: invitee.id }),
        });
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        if (!res.ok) throw new Error(json?.message || `Backend responded ${res.status}`);
        setInviteSentMessage(
          json?.message ?? `${displayNameOf(invitee)} will be notified about your invitation.`,
        );
        await load();
      } catch (e) {
        showUiAlert('Could not invite', describeApiFailure(e, 'Something went wrong.'));
      } finally {
        setInvitingId(null);
      }
    },
    [canInvite, getToken, load, showUiAlert],
  );

  const revokeAllocationAccess = useCallback(
    async (account: Account, allocationType: 'system' | 'schedule') => {
      const isSystemAccess = allocationType === 'system';
      const requestId = isSystemAccess
        ? account.allocation_access_request_id
        : account.schedule_allocation_access_request_id;
      const status = isSystemAccess
        ? account.allocation_access_status
        : account.schedule_allocation_access_status;
      if (
        !account.hub_id ||
        !requestId ||
        status !== 'approved'
      ) {
        return;
      }
      const actionId = `${account.id}:${allocationType}`;
      setRevokingAllocationAccessId(actionId);
      try {
        await decideSystemAllocationAccessRequest(
          account.hub_id,
          requestId,
          'revoke',
          allocationType,
        );
        setAccounts((current) =>
          current.map((item) =>
            item.id === account.id
              ? isSystemAccess
                ? { ...item, allocation_access_status: 'rejected' }
                : { ...item, schedule_allocation_access_status: 'rejected' }
              : item,
          ),
        );
        void load(true);
        showUiAlert(
          `${isSystemAccess ? 'System' : 'Schedule'} allocation access removed`,
          `${displayNameOf(account)} can no longer manage ${isSystemAccess ? 'System Allocation' : 'Schedule Allocation'}.`,
        );
      } catch (revokeError) {
        showUiAlert(
          'Could not remove access',
          describeApiFailure(revokeError, 'Please check your connection and try again.'),
        );
      } finally {
        setRevokingAllocationAccessId(null);
      }
    },
    [load, showUiAlert],
  );

  const confirmRevokeAllocationAccess = useCallback(
    (account: Account, allocationType: 'system' | 'schedule') => {
      const featureName =
        allocationType === 'system' ? 'System Allocation' : 'Schedule Allocation';
      showUiAlert(
        'Remove allocation access?',
        `${displayNameOf(account)} will no longer be able to manage ${featureName}.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove access',
            style: 'destructive',
            onPress: () => void revokeAllocationAccess(account, allocationType),
          },
        ],
      );
    },
    [revokeAllocationAccess, showUiAlert],
  );

  /** Accepts or declines an invite received by this user. */
  const respondToInvite = useCallback(
    async (invite: Invite, action: 'accept' | 'decline') => {
      setRespondingId(invite.id);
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
        const res = await apiFetch(`/accounts/invites/${invite.id}/${action}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        if (!res.ok) throw new Error(json?.message || `Backend responded ${res.status}`);
        setReceivedInvites((current) => current.filter((pending) => pending.id !== invite.id));
        DeviceEventEmitter.emit('bawatpieza:refresh-notifications');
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
            console.warn('[accounts] Could not immediately load shared device access:', accessError);
          });
          void load();
          setInviteDialog((current) =>
            current
              ? {
                  ...current,
                  stage: 'success',
                  message: 'Invitation accepted. Continue to your device while it connects.',
                }
              : current,
          );
          return;
        }
        await load();
        setInviteDialog((current) =>
          current
            ? {
                ...current,
                stage: 'success',
                message: json?.message ?? 'Your response has been saved.',
              }
            : current,
        );
      } catch (e) {
        setInviteDialog((current) =>
          current
            ? { ...current, stage: 'error', message: describeApiFailure(e, 'Something went wrong.') }
            : current,
        );
      } finally {
        setRespondingId(null);
      }
    },
    [getToken, load],
  );

  const confirmInviteResponse = useCallback(
    (invite: Invite, action: 'accept' | 'decline') => {
      setInviteDialog({ invite, action, stage: 'confirm' });
    },
    [],
  );
  /**
   * Realtime filtering: computed on every keystroke against the data already
   * in memory — no network round trip, so results update as you type.
   * Both queries match the user's name OR the email they signed up with.
   */
  const allAccounts = useMemo(() => {
    if (!currentUserAccount) return accounts;
    const apiSelf = accounts.find((account) => account.id === currentUserAccount.id);
    const self = {
      ...apiSelf,
      ...currentUserAccount,
      name: currentUserAccount.name || apiSelf?.name,
      avatar_url: currentUserAccount.avatar_url || apiSelf?.avatar_url,
      is_current_user: true,
    };
    return [self, ...accounts.filter((account) => account.id !== self.id)];
  }, [accounts, currentUserAccount]);
  const roleAccounts = useMemo(() => {
    const filtered = allAccounts.filter((account) => roleTab === 'owner'
      ? isDeviceOwner(account)
      : !isDeviceOwner(account));
    return filtered.sort((a, b) => Number(b.is_current_user) - Number(a.is_current_user));
  }, [allAccounts, roleTab]);
  const visibleAccounts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roleAccounts.filter((account) =>
      q ? matchesQuery(q, displayNameOf(account), account.email) : true,
    );
  }, [query, roleAccounts]);

  /** Invite results: invitable users realtime-filtered by the SAME search
   * bar, email-first (matchesQuery covers name too). Only while typing. */
  const inviteResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return invitable.filter((u) => matchesQuery(q, displayNameOf(u), u.email)).slice(0, 8);
  }, [invitable, query]);

  /** Pending invites this user sent — visible until accepted or declined. */
  const pendingSent = useMemo(
    () => sentInvites.filter((i) => i.status === 'pending'),
    [sentInvites],
  );

  if (loading) {
    return (
      <ScreenShell title="Shared Users" showBack scroll={false}>
        <View style={styles.loaderScreen}>
          <TileLoader label="Loading shared users" size="md" />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell title="Shared Users" showBack onRefresh={() => load(true)}>
      {/* Search sits at the very top. Results float over the content below. */}
      {!error && (
        <View style={styles.searchWrap}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={18} color={MUTED} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search users by name or email..."
              placeholderTextColor={MUTED}
              style={styles.searchInput}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              accessibilityLabel="Search users by name or email"
            />
            {query.length > 0 && (
              <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={18} color={MUTED} />
              </Pressable>
            )}
          </View>
          {/* Suggestions overlap the list instead of pushing it down. */}
          {query.trim().length > 0 && (
            <View style={styles.searchDropdown}>
              <View style={styles.dropdownHeader}>
                <Text style={styles.dropdownSub}>{canInvite ? 'Invite user' : 'Search users'}</Text>
                <Text style={styles.dropdownTitle}>
                  {invitableLoading
                    ? 'Searching users...'
                    : invitableError
                      ? 'Could not search users'
                      : inviteResults.length > 0
                        ? canInvite
                          ? `${inviteResults.length} user${inviteResults.length === 1 ? '' : 's'} found — tap Invite`
                          : `${inviteResults.length} matching user${inviteResults.length === 1 ? '' : 's'} found`
                        : `No user matches "${query.trim()}"`}
                </Text>
              </View>
              {!canInvite && (
                <View style={styles.inlineStateWrap}>
                  <Text style={[styles.inlineStateText, { color: MUTED }]}>
                    You can search users here. Only users with a paired device can send invites.
                  </Text>
                </View>
              )}
              {invitableLoading ? (
                <View style={styles.inlineStateWrap}>
                  <ActivityIndicator size="small" color={PRUSSIAN} />
                  <Text style={[styles.inlineStateText, { color: MUTED }]}>Searching users...</Text>
                </View>
              ) : invitableError ? (
                <View style={styles.inlineStateWrap}>
                  <Text style={[styles.inlineStateText, { color: MUTED }]}>{invitableError}</Text>
                </View>
              ) : inviteResults.length === 0 ? (
                <View style={styles.inlineStateWrap}>
                  <Text style={[styles.inlineStateText, { color: MUTED }]}>
                    Try part of a name or the exact email they used to sign up.
                  </Text>
                </View>
              ) : (
                inviteResults.map((u, i) => {
                  const displayName = displayNameOf(u);
                  const busy = invitingId === u.id;
                  return (
                    <View
                      key={u.id}
                      style={[styles.row, i === inviteResults.length - 1 ? styles.rowLast : null]}
                    >
                      <View style={styles.avatar}>
                        <Text style={styles.avatarText}>{displayName.charAt(0).toUpperCase()}</Text>
                      </View>
                      <View style={styles.rowText}>
                        <Text style={styles.rowName} numberOfLines={1}>{displayName}</Text>
                        {u.email ? <Text style={styles.rowSub} numberOfLines={1}>{u.email}</Text> : null}
                      </View>
                      {canInvite && (
                        <Pressable
                          disabled={invitingId !== null}
                          onPress={() => inviteUser(u)}
                          style={({ pressed }) => [
                            styles.actionBtn,
                            { backgroundColor: PRUSSIAN },
                            pressed && { opacity: 0.7 },
                          ]}
                          accessibilityLabel={`Invite ${u.email ?? displayName}`}
                        >
                          {busy ? (
                            <ActivityIndicator size="small" color={WHITE} />
                          ) : (
                            <Text style={styles.actionBtnText}>Invite</Text>
                          )}
                        </Pressable>
                      )}
                    </View>
                  );
                })
              )}
            </View>
          )}
        </View>
      )}

      {/* Role access: Shared / Owner segmented control with live counts. */}
      {!error && (
        <View style={styles.segment} accessibilityRole="tablist" accessibilityLabel="Filter by role">
          {(['shared', 'owner'] as RoleTab[]).map((tab) => {
            const active = roleTab === tab;
            const count = allAccounts.filter((a) =>
              tab === 'owner' ? isDeviceOwner(a) : !isDeviceOwner(a),
            ).length;
            return (
              <Pressable
                key={tab}
                onPress={() => setRoleTab(tab)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${tab === 'owner' ? 'Owner' : 'Shared'} tab, ${count} users`}
                style={[styles.segmentItem, active && styles.segmentItemActive]}
              >
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                  {tab === 'owner' ? 'Owner' : 'Shared'}
                </Text>
                <View style={[styles.segmentCount, active && styles.segmentCountActive]}>
                  <Text style={[styles.segmentCountText, active && styles.segmentCountTextActive]}>
                    {count}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Hub access is a single card. The QR code lives on its own page. */}
      {!error && (canInvite || !activeHubId) && (
        <Pressable
          onPress={() => router.push('/pages/hub-access' as never)}
          style={({ pressed }) => [styles.hubCard, pressed && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel={
            canInvite
              ? 'Open hub access to share your hub QR code'
              : 'Open hub access to scan a hub QR code'
          }
        >
          <View style={styles.hubIconWrap}>
            <Ionicons name="qr-code-outline" size={18} color={c.text} />
          </View>
          <View style={styles.hubCardBody}>
            <Text style={styles.hubCardTitle}>
              {canInvite ? 'Share your hub' : 'Connect to a hub'}
            </Text>
            <Text style={styles.hubCardSub}>
              {canInvite
                ? 'Create, show or revoke your QR code'
                : 'Scan an owner’s QR code to connect'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={17} color={MUTED} />
        </Pressable>
      )}

      {/* Invites sent by this user that nobody has answered yet. */}
      {!error && pendingSent.length > 0 && (
        <View>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Pending invites</Text>
            <Text style={styles.sectionMeta}>
              {`${pendingSent.length} waiting for a response`}
            </Text>
          </View>
          <View style={styles.panel}>
            {pendingSent.map((invite, i) => (
              <View
                key={invite.id}
                style={[styles.row, i === pendingSent.length - 1 ? styles.rowLast : null]}
              >
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>
                    {(invite.counterpart.name || '?').charAt(0).toUpperCase()}
                  </Text>
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowName} numberOfLines={1}>{invite.counterpart.name}</Text>
                  {invite.counterpart.email ? (
                    <Text style={styles.rowSub} numberOfLines={1}>{invite.counterpart.email}</Text>
                  ) : null}
                  <Text style={styles.rowSince}>Invited — waiting for them to accept</Text>
                </View>
                <View style={styles.pendingChip}>
                  <View style={styles.pendingDot} />
                  <Text style={styles.pendingChipText}>Pending</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* Invites this user received — Accept / Decline. */}
      {receivedInvites.length > 0 && (
        <View>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Invites for you</Text>
            <Text style={styles.sectionMeta}>
              {`${receivedInvites.length} access invite${receivedInvites.length === 1 ? '' : 's'}`}
            </Text>
          </View>
          <View style={styles.panel}>
            {receivedInvites.map((invite, i) => (
              <View
                key={invite.id}
                style={[styles.row, i === receivedInvites.length - 1 ? styles.rowLast : null]}
              >
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>
                    {invite.counterpart.name.charAt(0).toUpperCase()}
                  </Text>
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowName} numberOfLines={1}>{invite.counterpart.name}</Text>
                  <Text style={styles.rowSub} numberOfLines={2}>
                    {invite.counterpart.email ?? 'wants to share their account with you'}
                  </Text>
                </View>
                <Pressable
                  disabled={respondingId === invite.id}
                  onPress={() => confirmInviteResponse(invite, 'accept')}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    { backgroundColor: OK },
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  {respondingId === invite.id ? (
                    <ActivityIndicator size="small" color={WHITE} />
                  ) : (
                    <Text style={styles.actionBtnText}>Accept</Text>
                  )}
                </Pressable>
                <Pressable
                  disabled={respondingId === invite.id}
                  onPress={() => confirmInviteResponse(invite, 'decline')}
                  style={({ pressed }) => [
                    styles.actionBtnOutline,
                    { borderColor: c.danger },
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  <Text style={[styles.actionBtnOutlineText, { color: c.danger }]}>Decline</Text>
                </Pressable>
              </View>
            ))}
          </View>
        </View>
      )}

      {error ? (
        <ContentCard eyebrow="Error">
          <Text style={styles.errorText}>{error}</Text>
          <Text style={styles.hint}>
            Start the backend in BawatPiezaMobileApp/backend (port 4000), keep this phone on
            the same Wi-Fi as that PC, and allow port 4000 through its firewall
            (npm run allow-lan-api). Right now the app is calling {describeApiBase()}.
          </Text>
        </ContentCard>
      ) : allAccounts.length === 0 ? (
        <ContentCard eyebrow="Shared users" title="No shared users yet">
          <Text style={styles.hint}>
            Only people who accepted your invite appear here. Search their email above and tap Invite on their row — you will see them as a shared user as soon as they accept.
          </Text>
        </ContentCard>
      ) : visibleAccounts.length === 0 ? (
        <ContentCard eyebrow="No matches" title="No user found">
          <Text style={styles.hint}>
            Nothing matches “{query.trim()}” in the {roleTab === 'owner' ? 'Owner' : 'Shared'} tab.
            Try part of a name or the email address they used to sign up.
          </Text>
        </ContentCard>
      ) : (
        <View>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              {roleTab === 'owner' ? 'Owners' : 'Shared users'}
            </Text>
            <Text style={styles.sectionMeta}>
              {query.trim()
                ? `${visibleAccounts.length} of ${roleAccounts.length} ${roleTab === 'owner' ? 'owner' : 'shared user'}${roleAccounts.length === 1 ? '' : 's'}`
                : `${visibleAccounts.length} ${roleTab === 'owner' ? 'owner' : 'shared user'}${visibleAccounts.length === 1 ? '' : 's'}`}
            </Text>
          </View>
          {visibleAccounts.map((a, i) => {
            const displayName = displayNameOf(a);
            const avatarUrl = a.avatar_url;
            const owner = isDeviceOwner(a);
            const accessRows = [
              {
                type: 'system' as const,
                label: 'System allocation',
                status: a.allocation_access_status,
                requestId: a.allocation_access_request_id,
              },
              {
                type: 'schedule' as const,
                label: 'Schedule allocation',
                status: a.schedule_allocation_access_status,
                requestId: a.schedule_allocation_access_request_id,
              },
            ];
            const grantedAllocationCount = accessRows.filter(
              (access) => access.status === 'approved',
            ).length;
            const shownAccessRows = accessRows.filter(
              (access) =>
                !a.is_current_user &&
                (canInvite || (access.status !== undefined && access.status !== 'not_shared')),
            );
            return (
              <View key={a.id ?? i} style={styles.userCard}>
                <View style={styles.userTop}>
                  {avatarUrl && !failedAvatarUrls.has(avatarUrl) ? (
                    <Image
                      source={{ uri: avatarUrl }}
                      style={[styles.avatar, styles.avatarImage]}
                      onError={() => {
                        setFailedAvatarUrls((previous) => new Set(previous).add(avatarUrl));
                      }}
                    />
                  ) : (
                    <View style={styles.avatar}>
                      <Text style={styles.avatarText}>{displayName.charAt(0).toUpperCase()}</Text>
                    </View>
                  )}
                  <View style={styles.userInfo}>
                    <Text style={styles.rowName} numberOfLines={1}>{displayName}</Text>
                    {a.email ? <Text style={styles.rowSub} numberOfLines={1}>{a.email}</Text> : null}
                    <Text style={styles.rowSince}>
                      {a.is_current_user
                        ? 'Your account'
                        : a.shared_since
                          ? `Shared since ${new Date(a.shared_since).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })}`
                          : 'Accepted shared user'}
                    </Text>
                  </View>
                  <View style={[styles.sharedChip, owner && styles.ownerChip]}>
                    <View style={[styles.sharedDot, owner && styles.ownerDot]} />
                    <Text style={[styles.sharedChipText, owner && styles.ownerChipText]}>
                      {roleLabel(a)}
                    </Text>
                  </View>
                </View>

                {(grantedAllocationCount > 0 || shownAccessRows.length > 0) && (
                  <View style={styles.accessBlock}>
                    <View style={styles.accessHeader}>
                      <Text style={styles.accessTitle}>Allocation access</Text>
                      {grantedAllocationCount > 0 && (
                        <View style={styles.allocationAccessSummary}>
                          <Ionicons name="checkmark-circle" size={13} color={c.ok} />
                          <Text style={styles.allocationAccessSummaryText}>
                            {grantedAllocationCount} of 2 allocation permissions granted
                          </Text>
                        </View>
                      )}
                    </View>
                    {shownAccessRows.map((access) => {
                      const accessLabel =
                        access.status === 'approved'
                          ? 'Granted'
                          : access.status === 'pending'
                            ? 'Pending'
                            : access.status === 'rejected'
                              ? 'Not granted'
                              : access.status === 'not_requested'
                                ? 'Not requested'
                                : access.status === 'not_shared'
                                  ? 'No device access'
                                  : 'Unavailable';
                      const actionId = `${a.id}:${access.type}`;
                      return (
                        <View key={access.type} style={styles.accessRow}>
                          <Text style={styles.allocationAccessLabel}>{access.label}</Text>
                          <View style={styles.accessRowRight}>
                            <View
                              style={[
                                styles.allocationAccessChip,
                                access.status === 'approved' && styles.allocationAccessGranted,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.allocationAccessChipText,
                                  access.status === 'approved' && styles.allocationAccessGrantedText,
                                ]}
                              >
                                {accessLabel}
                              </Text>
                            </View>
                            {access.status === 'approved' && access.requestId && a.hub_id ? (
                              <Pressable
                                disabled={revokingAllocationAccessId !== null}
                                onPress={() => confirmRevokeAllocationAccess(a, access.type)}
                                style={({ pressed }) => [
                                  styles.removeAllocationAccessButton,
                                  pressed && { opacity: 0.7 },
                                  revokingAllocationAccessId !== null && { opacity: 0.6 },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`Remove ${access.label.toLowerCase()} access for ${displayName}`}
                              >
                                {revokingAllocationAccessId === actionId ? (
                                  <ActivityIndicator size="small" color={c.danger} />
                                ) : (
                                  <Text style={styles.removeAllocationAccessText}>Remove</Text>
                                )}
                              </Pressable>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      {inviteDialog && (
        <InviteResponseModal
          visible
          inviterName={inviteDialog.invite.counterpart.name}
          action={inviteDialog.action}
          stage={inviteDialog.stage}
          message={inviteDialog.message}
          onCancel={() => {
            if (inviteDialog.stage !== 'processing') setInviteDialog(null);
          }}
          onConfirm={() => void respondToInvite(inviteDialog.invite, inviteDialog.action)}
          onContinue={() => {
            const shouldOpenHome = inviteDialog.action === 'accept' && inviteDialog.stage === 'success';
            setInviteDialog(null);
            if (shouldOpenHome) router.replace('/home');
          }}
        />
      )}

      {inviteSentMessage && (
        <Modal
          visible
          transparent
          animationType="fade"
          statusBarTranslucent
          onRequestClose={() => setInviteSentMessage(null)}
        >
          <View style={styles.successModalOverlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => setInviteSentMessage(null)}
              accessibilityRole="button"
              accessibilityLabel="Close invitation sent dialog"
            />
            <View style={[styles.successModalCard, { backgroundColor: c.surface, borderColor: LINE }]}>
              <View style={[styles.successModalIcon, { backgroundColor: `${OK}18` }]}>
                <Ionicons name="checkmark-circle-outline" size={32} color={OK} />
              </View>
              <Text style={[styles.successModalTitle, { color: c.text }]}>Invite sent</Text>
              <Text style={[styles.successModalMessage, { color: MUTED }]}>
                {inviteSentMessage}
              </Text>
              <Pressable
                onPress={() => setInviteSentMessage(null)}
                style={({ pressed }) => [
                  styles.successModalButton,
                  { backgroundColor: PRUSSIAN },
                  pressed && { opacity: 0.75 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Close invitation sent dialog"
              >
                <Text style={[styles.successModalButtonText, { color: WHITE }]}>Done</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      )}

    </ScreenShell>
  );
}

const makeStyles = (c: ThemeColors) => {
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const LINE = c.line;
  const BUTTER = c.butter;
  const DANGER = c.danger;
  const WHITE = c.onAccent;
  const softShadow = {
    shadowColor: '#000000',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  } as const;
  return StyleSheet.create({
  loaderScreen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { color: DANGER, fontSize: 14, fontWeight: '700', fontFamily: fonts.bold, marginBottom: 8 },
  hint: { color: MUTED, fontSize: 12, lineHeight: 18 },

  // ── Search ───────────────────────────────────────────────────────────────
  // Wrapper lets the suggestion popup overlay the content below the input.
  searchWrap: { position: 'relative', zIndex: 20, elevation: 20, marginBottom: 14 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 14,
    minHeight: 50,
    ...softShadow,
  },
  searchInput: {
    flex: 1,
    color: c.text,
    fontSize: 14,
    fontFamily: fonts.medium,
    marginLeft: 10,
    paddingVertical: 0,
  },
  searchDropdown: {
    position: 'absolute',
    top: 58,
    left: 0,
    right: 0,
    zIndex: 21,
    elevation: 21,
    backgroundColor: c.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 4,
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  dropdownHeader: { marginBottom: 4 },
  dropdownSub: { color: MUTED, fontSize: 11, fontFamily: fonts.semibold, textAlign: 'left' },
  dropdownTitle: { color: c.text, fontSize: 13, fontFamily: fonts.extrabold, marginTop: 2, textAlign: 'left' },

  // ── Role segmented control ───────────────────────────────────────────────
  segment: {
    flexDirection: 'row',
    backgroundColor: c.surfaceMuted,
    borderRadius: 16,
    padding: 4,
    marginBottom: 14,
  },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 10,
  },
  segmentItemActive: { backgroundColor: PRUSSIAN },
  segmentText: { color: MUTED, fontSize: 13, fontFamily: fonts.extrabold },
  segmentTextActive: { color: WHITE },
  segmentCount: {
    minWidth: 22,
    alignItems: 'center',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: 'rgba(128, 128, 128, 0.18)',
  },
  segmentCountActive: { backgroundColor: 'rgba(255, 255, 255, 0.22)' },
  segmentCountText: { color: MUTED, fontSize: 11, fontFamily: fonts.extrabold },
  segmentCountTextActive: { color: WHITE },

  // ── Hub access card ──────────────────────────────────────────────────────
  hubCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginBottom: 8,
    minHeight: 62,
  },
  hubIconWrap: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(249, 115, 22, 0.12)',
    marginRight: 10,
  },
  hubCardBody: { flex: 1, minWidth: 0 },
  hubCardTitle: { color: c.text, fontSize: 12, fontFamily: fonts.extrabold },
  hubCardSub: { color: MUTED, fontSize: 10, marginTop: 2 },

  // ── Sections & panels ────────────────────────────────────────────────────
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  sectionTitle: { color: c.text, fontSize: 16, fontFamily: fonts.extrabold },
  sectionMeta: { color: MUTED, fontSize: 12, fontFamily: fonts.medium },
  panel: {
    backgroundColor: c.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 14,
    paddingVertical: 4,
    marginBottom: 20,
    ...softShadow,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    gap: 10,
  },
  rowLast: { borderBottomWidth: 0 },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: BUTTER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: {
    borderWidth: 1,
    borderColor: LINE,
  },
  avatarText: { color: PRUSSIAN, fontSize: 17, fontWeight: '900', fontFamily: fonts.extrabold },
  rowText: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  rowName: { color: c.text, fontSize: 14, fontWeight: '800', fontFamily: fonts.extrabold, textAlign: 'left' },
  rowSub: { color: MUTED, fontSize: 12, marginTop: 1, textAlign: 'left' },
  rowSince: { color: MUTED, fontSize: 11, marginTop: 3, opacity: 0.85, textAlign: 'left' },

  // ── User cards ───────────────────────────────────────────────────────────
  userCard: {
    backgroundColor: c.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 12,
    ...softShadow,
  },
  userTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  userInfo: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  accessBlock: {
    marginTop: 12,
    borderRadius: 14,
    backgroundColor: c.surfaceMuted,
    padding: 12,
    gap: 8,
  },
  accessHeader: { gap: 3, alignItems: 'flex-start' },
  accessTitle: { color: c.text, fontSize: 12, fontFamily: fonts.extrabold, textAlign: 'left' },
  accessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  accessRowRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },

  sharedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(22, 163, 74, 0.14)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  sharedDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.ok },
  sharedChipText: { color: c.ok, fontSize: 11, fontWeight: '800', fontFamily: fonts.extrabold },
  ownerChip: { backgroundColor: 'rgba(246, 196, 69, 0.20)' },
  ownerDot: { backgroundColor: BUTTER },
  ownerChipText: { color: PRUSSIAN },

  actionBtn: {
    minWidth: 64,
    borderRadius: 11,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnText: { color: WHITE, fontSize: 12, fontWeight: '800', fontFamily: fonts.extrabold },
  actionBtnOutline: {
    minWidth: 64,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: LINE,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnOutlineText: { color: MUTED, fontSize: 12, fontWeight: '700', fontFamily: fonts.bold },
  inlineStateWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    gap: 8,
  },
  inlineStateText: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  pendingChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(246, 196, 69, 0.20)',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  pendingDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: BUTTER },
  pendingChipText: { color: PRUSSIAN, fontSize: 11, fontWeight: '800', fontFamily: fonts.extrabold },
  allocationAccessSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  allocationAccessSummaryText: {
    color: c.ok,
    fontSize: 11,
    fontFamily: fonts.bold,
  },
  allocationAccessLabel: { color: MUTED, fontSize: 12, fontFamily: fonts.semibold, textAlign: 'left' },
  allocationAccessChip: {
    borderRadius: 999,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  allocationAccessChipText: { color: MUTED, fontSize: 11, fontFamily: fonts.bold },
  allocationAccessGranted: { backgroundColor: 'rgba(22, 163, 74, 0.14)', borderColor: 'transparent' },
  allocationAccessGrantedText: { color: c.ok },
  removeAllocationAccessButton: { paddingHorizontal: 5, paddingVertical: 3 },
  removeAllocationAccessText: { color: DANGER, fontSize: 11, fontFamily: fonts.extrabold },

  // ── Invite-sent dialog ───────────────────────────────────────────────────
  successModalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.48)',
  },
  successModalCard: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    borderRadius: 22,
    borderWidth: 1,
    padding: 22,
    elevation: 12,
    shadowColor: '#000000',
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  successModalIcon: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  successModalTitle: { fontSize: 18, fontFamily: fonts.extrabold, textAlign: 'center' },
  successModalMessage: {
    fontSize: 13,
    fontFamily: fonts.medium,
    lineHeight: 19,
    marginTop: 7,
    textAlign: 'center',
  },
  successModalButton: {
    minWidth: 130,
    alignItems: 'center',
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 11,
    marginTop: 18,
  },
  successModalButtonText: { fontSize: 13, fontFamily: fonts.extrabold },
  });
};