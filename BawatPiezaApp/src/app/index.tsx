import { useRouter } from 'expo-router';
import OnboardingScreen from './(auth)/onboarding';
import { useAuth } from '../hooks/use-auth';

/** App entry gate.
 * The onboarding walkthrough is ALWAYS the first screen: on every app launch
 * and after every logout. It is never skipped or remembered as "seen".
 * Finishing (or skipping) it continues to /home when a session exists,
 * otherwise to /login.
 * `null` until auth is ready so the splash screen covers the decision.
 */
export default function Index() {
  const { ready, isLoggedIn } = useAuth();
  const router = useRouter();

  if (!ready) return null;

  return (
    <OnboardingScreen
      onDone={() => router.replace(isLoggedIn ? '/home' : '/login')}
    />
  );
}