import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { OrganizerLoginView } from '../../components/auth/OrganizerLoginView';
import { AppHeader } from '../../components/navigation/AppHeader';
import { TournamentCard } from '../../components/tournament/TournamentCard';
import { COLORS, FONTS, SHADOWS, SIZES } from '../../constants/chessone-theme';
import { roleStore } from '../../features/roles/roleStore';
import { getTournaments } from '../../services/tournament.service';
import { authStore, useAuthStore } from '../../store/authStore';
import type { TournamentListItem } from '../../types/tournament.types';

export default function OrganizerDashboardScreen() {
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const isAuthorizedOrganizer =
    isAuthenticated &&
    (user?.role === 'ORGANISER' || user?.role === 'ADMIN');

  const [tournaments, setTournaments] = useState<TournamentListItem[]>([]);
  const [loading, setLoading] = useState(isAuthorizedOrganizer);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchMine = useCallback(async () => {
    const data = await getTournaments({ mine: true });
    return data.tournaments ?? [];
  }, []);

  const handleRefresh = useCallback(
    async (isRefresh = true) => {
      if (!isAuthorizedOrganizer) return;
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const list = await fetchMine();
        setTournaments(list);
      } catch (err: unknown) {
        setError(
          err instanceof Error ? err.message : 'Unable to load your tournaments.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isAuthorizedOrganizer, fetchMine]
  );

  useEffect(() => {
    if (!isAuthorizedOrganizer) return;
    let active = true;

    (async () => {
      try {
        const list = await fetchMine();
        if (active) {
          setTournaments(list);
          setError(null);
        }
      } catch (err: unknown) {
        if (active) {
          setError(
            err instanceof Error ? err.message : 'Unable to load your tournaments.'
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [isAuthorizedOrganizer, fetchMine]);

  const handleSignOut = () => {
    authStore.clearAuth();
    roleStore.setRole('Student');
  };

  if (!isAuthorizedOrganizer) {
    return <OrganizerLoginView />;
  }

  const upcomingCount = tournaments.filter((t) => t.status === 'UPCOMING').length;
  const activeCount = tournaments.filter((t) => t.status === 'ACTIVE').length;
  const completedCount = tournaments.filter((t) => t.status === 'COMPLETED').length;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <AppHeader
        title="Organizer Dashboard"
        subtitle={user?.name || user?.email}
        showBack={false}
        rightAction="none"
        extraRightAction={
          <TouchableOpacity
            style={styles.signOutBtn}
            onPress={handleSignOut}
            accessibilityRole="button"
            accessibilityLabel="Sign out of Organizer Portal"
          >
            <Feather name="log-out" size={16} color={COLORS.primary} />
            <Text style={styles.signOutText}>Logout</Text>
          </TouchableOpacity>
        }
      />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => handleRefresh(true)}
            tintColor={COLORS.primary}
          />
        }
      >
        {/* Organizer Welcome & Primary Action */}
        <View style={styles.heroCard}>
          <Text style={styles.eyebrow}>ORGANIZER PORTAL</Text>
          <Text style={styles.heroTitle}>
            {user?.name || 'Tournament Organizer'}
          </Text>
          <Text style={styles.heroSub}>{user?.email}</Text>

          <View style={styles.heroActions}>
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => router.push('/tournaments/create' as any)}
              accessibilityRole="button"
              accessibilityLabel="Create Tournament"
            >
              <Feather name="plus" size={18} color={COLORS.white} />
              <Text style={styles.primaryBtnText}>Create Tournament</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={() => router.push('/tournaments' as any)}
              accessibilityRole="button"
              accessibilityLabel="Browse all tournaments"
            >
              <Text style={styles.secondaryBtnText}>All Tournaments</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Live Stats */}
        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statValue}>{tournaments.length}</Text>
            <Text style={styles.statLabel}>Total</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statValue}>{upcomingCount}</Text>
            <Text style={styles.statLabel}>Upcoming</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statValue}>{activeCount}</Text>
            <Text style={styles.statLabel}>Active</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statValue}>{completedCount}</Text>
            <Text style={styles.statLabel}>Finished</Text>
          </View>
        </View>

        {/* My Organized Tournaments */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Your Tournaments</Text>
          <TouchableOpacity
            onPress={() => handleRefresh(true)}
            style={styles.refreshBtn}
            accessibilityRole="button"
            accessibilityLabel="Refresh tournaments"
          >
            <Feather name="refresh-cw" size={15} color={COLORS.primary} />
            <Text style={styles.refreshText}>Refresh</Text>
          </TouchableOpacity>
        </View>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={COLORS.primary} />
            <Text style={styles.loadingText}>Loading your tournaments...</Text>
          </View>
        ) : error ? (
          <View style={styles.emptyCard}>
            <Feather name="alert-circle" size={26} color="#B91C1C" />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={() => handleRefresh(false)}
              accessibilityRole="button"
              accessibilityLabel="Retry loading tournaments"
            >
              <Text style={styles.secondaryBtnText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : tournaments.length === 0 ? (
          <View style={styles.emptyCard}>
            <Feather name="award" size={32} color={COLORS.primary} />
            <Text style={styles.emptyTitle}>No tournaments created yet</Text>
            <Text style={styles.emptySub}>
              Create your first tournament to open registrations, generate pairings, and track live rounds.
            </Text>
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => router.push('/tournaments/create' as any)}
              accessibilityRole="button"
              accessibilityLabel="Create first tournament"
            >
              <Feather name="plus" size={18} color={COLORS.white} />
              <Text style={styles.primaryBtnText}>Create Tournament</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.listGap}>
            {tournaments.map((item) => (
              <TournamentCard key={item.id} tournament={item} />
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
    gap: 16,
  },
  signOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: SIZES.radiusChip,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  signOutText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: COLORS.primary,
  },
  heroCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    gap: 6,
    ...SHADOWS.soft,
  },
  eyebrow: {
    fontSize: SIZES.fontEyebrow,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.primary,
  },
  heroTitle: {
    fontSize: 22,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
  },
  heroSub: {
    fontSize: 13.5,
    color: COLORS.textBody,
    marginBottom: 8,
  },
  heroActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 4,
  },
  primaryBtn: {
    minHeight: 46,
    paddingHorizontal: 18,
    backgroundColor: COLORS.primary,
    borderRadius: SIZES.radiusButton,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    ...SHADOWS.soft,
  },
  primaryBtnText: {
    color: COLORS.white,
    fontSize: 14.5,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 46,
    paddingHorizontal: 16,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusButton,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '700',
  },
  statsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statCard: {
    flex: 1,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 14,
    paddingHorizontal: 8,
    alignItems: 'center',
    ...SHADOWS.soft,
  },
  statValue: {
    fontSize: 20,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
  },
  statLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: COLORS.textBody,
    marginTop: 2,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.textHeading,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 10,
  },
  refreshText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.primary,
  },
  centerBox: {
    paddingVertical: 36,
    alignItems: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 13.5,
    color: COLORS.textBody,
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: 'center',
    gap: 10,
    ...SHADOWS.soft,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.textHeading,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13,
    color: COLORS.textBody,
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 6,
  },
  errorText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#B91C1C',
    textAlign: 'center',
  },
  listGap: {
    gap: 12,
  },
});
