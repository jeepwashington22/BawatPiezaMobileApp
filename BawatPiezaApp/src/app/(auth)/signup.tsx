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
import Animated, { FadeInDown, FadeInRight } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { AppText as Text } from '../../components/app-text';
import {
  AuthInput,
  AuthShell,
  Banner,
  OtpInput,
  OutlineButton,
  PrimaryButton,
  TileMeter,
  palette,
  type AuthInputProps,
} from '../../components/auth-ui';
import { brand } from '../../components/brand-fonts';
import { isEmailRegistered, termsAcceptanceMetadata } from '../../lib/supabase';
import { useAuth } from '../../hooks/use-auth';
import { TermsModal } from '../../components/terms-modal';
import { TileLoader } from '../../components/tile-loader';
import { apiFetch } from '../../lib/api';
import { describeApiFailure } from '../../lib/network';
import {
  PASSWORD_MIN_LENGTH,
  validateContactNumber,
  validateEmail,
  validateNamePart,
  validateNewPassword,
} from '../../lib/validation';

type IconName = keyof typeof Ionicons.glyphMap;

type Step = 0 | 1 | 2;

export default function SignupScreen() {
  const router = useRouter();
  const { ready, isLoggedIn } = useAuth();
  const [step, setStep] = useState<Step>(0);
  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [contactDigits, setContactDigits] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [termsVisible, setTermsVisible] = useState(false);
  const [termsOpened, setTermsOpened] = useState(false);
  const [termsAcceptedAt, setTermsAcceptedAt] = useState<string | null>(null);
  const [successVisible, setSuccessVisible] = useState(false);
  const [createdEmail, setCreatedEmail] = useState('');
  const [emailSent, setEmailSent] = useState(true);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpInputs = useRef<(TextInput | null)[]>([]);
  const otpCode = otpDigits.join('');
  const [justSignedUp, setJustSignedUp] = useState(false);

  useEffect(() => {
    if (ready && isLoggedIn && !successVisible && !submitting && !justSignedUp) {
      router.replace('/home');
    }
  }, [ready, isLoggedIn, successVisible, submitting, justSignedUp, router]);

  const validateStep = (): string | null => {
    if (step === 0) {
      return validateNamePart(firstName, 'First name') || validateNamePart(lastName, 'Last name');
    }
    if (step === 1) {
      return validateEmail(email) || validateContactNumber(`+639${contactDigits}`);
    }
    return validateNewPassword(password, confirmPassword);
  };

  const nextStep = async () => {
    const validationError = validateStep();
    if (validationError) {
      setError(validationError);
      return;
    }

    if (step === 1) {
      setCheckingEmail(true);
      setError(null);
      try {
        if (await isEmailRegistered(email)) {
          setError('This email is already registered. Please sign in or use another email address.');
          return;
        }
      } finally {
        setCheckingEmail(false);
      }
    }

    setError(null);
    setStep((current) => Math.min(2, current + 1) as Step);
  };

  const handleSignup = async () => {
    const validationError = validateStep();
    if (validationError) {
      setError(validationError);
      return;
    }
    if (!termsOpened || !termsAcceptedAt) {
      setError('Please read and agree to the Terms & Conditions before creating your account.');
      return;
    }

    setSubmitting(true);
    setJustSignedUp(true);
    setError(null);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const response = await apiFetch('/accounts/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: normalizedEmail,
          password,
          firstname: firstName.trim(),
          middlename: middleName.trim(),
          lastname: lastName.trim(),
          contactNumber: `+639${contactDigits}`,
          ...termsAcceptanceMetadata(termsAcceptedAt),
        }),
      });
      const result = (await response.json()) as {
        email?: string;
        verificationEmailSent?: boolean;
        error?: string;
        message?: string;
      };
      if (!response.ok) {
        throw new Error(result.error ?? result.message ?? 'Could not create your account.');
      }

      setCreatedEmail(result.email ?? normalizedEmail);
      setEmailSent(result.verificationEmailSent === true);
      setResendMessage(result.verificationEmailSent ? 'Verification code sent. Check your inbox and spam folder.' : null);
      setVerificationError(
        result.verificationEmailSent
          ? null
          : result.message ?? 'Your account was created, but the verification email could not be sent. Try resending the code.',
      );
      setOtpDigits(['', '', '', '', '', '']);
      setVerified(false);
      setJustSignedUp(false);
      setSuccessVisible(true);
    } catch (signupError) {
      setJustSignedUp(false);
      setError(describeApiFailure(signupError, 'Unable to reach the server. Check your connection and try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    const target = (createdEmail || email).trim().toLowerCase();
    if (!target) {
      setResendMessage('Enter your email address first, then resend the verification email.');
      return;
    }
    setResending(true);
    setResendMessage(null);
    setVerificationError(null);
    try {
      const response = await apiFetch('/accounts/signup/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: target }),
      });
      const result = (await response.json()) as {
        verificationEmailSent?: boolean;
        alreadyVerified?: boolean;
        error?: string;
        message?: string;
      };
      if (!response.ok) {
        throw new Error(result.error ?? result.message ?? 'Could not send a verification code.');
      }
      if (result.alreadyVerified) {
        setEmailSent(false);
        setVerified(true);
        setJustSignedUp(false);
        setResendMessage('This email is already verified. Continue to sign in with your credentials.');
        return;
      }
      setEmailSent(result.verificationEmailSent === true);
      if (result.verificationEmailSent) {
        setResendMessage(result.message ?? 'Verification email sent. Check your inbox and spam folder.');
      } else {
        setVerificationError(result.message ?? 'Could not send the verification code. Please try again shortly.');
      }
    } catch (resendError) {
      setVerificationError(describeApiFailure(resendError, 'Could not send the verification code. Check your connection and try again.'));
    } finally {
      setResending(false);
    }
  };

  const handleOtpDigitChange = (index: number, value: string) => {
    const digits = value.replace(/\D/g, '');
    setOtpDigits((previous) => {
      const next = [...previous];
      if (digits.length > 1) {
        const pastedDigits = digits.slice(0, 6 - index).split('');
        pastedDigits.forEach((digit, offset) => {
          next[index + offset] = digit;
        });
        requestAnimationFrame(() => otpInputs.current[Math.min(index + pastedDigits.length, 5)]?.focus());
        return next;
      }
      next[index] = digits;
      return next;
    });
    if (digits.length === 1 && index < 5) {
      otpInputs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyPress = (index: number, key: string) => {
    if (key !== 'Backspace' || otpDigits[index] || index === 0) return;
    otpInputs.current[index - 1]?.focus();
    setOtpDigits((previous) => {
      const next = [...previous];
      next[index - 1] = '';
      return next;
    });
  };

  const handleVerifyEmail = async () => {
    setVerificationError(null);
    setResendMessage(null);
    if (!/^\d{6}$/.test(otpCode)) {
      setVerificationError('Enter the 6-digit code sent to your email.');
      return;
    }

    setVerifying(true);
    try {
      const response = await apiFetch('/accounts/signup/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: createdEmail, otp: otpCode }),
      });
      const result = (await response.json()) as { error?: string; message?: string };
      if (!response.ok) {
        throw new Error(result.error ?? result.message ?? 'Unable to verify the code.');
      }
      setVerified(true);
      setJustSignedUp(false);
      setResendMessage(result.message ?? 'Email verified. You can now sign in.');
    } catch (verifyError) {
      setVerificationError(describeApiFailure(verifyError, 'Unable to verify the code. Check your connection and try again.'));
    } finally {
      setVerifying(false);
    }
  };

  const handleContinueAfterVerification = () => {
    setSuccessVisible(false);
    router.replace({ pathname: '/login', params: { email: createdEmail || email.trim().toLowerCase() } });
  };

  const handleCreateAccount = () => {
    const validationError = validateStep();
    if (validationError) {
      setError(validationError);
      return;
    }
    if (!termsOpened || !termsAcceptedAt) {
      setError('Please read and agree to the Terms & Conditions before creating your account.');
      return;
    }
    void handleSignup();
  };

  const handleContactDigitsChange = (value: string) => {
    const digitsOnly = value.replace(/\D/g, '');
    const withoutPrefix = digitsOnly.startsWith('639')
      ? digitsOnly.slice(3)
      : digitsOnly.startsWith('09')
        ? digitsOnly.slice(1)
        : digitsOnly;
    setContactDigits(withoutPrefix.slice(0, 9));
  };

  const passwordChecks = [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, met: password.length >= PASSWORD_MIN_LENGTH },
    { label: 'One uppercase letter (A-Z)', met: /[A-Z]/.test(password) },
    { label: 'One lowercase letter (a-z)', met: /[a-z]/.test(password) },
    { label: 'One number (0-9)', met: /\d/.test(password) },
    { label: 'One special character', met: /[^A-Za-z0-9]/.test(password) },
  ];

  const renderInput = (
    icon: IconName,
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    options?: Omit<AuthInputProps, 'label' | 'icon' | 'value' | 'onChangeText'>,
  ) => <AuthInput icon={icon} label={label} value={value} onChangeText={onChangeText} {...options} />;

  const renderPasswordInput = (
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    visible: boolean,
    setVisible: (value: boolean) => void,
  ) => (
    <AuthInput
      icon="lock-closed-outline"
      label={label}
      value={value}
      onChangeText={onChangeText}
      secureTextEntry={!visible}
      autoCapitalize="none"
      right={
        <Pressable
          onPress={() => setVisible(!visible)}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={visible ? 'Hide password' : 'Show password'}
        >
          <Ionicons name={visible ? 'eye-outline' : 'eye-off-outline'} size={20} color={palette.faint} />
        </Pressable>
      }
    />
  );

  const metCount = passwordChecks.filter((check) => check.met).length;
  const createDisabled = step === 2 && (!termsOpened || !termsAcceptedAt);

  return (
    <>
      <AuthShell
        logoSize="md"
        title="Create your account"
        subtitle={`Step ${step + 1} of 3`}
        footer={
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>Already registered?</Text>
            <Pressable onPress={() => router.replace('/')} hitSlop={8} accessibilityRole="link">
              <Text style={styles.footerLink}>Back to sign in</Text>
            </Pressable>
          </View>
        }
      >
        <TileMeter
          total={3}
          filled={step + 1}
          height={4}
          style={styles.stepMeter}
          accessibilityLabel={`Step ${step + 1} of 3`}
        />

        {step === 0 && (
          <Animated.View key="step-0" entering={FadeInRight.duration(320)}>
            <Text style={styles.stepTitle}>Personal information</Text>
            <Text style={styles.stepCopy}>Tell us what to call you.</Text>
            {renderInput('person-outline', 'First name', firstName, setFirstName, { autoCapitalize: 'words' })}
            {renderInput('person-outline', 'Middle name (optional)', middleName, setMiddleName, { autoCapitalize: 'words' })}
            {renderInput('person-outline', 'Last name', lastName, setLastName, { autoCapitalize: 'words' })}
          </Animated.View>
        )}

        {step === 1 && (
          <Animated.View key="step-1" entering={FadeInRight.duration(320)}>
            <Text style={styles.stepTitle}>Contact details</Text>
            <Text style={styles.stepCopy}>We will use these details to secure your account.</Text>
            {renderInput('mail-outline', 'Email address', email, setEmail, {
              autoCapitalize: 'none',
              keyboardType: 'email-address',
              autoComplete: 'email',
            })}
            {renderInput('call-outline', 'Mobile number', contactDigits, handleContactDigitsChange, {
              prefix: '+639',
              alwaysLifted: true,
              placeholder: 'XXXXXXXXX',
              keyboardType: 'number-pad',
              maxLength: 9,
            })}
            <Text style={styles.helperText}>Enter the 9 digits after +639. Your email is checked for an existing account when you continue.</Text>
          </Animated.View>
        )}

        {step === 2 && (
          <Animated.View key="step-2" entering={FadeInRight.duration(320)}>
            <Text style={styles.stepTitle}>Secure your account</Text>
            <Text style={styles.stepCopy}>
              Use at least {PASSWORD_MIN_LENGTH} characters with upper and lowercase letters, a number, and a symbol.
            </Text>
            {renderPasswordInput('Password', password, setPassword, showPassword, setShowPassword)}
            <View style={styles.passwordChecklist} accessibilityLiveRegion="polite">
              <View style={styles.strengthHeader}>
                <Text style={styles.passwordChecklistTitle}>Password requirements</Text>
                <Text style={styles.strengthCount}>{metCount} of {passwordChecks.length}</Text>
              </View>
              <TileMeter
                total={passwordChecks.length}
                filled={metCount}
                height={6}
                style={styles.strengthMeter}
                accessibilityLabel={`${metCount} of ${passwordChecks.length} password requirements met`}
              />
              {passwordChecks.map((check) => (
                <View key={check.label} style={styles.passwordCheckRow}>
                  <Ionicons
                    name={check.met ? 'checkmark-circle' : 'ellipse-outline'}
                    size={15}
                    color={check.met ? palette.success : '#CBD5E1'}
                  />
                  <Text style={[styles.passwordCheckText, check.met && styles.passwordCheckTextMet]}>
                    {check.label}
                  </Text>
                </View>
              ))}
            </View>
            {renderPasswordInput('Confirm password', confirmPassword, setConfirmPassword, showConfirmPassword, setShowConfirmPassword)}
            {confirmPassword.length > 0 && (
              <View style={styles.passwordMatchRow}>
                <Ionicons
                  name={password === confirmPassword ? 'checkmark-circle' : 'close-circle'}
                  size={15}
                  color={password === confirmPassword ? palette.success : palette.danger}
                />
                <Text style={[styles.passwordCheckText, password === confirmPassword && styles.passwordCheckTextMet]}>
                  {password === confirmPassword ? 'Passwords match' : 'Passwords do not match'}
                </Text>
              </View>
            )}
            <Pressable
              style={[styles.termsRow, termsAcceptedAt ? styles.termsRowAccepted : null]}
              onPress={() => {
                setTermsOpened(true);
                setTermsVisible(true);
                setError(null);
              }}
              accessibilityRole="button"
              accessibilityLabel="Read Terms and Conditions"
            >
              <Ionicons
                name={termsAcceptedAt ? 'checkmark-circle' : 'document-text-outline'}
                size={20}
                color={termsAcceptedAt ? palette.success : palette.orangeDeep}
              />
              <Text style={[styles.termsText, termsAcceptedAt ? styles.termsTextAccepted : null]}>
                {termsAcceptedAt ? 'Terms & Conditions accepted' : 'Read and agree to the Terms & Conditions'}
              </Text>
              {!termsAcceptedAt && <Ionicons name="chevron-forward" size={16} color={palette.orangeDeep} />}
            </Pressable>
          </Animated.View>
        )}

        {error ? <Banner kind="error">{error}</Banner> : null}

        <View style={styles.buttonRow}>
          {step > 0 && (
            <OutlineButton
              label="Back"
              icon="arrow-back"
              iconColor={palette.muted}
              onPress={() => {
                setError(null);
                setStep((current) => (current - 1) as Step);
              }}
            />
          )}
          <PrimaryButton
            label={step === 2 ? 'Create account' : 'Continue'}
            onPress={step === 2 ? handleCreateAccount : nextStep}
            disabled={submitting || checkingEmail || createDisabled}
            style={styles.flexButton}
          />
        </View>
      </AuthShell>

      <TermsModal
        visible={termsVisible}
        variant="light"
        confirmLabel="I Agree & Continue"
        onAccept={(acceptedAt) => {
          setTermsAcceptedAt(acceptedAt);
          setTermsVisible(false);
          setError(null);
        }}
        onDecline={() => setTermsVisible(false)}
      />
      <Modal visible={submitting || checkingEmail} transparent animationType="fade">
        <View style={styles.loadingOverlay}>
          <View style={styles.loadingCard}>
            <TileLoader label={checkingEmail ? 'Checking your email...' : 'Creating your account...'} size="sm" />
          </View>
        </View>
      </Modal>
      <Modal
        visible={successVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (verified) handleContinueAfterVerification();
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.successOverlay}
        >
          <Animated.View entering={FadeInDown.duration(260)} style={styles.successCard}>
            <View style={[styles.successIconWrap, verified && styles.successIconVerified]}>
              <Ionicons
                name={verified ? 'checkmark-circle' : 'mail-unread-outline'}
                size={40}
                color={verified ? palette.success : palette.orangeDeep}
              />
            </View>
            <Text style={styles.successTitle}>{verified ? 'Email verified' : 'Account created'}</Text>
            <Text style={styles.successCopy}>
              {verified ? (
                <>
                  Your account for <Text style={styles.successEmail}>{createdEmail}</Text> is verified.
                  {' '}Continue to sign in with your credentials.
                </>
              ) : emailSent ? (
                <>
                  We sent a 6-digit verification code to{' '}
                  <Text style={styles.successEmail}>{createdEmail || email.trim().toLowerCase()}</Text>. Enter it below
                  to verify your account. Check your spam folder if you do not see it.
                </>
              ) : (
                <>
                  Your account for <Text style={styles.successEmail}>{createdEmail || email.trim().toLowerCase()}</Text>{' '}
                  was created, but the verification email could not be sent. Resend the code to continue.
                </>
              )}
            </Text>
            {!verified && emailSent && (
              <OtpInput
                digits={otpDigits}
                onChangeDigit={handleOtpDigitChange}
                onKeyPress={handleOtpKeyPress}
                inputRefs={otpInputs}
                editable={!verifying && !resending}
                style={styles.otpWrap}
              />
            )}
            {verificationError ? <Text style={styles.verificationError}>{verificationError}</Text> : null}
            {(verifying || resending) && (
              <TileLoader label={verifying ? 'Verifying your email...' : 'Sending a new code...'} size="sm" />
            )}
            {resendMessage ? <Text style={styles.successResendMessage}>{resendMessage}</Text> : null}
            <PrimaryButton
              label={verified ? 'Go to sign in' : 'Verify email'}
              onPress={verified ? handleContinueAfterVerification : handleVerifyEmail}
              disabled={verifying || resending || (!verified && !emailSent)}
              style={styles.successPrimary}
            />
            {!verified && (
              <Pressable
                style={styles.successResend}
                onPress={handleResendVerification}
                disabled={resending || verifying}
                accessibilityRole="button"
                accessibilityLabel="Resend verification code"
              >
                <Text style={styles.successResendText}>Didn&apos;t get the code? Resend verification email</Text>
              </Pressable>
            )}
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  stepMeter: { marginBottom: 26 },
  stepTitle: { color: palette.ink, fontSize: 22, fontFamily: brand.extrabold, marginBottom: 6, letterSpacing: -0.4 },
  stepCopy: { color: palette.muted, fontSize: 14, lineHeight: 21, fontFamily: brand.medium, marginBottom: 22 },
  helperText: { color: palette.faint, fontSize: 12, lineHeight: 17, fontFamily: brand.medium, marginTop: -4, marginBottom: 6 },

  passwordChecklist: {
    marginTop: -2,
    marginBottom: 18,
    padding: 16,
    borderRadius: 20,
    backgroundColor: palette.soft,
    borderWidth: 1,
    borderColor: palette.softLine,
  },
  strengthHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  passwordChecklistTitle: { color: palette.ink, fontSize: 12, fontFamily: brand.bold },
  strengthCount: { color: palette.muted, fontSize: 12, fontFamily: brand.semibold },
  strengthMeter: { marginTop: 8, marginBottom: 10 },
  passwordCheckRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 3 },
  passwordCheckText: { color: palette.muted, fontSize: 12, fontFamily: brand.medium },
  passwordCheckTextMet: { color: palette.success },
  passwordMatchRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -6, marginBottom: 14, marginLeft: 4 },

  termsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: palette.softLine,
    backgroundColor: palette.soft,
    paddingHorizontal: 14,
    paddingVertical: 16,
    marginBottom: 18,
  },
  termsRowAccepted: { borderColor: '#BBF7D0', backgroundColor: '#F0FDF4' },
  termsText: { flex: 1, color: palette.orangeDeep, fontSize: 13, fontFamily: brand.semibold },
  termsTextAccepted: { color: '#166534' },

  buttonRow: { flexDirection: 'row', gap: 12, marginTop: 8 },
  flexButton: { flex: 1 },

  footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  footerText: { color: palette.muted, fontSize: 14, fontFamily: brand.medium },
  footerLink: { color: palette.orangeDeep, fontSize: 14, fontFamily: brand.extrabold, marginLeft: 6 },

  loadingOverlay: { flex: 1, backgroundColor: 'rgba(10,14,26,0.62)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  loadingCard: { width: '100%', maxWidth: 300, borderRadius: 28, backgroundColor: '#FFFFFF', padding: 16 },

  successOverlay: { flex: 1, backgroundColor: 'rgba(10,14,26,0.62)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  successCard: { width: '100%', maxWidth: 400, borderRadius: 32, backgroundColor: '#FFFFFF', paddingHorizontal: 26, paddingTop: 30, paddingBottom: 24, alignItems: 'center', shadowColor: '#0F172A', shadowOpacity: 0.25, shadowRadius: 30, shadowOffset: { width: 0, height: 16 }, elevation: 12, },
  successIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: palette.soft,
    borderWidth: 1,
    borderColor: palette.softLine,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  successIconVerified: { backgroundColor: '#DCFCE7', borderColor: '#BBF7D0' },
  successTitle: { color: palette.ink, fontSize: 22, fontFamily: brand.extrabold, textAlign: 'center', letterSpacing: -0.4 },
  successCopy: { color: palette.muted, fontSize: 13, lineHeight: 20, fontFamily: brand.medium, textAlign: 'center', marginTop: 10 },
  successEmail: { color: palette.orangeDeep, fontFamily: brand.bold },
  otpWrap: { marginTop: 20 },
  verificationError: { color: palette.danger, fontSize: 12, lineHeight: 18, fontFamily: brand.semibold, textAlign: 'center', marginTop: 12 },
  successResendMessage: { color: '#166534', fontSize: 12, lineHeight: 18, fontFamily: brand.semibold, textAlign: 'center', marginTop: 10 },
  successPrimary: { width: '100%', marginTop: 18 },
  successResend: { marginTop: 14, paddingVertical: 8, paddingHorizontal: 6 },
  successResendText: { color: palette.orangeDeep, fontSize: 13, fontFamily: brand.semibold, textAlign: 'center' },
});