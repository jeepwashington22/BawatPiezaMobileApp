import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomNav } from './bottom-nav';
import { NoDeviceNotice, useDeviceConnection } from './device-status-banner';
import { TileLoader } from './tile-loader';
import { TopBar } from './top-bar';
import { useTheme } from '../theme';
import { useAppTour } from '../hooks/use-app-tour';

/**
 * ScreenShell — shared authenticated screen wrapper for the mobile dashboard.
 * Renders scrollable content over a plain, solid background colour (`bg`) with
 * the bottom navigation.
 *
 * The canvas is intentionally flat: no gradient wash and no ambient glow blob.
 * Dark mode is a strict black-and-white theme, so the background is pure black
 * and nothing tints it.
 */
export type ScreenShellProps = {
  children: ReactNode;
  scroll?: boolean;
  tourScroll?: boolean;
  contentPaddingHorizontal?: number;
  contentPaddingBottom?: number;
  title?: string;
  showBack?: boolean;
  header?: ReactNode;
  showNoDeviceNotice?: boolean;
  onRefresh?: () => void | Promise<void>;
};

export function ScreenShell({
  children,
  scroll = true,
  tourScroll = false,
  contentPaddingHorizontal = 18,
  contentPaddingBottom = 110,
  title,
  showBack = false,
  header,
  showNoDeviceNotice = false,
  onRefresh,
}: ScreenShellProps) {
  const { colors: c } = useTheme();
  const { scrollContainerRef, setScrollOffsetY } = useAppTour();
  const hasDevice = useDeviceConnection();
  const [refreshing, setRefreshing] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const refreshingRef = useRef(false);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSubscription = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSubscription = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    if (!onRefresh || refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (error) {
      console.error('[screen-shell] page refresh failed', error);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [onRefresh]);
  const showEmptyState = showNoDeviceNotice && hasDevice === false;
  const checkingDeviceAccess = showNoDeviceNotice && hasDevice === null;
  const pageHeader =
    title || showBack ? <TopBar gutter={0} title={title} showBack={showBack} /> : null;

  const content = checkingDeviceAccess ? (
    <View style={styles.emptyStateContent}>
      <TileLoader label="Checking device connection..." size="md" />
    </View>
  ) : showEmptyState ? (
    <View style={styles.emptyStateContent}>
      <NoDeviceNotice hasDevice={hasDevice} />
    </View>
  ) : scroll ? (
    <ScrollView
      ref={(node) => {
        if (tourScroll) scrollContainerRef.current = node;
      }}
      onScroll={tourScroll ? (event) => setScrollOffsetY(event.nativeEvent.contentOffset.y) : undefined}
      scrollEventThrottle={16}
      contentContainerStyle={[
        styles.scrollContent,
        { paddingBottom: keyboardVisible ? 24 : 150 },
      ]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      showsVerticalScrollIndicator={false}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={c.accent}
            colors={[c.accent]}
          />
        ) : undefined
      }
    >
      {children}
    </ScrollView>
  ) : (
    <View
      style={[
        styles.flexContent,
        {
          paddingBottom: keyboardVisible ? 24 : contentPaddingBottom,
          paddingHorizontal: contentPaddingHorizontal,
        },
      ]}
    >
      {children}
    </View>
  );

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: c.bg }]}>
      {header ?? (pageHeader ? <View style={styles.fixedHeader}>{pageHeader}</View> : null)}
      <KeyboardAvoidingView
        style={styles.contentArea}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {content}
      </KeyboardAvoidingView>
      {!keyboardVisible && <BottomNav hasDevice={hasDevice} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  contentArea: {
    flex: 1,
  },
  fixedHeader: {
    paddingHorizontal: 18,
  },
  scrollContent: {
    paddingHorizontal: 18,
  },
  flexContent: {
    flex: 1,
    paddingHorizontal: 18,
  },
  emptyStateContent: {
    flex: 1,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
});
