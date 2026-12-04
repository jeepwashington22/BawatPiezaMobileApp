import React, { forwardRef, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { AppText as Text } from './app-text';
import { brand, useBrandFonts } from './brand-fonts';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

/* --------------------------------- tokens --------------------------------- */

export const palette = {
  ink: '#0A2A4A',
  body: 'rgba(10, 42, 74, 0.80)',
  muted: 'rgba(10, 42, 74, 0.60)',
  faint: 'rgba(10, 42, 74, 0.38)',
  line: 'rgba(10, 42, 74, 0.14)',
  soft: '#F4F7FA',
  softLine: 'rgba(10, 42, 74, 0.08)',
  track: 'rgba(10, 42, 74, 0.10)',
  /** Primary button color. */
  button: 'rgba(10, 42, 74, 0.60)',
  /** The one spark of brand color (dark blue): focus, progress, links. */
  /** Accent is dark blue now. Key names kept so every screen picks it up. */
  orange: '#1D4E89',
  orangeDeep: '#0F3460',
  success: '#16A34A',
  danger: '#DC2626',
};

/* ------------------------------ ambient backdrop --------------------------- */

/** Edge-less warm wash behind the logo. No rings, no outlines, nothing circular. */
function AmbientGlow() {
  return (
    <View style={s.ambient} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <RadialGradient id="glowWarm" cx="50%" cy="18%" rx="70%" ry="70%" fx="50%" fy="18%">
            <Stop offset="0" stopColor="#7FA3D1" stopOpacity="0.30" />
            <Stop offset="0.55" stopColor="#BFD3EC" stopOpacity="0.10" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="glowCool" cx="95%" cy="0%" rx="60%" ry="55%" fx="95%" fy="0%">
            <Stop offset="0" stopColor="#DCE6F4" stopOpacity="0.45" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#glowWarm)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#glowCool)" />
      </Svg>
    </View>
  );
}

/* ------------------------------- page shell -------------------------------- */

const LOGO = {
  lg: { w: 156, h: 122 },
  md: { w: 140, h: 110 },
};

export function AuthShell({
  title,
  subtitle,
  onBack,
  backLabel = 'Back',
  logoSize = 'lg',
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  logoSize?: 'lg' | 'md';
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const fontsReady = useBrandFonts();
  const insets = useSafeAreaInsets();
  const logo = LOGO[logoSize];

  if (!fontsReady) return <View style={s.root} />;

  return (
    <View style={s.root}>
      <AmbientGlow />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.flex}>
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 6, paddingBottom: insets.bottom + 32 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          showsVerticalScrollIndicator={false}
        >
          <View style={[s.header, { height: logo.h, marginTop: 14 }]}>
            <Animated.View entering={FadeIn.duration(700)}>
            <Image
              source={require('../../assets/images/LOGO3.png')}
              style={{ width: logo.w, height: logo.h }}
              resizeMode="contain"
              accessibilityLabel="BawatPieza logo"
            />
            </Animated.View>
          </View>

          <Animated.View entering={FadeInDown.duration(460).delay(120)} style={s.content}>
            <Text style={s.title}>{title}</Text>
            {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
            <View style={s.card}>{children}</View>
            {footer ? <View style={s.footer}>{footer}</View> : null}
          </Animated.View>
        </ScrollView>

        {onBack ? (
          <Pressable
            onPress={onBack}
            hitSlop={8}
            style={[s.backPill, { top: insets.top + 10 }]}
            accessibilityRole="button"
            accessibilityLabel={backLabel}
          >
            <Ionicons name="arrow-back" size={19} color={palette.ink} />
          </Pressable>
        ) : null}
      </KeyboardAvoidingView>
    </View>
  );
}

/* --------------------------- floating-label input -------------------------- */

export type AuthInputProps = Omit<TextInputProps, 'style' | 'placeholderTextColor'> & {
  label: string;
  icon?: IconName;
  /** Fixed text shown before the typed value, e.g. "+639". Keeps the label lifted. */
  prefix?: string;
  /** Element shown at the right edge, e.g. a show/hide password button. */
  right?: React.ReactNode;
  alwaysLifted?: boolean;
  hasError?: boolean;
};

export const AuthInput = forwardRef<TextInput, AuthInputProps>(function AuthInput(
  { label, icon, prefix, right, alwaysLifted, hasError, onFocus, onBlur, placeholder, value, ...rest },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const lifted = focused || Boolean(alwaysLifted) || Boolean(value);
  const focus = useSharedValue(0);
  const lift = useSharedValue(lifted ? 1 : 0);

  useEffect(() => {
    focus.value = withTiming(focused ? 1 : 0, { duration: 180 });
  }, [focused, focus]);
  useEffect(() => {
    lift.value = withTiming(lifted ? 1 : 0, { duration: 160 });
  }, [lifted, lift]);

  const boxStyle = useAnimatedStyle(() => ({
    borderColor: hasError
      ? palette.danger
      : interpolateColor(focus.value, [0, 1], [palette.softLine, palette.orange]),
    backgroundColor: interpolateColor(focus.value, [0, 1], [palette.soft, '#FFFFFF']),
    shadowOpacity: interpolate(focus.value, [0, 1], [0, 0.18]),
  }));

  const labelStyle = useAnimatedStyle(() => ({
    top: interpolate(lift.value, [0, 1], [22, 10]),
    fontSize: interpolate(lift.value, [0, 1], [15, 11]),
    color: interpolateColor(focus.value, [0, 1], [palette.muted, palette.orangeDeep]),
  }));

  const inset = icon ? 48 : 18;

  return (
    <Animated.View style={[s.inputBox, { paddingLeft: inset }, boxStyle]}>
      {icon ? (
        <Ionicons
          name={icon}
          size={19}
          color={focused ? palette.orangeDeep : palette.faint}
          style={s.inputIcon}
        />
      ) : null}
      <Animated.Text
        pointerEvents="none"
        numberOfLines={1}
        style={[s.floatLabel, { left: inset }, labelStyle]}
      >
        {label}
      </Animated.Text>
      {prefix ? <Text style={s.prefix}>{prefix}</Text> : null}
      <TextInput
        ref={ref}
        value={value}
        style={s.textInput}
        placeholder={focused || alwaysLifted ? placeholder : undefined}
        placeholderTextColor={palette.faint}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        {...rest}
      />
      {right ? <View style={s.inputRight}>{right}</View> : null}
    </Animated.View>
  );
});

/* ------------------------------- Google logo ------------------------------- */

/** Official four-colour Google "G". */
export function GoogleLogo({ size = 20 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityLabel="Google">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

/* --------------------------------- buttons --------------------------------- */

function PressScale({
  children,
  onPress,
  disabled,
  style,
  accessibilityLabel,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      onPressIn={() => {
        scale.value = withSpring(0.97, { damping: 18, stiffness: 300 });
      }}
      onPressOut={() => {
        scale.value = withSpring(1, { damping: 14, stiffness: 260 });
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={style}
    >
      <Animated.View style={animated}>{children}</Animated.View>
    </Pressable>
  );
}

export function PrimaryButton({
  label,
  onPress,
  loading,
  disabled,
  icon = 'arrow-forward',
  style,
}: {
  label: string;
  onPress?: () => void;
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName | null;
  style?: StyleProp<ViewStyle>;
}) {
  const off = Boolean(disabled || loading);
  return (
    <PressScale
      onPress={onPress}
      disabled={off}
      accessibilityLabel={label}
      style={[disabled && !loading ? s.dimmed : null, style]}
    >
      <View style={s.primaryInner}>
        {loading ? (
          <ActivityIndicator color="#FFFFFF" size="small" />
        ) : (
          <>
            <Text style={s.primaryText}>{label}</Text>
            {icon ? <Ionicons name={icon} size={18} color="#FFFFFF" /> : null}
          </>
        )}
      </View>
    </PressScale>
  );
}

export function OutlineButton({
  label,
  onPress,
  icon,
  iconColor = palette.ink,
  loading,
  disabled,
  style,
}: {
  label: string;
  onPress?: () => void;
  icon?: IconName;
  iconColor?: string;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityLabel={label}
      style={[disabled && !loading ? s.dimmed : null, style]}
    >
      <View style={s.outlineInner}>
        {loading ? (
          <ActivityIndicator size="small" color={iconColor} />
        ) : icon === 'logo-google' ? (
          <GoogleLogo size={20} />
        ) : icon ? (
          <Ionicons name={icon} size={19} color={iconColor} />
        ) : null}
        <Text style={s.outlineText}>{label}</Text>
      </View>
    </PressScale>
  );
}

/* --------------------------------- banners --------------------------------- */

const BANNER = {
  error: { bg: '#FEF2F2', border: '#FECACA', fg: '#991B1B', icon: 'alert-circle' as IconName },
  success: { bg: '#F0FDF4', border: '#BBF7D0', fg: '#166534', icon: 'checkmark-circle' as IconName },
  info: { bg: palette.soft, border: palette.softLine, fg: palette.ink, icon: 'information-circle' as IconName },
};

export function Banner({
  kind,
  children,
}: {
  kind: keyof typeof BANNER;
  children: React.ReactNode;
}) {
  const t = BANNER[kind];
  return (
    <Animated.View
      entering={FadeIn.duration(220)}
      accessibilityRole={kind === 'error' ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[s.banner, { backgroundColor: t.bg, borderColor: t.border }]}
    >
      <Ionicons name={t.icon} size={18} color={t.fg} style={s.bannerIcon} />
      <Text style={[s.bannerText, { color: t.fg }]}>{children}</Text>
    </Animated.View>
  );
}

/* ------------------------------- progress bar ------------------------------ */

function MeterTile({ on, height }: { on: boolean; height: number }) {
  const p = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    p.value = withTiming(on ? 1 : 0, { duration: 240 });
  }, [on, p]);
  const style = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(p.value, [0, 1], [palette.track, palette.orange]),
  }));
  return <Animated.View style={[{ flex: 1, height, borderRadius: 99 }, style]} />;
}

/** Segmented progress: each segment turns blue as progress is made. */
export function TileMeter({
  total,
  filled,
  height = 6,
  style,
  accessibilityLabel,
}: {
  total: number;
  filled: number;
  height?: number;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  return (
    <View
      style={[{ flexDirection: 'row', gap: 6 }, style]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: total, now: filled }}
    >
      {Array.from({ length: total }, (_, i) => (
        <MeterTile key={i} on={i < filled} height={height} />
      ))}
    </View>
  );
}

/* --------------------------------- OTP boxes -------------------------------- */

export function OtpInput({
  digits,
  onChangeDigit,
  onKeyPress,
  inputRefs,
  maxLength = 6,
  editable = true,
  autoFocus = false,
  style,
}: {
  digits: string[];
  onChangeDigit: (index: number, value: string) => void;
  onKeyPress: (index: number, key: string) => void;
  inputRefs: { current: (TextInput | null)[] };
  maxLength?: number | ((index: number) => number);
  editable?: boolean;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[s.otpRow, style]}>
      {digits.map((digit, index) => (
        <OtpBox
          key={index}
          index={index}
          total={digits.length}
          digit={digit}
          maxLength={typeof maxLength === 'function' ? maxLength(index) : maxLength}
          editable={editable}
          autoFocus={autoFocus && index === 0}
          onChangeDigit={onChangeDigit}
          onKeyPress={onKeyPress}
          setRef={(el) => {
            inputRefs.current[index] = el;
          }}
        />
      ))}
    </View>
  );
}

function OtpBox({
  index,
  total,
  digit,
  maxLength,
  editable,
  autoFocus,
  onChangeDigit,
  onKeyPress,
  setRef,
}: {
  index: number;
  total: number;
  digit: string;
  maxLength: number;
  editable: boolean;
  autoFocus: boolean;
  onChangeDigit: (index: number, value: string) => void;
  onKeyPress: (index: number, key: string) => void;
  setRef: (el: TextInput | null) => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      ref={setRef}
      value={digit}
      onChangeText={(text) => onChangeDigit(index, text)}
      onKeyPress={({ nativeEvent }) => onKeyPress(index, nativeEvent.key)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      keyboardType="number-pad"
      textContentType="oneTimeCode"
      autoComplete="sms-otp"
      maxLength={maxLength}
      selectTextOnFocus
      editable={editable}
      autoFocus={autoFocus}
      placeholder="•"
      placeholderTextColor={palette.faint}
      textAlign="center"
      accessibilityLabel={`Verification code digit ${index + 1} of ${total}`}
      style={[s.otpBox, digit ? s.otpBoxFilled : null, focused ? s.otpBoxFocused : null]}
    />
  );
}

/* --------------------------------- styles ---------------------------------- */

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },
  flex: { flex: 1 },
  ambient: { position: 'absolute', top: 0, left: 0, right: 0, height: 520 },

  header: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backPill: {
    position: 'absolute',
    left: 18,
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.85)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    shadowColor: palette.ink,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
    zIndex: 5,
  },

  content: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    paddingHorizontal: 28,
    paddingTop: 2,
  },
  title: {
    color: palette.ink,
    fontSize: 32,
    lineHeight: 38,
    textAlign: 'center',
    fontFamily: brand.extrabold,
    letterSpacing: -0.8,
    marginTop: 14,
  },
  subtitle: {
    color: palette.muted,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    fontFamily: brand.medium,
    marginTop: 8,
    alignSelf: 'center',
    maxWidth: 320,
  },
  card: { marginTop: 30 },
  footer: {
    marginTop: 30,
    paddingTop: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.line,
  },

  inputBox: {
    height: 62,
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: 16,
    borderWidth: 1,
    paddingRight: 16,
    marginBottom: 14,
    shadowColor: palette.orange,
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 16,
  },
  inputIcon: { position: 'absolute', left: 18, top: 23 },
  floatLabel: { position: 'absolute', fontFamily: brand.semibold },
  textInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    color: palette.ink,
    paddingTop: 26,
    paddingBottom: 6,
    paddingHorizontal: 0,
    fontFamily: brand.medium,
  },
  prefix: {
    color: palette.ink,
    fontSize: 15,
    fontFamily: brand.semibold,
    paddingTop: 26,
    paddingBottom: 6,
    marginRight: 4,
  },
  inputRight: { justifyContent: 'center', paddingLeft: 10 },

  primaryInner: {
    height: 58,
    borderRadius: 16,
    backgroundColor: palette.ink,
    shadowColor: palette.ink,
    shadowOpacity: 0.16,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 22,
  },
  primaryText: { color: '#FFFFFF', fontSize: 16, fontFamily: brand.bold, letterSpacing: 0.3 },
  dimmed: { opacity: 0.5 },

  outlineInner: {
    minHeight: 56,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: '#FFFFFF',
    shadowColor: palette.ink,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 20,
  },
  outlineText: { color: palette.ink, fontSize: 15, fontFamily: brand.bold },

  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 13,
    marginBottom: 16,
  },
  bannerIcon: { marginRight: 8, marginTop: 1 },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 19, fontFamily: brand.semibold },

  otpRow: { width: '100%', flexDirection: 'row', gap: 8 },
  otpBox: {
    flex: 1,
    minWidth: 0,
    height: 62,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.softLine,
    backgroundColor: palette.soft,
    color: palette.ink,
    fontSize: 22,
    fontFamily: brand.extrabold,
    textAlign: 'center',
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  otpBoxFilled: { borderColor: palette.line, backgroundColor: '#FFFFFF', shadowColor: palette.ink, shadowOpacity: 0.05, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  otpBoxFocused: {
    borderColor: palette.orange,
    backgroundColor: '#FFFFFF',
    shadowColor: palette.orange,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
});