import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeIn } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AppText as Text } from '../../components/app-text';
import { useUiAlert } from '../../components/ui-alert';
import {
  AuthInput,
  AuthShell,
  Banner,
  OtpInput,
  OutlineButton,
  PrimaryButton,
  palette,
} from '../../components/auth-ui';
import { brand } from '../../components/brand-fonts';
import {
  isGoogleOnboardingRequired,
  isGoogleSignInCancelled,
  isGoogleSignInInProgress,
  sendWelcomeEmailIfNew,
  signInWithGoogle,
  supabase,
} from '../../lib/supabase';
import { useAuth } from '../../hooks/use-auth';
import { apiFetch } from '../../lib/api';

export default function LoginScreen() {
  const router = useRouter();
  const showUiAlert = useUiAlert();
  const { ready, isLoggedIn, user } = useAuth();
  const { email: emailParam } = useLocalSearchParams<{ email?: string | string[] }>();
  const [email, setEmail] = useState('');
  const [prefilledEmail, setPrefilledEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<string | null>(null);
  const [twoFactorDigits, setTwoFactorDigits] = useState<string[]>(['', '', '', '', '', '']);
  const twoFactorOtp = twoFactorDigits.join('');
  const twoFactorInputs = useRef<(TextInput | null)[]>([]);
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);
  const [twoFactorMessage, setTwoFactorMessage] = useState('');

  useEffect(() => {
    if (!ready || !isLoggedIn || isGoogleSignInInProgress()) return;
    router.replace(isGoogleOnboardingRequired(user) ? '/google-onboarding' : '/home');
  }, [ready, isLoggedIn, router, user]);

  useEffect(() => {
    const incoming = Array.isArray(emailParam) ? emailParam[0] : emailParam;
    const value = (incoming ?? '').trim().toLowerCase();
    if (!value || value === prefilledEmail) return;
    const timer = setTimeout(() => {
      setEmail(value);
      setPrefilledEmail(value);
    }, 0);
    return () => clearTimeout(timer);
  }, [emailParam, prefilledEmail]);
  const notice = prefilledEmail
    ? `Your email for ${prefilledEmail} is verified. Sign in with your credentials.`
    : null;

  const handleLogin = async () => {
    const trimmedEmail = email.trim();

    if (!trimmedEmail || !password) {
      setError('Email and password are required.');
      return;
    }

    const isValidEmail = /.+@.+\..+/.test(trimmedEmail);
    if (!isValidEmail) {
      setError('Enter a valid email address.');
      return;
    }

    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const response = await apiFetch('/accounts/2fa/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail.toLowerCase(), password }),
      });

      const result = (await response.json()) as {
        message?: string;
        error?: string;
        requiresTwoFactor?: boolean;
        challengeId?: string;
        session?: { access_token: string; refresh_token: string };
      };
      if (!response.ok) throw new Error(result.error ?? result.message ?? 'Unable to sign in right now.');

      if (result.requiresTwoFactor && result.challengeId) {
        setTwoFactorChallenge(result.challengeId);
        setTwoFactorMessage(result.message ?? 'A verification code was sent to your email.');
        setTwoFactorDigits(['', '', '', '', '', '']);
        requestAnimationFrame(() => twoFactorInputs.current[0]?.focus());
        return;
      }

      if (!result.session) throw new Error('The sign-in service returned an incomplete session.');
      const { error: sessionError } = await supabase.auth.setSession(result.session);
      if (sessionError) throw sessionError;
      void sendWelcomeEmailIfNew();

      setSubmitting(false);
      router.replace('/home');
    } catch (authError) {
      const message = authError instanceof Error ? authError.message : 'Unable to sign in right now.';
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleTwoFactorDigit = (index: number, value: string) => {
    const digits = value.replace(/\D/g, '');
    setTwoFactorDigits((previous) => {
      const next = [...previous];
      if (digits.length > 1) {
        digits.slice(0, 6 - index).split('').forEach((digit, offset) => {
          next[index + offset] = digit;
        });
      } else {
        next[index] = digits;
      }
      return next;
    });

    if (digits.length > 1) {
      const focusIndex = Math.min(index + digits.length, 5);
      requestAnimationFrame(() => twoFactorInputs.current[focusIndex]?.focus());
    } else if (digits && index < 5) {
      requestAnimationFrame(() => twoFactorInputs.current[index + 1]?.focus());
    }
  };

  const handleTwoFactorKeyPress = (index: number, key: string) => {
    if (key !== 'Backspace') return;
    if (twoFactorDigits[index]) {
      setTwoFactorDigits((previous) => {
        const next = [...previous];
        next[index] = '';
        return next;
      });
      return;
    }
    if (index > 0) {
      twoFactorInputs.current[index - 1]?.focus();
      setTwoFactorDigits((previous) => {
        const next = [...previous];
        next[index - 1] = '';
        return next;
      });
    }
  };

  const verifyTwoFactor = async () => {
    if (!twoFactorChallenge || !/^\d{6}$/.test(twoFactorOtp)) {
      setError('Enter the 6-digit code sent to your email.');
      return;
    }
    setTwoFactorBusy(true);
    setError(null);
    try {
      const response = await apiFetch('/accounts/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: twoFactorChallenge, otp: twoFactorOtp }),
      });
      const result = (await response.json()) as {
        message?: string;
        error?: string;
        session?: { access_token: string; refresh_token: string };
      };

      if (!response.ok || !result.session) throw new Error(result.error ?? result.message ?? 'Unable to verify the code.');
      const { error: sessionError } = await supabase.auth.setSession(result.session);
      if (sessionError) throw sessionError;
      void sendWelcomeEmailIfNew();
      setTwoFactorChallenge(null);
      router.replace('/home');
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Unable to verify the code.');
    } finally {
      setTwoFactorBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    setGoogleSubmitting(true);
    setError(null);
    try {
      const result = await signInWithGoogle();
      router.replace(result.isNewUser ? '/google-onboarding' : '/home');
    } catch (authError) {
      if (!isGoogleSignInCancelled(authError)) {
        const message = authError instanceof Error ? authError.message : 'Unable to sign in with Google right now.';
        setError(message);
        showUiAlert('Google sign-in failed', message);
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  return (
    <>
      <AuthShell
        title="Welcome back"
        subtitle="Sign in to your BawatPieza account."
        footer={
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>Don&apos;t have an account?</Text>
            <Pressable onPress={() => router.push('/signup')} hitSlop={8} accessibilityRole="link">
              <Text style={styles.footerLink}>Sign up</Text>
            </Pressable>
          </View>
        }
      >
        {notice ? <Banner kind="success">{notice}</Banner> : null}
        {error && twoFactorChallenge === null ? <Banner kind="error">{error}</Banner> : null}

        <Animated.View entering={FadeInDown.duration(480).delay(80)}>
        <AuthInput
          label="Email"
          icon="mail-outline"
          placeholder="you@example.com"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="emailAddress"
        />
        <AuthInput
          label="Password"
          icon="lock-closed-outline"
          value={password}
          onChangeText={setPassword}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoComplete="password"
          textContentType="password"
          right={
            <Pressable
              onPress={() => setShowPassword((v) => !v)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
            >
              <Ionicons
                name={showPassword ? 'eye-outline' : 'eye-off-outline'}
                size={20}
                color={palette.faint}
              />
            </Pressable>
          }
        />

        <View style={styles.rememberRow}>
          <Pressable
            style={styles.checkboxWrap}
            onPress={() => setRemember((value) => !value)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: remember }}
            hitSlop={6}
          >
            <View style={[styles.checkbox, remember && styles.checkboxChecked]}>
              {remember ? <Ionicons name="checkmark" size={13} color="#FFFFFF" /> : null}
            </View>
            <Text style={styles.rememberText}>Remember me</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/forgot-password')} hitSlop={8} accessibilityRole="link">
            <Text style={styles.linkText}>Forgot password?</Text>
          </Pressable>
        </View>

        <PrimaryButton label="Sign in" onPress={handleLogin} loading={submitting} />
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(480).delay(200)}>
        <View style={styles.dividerRow}>
          <View style={styles.divider} />
          <Text style={styles.dividerText}>or</Text>
          <View style={styles.divider} />
        </View>

        <OutlineButton
          label={googleSubmitting ? 'Connecting to Google...' : 'Continue with Google'}
          icon="logo-google"
          iconColor="#EA4335"
          loading={googleSubmitting}
          disabled={submitting}
          onPress={handleGoogleLogin}
        />
        <View style={styles.secureNote}>
          <Ionicons name="shield-checkmark-outline" size={14} color={palette.faint} />
          <Text style={styles.secureNoteText}>Protected with two-step verification</Text>
        </View>
        </Animated.View>
      </AuthShell>

      <Modal
        visible={twoFactorChallenge !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setTwoFactorChallenge(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.twoFactorOverlay}
        >
          <Animated.View entering={FadeInDown.duration(260)} style={styles.twoFactorCard}>
            <View style={styles.twoFactorIcon}>
              <Ionicons name="shield-checkmark-outline" size={28} color={palette.orangeDeep} />
            </View>
            <Text style={styles.twoFactorTitle}>Verify your sign-in</Text>
            <Text style={styles.twoFactorMessage}>{twoFactorMessage}</Text>
            <OtpInput
              digits={twoFactorDigits}
              onChangeDigit={handleTwoFactorDigit}
              onKeyPress={handleTwoFactorKeyPress}
              inputRefs={twoFactorInputs}
              maxLength={(index) => (index === 0 ? 6 : 1)}
              editable={!twoFactorBusy}
              autoFocus
              style={styles.twoFactorOtp}
            />
            {error ? (
              <View style={styles.twoFactorBanner}>
                <Banner kind="error">{error}</Banner>
              </View>
            ) : null}
            <PrimaryButton
              label="Verify and sign in"
              icon={null}
              onPress={verifyTwoFactor}
              loading={twoFactorBusy}
              style={styles.twoFactorButton}
            />
            <Pressable
              onPress={() => setTwoFactorChallenge(null)}
              disabled={twoFactorBusy}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text style={styles.twoFactorCancel}>Cancel</Text>
            </Pressable>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
    marginBottom: 24,
  },
  checkboxWrap: { flexDirection: 'row', alignItems: 'center' },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#D5DAE3',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  checkboxChecked: { backgroundColor: palette.orange, borderColor: palette.orange },
  rememberText: { color: palette.muted, fontSize: 13, fontFamily: brand.medium },
  linkText: { color: palette.orangeDeep, fontSize: 13, fontFamily: brand.bold },

  dividerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 22 },
  divider: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.line },
  dividerText: {
    color: palette.faint,
    fontSize: 11,
    marginHorizontal: 16,
    fontFamily: brand.semibold,
    textTransform: 'uppercase',
    letterSpacing: 1.6,
  },
  secureNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 20 },
  secureNoteText: { color: palette.faint, fontSize: 12, fontFamily: brand.medium, letterSpacing: 0.2 },

  footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  footerText: { color: palette.muted, fontSize: 14, fontFamily: brand.medium },
  footerLink: { color: palette.orangeDeep, fontSize: 14, fontFamily: brand.extrabold, marginLeft: 6 },

  twoFactorOverlay: {
    flex: 1,
    backgroundColor: 'rgba(10,14,26,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  twoFactorCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 32,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 26,
    paddingTop: 30,
    paddingBottom: 22,
    alignItems: 'center',
    shadowColor: '#0F172A', shadowOpacity: 0.25, shadowRadius: 30, shadowOffset: { width: 0, height: 16 }, elevation: 12,
  },
  twoFactorIcon: {
    width: 64,
    height: 64,
    borderRadius: 22,
    backgroundColor: palette.soft,
    borderWidth: 1,
    borderColor: palette.softLine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  twoFactorTitle: { color: palette.ink, fontSize: 22, fontFamily: brand.extrabold, marginTop: 18, letterSpacing: -0.4 },
  twoFactorMessage: {
    color: palette.muted,
    fontSize: 13,
    fontFamily: brand.medium,
    lineHeight: 20,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 24,
  },
  twoFactorOtp: { marginBottom: 18 },
  twoFactorBanner: { alignSelf: 'stretch' },
  twoFactorButton: { width: '100%', marginBottom: 12 },
  twoFactorCancel: { color: palette.muted, fontSize: 14, fontFamily: brand.semibold, padding: 6 },
});