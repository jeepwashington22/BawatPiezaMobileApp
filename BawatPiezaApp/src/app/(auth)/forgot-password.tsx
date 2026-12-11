import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInRight } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { AppText as Text } from '../../components/app-text';
import {
  AuthInput,
  AuthShell,
  Banner,
  OtpInput,
  PrimaryButton,
  TileMeter,
  palette,
} from '../../components/auth-ui';
import { brand } from '../../components/brand-fonts';
import { apiFetch } from '../../lib/api';
import { describeApiFailure } from '../../lib/network';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from '../../lib/validation';

const NETWORK_FALLBACK = 'Unable to reach the server. Check your connection and try again.';

type Step = 'email' | 'otp' | 'reset' | 'done';

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpInputs = useRef<(TextInput | null)[]>([]);
  const otp = otpDigits.join('');
  const [resetToken, setResetToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const passwordChecks = [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, met: password.length >= PASSWORD_MIN_LENGTH },
    { label: 'One uppercase letter (A-Z)', met: /[A-Z]/.test(password) },
    { label: 'One lowercase letter (a-z)', met: /[a-z]/.test(password) },
    { label: 'One number (0-9)', met: /\d/.test(password) },
    { label: 'One special character', met: /[^A-Za-z0-9]/.test(password) },
  ];

  const requestOtp = async () => {
    setError(null);
    if (!/.+@.+\..+/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/accounts/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? json?.message ?? 'Failed to send code');
      setInfo(json?.message ?? 'Verification code sent.');
      setOtpDigits(['', '', '', '', '', '']);
      setStep('otp');
    } catch (e) {
      setError(describeApiFailure(e, NETWORK_FALLBACK));
    } finally {
      setBusy(false);
    }
  };

  const setOtpDigit = (index: number, char: string) => {
    const clean = char.replace(/[^0-9]/g, '');
    setOtpDigits((prev) => {
      const next = [...prev];
      // Support paste / autofill of multiple digits into one box.
      if (clean.length > 1) {
        const chars = clean.slice(0, 6 - index).split('');
        chars.forEach((c, offset) => {
          next[index + offset] = c;
        });
        const focusIndex = Math.min(index + chars.length, 5);
        requestAnimationFrame(() => otpInputs.current[focusIndex]?.focus());
        return next;
      }
      next[index] = clean.slice(-1);
      return next;
    });
    if (clean.length === 1 && index < 5) {
      otpInputs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyPress = (index: number, key: string) => {
    if (key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputs.current[index - 1]?.focus();
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index - 1] = '';
        return next;
      });
    }
  };

  const clearOtp = () => {
    setOtpDigits(['', '', '', '', '', '']);
    requestAnimationFrame(() => otpInputs.current[0]?.focus());
  };

  const verifyOtp = async () => {
    setError(null);
    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Enter the 6-digit code from your email.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/accounts/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), otp: otp.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? json?.message ?? 'Invalid code');
      setResetToken(json.resetToken);
      setInfo('Code verified. Choose a new password.');
      setStep('reset');
    } catch (e) {
      setError(describeApiFailure(e, NETWORK_FALLBACK));
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    setError(null);
    const validationError = validateNewPassword(password, confirm);
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/accounts/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetToken, password }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? json?.message ?? 'Failed to reset password');
      setInfo('Password updated. You can now sign in.');
      setStep('done');
    } catch (e) {
      setError(describeApiFailure(e, NETWORK_FALLBACK));
    } finally {
      setBusy(false);
    }
  };

  const STEP_ORDER: Step[] = ['email', 'otp', 'reset', 'done'];
  const stepIndex = STEP_ORDER.indexOf(step);
  const subtitle =
    step === 'email'
      ? "We'll email you a 6-digit verification code."
      : step === 'otp'
        ? `Enter the code sent to ${email}.`
        : step === 'reset'
          ? 'Choose a new password for your account.'
          : 'All set.';

  const visibilityToggle = (
    <Pressable
      onPress={() => setShowPassword((value) => !value)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
    >
      <Ionicons name={showPassword ? 'eye-outline' : 'eye-off-outline'} size={20} color={palette.faint} />
    </Pressable>
  );

  return (
    <AuthShell
      logoSize="md"
      title="Forgot password?"
      subtitle={subtitle}
      onBack={() => router.back()}
      backLabel="Back to sign in"
    >
      <TileMeter
        total={STEP_ORDER.length}
        filled={stepIndex + 1}
        height={4}
        style={styles.stepMeter}
        accessibilityLabel={`Step ${stepIndex + 1} of ${STEP_ORDER.length}`}
      />

      {info && step !== 'done' ? <Banner kind="info">{info}</Banner> : null}
      {error ? <Banner kind="error">{error}</Banner> : null}

      {step === 'email' && (
        <Animated.View key="email" entering={FadeInRight.duration(320)}>
          <AuthInput
            label="Email"
            icon="mail-outline"
            placeholder="you@example.com"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
            autoComplete="email"
          />
          <PrimaryButton
            label="Send verification code"
            icon="paper-plane-outline"
            onPress={requestOtp}
            loading={busy}
            style={styles.action}
          />
        </Animated.View>
      )}

      {step === 'otp' && (
        <Animated.View key="otp" entering={FadeInRight.duration(320)}>
          <Text style={styles.otpLabel}>6-digit code · expires in 5 minutes</Text>
          <OtpInput
            digits={otpDigits}
            onChangeDigit={setOtpDigit}
            onKeyPress={handleOtpKeyPress}
            inputRefs={otpInputs}
            editable={!busy}
            autoFocus
          />
          <Pressable onPress={clearOtp} disabled={busy} hitSlop={8} style={styles.otpClearRow} accessibilityRole="button">
            <Text style={styles.linkText}>Clear code</Text>
          </Pressable>
          <PrimaryButton
            label="Verify code"
            icon="shield-checkmark-outline"
            onPress={verifyOtp}
            loading={busy}
            style={styles.action}
          />
          <Pressable onPress={requestOtp} disabled={busy} hitSlop={8} style={styles.resendRow} accessibilityRole="button">
            <Text style={styles.linkText}>Resend code</Text>
          </Pressable>
        </Animated.View>
      )}

      {step === 'reset' && (
        <Animated.View key="reset" entering={FadeInRight.duration(320)}>
          <AuthInput
            label="New password"
            icon="lock-closed-outline"
            placeholder={`At least ${PASSWORD_MIN_LENGTH} characters with upper/lowercase, number & symbol`}
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            right={visibilityToggle}
          />
          <View style={styles.passwordChecklist}>
            <Text style={styles.passwordChecklistTitle}>Password requirements</Text>
            {passwordChecks.map((check) => (
              <View key={check.label} style={styles.passwordCheckRow}>
                <Ionicons
                  name={check.met ? 'checkmark-circle' : 'ellipse-outline'}
                  size={15}
                  color={check.met ? palette.success : palette.faint}
                />
                <Text style={[styles.passwordCheckText, check.met && styles.passwordCheckTextMet]}>
                  {check.label}
                </Text>
              </View>
            ))}
          </View>
          <AuthInput
            label="Confirm new password"
            icon="lock-closed-outline"
            placeholder="Repeat new password"
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            hasError={confirm.length > 0 && confirm !== password}
          />
          <PrimaryButton
            label="Update password"
            icon="checkmark"
            onPress={resetPassword}
            loading={busy}
            style={styles.action}
          />
        </Animated.View>
      )}

      {step === 'done' && (
        <Animated.View key="done" entering={FadeInRight.duration(320)}>
          <Banner kind="success">Your password has been changed successfully.</Banner>
          <PrimaryButton label="Sign in now" onPress={() => router.replace('/')} style={styles.action} />
        </Animated.View>
      )}
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  stepMeter: { marginBottom: 26 },
  action: { marginTop: 10 },
  passwordChecklist: { marginTop: -4, marginBottom: 14, marginLeft: 4 },
  passwordChecklistTitle: {
    color: palette.ink,
    fontSize: 12,
    fontFamily: brand.bold,
    marginBottom: 4,
  },
  passwordCheckRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 3 },
  passwordCheckText: { color: palette.muted, fontSize: 12, fontFamily: brand.medium },
  passwordCheckTextMet: { color: palette.success },
  otpLabel: {
    color: palette.muted,
    fontSize: 11,
    fontFamily: brand.semibold,
    marginBottom: 14,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
  },
  otpClearRow: { alignSelf: 'flex-end', paddingVertical: 10 },
  resendRow: { alignSelf: 'center', paddingVertical: 16 },
  linkText: { color: palette.orangeDeep, fontSize: 13, fontFamily: brand.bold },
});