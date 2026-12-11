import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { AppHeader } from '../navigation/AppHeader';
import { COLORS, FONTS, SHADOWS, SIZES } from '../../constants/chessone-theme';
import { roleStore } from '../../features/roles/roleStore';
import {
  loginWithOrganizerPassword,
  registerOrganizerAccount,
} from '../../services/auth.service';
import { gameSocket } from '../../socket/game.socket';
import { authStore, useAuthStore } from '../../store/authStore';

export interface OrganizerLoginViewProps {
  onSuccess?: () => void;
}

export function OrganizerLoginView({ onSuccess }: OrganizerLoginViewProps) {
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isNonOrganizerSignedIn =
    isAuthenticated &&
    Boolean(user) &&
    user?.role !== 'ORGANISER' &&
    user?.role !== 'ADMIN';

  const handleSubmit = async () => {
    if (loading) return;
    setError(null);

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (mode === 'register' && cleanName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (mode === 'login' && password.length === 0) {
      setError('Please enter your password.');
      return;
    }

    try {
      setLoading(true);
      const authRes =
        mode === 'register'
          ? await registerOrganizerAccount({
              name: cleanName,
              email: cleanEmail,
              password,
            })
          : await loginWithOrganizerPassword({
              email: cleanEmail,
              password,
            });

      const fullUser = {
        id: String(authRes.user.id),
        name: authRes.user.name,
        email: authRes.user.email,
        photo: authRes.user.avatarUrl || undefined,
        role: authRes.user.role,
        rating: authRes.user.rating,
        gamesPlayed: authRes.user.gamesPlayed,
        onboardingDone: authRes.user.onboardingDone ?? true,
      };

      authStore.setChessOneToken(authRes.token);
      authStore.setGoogleAuth({
        user: fullUser,
        idToken: null,
        chessOneToken: authRes.token,
      });
      if (authRes.user.role) {
        roleStore.syncFromServer(authRes.user.role);
      }
      gameSocket.updateAuth(authRes.token);
      setPassword('');

      if (onSuccess) {
        onSuccess();
      } else {
        router.replace('/organizer' as any);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Unable to complete sign in.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <AppHeader
        title="Organizer Portal"
        subtitle="Tournament management"
        showBack={false}
        rightAction="none"
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card}>
            <View style={styles.iconCircle}>
              <Feather name="award" size={30} color={COLORS.primary} />
            </View>

            <Text style={styles.title}>Organizer Portal</Text>
            <Text style={styles.subtitle}>
              Sign in or create an organizer account to host and manage ChessOne tournaments.
            </Text>

            {isNonOrganizerSignedIn && user ? (
              <View style={styles.noticeBox}>
                <Feather name="info" size={15} color={COLORS.primary} />
                <Text style={styles.noticeText}>
                  Signed in as {user.email} ({user.role ?? 'STUDENT'}). Sign in with an Organizer account below to open the portal.
                </Text>
              </View>
            ) : null}

            <View style={styles.modeTabs}>
              <TouchableOpacity
                style={[
                  styles.modeTab,
                  mode === 'login' && styles.modeTabActive,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Organizer Sign In tab"
                onPress={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                <Text
                  style={[
                    styles.modeTabText,
                    mode === 'login' && styles.modeTabTextActive,
                  ]}
                >
                  Sign In
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.modeTab,
                  mode === 'register' && styles.modeTabActive,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Create Organizer Account tab"
                onPress={() => {
                  setMode('register');
                  setError(null);
                }}
              >
                <Text
                  style={[
                    styles.modeTabText,
                    mode === 'register' && styles.modeTabTextActive,
                  ]}
                >
                  Create Account
                </Text>
              </TouchableOpacity>
            </View>

            {error ? (
              <View style={styles.errorBox}>
                <Feather name="alert-circle" size={16} color="#B91C1C" />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {mode === 'register' && (
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Full Name</Text>
                <TextInput
                  style={styles.input}
                  value={name}
                  onChangeText={setName}
                  placeholder="Enter your name"
                  placeholderTextColor={COLORS.textBody}
                  autoCapitalize="words"
                  editable={!loading}
                />
              </View>
            )}

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>Email</Text>
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                placeholder="name@organization.com"
                placeholderTextColor={COLORS.textBody}
                autoCapitalize="none"
                keyboardType="email-address"
                autoCorrect={false}
                editable={!loading}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>Password</Text>
              <View style={styles.passwordWrap}>
                <TextInput
                  style={styles.passwordInput}
                  value={password}
                  onChangeText={setPassword}
                  placeholder={
                    mode === 'register'
                      ? 'At least 8 characters'
                      : 'Enter your password'
                  }
                  placeholderTextColor={COLORS.textBody}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!loading}
                  onSubmitEditing={handleSubmit}
                />
                <TouchableOpacity
                  style={styles.eyeBtn}
                  onPress={() => setShowPassword((prev) => !prev)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    showPassword ? 'Hide password' : 'Show password'
                  }
                >
                  <Feather
                    name={showPassword ? 'eye-off' : 'eye'}
                    size={18}
                    color={COLORS.textBody}
                  />
                </TouchableOpacity>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.primaryBtn, loading && styles.btnDisabled]}
              activeOpacity={0.85}
              disabled={loading}
              onPress={handleSubmit}
              accessibilityRole="button"
              accessibilityLabel={
                mode === 'register'
                  ? 'Create Organizer Account'
                  : 'Sign In as Organizer'
              }
            >
              {loading ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <Text style={styles.primaryBtnText}>
                  {mode === 'register'
                    ? 'Create Organizer Account'
                    : 'Sign In as Organizer'}
                </Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.playerLinkBtn}
              onPress={() => router.replace('/login' as any)}
              accessibilityRole="button"
              accessibilityLabel="Go to Player Sign In"
            >
              <Text style={styles.playerLinkText}>
                Player or Student? Sign in with Google ›
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 20,
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    gap: 14,
    ...SHADOWS.soft,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: COLORS.hero,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  title: {
    fontSize: 24,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 13.5,
    color: COLORS.textBody,
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 4,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeText: {
    flex: 1,
    fontSize: 12.5,
    color: COLORS.textHeading,
    lineHeight: 17,
  },
  modeTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.background,
    borderRadius: SIZES.radiusChip,
    padding: 4,
    gap: 4,
  },
  modeTab: {
    flex: 1,
    minHeight: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeTabActive: {
    backgroundColor: COLORS.white,
    ...SHADOWS.soft,
  },
  modeTabText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: COLORS.textBody,
  },
  modeTabTextActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#B91C1C',
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  input: {
    minHeight: 46,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radiusInput,
    paddingHorizontal: 12,
    fontSize: 14.5,
    color: COLORS.textHeading,
  },
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radiusInput,
  },
  passwordInput: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 12,
    fontSize: 14.5,
    color: COLORS.textHeading,
  },
  eyeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    minHeight: 48,
    backgroundColor: COLORS.primary,
    borderRadius: SIZES.radiusButton,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    ...SHADOWS.soft,
  },
  btnDisabled: {
    opacity: 0.65,
  },
  primaryBtnText: {
    color: COLORS.white,
    fontSize: 15,
    fontWeight: '700',
  },
  playerLinkBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  playerLinkText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.primary,
  },
});

export default OrganizerLoginView;
