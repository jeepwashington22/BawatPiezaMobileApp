import { fonts, useTheme, type ThemeColors } from '../../theme';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText as Text } from '../../components/app-text';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ScreenShell } from '../../components/screen-shell';
import { TileLoader } from '../../components/tile-loader';
import { useUiAlert } from '../../components/ui-alert';
import {
  notifyDeviceAccessChanged,
  refreshSharedDeviceAccess,
} from '../../components/device-status-banner';
import { supabase } from '../../lib/supabase';
import { apiFetch } from '../../lib/api';
import { describeApiFailure } from '../../lib/network';

/**
 * Hub Access — dedicated page for the hub-sharing QR code.
 *  - Device owners: create / replace / revoke the reusable share QR and see it
 *    here (no popup needed).
 *  - Everyone else without a hub: scan an owner's QR to connect.
 *  - Already connected: shows a read-only status.
 *
 * All requests and rules are the same ones the Shared Users screen used before
 * the QR flow moved here.
 */

const HUB_SHARE_QR_PREFIX = 'BAWATPIEZA-HUB:';

function parseHubShareToken(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.toLowerCase().startsWith(HUB_SHARE_QR_PREFIX.toLowerCase())) return null;
  const token = trimmed.slice(HUB_SHARE_QR_PREFIX.length);
  return /^[a-f0-9]{64}$/i.test(token) ? token.toLowerCase() : null;
}

export default function HubAccessScreen() {
  const router = useRouter();
  const showUiAlert = useUiAlert();
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const WHITE = c.onAccent;

  const [loading, setLoading] = useState(true);
  const [canInvite, setCanInvite] = useState(false);
  const [activeHubId, setActiveHubId] = useState<string | null>(null);
  const [shareQrActive, setShareQrActive] = useState(false);
  const [shareQrStatusError, setShareQrStatusError] = useState<string | null>(null);
  const [shareQrToken, setShareQrToken] = useState<string | null>(null);
  const [shareQrBusy, setShareQrBusy] = useState(false);
  const [hubScannerVisible, setHubScannerVisible] = useState(false);
  const [hubScanBusy, setHubScanBusy] = useState(false);
  const [hubScanError, setHubScanError] = useState<string | null>(null);
  const hubScanLocked = useRef(false);

  /** Bearer token for the Express API, or null when signed out. */
  const getToken = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, []);

  /** Same device-access + share-QR status requests the Shared Users screen makes. */
  const loadStatus = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const auth = { headers: { Authorization: `Bearer ${token}` } };
      const response = await apiFetch('/accounts/device-access', auth);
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
      } else {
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
          console.warn('[hub-access] Could not load share QR status:', qrError);
          setShareQrStatusError(
            describeApiFailure(qrError, 'Could not check the current QR code status.'),
          );
        }
      }
    } catch (deviceAccessError) {
      console.warn('[hub-access] Could not load device access:', deviceAccessError);
      setCanInvite(false);
      setActiveHubId(null);
      setShareQrActive(false);
      setShareQrToken(null);
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadStatus]);

  const createShareQr = useCallback(async () => {
    if (!canInvite || !activeHubId) {
      showUiAlert('Paired hub required', 'Only a paired hub owner can create a share QR code.');
      return;
    }

    setShareQrBusy(true);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const response = await apiFetch('/accounts/share-qr', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hub_id: activeHubId }),
      });
      const json = (await response.json().catch(() => null)) as {
        token?: string;
        message?: string;
      } | null;
      if (!response.ok) throw new Error(json?.message || `Backend responded ${response.status}`);
      if (!json?.token || !/^[a-f0-9]{64}$/i.test(json.token)) {
        throw new Error('The server did not return a valid share QR code.');
      }

      setShareQrToken(json.token.toLowerCase());
      setShareQrActive(true);
      setShareQrStatusError(null);
    } catch (createError) {
      showUiAlert('Could not create QR code', describeApiFailure(createError, 'Please try again.'));
    } finally {
      setShareQrBusy(false);
    }
  }, [activeHubId, canInvite, getToken, showUiAlert]);

  const revokeShareQr = useCallback(async () => {
    if (!activeHubId) return;

    setShareQrBusy(true);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not signed in');
      const response = await apiFetch('/accounts/share-qr', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hub_id: activeHubId }),
      });
      const json = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!response.ok) throw new Error(json?.message || `Backend responded ${response.status}`);
      setShareQrActive(false);
      setShareQrToken(null);
    } catch (revokeError) {
      showUiAlert('Could not revoke QR code', describeApiFailure(revokeError, 'Please try again.'));
    } finally {
      setShareQrBusy(false);
    }
  }, [activeHubId, getToken, showUiAlert]);

  const confirmRevokeShareQr = useCallback(() => {
    showUiAlert(
      'Revoke hub QR code?',
      'Anyone who has the QR will no longer be able to connect. Users who already connected will keep their existing hub access.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Revoke QR', style: 'destructive', onPress: () => void revokeShareQr() },
      ],
    );
  }, [revokeShareQr, showUiAlert]);

  const openHubScanner = useCallback(async () => {
    try {
      if (!cameraPermission?.granted) {
        const permission = await requestCameraPermission();
        if (!permission.granted) {
          showUiAlert('Camera access needed', 'Allow camera access to scan a hub-sharing QR code.');
          return;
        }
      }
      hubScanLocked.current = false;
      setHubScanError(null);
      setHubScanBusy(false);
      setHubScannerVisible(true);
    } catch (permissionError) {
      showUiAlert(
        'Could not open scanner',
        describeApiFailure(permissionError, 'Please check camera permission and try again.'),
      );
    }
  }, [cameraPermission?.granted, requestCameraPermission, showUiAlert]);

  const handleHubQrScanned = useCallback(
    async (result: BarcodeScanningResult) => {
      if (hubScanLocked.current) return;
      hubScanLocked.current = true;
      setHubScanBusy(true);
      setHubScanError(null);
      try {
        const scannedToken = parseHubShareToken(result.data);
        if (!scannedToken) {
          throw new Error('This is not a BawatPieza hub-sharing QR code.');
        }

        const accessToken = await getToken();
        if (!accessToken) throw new Error('Sign in again before connecting to a shared hub.');
        const response = await apiFetch('/accounts/share-qr/redeem', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: scannedToken }),
        });
        const json = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        if (!response.ok) throw new Error(json?.message || `Backend responded ${response.status}`);

        notifyDeviceAccessChanged(null);
        await refreshSharedDeviceAccess(accessToken);
        DeviceEventEmitter.emit('bawatpieza:refresh-notifications');
        setHubScannerVisible(false);
        router.replace('/home');
      } catch (scanError) {
        setHubScanError(
          describeApiFailure(scanError, 'Could not connect to this hub. Check the QR and try again.'),
        );
      } finally {
        setHubScanBusy(false);
      }
    },
    [getToken, router],
  );

  if (loading) {
    return (
      <ScreenShell title="Hub Access" showBack scroll={false}>
        <View style={styles.loaderScreen}>
          <TileLoader label="Loading hub access" size="md" />
        </View>
      </ScreenShell>
    );
  }

  const heroIcon = canInvite ? 'qr-code-outline' : activeHubId ? 'link-outline' : 'scan-outline';

  return (
    <ScreenShell title="Hub Access" showBack onRefresh={loadStatus}>
      {/* Status header */}
      <View style={styles.hero}>
        <View style={styles.heroIcon}>
          <Ionicons name={heroIcon} size={18} color={c.text} />
        </View>
        <View style={styles.heroBody}>
          <Text style={styles.heroTitle}>
            {canInvite ? 'Share your hub' : activeHubId ? 'Connected hub' : 'Connect to a hub'}
          </Text>
          <Text style={styles.heroText}>
            {canInvite
              ? 'Create a reusable QR code for another signed-in user. Scanning it connects them immediately without an owner approval step.'
              : activeHubId
                ? 'This account is already connected to a hub. Disconnect from the current device before scanning another hub QR code.'
                : "Scan the owner's BawatPieza QR code to connect to their hub. You must be signed in to scan."}
          </Text>
        </View>
      </View>

      {canInvite ? (
        <>
          {/* QR display */}
          <View style={[styles.qrCard, shareQrToken ? styles.activeQrContent : null]}>
            <View style={styles.qrStatusRow}>
              <View style={[styles.statusPill, shareQrActive && styles.statusPillOn]}>
                <View style={[styles.statusDot, shareQrActive && styles.statusDotOn]} />
                <Text style={[styles.statusPillText, shareQrActive && styles.statusPillTextOn]}>
                  {shareQrActive ? 'QR code active' : 'No active QR code'}
                </Text>
              </View>
            </View>

            {shareQrToken ? (
              <>
                <QRCode
                  value={`${HUB_SHARE_QR_PREFIX}${shareQrToken}`}
                  size={256}
                  quietZone={16}
                  color={PRUSSIAN}
                  backgroundColor="#FFFFFF"
                />
                <Text style={styles.qrCaption}>
                  Have the other signed-in user scan this code from their Accounts page.
                </Text>
              </>
            ) : (
              <View style={styles.qrPlaceholder}>
                <Ionicons name="qr-code-outline" size={56} color={MUTED} />
                {shareQrStatusError ? (
                  <Text style={styles.errorText}>{shareQrStatusError}</Text>
                ) : shareQrActive ? (
                  <Text style={styles.qrPlaceholderText}>
                    A QR code is already active, but its original image is not stored. Create a replacement to display a new code; the old one will stop working.
                  </Text>
                ) : (
                  <Text style={styles.qrPlaceholderText}>
                    Create a QR code to let another signed-in user connect to your hub.
                  </Text>
                )}
              </View>
            )}

            <Pressable
              disabled={shareQrBusy || !activeHubId}
              onPress={() => void createShareQr()}
              style={({ pressed }) => [
                styles.primaryButton,
                (pressed || shareQrBusy || !activeHubId) && { opacity: 0.7 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={shareQrActive ? 'Replace hub share QR code' : 'Create hub share QR code'}
            >
              {shareQrBusy ? (
                <ActivityIndicator size="small" color={WHITE} />
              ) : (
                <>
                  <View style={styles.buttonIcon}>
                    <Ionicons name="qr-code-outline" size={18} color={c.text} />
                  </View>
                  <Text style={styles.primaryButtonText}>
                    {shareQrActive ? 'Create / Replace QR' : 'Create Share QR'}
                  </Text>
                  <Ionicons name="chevron-forward" size={17} color={MUTED} />
                </>
              )}
            </Pressable>

            {shareQrActive ? (
              <Pressable
                disabled={shareQrBusy}
                onPress={confirmRevokeShareQr}
                style={({ pressed }) => [
                  styles.dangerButton,
                  { borderColor: c.danger },
                  (pressed || shareQrBusy) && { opacity: 0.7 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Revoke hub share QR code"
              >
                <View style={[styles.buttonIcon, styles.dangerButtonIcon]}>
                  <Ionicons name="trash-outline" size={18} color={c.danger} />
                </View>
                <Text style={[styles.dangerButtonText, { color: c.danger }]}>Revoke QR code</Text>
                <Ionicons name="chevron-forward" size={17} color={c.danger} />
              </Pressable>
            ) : null}
          </View>

          {/* Safety note */}
          <View style={styles.noteCard}>
            <View style={styles.buttonIcon}>
              <Ionicons name="shield-checkmark-outline" size={18} color={c.text} />
            </View>
            <Text style={styles.noteText}>
              Anyone with this QR can connect to your hub. It stays valid until you replace or revoke it. Existing shared access is not removed when the QR is revoked.
            </Text>
          </View>
        </>
      ) : !activeHubId ? (
        <View style={styles.qrCard}>
          <View style={styles.qrPlaceholder}>
            <Ionicons name="scan-outline" size={56} color={MUTED} />
            <Text style={styles.qrPlaceholderText}>
              Point your camera at the owner’s hub QR code and you’ll be connected right away.
            </Text>
          </View>
          <Pressable
            onPress={() => void openHubScanner()}
            style={({ pressed }) => [
              styles.primaryButton,
              pressed && { opacity: 0.75 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Scan an owner's hub share QR code"
          >
            <View style={styles.buttonIcon}>
              <Ionicons name="scan-outline" size={18} color={c.text} />
            </View>
            <Text style={styles.primaryButtonText}>Scan Hub QR Code</Text>
            <Ionicons name="chevron-forward" size={17} color={MUTED} />
          </Pressable>
        </View>
      ) : null}

      {hubScannerVisible ? (
        <Modal
          visible
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => {
            setHubScannerVisible(false);
            hubScanLocked.current = false;
          }}
        >
          <View style={styles.hubScannerScreen}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={hubScanLocked.current ? undefined : handleHubQrScanned}
            />
            <SafeAreaView style={styles.hubScannerSafeArea}>
              <View style={styles.hubScannerHeader}>
                <Pressable
                  onPress={() => {
                    setHubScannerVisible(false);
                    hubScanLocked.current = false;
                  }}
                  style={styles.hubScannerClose}
                  accessibilityRole="button"
                  accessibilityLabel="Close hub QR scanner"
                >
                  <Ionicons name="close" size={24} color={WHITE} />
                </Pressable>
                <Text style={styles.hubScannerTitle}>Scan owner QR</Text>
                <View style={styles.hubScannerCloseSpacer} />
              </View>
              <View style={styles.hubScannerFooter}>
                {hubScanBusy ? <ActivityIndicator size="small" color={WHITE} /> : null}
                <Text style={styles.hubScannerMessage}>
                  {hubScanBusy
                    ? 'Connecting to the hub...'
                    : hubScanError ?? "Point the camera at the owner's BawatPieza hub QR code."}
                </Text>
                {hubScanError && !hubScanBusy ? (
                  <Pressable
                    onPress={() => {
                      hubScanLocked.current = false;
                      setHubScanError(null);
                    }}
                    style={styles.hubScannerRetry}
                    accessibilityRole="button"
                  >
                    <Text style={styles.hubScannerRetryText}>Scan again</Text>
                  </Pressable>
                ) : null}
              </View>
            </SafeAreaView>
          </View>
        </Modal>
      ) : null}
    </ScreenShell>
  );
}

const makeStyles = (c: ThemeColors) => {
  const PRUSSIAN = c.accent;
  const MUTED = c.muted;
  const LINE = c.line;
  const WHITE = c.onAccent;
  return StyleSheet.create({
    loaderScreen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    errorText: {
      color: c.danger,
      fontSize: 13,
      lineHeight: 19,
      fontFamily: fonts.bold,
      textAlign: 'center',
    },

    hero: {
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
    heroIcon: {
      width: 30,
      height: 30,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(249, 115, 22, 0.12)',
      marginRight: 10,
    },
    heroBody: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
    heroTitle: { color: c.text, fontSize: 12, fontFamily: fonts.extrabold, textAlign: 'left' },
    heroText: {
      color: MUTED,
      fontSize: 10,
      lineHeight: 15,
      marginTop: 2,
      textAlign: 'left',
    },

    qrCard: {
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: LINE,
      padding: 14,
      marginBottom: 8,
    },
    activeQrContent: {
      backgroundColor: 'transparent',
      borderWidth: 0,
      padding: 0,
    },
    qrStatusRow: { alignSelf: 'stretch', alignItems: 'flex-start', marginBottom: 16 },
    statusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderRadius: 999,
      backgroundColor: c.surfaceMuted,
      paddingHorizontal: 11,
      paddingVertical: 5,
    },
    statusPillOn: { backgroundColor: 'rgba(22, 163, 74, 0.14)' },
    statusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: MUTED },
    statusDotOn: { backgroundColor: c.ok },
    statusPillText: { color: MUTED, fontSize: 12, fontFamily: fonts.extrabold },
    statusPillTextOn: { color: c.ok },

    qrCaption: {
      color: MUTED,
      fontSize: 11,
      lineHeight: 17,
      fontFamily: fonts.semibold,
      textAlign: 'center',
      marginTop: 14,
      marginBottom: 12,
    },
    qrPlaceholder: {
      alignSelf: 'stretch',
      alignItems: 'center',
      gap: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: LINE,
      backgroundColor: c.surfaceMuted,
      paddingVertical: 28,
      paddingHorizontal: 20,
      marginBottom: 18,
    },
    qrPlaceholderText: {
      color: MUTED,
      fontSize: 13,
      lineHeight: 19,
      textAlign: 'center',
    },

    primaryButton: {
      alignSelf: 'stretch',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-start',
      backgroundColor: c.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: LINE,
      paddingHorizontal: 14,
      paddingVertical: 11,
      marginTop: 10,
      minHeight: 62,
    },
    buttonIcon: {
      width: 30,
      height: 30,
      borderRadius: 10,
      backgroundColor: 'rgba(249, 115, 22, 0.12)',
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 10,
    },
    primaryButtonText: { color: c.text, fontSize: 12, fontFamily: fonts.extrabold },
    dangerButton: {
      alignSelf: 'stretch',
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      minHeight: 62,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.danger,
      paddingHorizontal: 14,
      paddingVertical: 11,
      marginTop: 8,
    },
    dangerButtonIcon: { backgroundColor: 'rgba(239, 68, 68, 0.1)' },
    dangerButtonText: { fontSize: 13, fontFamily: fonts.extrabold },

    noteCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: LINE,
      paddingHorizontal: 14,
      paddingVertical: 11,
      marginBottom: 8,
    },
    noteText: {
      flex: 1,
      color: MUTED,
      fontSize: 10,
      lineHeight: 15,
      textAlign: 'left',
    },

    hubScannerScreen: { flex: 1, backgroundColor: '#000000' },
    hubScannerSafeArea: {
      flex: 1,
      justifyContent: 'space-between',
      backgroundColor: 'transparent',
      paddingHorizontal: 18,
      paddingBottom: 18,
    },
    hubScannerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: 8,
    },
    hubScannerClose: {
      width: 42,
      height: 42,
      borderRadius: 21,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0, 0, 0, 0.45)',
    },
    hubScannerCloseSpacer: { width: 42, height: 42 },
    hubScannerTitle: { color: '#FFFFFF', fontSize: 17, fontFamily: fonts.extrabold },
    hubScannerFooter: {
      alignItems: 'center',
      gap: 10,
      borderRadius: 18,
      padding: 16,
      backgroundColor: 'rgba(0, 0, 0, 0.68)',
    },
    hubScannerMessage: {
      color: '#FFFFFF',
      fontSize: 13,
      lineHeight: 19,
      fontFamily: fonts.semibold,
      textAlign: 'center',
    },
    hubScannerRetry: {
      minHeight: 40,
      paddingHorizontal: 18,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 11,
      backgroundColor: PRUSSIAN,
    },
    hubScannerRetryText: { color: WHITE, fontSize: 12, fontFamily: fonts.extrabold },
  });
};