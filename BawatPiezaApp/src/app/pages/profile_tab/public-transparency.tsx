import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Share, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppText as Text } from '../../../components/app-text';
import { ContentCard } from '../../../components/content-card';
import { ScreenShell } from '../../../components/screen-shell';
import { TileLoader } from '../../../components/tile-loader';
import { useUiAlert } from '../../../components/ui-alert';
import { apiFetch } from '../../../lib/api';
import { toDeploymentSlug } from '../../../lib/device-setup';
import { supabase } from '../../../lib/supabase';
import { useTheme, type ThemeColors } from '../../../theme';

const PUBLIC_WEB_BASE_URL = 'https://bawat-pieza.vercel.app';

type LinkAction = 'generating' | 'revoking' | null;

export default function PublicTransparencyScreen() {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const showUiAlert = useUiAlert();
  const [hubId, setHubId] = useState<string | null>(null);
  const [deploymentSlug, setDeploymentSlug] = useState<string | null>(null);
  const [deploymentLocation, setDeploymentLocation] = useState('');
  const [existingSlug, setExistingSlug] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [hasActiveLink, setHasActiveLink] = useState(false);
  const [needsSlugUpdate, setNeedsSlugUpdate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [linkAction, setLinkAction] = useState<LinkAction>(null);
  const refreshResolverRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const token = sessionData.session?.access_token;
        if (!token) throw new Error('Sign in to manage your public link.');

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
        if (!access.access_granted || !access.hub_id || access.can_unlink !== true) {
          throw new Error('Only the hub owner can manage its public link.');
        }
        if (!active) return;

        setHubId(access.hub_id);
        const [setupResult, slugResult] = await Promise.all([
          supabase
            .from('device_setups')
            .select('setup_payload')
            .eq('hub_id', access.hub_id)
            .maybeSingle(),
          supabase.rpc(
            'get_hub_transparency_slug_link',
            { p_hub_id: access.hub_id },
          ),
        ]);
        if (setupResult.error) throw setupResult.error;
        const { data: slug, error: slugError } = slugResult;
        if (slugError) throw slugError;
        const locationValue =
          setupResult.data?.setup_payload?.deployment_location;
        const location =
          typeof locationValue === 'string' ? locationValue.trim() : '';
        const locationSlug = toDeploymentSlug(location);
        const activeSlug = typeof slug === 'string' ? slug : null;
        const selectedSlug = locationSlug
          ? activeSlug?.toLowerCase() === locationSlug.toLowerCase()
            ? activeSlug
            : locationSlug
          : activeSlug;
        if (!selectedSlug) {
          throw new Error(
            'Complete Device Setup and add a deployment location before creating a public link.',
          );
        }
        if (active) {
          setDeploymentLocation(
            location || activeSlug?.replace(/[-_]/g, ' ') || '',
          );
          setDeploymentSlug(selectedSlug);
          setExistingSlug(activeSlug);
          setHasActiveLink(activeSlug !== null);
          setNeedsSlugUpdate(activeSlug !== null && activeSlug !== selectedSlug);
          setLinkUrl(
            activeSlug === selectedSlug
              ? `${PUBLIC_WEB_BASE_URL}/${encodeURIComponent(selectedSlug)}`
              : null,
          );
        }
      } catch (error) {
        if (active) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (active) {
          setLoading(false);
          refreshResolverRef.current?.();
          refreshResolverRef.current = null;
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [loadAttempt]);

  const refreshPage = () =>
    new Promise<void>((resolve) => {
      setLoading(true);
      setLoadError(null);
      refreshResolverRef.current = resolve;
      setLoadAttempt((attempt) => attempt + 1);
    });

  const shareLink = async (url: string) => {
    try {
      await Share.share({
        title: 'BawatPieza hub transparency',
        message: `View this hub's public generation data: ${url}`,
      });
    } catch (error) {
      console.error('[public-transparency] failed to share link', error);
      showUiAlert(
        'Unable to Share Link',
        'The public link is ready, but could not be shared. You can copy it from this page.',
      );
    }
  };

  const generateLink = async () => {
    if (!hubId || !deploymentSlug || linkAction) return;
    setLinkAction('generating');
    try {
      const { data, error } = await supabase.rpc(
        'create_hub_transparency_slug_link',
        {
          p_hub_id: hubId,
          p_deployment_slug: deploymentSlug,
        },
      );
      if (error) {
        if (error.code === '23505') {
          throw new Error(
            `The deployment name "${deploymentLocation || deploymentSlug}" is already in use. Choose a different location.`,
          );
        }
        throw error;
      }
      if (data !== deploymentSlug) {
        throw new Error('The server returned an unexpected deployment name.');
      }

      const url = `${PUBLIC_WEB_BASE_URL}/${encodeURIComponent(deploymentSlug)}`;
      setLinkUrl(url);
      setExistingSlug(deploymentSlug);
      setHasActiveLink(true);
      setNeedsSlugUpdate(false);
      await shareLink(url);
    } catch (error) {
      console.error('[public-transparency] failed to generate link', error);
      showUiAlert(
        'Unable to Generate Link',
        error instanceof Error ? error.message : 'The public link could not be generated.',
      );
    } finally {
      setLinkAction(null);
    }
  };

  const revokeLink = async () => {
    if (!hubId || linkAction) return;
    setLinkAction('revoking');
    try {
      const { error } = await supabase.rpc(
        'revoke_hub_transparency_link',
        { p_hub_id: hubId },
      );
      if (error) throw error;
      setLinkUrl(null);
      setHasActiveLink(false);
      setNeedsSlugUpdate(false);
      showUiAlert(
        'Public Link Revoked',
        'This deployment-name link can no longer display the hub data.',
      );
    } catch (error) {
      console.error('[public-transparency] failed to revoke link', error);
      showUiAlert(
        'Unable to Revoke Link',
        error instanceof Error ? error.message : 'The public link could not be revoked.',
      );
    } finally {
      setLinkAction(null);
    }
  };

  const confirmRevokeLink = () => {
    showUiAlert(
      'Revoke Public Link',
      'Anyone using the current deployment-name URL will lose access to this hub data.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Revoke link', style: 'destructive', onPress: () => void revokeLink() },
      ],
    );
  };

  if (loading) {
    return (
      <ScreenShell title="Public Transparency" showBack scroll={false}>
        <View style={styles.loader}>
          <TileLoader label="Loading public link..." size="md" />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell title="Public Transparency" showBack onRefresh={refreshPage}>
      {loadError ? (
        <ContentCard eyebrow="Link management" title="Unable to load public link">
          <Text style={{ color: c.danger }}>{loadError}</Text>
          <Pressable
            onPress={() => {
              setLoading(true);
              setLoadError(null);
              setLoadAttempt((attempt) => attempt + 1);
            }}
            style={styles.primaryButton}
            accessibilityRole="button"
          >
            <Text style={styles.primaryButtonText}>Try again</Text>
          </Pressable>
        </ContentCard>
      ) : (
        <ContentCard eyebrow="Link management" title="Share hub generation">
          <Text style={[styles.description, { color: c.muted }]}>
            Anyone who knows this deployment name can view the hub&apos;s generation totals and estimated footsteps.
          </Text>
          {needsSlugUpdate ? (
            <Text style={[styles.description, { color: c.orange, marginTop: 10 }]}>
              The current public link uses “{existingSlug}”. Update it to the saved deployment location “{deploymentLocation}”?
            </Text>
          ) : null}
          {linkUrl ? (
            <Text selectable style={[styles.linkUrl, { color: c.text }]}>{linkUrl}</Text>
          ) : null}
          <Pressable
            disabled={linkAction !== null}
            onPress={() => linkUrl ? void shareLink(linkUrl) : void generateLink()}
            style={({ pressed }) => [
              styles.primaryButton,
              linkAction !== null && styles.disabledButton,
              pressed && { opacity: 0.82 },
            ]}
            accessibilityRole="button"
          >
            {linkAction === 'generating' ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons
                name={linkUrl ? 'share-social-outline' : 'link-outline'}
                size={18}
                color="#FFFFFF"
              />
            )}
            <Text style={styles.primaryButtonText}>
              {linkAction === 'generating'
                ? 'Generating link...'
                : linkUrl
                  ? 'Share public link'
                  : needsSlugUpdate
                    ? `Update link to ${deploymentLocation || deploymentSlug}`
                  : 'Generate public link'}
            </Text>
          </Pressable>
          {hasActiveLink ? (
            <Pressable
              disabled={linkAction !== null}
              onPress={confirmRevokeLink}
              style={({ pressed }) => [
                styles.revokeButton,
                linkAction !== null && styles.disabledButton,
                pressed && { opacity: 0.82 },
              ]}
              accessibilityRole="button"
            >
              <Ionicons name="unlink-outline" size={18} color={c.danger} />
              <Text style={[styles.revokeButtonText, { color: c.danger }]}>
                {linkAction === 'revoking' ? 'Revoking link...' : 'Revoke public link'}
              </Text>
            </Pressable>
          ) : null}
        </ContentCard>
      )}
    </ScreenShell>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  loader: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  description: { fontSize: 12, lineHeight: 19 },
  linkUrl: { fontSize: 12, lineHeight: 18, marginTop: 12 },
  primaryButton: {
    backgroundColor: c.accent,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  disabledButton: { opacity: 0.55 },
  revokeButton: {
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    backgroundColor: 'rgba(239, 68, 68, 0.06)',
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  revokeButtonText: { fontSize: 12, fontWeight: '800' },
});
