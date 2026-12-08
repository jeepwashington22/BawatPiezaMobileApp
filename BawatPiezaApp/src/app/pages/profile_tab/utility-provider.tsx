import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, DeviceEventEmitter, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppText as Text } from '../../../components/app-text';
import { ScreenShell } from '../../../components/screen-shell';
import { TileLoader } from '../../../components/tile-loader';
import { UtilityProviderLogo } from '../../../components/utility-provider-logo';
import { UTILITY_PROVIDER_CHANGED_EVENT, formatUtilityRate, type UtilityProvider } from '../../../lib/utility-providers';
import { supabase } from '../../../lib/supabase';
import { useUiAlert } from '../../../components/ui-alert';
import { fonts, useTheme } from '../../../theme';

export default function UtilityProviderScreen() {
  const { colors: c, mode } = useTheme();
  const showUiAlert = useUiAlert();
  const [providers, setProviders] = useState<UtilityProvider[]>([]);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [savedCode, setSavedCode] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data: userResult, error: userError } = await supabase.auth.getUser();
        if (userError) throw userError;
        if (!userResult.user) throw new Error('Sign in to choose a utility provider.');
        const [providerResult, accountResult] = await Promise.all([
          supabase
            .from('utility_providers')
            .select('code, name, grid_type, rate_per_kwh, logo_url, synced_at')
            .order('name', { ascending: true }),
          supabase
            .from('user_accounts')
            .select('utility_provider_code')
            .eq('id', userResult.user.id)
            .maybeSingle(),
        ]);
        if (providerResult.error) throw providerResult.error;
        if (accountResult.error) throw accountResult.error;
        if (!active) return;
        const catalog = (providerResult.data ?? []) as UtilityProvider[];
        const sorted = catalog.sort((a, b) => {
          if (a.code === 'MERALCO') return -1;
          if (b.code === 'MERALCO') return 1;
          return a.name.localeCompare(b.name);
        });
        const currentCode = accountResult.data?.utility_provider_code ?? 'MERALCO';
        setProviders(sorted);
        setUserId(userResult.user.id);
        setSelectedCode(currentCode);
        setSavedCode(currentCode);
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : String(loadError));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const selectedProvider = providers.find((provider) => provider.code === selectedCode) ?? null;
  const filteredProviders = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return providers;
    return providers.filter((provider) =>
      `${provider.code} ${provider.name} ${provider.grid_type}`.toLocaleLowerCase().includes(query),
    );
  }, [providers, search]);

  const saveSelection = async () => {
    if (!userId || !selectedProvider || saving || selectedCode === savedCode) return;
    setSaving(true);
    try {
      const { error: saveError } = await supabase
        .from('user_accounts')
        .update({
          utility_provider_code: selectedProvider.code,
          utility_updated_at: new Date().toISOString(),
        })
        .eq('id', userId);
      if (saveError) throw saveError;
      setSavedCode(selectedProvider.code);
      DeviceEventEmitter.emit(UTILITY_PROVIDER_CHANGED_EVENT, selectedProvider);
      showUiAlert('Utility provider updated', `${selectedProvider.name} · ${formatUtilityRate(Number(selectedProvider.rate_per_kwh))}`);
    } catch (saveError) {
      showUiAlert('Could not save utility provider', saveError instanceof Error ? saveError.message : 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <ScreenShell title="Utility Provider" showBack scroll={false}>
        <View style={styles.initialLoading}>
          <TileLoader label="Loading utility providers..." size="md" />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell title="Utility Provider" showBack>
      <View style={[styles.summary, { backgroundColor: c.surface, borderColor: c.line }]}>
        {selectedProvider ? (
          <>
            <UtilityProviderLogo
              code={selectedProvider.code}
              logoUrl={selectedProvider.logo_url}
              size={64}
            />
            <View style={styles.summaryText}>
              <Text style={[styles.providerName, { color: c.text }]}>{selectedProvider.name}</Text>
              <Text style={[styles.providerCode, { color: c.muted }]}>{selectedProvider.code}</Text>
              <Text style={[styles.rate, { color: c.accent }]}>{formatUtilityRate(Number(selectedProvider.rate_per_kwh))}</Text>
              <Text style={[styles.synced, { color: c.muted }]}>
                Rate synced {new Date(selectedProvider.synced_at).toLocaleString()}
              </Text>
            </View>
          </>
        ) : (
          <Text style={{ color: c.muted }}>{loading ? 'Loading current provider…' : 'Select a provider below.'}</Text>
        )}
      </View>

      <Text style={[styles.sectionTitle, { color: c.text }]}>Choose your local utility</Text>
      <View style={[styles.searchBox, { backgroundColor: c.surface, borderColor: c.line }]}>
        <Ionicons name="search-outline" size={18} color={c.muted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search code, name, or grid type"
          placeholderTextColor={c.muted}
          style={[styles.searchInput, { color: c.text }]}
          autoCapitalize="none"
          accessibilityLabel="Search utility providers"
        />
      </View>

      {error ? (
        <Text style={[styles.message, { color: c.danger }]}>{error}</Text>
      ) : filteredProviders.length === 0 ? (
        <Text style={[styles.message, { color: c.muted }]}>No providers match your search.</Text>
      ) : (
        <ScrollView style={styles.list} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {filteredProviders.map((provider) => {
            const active = selectedCode === provider.code;
            return (
              <Pressable
                key={provider.code}
                onPress={() => setSelectedCode(provider.code)}
                style={[
                  styles.providerRow,
                  { backgroundColor: c.surface, borderColor: active ? c.accent : c.line },
                ]}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${provider.code}, ${provider.name}, ${provider.grid_type}, ${formatUtilityRate(Number(provider.rate_per_kwh))}`}
              >
                <UtilityProviderLogo code={provider.code} logoUrl={provider.logo_url} size={38} />
                <View style={styles.rowDetails}>
                  <Text style={[styles.rowCode, { color: c.text }]}>{provider.code}</Text>
                  <Text style={[styles.rowName, { color: c.muted }]} numberOfLines={2}>{provider.name}</Text>
                  <Text style={[styles.rowRate, { color: c.accent }]}>{formatUtilityRate(Number(provider.rate_per_kwh))}</Text>
                </View>
                <View style={[
                  styles.gridPill,
                  { backgroundColor: mode === 'dark' ? '#253341' : '#EDF4FA' },
                ]}>
                  <Text style={[styles.gridText, { color: c.muted }]}>
                    {provider.grid_type === 'ONGRID' ? 'ON-GRID' : 'OFF-GRID'}
                  </Text>
                </View>
                {active ? <Ionicons name="checkmark-circle" size={19} color={c.accent} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <Pressable
        onPress={() => void saveSelection()}
        disabled={!selectedProvider || saving || selectedCode === savedCode}
        style={[
          styles.saveButton,
          { backgroundColor: c.accent, opacity: !selectedProvider || saving || selectedCode === savedCode ? 0.55 : 1 },
        ]}
        accessibilityRole="button"
        accessibilityLabel="Save utility provider"
      >
        {saving ? <ActivityIndicator color={c.onAccent} /> : <Text style={[styles.saveText, { color: c.onAccent }]}>Save provider</Text>}
      </Pressable>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  initialLoading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 14, borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 20 },
  summaryText: { flex: 1 },
  providerName: { fontSize: 15, fontFamily: fonts.bold },
  providerCode: { fontSize: 11, marginTop: 2, fontFamily: fonts.semibold },
  rate: { fontSize: 19, marginTop: 8, fontFamily: fonts.extrabold },
  synced: { fontSize: 10, marginTop: 4 },
  sectionTitle: { fontSize: 14, fontFamily: fonts.bold, marginBottom: 9 },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, marginBottom: 10, minHeight: 46 },
  searchInput: { flex: 1, fontSize: 13, paddingVertical: 10 },
  message: { textAlign: 'center', paddingVertical: 18, fontSize: 13 },
  list: { maxHeight: 410 },
  providerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 13, padding: 10, marginBottom: 7 },
  rowDetails: { flex: 1 },
  rowCode: { fontSize: 12, fontFamily: fonts.bold },
  rowName: { fontSize: 10, lineHeight: 14, marginTop: 2 },
  rowRate: { fontSize: 11, marginTop: 3, fontFamily: fonts.bold },
  gridPill: { borderRadius: 10, paddingHorizontal: 7, paddingVertical: 4 },
  gridText: { fontSize: 8, fontFamily: fonts.bold },
  saveButton: { alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: 13, marginTop: 13, marginBottom: 10 },
  saveText: { fontSize: 13, fontFamily: fonts.bold },
});
