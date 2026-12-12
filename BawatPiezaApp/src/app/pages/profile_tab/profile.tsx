import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, DeviceEventEmitter, Image, Pressable, StyleSheet, Switch, View, Modal } from 'react-native';
import { AppText as Text } from '../../../components/app-text';
import { useUiAlert } from '../../../components/ui-alert';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useRouter, usePathname, useFocusEffect, type Href } from 'expo-router';
import { ScreenShell } from '../../../components/screen-shell';
import { TileLoader } from '../../../components/tile-loader';
import { supabase, signOut } from '../../../lib/supabase';
import { uploadAvatarImage } from '../../../lib/avatar-upload';
import { apiFetch } from '../../../lib/api';
import { useTheme, fonts, type ThemeColors } from '../../../theme';
import { useAppTour } from '../../../hooks/use-app-tour';
import { UTILITY_PROVIDER_CHANGED_EVENT } from '../../../lib/utility-providers';
import type { ImagePickerAsset } from 'expo-image-picker';

const MUTED = 'rgba(10, 42, 74, 0.62)';
const LINE = 'rgba(10, 42, 74, 0.1)';

type IconName = keyof typeof Ionicons.glyphMap;

type HubButton = {
  icon: IconName;
  label: string;
  sub: string;
  href: Href;
};

type HubSection = { title: string; items: HubButton[] };

type AccessSummary = {
  invited: number;
  pending: number;
};

const SECTIONS: HubSection[] = [
  {
    title: 'AUDIT TRAIL',
    items: [{ icon: 'flash-outline', label: 'History/Activity Log', sub: 'Action timestamps', href: '/pages/activity' as Href }],
  },
  {
    title: 'DEVICE MANAGEMENT',
    items: [
      { icon: 'wifi-outline', label: 'Connections', sub: 'Manage paired devices', href: '/pages/device' },
      { icon: 'people-outline', label: 'Manage Access', sub: 'Manage shared users and invites', href: '/pages/accounts' },
    ],
  },
  {
    title: 'UTILITY & RATES',
    items: [
      { icon: 'business-outline', label: 'Utility Provider', sub: 'Choose your local DU or cooperative', href: '/pages/profile_tab/utility-provider' },
    ],
  },
  {
    title: 'APP SETTINGS',
    items: [
      { icon: 'person-circle-outline', label: 'Profile', sub: 'Edit account', href: '/pages/edit-profile' },
      { icon: 'options-outline', label: 'Preferences', sub: 'Theme, text & notification sounds', href: '/pages/preferences' },
      { icon: 'information-circle-outline', label: 'About app', sub: 'Version, components & credits', href: '/pages/about' },
      { icon: 'help-circle-outline', label: 'FAQ', sub: 'Frequently asked questions', href: '/pages/faq' as Href },
    ],
  },
];

export default function ProfileScreen() {
  const { colors: c, fonts: f } = useTheme();
  const styles = makeStyles(c, f);
  const PRUSSIAN = c.accent;
  const BUTTER = c.butter;
  const MUTED = c.muted;
  const LINE = c.line;
  const DANGER = c.danger;
  const WHITE = c.onAccent;
  const OK = c.ok;
  const BAD = c.danger;
  const router = useRouter();
  const showUiAlert = useUiAlert();
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileRefreshKey, setProfileRefreshKey] = useState(0);
  const profileRefreshResolverRef = useRef<(() => void) | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [fullName, setFullName] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [activeUtilityRate, setActiveUtilityRate] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // Photo picked in the image picker, waiting for the user to confirm in the
  // save modal before it is uploaded.
  const [pendingImage, setPendingImage] = useState<ImagePickerAsset | null>(null);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [updatingTwoFactor, setUpdatingTwoFactor] = useState(false);
  const [accessSummary, setAccessSummary] = useState<AccessSummary | null>(null);
  const [publicHubId, setPublicHubId] = useState<string | null>(null);
  const { restartTour } = useAppTour();
  const pathname = usePathname();
  // Guards the replay action while we hop back to the dashboard, so a double
  // tap cannot start the tour twice.
  const replaying = useRef(false);

  /** Replay the quick tour on the dashboard, where all targets are mounted. */
  const handleReplayTour = () => {
    if (replaying.current) return;
    replaying.current = true;
    if (pathname === '/home' || pathname === '/') {
      restartTour();
    } else {
      restartTour();
      router.replace('/home');
    }
    replaying.current = false;
  };

  useEffect(() => {
    (async () => {
      try {
        const { data: userData, error: userErr } = await supabase.auth.getUser();
        if (userErr) throw userErr;
        setEmail(userData.user?.email ?? null);
        const metadataAvatar = userData.user?.user_metadata?.avatar_url
          || userData.user?.user_metadata?.picture
          || null;
        setAvatarUrl(metadataAvatar);
        setTwoFactorEnabled(userData.user?.user_metadata?.two_factor_enabled === true);
        setUserId(userData.user?.id ?? null);
        if (userData.user) {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData.session?.access_token;
          if (token) {
            void (async () => {
              try {
              const headers = { Authorization: `Bearer ${token}` };
              const [sharedResponse, invitesResponse] = await Promise.all([
                apiFetch('/accounts?shared=1', {
                  headers,
                  timeoutMs: 8_000,
                  cacheTtlMs: 0,
                  silent: true,
                }),
                apiFetch('/accounts/invites', {
                  headers,
                  timeoutMs: 8_000,
                  cacheTtlMs: 0,
                  silent: true,
                }),
              ]);
              if (sharedResponse.ok && invitesResponse.ok) {
                const sharedJson = (await sharedResponse.json()) as { accounts?: unknown[] };
                const invitesJson = (await invitesResponse.json()) as {
                  received?: { status?: string }[];
                  sent?: { status?: string }[];
                };
                const pendingReceived = (invitesJson.received ?? []).filter((invite) => invite.status === 'pending').length;
                const pendingSent = (invitesJson.sent ?? []).filter((invite) => invite.status === 'pending').length;
                setAccessSummary({
                  invited: sharedJson.accounts?.length ?? 0,
                  pending: pendingReceived + pendingSent,
                });
              }
              } catch {
                // Access counts are supplementary and must not delay the profile.
              }
            })();
          }
          const { data: rows, error: profErr } = await supabase
            .from('user_accounts')
            .select('firstname, lastname, role, utility_provider_code')
            .eq('id', userData.user.id)
            .maybeSingle();
          if (!profErr && rows) {
            setFullName(
              [rows.firstname, rows.lastname].filter(Boolean).join(' ') || null,
            );
            setRole(rows.role ?? null);
            const { data: provider, error: providerError } = await supabase
              .from('utility_providers')
              .select('rate_per_kwh')
              .eq('code', rows.utility_provider_code ?? 'MERALCO')
              .maybeSingle();
            if (providerError) {
              console.warn('[profile] failed to load active utility rate', providerError);
            }
            if (provider) setActiveUtilityRate(`₱${Number(provider.rate_per_kwh).toFixed(2)} / kWh`);
          }
        }
      } catch {
        // Non-fatal — hero falls back to placeholders.
      } finally {
        setLoading(false);
        profileRefreshResolverRef.current?.();
        profileRefreshResolverRef.current = null;
      }
    })();
  }, [profileRefreshKey]);

  useFocusEffect(useCallback(() => {
    if (!userId) return;
    let cancelled = false;

    void (async () => {
      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const token = sessionData.session?.access_token;
        if (!token) return;

        const response = await apiFetch('/accounts/device-access', {
          headers: { Authorization: `Bearer ${token}` },
          timeoutMs: 6_000,
        });
        if (!response.ok) {
          throw new Error(`Device access lookup failed (${response.status}).`);
        }
        const access = (await response.json()) as {
          access_granted?: boolean;
          hub_id?: string | null;
          can_unlink?: boolean;
        };
        if (cancelled) return;

        if (!access.access_granted || !access.hub_id || access.can_unlink !== true) {
          setPublicHubId(null);
          return;
        }

        setPublicHubId(access.hub_id);
      } catch (error) {
        console.warn('[profile] failed to load public hub access', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId]));

  const refreshProfile = () =>
    new Promise<void>((resolve) => {
      profileRefreshResolverRef.current = resolve;
      setProfileRefreshKey((key) => key + 1);
    });

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      UTILITY_PROVIDER_CHANGED_EVENT,
      (provider: { rate_per_kwh?: number }) => {
        if (typeof provider.rate_per_kwh === 'number') {
          setActiveUtilityRate(`₱${provider.rate_per_kwh.toFixed(2)} / kWh`);
        }
      },
    );
    return () => subscription.remove();
  }, []);

  const sections = SECTIONS.map((section) => ({
    ...section,
    items: section.items.map((item) =>
      item.label === 'Manage Access'
        ? {
            ...item,
            sub: accessSummary
              ? `${accessSummary.invited} invited · ${accessSummary.pending} pending`
              : item.sub,
          }
        : item,
    ),
  }));

  const handleTwoFactorToggle = async (enabled: boolean) => {
    const previous = twoFactorEnabled;
    setTwoFactorEnabled(enabled);
    setUpdatingTwoFactor(true);
    try {
      const { error } = await supabase.auth.updateUser({
        data: { two_factor_enabled: enabled },
      });
      if (error) throw error;
      showUiAlert(
        enabled ? 'Two-factor authentication enabled' : 'Two-factor authentication disabled',
        enabled
          ? `A one-time code will be sent to ${email ?? 'your email'} every time you sign in.`
          : 'Your password will be enough to sign in.',
      );
    } catch (error) {
      setTwoFactorEnabled(previous);
      showUiAlert('Could not update two-factor authentication', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setUpdatingTwoFactor(false);
    }
  };

  /** Opens the device photo library; the chosen photo is previewed in the save modal. */
  const handleAvatarPress = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showUiAlert('Permission needed', 'Allow photo library access to set a profile picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      setPendingImage(asset);
    } catch {
      showUiAlert('Error', 'Could not open the photo library. Please try again.');
    }
  };

  /** Uploads the confirmed photo to the "avatars" bucket and links it to the account. */
  const handleAvatarSave = async () => {
    if (!pendingImage || !userId) return;
    setUploadingAvatar(true);
    try {
      const url = await uploadAvatarImage(userId, pendingImage);
      const { error: profileAvatarError } = await supabase
        .from('user_accounts')
        .update({ avatar_url: url })
        .eq('id', userId);
      if (profileAvatarError) throw profileAvatarError;
      const { error: metaErr } = await supabase.auth.updateUser({ data: { avatar_url: url } });
      if (metaErr) throw metaErr;
      setAvatarUrl(url);
      setPendingImage(null);
      showUiAlert('Done', 'Profile picture updated.');
    } catch (e) {
      showUiAlert(
        'Upload failed',
        e instanceof Error
          ? `${e.message} (Make sure a public "avatars" storage bucket exists in Supabase.)`
          : 'Upload failed',
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleAvatarCancel = () => {
    if (!uploadingAvatar) setPendingImage(null);
  };

  const handleLogoutConfirm = async () => {
    try {
      // Session-based: clear the Supabase session completely (the AuthGate
      // then locks every protected link until the next successful login).
      await signOut();
      
      // Clear any cached user data
      setShowLogoutModal(false);
      
      // Redirect to login screen
      router.replace('../login');
    } catch (error) {
      showUiAlert('Error', 'Could not sign out. Please try again.');
      setShowLogoutModal(false);
    }
  };

  const handleLogoutCancel = () => {
    setShowLogoutModal(false);
  };

  if (loading) {
    return (
      <ScreenShell title="Profile" scroll={false}>
        <View style={styles.loaderScreen}>
          <TileLoader label="Loading profile" size="md" />
        </View>
      </ScreenShell>
    );
  }

  const displayName = fullName ?? email ?? 'Signed-in user';

  return (
    <ScreenShell title="Profile" onRefresh={refreshProfile}>
      <View style={styles.profileHeader}>
        <Pressable
          onPress={handleAvatarPress}
          disabled={uploadingAvatar}
          style={({ pressed }) => [pressed && !uploadingAvatar && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel="Change profile picture"
        >
          {avatarUrl ? (
            <Image source={{ uri: avatarUrl }} style={styles.profileAvatar} />
          ) : (
            <View style={styles.profileAvatarPlaceholder}>
              <Text style={styles.profileAvatarText}>{displayName.charAt(0).toUpperCase()}</Text>
            </View>
          )}
          <View style={styles.profileCameraBadge}>
            <Ionicons name={uploadingAvatar ? 'hourglass-outline' : 'camera-outline'} size={12} color={c.text} />
          </View>
        </Pressable>
        <Text style={styles.profileHeaderName}>{displayName}</Text>
        <Text style={styles.profileHeaderEmail}>{email ?? '—'}</Text>
      </View>

      {sections.map((section) => (
        <View key={section.title} style={styles.section}>
          <Text style={styles.sectionTitle}>{section.title}</Text>
          {section.items.map((b) => (
            <Pressable
              key={b.label}
              onPress={() => router.push(b.href)}
              style={({ pressed }) => [styles.hubBtn, pressed && { opacity: 0.7 }]}
              accessibilityRole="button"
              accessibilityLabel={b.label}
            >
              <View style={styles.hubIcon}>
                <Ionicons name={b.icon} size={18} color={c.text} />
              </View>
              <View style={styles.hubText}>
                <Text style={styles.hubLabel}>{b.label}</Text>
                <Text style={styles.hubSub}>{b.sub}</Text>
              </View>
              {b.label === 'Connection' ? (
                <View style={styles.onlineState}><View style={styles.onlineDot} /><Text style={styles.onlineText}>Online</Text></View>
              ) : b.label === 'Utility Provider' ? (
                <View style={styles.rateState}><Text style={styles.rateValue}>{activeUtilityRate ?? '—'}</Text><Text style={styles.rateActive}>ACTIVE</Text></View>
              ) : <Ionicons name="chevron-forward" size={17} color={MUTED} />}
            </Pressable>
          ))}
        </View>
      ))}

      {publicHubId ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>PUBLIC TRANSPARENCY</Text>
          <Pressable
            onPress={() => router.push('/pages/profile_tab/public-transparency')}
            style={({ pressed }) => [styles.hubBtn, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Manage public transparency link"
          >
            <View style={styles.hubIcon}>
              <Ionicons name="link-outline" size={18} color={c.text} />
            </View>
            <View style={styles.hubText}>
              <Text style={styles.hubLabel}>Public transparency link</Text>
              <Text style={styles.hubSub}>Generate or revoke your hub&apos;s public page</Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={MUTED} />
          </Pressable>
        </View>
      ) : null}

      {/* Quick tour replay — the same five-step walkthrough shown on first run. */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>HELP</Text>
        <Pressable
          onPress={handleReplayTour}
          style={({ pressed }) => [styles.hubBtn, pressed && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel="Replay the quick tour"
          accessibilityHint="Shows a five step walkthrough of the dashboard"
        >
          <View style={styles.hubIcon}>
            <Ionicons name="sparkles-outline" size={18} color={c.text} />
          </View>
          <View style={styles.hubText}>
            <Text style={styles.hubLabel}>Replay quick tour</Text>
            <Text style={styles.hubSub}>Take the 5-step dashboard walkthrough again</Text>
          </View>
          <Ionicons name="chevron-forward" size={17} color={MUTED} />
        </Pressable>
      </View>

      <Text style={styles.sectionTitle}>SECURITY</Text>
      <View style={styles.securityCard}>
        <View style={styles.hubIcon}>
          <Ionicons name="shield-checkmark-outline" size={18} color={c.orange} />
        </View>
        <View style={styles.securityText}>
          <Text style={styles.hubLabel}>Two-factor authentication</Text>
          <Text style={styles.hubSub}>Email a one-time code after password sign-in</Text>
        </View>
        <Switch
          value={twoFactorEnabled}
          onValueChange={handleTwoFactorToggle}
          disabled={updatingTwoFactor}
          trackColor={{ false: c.line, true: c.orange }}
          thumbColor="#FFFFFF"
          accessibilityLabel="Enable two-factor authentication"
        />
      </View>

      {/* Logout button */}
      <Pressable 
        style={({ pressed }) => [styles.logoutBtn, pressed && { opacity: 0.7 }]}
        onPress={() => setShowLogoutModal(true)}
        accessibilityRole="button"
        accessibilityLabel="Log out"
      >
        <Ionicons name="log-out-outline" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
        <Text style={styles.logoutText}>Log out</Text>
      </Pressable>

      {/* Logout Confirmation Modal */}
      <Modal
        visible={showLogoutModal}
        transparent
        animationType="fade"
        onRequestClose={handleLogoutCancel}
      >
        <View style={[styles.modalOverlay, { backgroundColor: 'rgba(0, 0, 0, 0.5)' }]}>
          <View style={[styles.modalContent, { backgroundColor: c.surface, borderRadius: 16, padding: 20, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 8, elevation: 5 }]}>
            <Text style={[styles.modalTitle, { color: c.text, fontSize: 18, fontWeight: '800', marginBottom: 8, textAlign: 'center' }]}>Log out</Text>
            <Text style={[styles.modalText, { color: MUTED, fontSize: 14, lineHeight: 20, marginBottom: 20, textAlign: 'center' }]}>
              Are you sure you want to sign out of your account?
            </Text>
            <View style={[styles.modalButtons, { flexDirection: 'row', gap: 12 }]}>
              <Pressable 
                onPress={handleLogoutCancel}
                style={({ pressed }) => [styles.cancelButton, { backgroundColor: c.surface, borderColor: LINE, borderWidth: 1, paddingVertical: 12, borderRadius: 8, alignItems: 'center' }, pressed && { opacity: 0.7 }]}
              >
                <Text style={[styles.cancelText, { color: c.text, fontSize: 14, fontWeight: '600' }]}>Cancel</Text>
              </Pressable>
              <Pressable 
                onPress={handleLogoutConfirm}
                style={({ pressed }) => [styles.confirmButton, { backgroundColor: DANGER, paddingVertical: 12, borderRadius: 8, alignItems: 'center' }, pressed && { opacity: 0.7 }]}
              >
                <Text style={[styles.confirmText, { color: '#FFFFFF', fontSize: 14, fontWeight: '600' }]}>Log out</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Save-photo modal */}
      <Modal
        visible={pendingImage !== null}
        transparent
        animationType="fade"
        onRequestClose={handleAvatarCancel}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={[styles.modalTitle, { color: c.text }]}>Save profile picture?</Text>
            <View style={styles.modalPreviewWrap}>
              {pendingImage ? (
                <Image source={{ uri: pendingImage.uri }} style={styles.modalPreview} />
              ) : null}
              {uploadingAvatar ? (
                <View style={styles.modalPreviewBusy}>
                  <ActivityIndicator color={PRUSSIAN} size="large" />
                </View>
              ) : null}
            </View>
            <Text style={[styles.modalText, { color: MUTED }]}>
              {uploadingAvatar ? 'Uploading your photo…' : 'This will replace your current profile picture.'}
            </Text>
            <View style={styles.modalButtons}>
              <Pressable
                onPress={handleAvatarCancel}
                disabled={uploadingAvatar}
                style={({ pressed }) => [
                  styles.cancelButton,
                  pressed && !uploadingAvatar && { opacity: 0.7 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Cancel profile picture change"
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleAvatarSave}
                disabled={uploadingAvatar}
                style={({ pressed }) => [
                  styles.saveButton,
                  pressed && !uploadingAvatar && { opacity: 0.85 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Save profile picture"
              >
                {uploadingAvatar ? (
                  <ActivityIndicator color={WHITE} size="small" />
                ) : (
                  <Text style={styles.saveText}>Save</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

const makeStyles = (c: ThemeColors, f: any) => {
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const LINE = c.line;
  const BUTTER = c.butter;
  const DANGER = c.danger;
  const WHITE = c.onAccent;
  return StyleSheet.create({
  loaderScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileHeader: { alignItems: 'center', marginBottom: 8 },
  profileAvatar: { width: 62, height: 62, borderRadius: 31, borderWidth: 2, borderColor: BUTTER },
  profileAvatarPlaceholder: { width: 62, height: 62, borderRadius: 31, backgroundColor: BUTTER, alignItems: 'center', justifyContent: 'center' },
  profileAvatarText: { color: c.onAccentSoft, fontSize: 24, fontFamily: f.extrabold },
  profileCameraBadge: { position: 'absolute', right: -2, bottom: -2, width: 22, height: 22, borderRadius: 11, backgroundColor: c.surface, borderWidth: 1, borderColor: LINE, alignItems: 'center', justifyContent: 'center' },
  profileHeaderName: { color: c.text, fontSize: 15, fontFamily: f.extrabold, marginTop: 7 },
  profileHeaderEmail: { color: MUTED, fontSize: 10, fontFamily: f.medium, marginTop: 2 },
  section: { marginBottom: 2 },
  sectionTitle: { color: MUTED, fontSize: 11, letterSpacing: 1.2, fontWeight: '800', fontFamily: f.extrabold, marginTop: 10, marginBottom: 8 },
  hero: { alignItems: 'center', marginBottom: 20 },
  avatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: BUTTER,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  avatarImage: {
    width: 84,
    height: 84,
    borderRadius: 42,
    marginBottom: 10,
    borderWidth: 2,
    borderColor: BUTTER,
  },
  avatarText: { color: c.text, fontSize: 32, fontWeight: '900', fontFamily: f.extrabold },
  camBadge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: 'rgba(10,42,74,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tapHint: { color: MUTED, fontSize: 11, marginTop: 8 },
  heroName: { color: c.text, fontSize: 19, fontWeight: '900', fontFamily: f.extrabold },
  heroEmail: { color: MUTED, fontSize: 12, marginTop: 2 },
  roleChip: {
    backgroundColor: 'rgba(246, 196, 69, 0.28)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginTop: 6,
  },
  roleChipText: { color: c.text, fontSize: 11, fontWeight: '800', fontFamily: f.extrabold, textTransform: 'capitalize' },
  hubBtn: {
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
  hubIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: 'rgba(249, 115, 22, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  hubText: { flex: 1 },
  hubLabel: { color: c.text, fontSize: 12, fontWeight: '800', fontFamily: f.extrabold },
  hubSub: { color: MUTED, fontSize: 10, marginTop: 2 },
  securityCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.surface, borderRadius: 16, borderWidth: 1, borderColor: LINE, paddingHorizontal: 14, paddingVertical: 11, marginBottom: 8, minHeight: 68 },
  securityText: { flex: 1, marginRight: 8 },
  onlineState: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  onlineDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#1764B0' },
  onlineText: { color: c.text, fontSize: 10, fontFamily: f.bold },
  rateState: { alignItems: 'flex-end' },
  rateValue: { color: c.text, fontSize: 12, fontFamily: f.extrabold },
  rateActive: { color: '#1764B0', fontSize: 8, letterSpacing: 0.8, fontFamily: f.extrabold, marginTop: 2 },
  logoutBtn: {
    backgroundColor: DANGER,
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
    marginBottom: 12,
  },
  logoutText: { color: WHITE, fontSize: 14, fontWeight: '800', fontFamily: f.extrabold },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    width: '85%',
    backgroundColor: c.surface,
    borderRadius: 16,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 8,
    textAlign: 'center',
  },
  modalText: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 20,
    textAlign: 'center',
  },
  modalButtons: {
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'flex-end',
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#0A2A4A',
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0A2A4A',
  },
  confirmButton: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    backgroundColor: '#EA4335',
    alignItems: 'center',
  },
  confirmText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  /* Save-photo modal */
  modalPreviewWrap: {
    alignSelf: 'center',
    marginBottom: 22,
  },
  modalPreview: {
    width: 124,
    height: 124,
    borderRadius: 62,
    borderWidth: 3,
    borderColor: BUTTER,
    backgroundColor: c.surfaceMuted,
  },
  modalPreviewBusy: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 62,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButton: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    backgroundColor: PRUSSIAN,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
  },
  saveText: {
    fontSize: 14,
    fontWeight: '800',
    fontFamily: f.extrabold,
    color: WHITE,
  },
});
};
