import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppText as Text } from './app-text';

const FAVICON_DOMAINS: Record<string, string> = {
  VECO: 'veco.com.ph',
  DLPC: 'davaolight.com',
  MORE: 'morepower.com.ph',
  CEPALCO: 'cepalco.com.ph',
  BENECO: 'beneco.com.ph',
  'BATELEC 1': 'batelec1.com',
  'BATELEC 2': 'batelec2.com.ph',
  AEC: 'angeles-electric.com',
  SFELAPCO: 'sfelapco.com',
  DECORP: 'decorp.com.ph',
  TEI: 'tei.com.ph',
  OEDC: 'oedc.com.ph',
  NEPC: 'nepc.com.ph',
  MECO: 'meco.com.ph',
  'SOCOTECO 2': 'socoteco2.com.ph',
  ZAMCELCO: 'zamcelco.com.ph',
  'ILECO 1': 'ileco1.com.ph',
  'ILECO 2': 'ileco2.com.ph',
  'ILECO 3': 'ileco3.com.ph',
  'CEBECO 1': 'cebeco1.com.ph',
  'CEBECO 2': 'cebeco2.com.ph',
  'CEBECO 3': 'cebeco3.com.ph',
  'PELCO 1': 'pelco1.com.ph',
  'PELCO 2': 'pelco2.com.ph',
  'PELCO 3': 'pelco3.com.ph',
  'CASURECO 1': 'casureco1.com.ph',
  'CASURECO 2': 'casureco2.com.ph',
  'CASURECO 3': 'casureco3.com.ph',
  'CASURECO 4': 'casureco4.com.ph',
  ALECO: 'albaypower.com',
};

const PROVIDER_LOGO_URLS: Record<string, string> = {
  MERALCO: 'https://www.meralco.com.ph/images/brand/meralco-logomark-20261103.png',
};

const BADGE_COLORS = [
  '#146C94',
  '#6B4E9B',
  '#16836B',
  '#B04A3A',
  '#A06A15',
  '#3E6598',
  '#8A4F73',
  '#52733A',
];

function providerMark(code: string): { initials: string; color: string } {
  if (code === 'MERALCO') return { initials: 'M', color: '#F58220' };

  let hash = 0;
  for (const char of code) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const parts = code.trim().split(/\s+/);
  const initials = parts.length > 1
    ? `${parts[0]?.[0] ?? ''}${parts[parts.length - 1]?.[0] ?? ''}`
    : code.replace(/[^A-Z0-9]/gi, '').slice(0, 3).toUpperCase();
  return { initials, color: BADGE_COLORS[hash % BADGE_COLORS.length] ?? BADGE_COLORS[0] };
}

export function utilityProviderImageUrl(code: string, logoUrl?: string | null): string | null {
  if (PROVIDER_LOGO_URLS[code]) return PROVIDER_LOGO_URLS[code];
  if (logoUrl) return logoUrl;
  const domain = FAVICON_DOMAINS[code];
  return domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=128` : null;
}

export function UtilityProviderLogo({
  code,
  logoUrl,
  size = 36,
}: {
  code: string;
  logoUrl?: string | null;
  size?: number;
}) {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const imageUrl = utilityProviderImageUrl(code, logoUrl);
  const mark = providerMark(code);

  if (imageUrl && imageUrl !== failedImageUrl) {
    return (
      <View style={[styles.imageFrame, { width: size, height: size, borderRadius: size * 0.26 }]}>
        <Image
          source={{ uri: imageUrl }}
          style={{ width: size * 0.72, height: size * 0.72 }}
          resizeMode="contain"
          onError={() => setFailedImageUrl(imageUrl)}
          accessibilityLabel={`${code} utility logo`}
        />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.badge,
        { width: size, height: size, borderRadius: size * 0.26, backgroundColor: mark.color },
      ]}
      accessibilityLabel={`${code} provider mark`}
    >
      <Ionicons name="flash" size={size * 0.3} color="#FFFFFF" />
      <Text style={[styles.initials, { fontSize: Math.max(8, size * 0.25) }]} numberOfLines={1}>
        {mark.initials}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  imageFrame: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.12)',
    overflow: 'hidden',
  },
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  initials: {
    color: '#FFFFFF',
    fontWeight: '800',
    marginTop: -1,
  },
});
