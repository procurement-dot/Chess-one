import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  RefreshControl,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../../constants/chessone-theme';
import { MOVE_LABELS } from '../../../constants/moveLabels';
import { useGameReview } from '../../../hooks/useGameReview';
import { useReviewGameInfo } from '../../../hooks/useReviewGameInfo';
import { reviewErrorText } from '../../../services/review.service';
import {
  AccuracyCard,
  LabelCountTable,
  MoveLabelBadge,
} from '../../../components/review';
import { MoveLabel } from '../../../types/review.types';
import { formatEpLossPercent, moveTitle } from '../../../utils/review.utils';

const NO_RETRY_CODES = new Set([
  'GAME_NOT_FINISHED',
  'GAME_TOO_SHORT',
  'FORBIDDEN',
]);

export default function GameReviewSummaryScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ gameId?: string | string[] }>();
  const rawGameId = Array.isArray(params.gameId)
    ? params.gameId[0]
    : params.gameId ?? '';
  const gameId = rawGameId.trim() || null;

  const { status, progress, review, error, retry, refresh } = useGameReview(gameId);
  const { info } = useReviewGameInfo(gameId);
  const [refreshing, setRefreshing] = useState(false);

  const animatedProgress = useSharedValue(progress);
  useEffect(() => {
    animatedProgress.value = withTiming(Math.max(0, Math.min(100, progress)), {
      duration: 280,
    });
  }, [progress, animatedProgress]);

  const progressBarStyle = useAnimatedStyle(() => ({
    width: `${animatedProgress.value}%`,
  }));

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }, [router]);

  const navigateToPly = useCallback(
    (ply: number) => {
      if (!gameId) return;
      router.push({
        pathname: '/review/[gameId]/moves',
        params: { gameId: String(gameId), ply: String(ply) },
      });
    },
    [router, gameId]
  );

  const handlePressLabel = useCallback(
    (label: MoveLabel) => {
      if (!review?.moves || review.moves.length === 0) return;
      const targetColor: 'w' | 'b' = info?.youColor ?? 'w';
      const byTargetSide = review.moves.find(
        (m) => m.label === label && m.color === targetColor
      );
      const anySide = review.moves.find((m) => m.label === label);
      const targetMove = byTargetSide ?? anySide;
      if (targetMove) {
        navigateToPly(targetMove.ply);
      }
    },
    [review, info, navigateToPly]
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const orientation: 'w' | 'b' = info?.youColor ?? 'w';
  const isAnalysing =
    status === 'LOADING' || status === 'PENDING' || status === 'RUNNING';
  const showError = status === 'FAILED' || (error !== null && status !== 'DONE');
  const canRetry = error ? !NO_RETRY_CODES.has(error.code) : true;

  const openingLine = [review?.openingName, review?.openingEco]
    .filter((v): v is string => Boolean(v && String(v).trim()))
    .join(' · ');

  const keyMomentsList = (review?.keyMoments ?? []).slice(0, 6);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.textHeading} />
        </Pressable>
        <Text style={styles.headerTitle}>Game Review</Text>
        <View style={styles.headerSpacer} />
      </View>

      {/* Progress / Loading State */}
      {isAnalysing ? (
        <View style={styles.centerWrapper}>
          <View style={[styles.statusCard, SHADOWS.soft]}>
            <Text style={styles.statusTitle}>Analysing your game…</Text>
            <View style={styles.progressTrack}>
              <Animated.View style={[styles.progressFill, progressBarStyle]} />
            </View>
            <Text style={styles.progressText}>
              {progress === 0 ? 'Preparing…' : `${progress}%`}
            </Text>
            <Text style={styles.statusSub}>
              {"Usually under a minute. You can leave this screen — we'll keep going."}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Error State */}
      {!isAnalysing && showError ? (
        <View style={styles.centerWrapper}>
          <View style={[styles.statusCard, SHADOWS.soft]}>
            <View style={styles.errorIconCircle}>
              <Ionicons name="alert-circle-outline" size={28} color="#CA3431" />
            </View>
            <Text style={styles.errorHeadline}>
              {error ? reviewErrorText(error.code) : "Couldn't analyse this game right now. Please try again."}
            </Text>
            <View style={styles.errorActions}>
              {canRetry ? (
                <Pressable
                  onPress={retry}
                  accessibilityRole="button"
                  accessibilityLabel="Try again"
                  style={({ pressed }) => [
                    styles.primaryButton,
                    styles.errorActionBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>Try again</Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={handleBack}
                accessibilityRole="button"
                accessibilityLabel="Back"
                style={({ pressed }) => [
                  canRetry ? styles.secondaryButton : styles.primaryButton,
                  styles.errorActionBtn,
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  style={
                    canRetry
                      ? styles.secondaryButtonText
                      : styles.primaryButtonText
                  }
                >
                  Back
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* DONE Summary State */}
      {status === 'DONE' && review ? (
        <View style={styles.doneContainer}>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor={COLORS.primary}
              />
            }
          >
            {/* 1. Coach Card */}
            {review.coach ? (
              <View style={[styles.card, styles.coachCard, SHADOWS.soft]}>
                <View style={styles.coachTopRow}>
                  <Text style={styles.coachVerdict}>{review.coach.verdict}</Text>
                  {review.coach.coachRating ? (
                    <View style={styles.ratingPill}>
                      <Text style={styles.ratingPillText}>
                        {review.coach.coachRating}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.coachSummary}>{review.coach.summary}</Text>
              </View>
            ) : null}

            {/* 2. Players Row */}
            <View style={styles.playersRow}>
              <AccuracyCard
                name={info?.white.name ?? 'White'}
                rating={info?.white.rating ?? review.whiteRating}
                accuracy={review.accuracyWhite}
                side="w"
                isYou={info?.youColor === 'w'}
              />

              <View style={styles.resultBadge}>
                <Text style={styles.resultText}>{info?.resultText ?? '—'}</Text>
              </View>

              <AccuracyCard
                name={info?.black.name ?? 'Black'}
                rating={info?.black.rating ?? review.blackRating}
                accuracy={review.accuracyBlack}
                side="b"
                isYou={info?.youColor === 'b'}
              />
            </View>

            {/* 3. Opening Line */}
            {openingLine ? (
              <View style={styles.openingChip}>
                <Ionicons name="book-outline" size={14} color={COLORS.primary} />
                <Text style={styles.openingText}>{openingLine}</Text>
              </View>
            ) : null}

            {/* 5. Label Count Table */}
            <LabelCountTable
              counts={review.counts}
              youColor={orientation}
              onPressLabel={handlePressLabel}
            />

            {/* 6. Key Moments */}
            {keyMomentsList.length > 0 ? (
              <View style={[styles.card, SHADOWS.soft]}>
                <Text style={styles.sectionEyebrow}>KEY MOMENTS</Text>
                <View style={styles.momentsList}>
                  {keyMomentsList.map((km, idx) => {
                    const moveItem = review.moves?.[km.ply - 1];
                    const titleStr = moveItem
                      ? moveTitle(moveItem)
                      : moveTitle({
                          moveNumber: Math.ceil(km.ply / 2),
                          color: km.color,
                          san: km.san,
                        });
                    const labelName = MOVE_LABELS[km.label]?.name ?? km.label;
                    const lossStr = formatEpLossPercent(km.epLoss);
                    const isLast = idx === keyMomentsList.length - 1;

                    return (
                      <Pressable
                        key={`km-${km.ply}`}
                        onPress={() => navigateToPly(km.ply)}
                        accessibilityRole="button"
                        accessibilityLabel={`${titleStr}, ${labelName}, advantage change ${lossStr}`}
                        style={({ pressed }) => [
                          styles.momentRow,
                          !isLast && styles.momentBorder,
                          pressed && styles.momentPressed,
                        ]}
                      >
                        <MoveLabelBadge label={km.label} size="md" />
                        <View style={styles.momentMiddle}>
                          <Text style={styles.momentMove}>{titleStr}</Text>
                          <Text style={styles.momentLabel}>{labelName}</Text>
                        </View>
                        <Text style={styles.momentLoss}>{lossStr}</Text>
                        <Ionicons
                          name="chevron-forward"
                          size={16}
                          color={COLORS.textBody}
                        />
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* 7. Key Takeaway Card */}
            {review.coach?.keyTakeaway ? (
              <View style={[styles.card, styles.takeawayCard, SHADOWS.soft]}>
                <View style={styles.takeawayHeader}>
                  <Ionicons name="bulb-outline" size={18} color={COLORS.primary} />
                  <Text style={styles.sectionEyebrow}>KEY TAKEAWAY</Text>
                </View>
                <Text style={styles.takeawayText}>{review.coach.keyTakeaway}</Text>
              </View>
            ) : null}
          </ScrollView>

          {/* 8. Sticky Bottom CTA */}
          <View style={styles.stickyFooter}>
            <Pressable
              onPress={() => navigateToPly(1)}
              accessibilityRole="button"
              accessibilityLabel="Start Review"
              style={({ pressed }) => [
                styles.primaryButton,
                styles.startReviewBtn,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryButtonText}>Start Review</Text>
              <Ionicons name="arrow-forward" size={18} color={COLORS.white} />
            </Pressable>
          </View>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  backBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.textHeading,
  },
  headerSpacer: {
    width: 44,
  },
  centerWrapper: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  statusCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: 'center',
    gap: 14,
  },
  statusTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.textHeading,
    textAlign: 'center',
  },
  progressTrack: {
    width: '100%',
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.progressTrack,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.progressFill,
    borderRadius: 5,
  },
  progressText: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.primary,
  },
  statusSub: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textBody,
    textAlign: 'center',
  },
  errorIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorHeadline: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textHeading,
    textAlign: 'center',
    lineHeight: 22,
  },
  errorActions: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginTop: 4,
  },
  errorActionBtn: {
    flex: 1,
  },
  doneContainer: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 24,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  coachCard: {
    backgroundColor: COLORS.hero,
    borderColor: '#C9DBC0',
  },
  coachTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  coachVerdict: {
    fontSize: 18,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
    flex: 1,
  },
  ratingPill: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  ratingPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.white,
  },
  coachSummary: {
    fontSize: 14,
    lineHeight: 21,
    color: COLORS.textHeading,
  },
  playersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  resultBadge: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    minWidth: 44,
    alignItems: 'center',
  },
  resultText: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.textHeading,
  },
  openingChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusChip,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  openingText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  sectionEyebrow: {
    fontSize: 11,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.textBody,
  },
  momentsList: {
    gap: 0,
  },
  momentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingVertical: 8,
    gap: 10,
  },
  momentBorder: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  momentPressed: {
    backgroundColor: COLORS.background,
  },
  momentMiddle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  momentMove: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  momentLabel: {
    fontSize: 13,
    color: COLORS.textBody,
    fontWeight: '600',
  },
  momentLoss: {
    fontSize: 13,
    fontWeight: '700',
    color: '#CA3431',
  },
  takeawayCard: {
    backgroundColor: COLORS.white,
  },
  takeawayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  takeawayText: {
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textHeading,
  },
  stickyFooter: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  primaryButton: {
    minHeight: 48,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
  startReviewBtn: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.white,
  },
  secondaryButton: {
    minHeight: 48,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.primary,
  },
  pressed: {
    opacity: 0.85,
  },
});
