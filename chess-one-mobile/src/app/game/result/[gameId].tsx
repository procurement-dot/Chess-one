import { COLORS, SIZES } from '../../../constants/chessone-theme';
import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { gameService } from '../../../services/game.service';
import { useAuthStore } from '../../../store/authStore';
import { Game, GameResultResponse } from '../../../types/game.types';
import { AppHeader } from '../../../components/navigation/AppHeader';
import { AppFooter } from '../../../components/navigation/AppFooter';
import { ReviewGameButton } from '../../../components/review';
import { RatingChange } from '../../../components/game/RatingChange';
import { useGameReview } from '../../../hooks/useGameReview';
import { useReviewGameInfo } from '../../../hooks/useReviewGameInfo';
import { MOVE_LABELS } from '../../../constants/moveLabels';

export default function GameResultScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ gameId: string }>();
  const gameId = params.gameId ? parseInt(params.gameId, 10) : 0;
  const { user } = useAuthStore();

  const [game, setGame] = useState<Game | null>(null);
  const [resultInfo, setResultInfo] = useState<GameResultResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const { status: reviewStatus, progress: reviewProgress, review, error: reviewError } =
    useGameReview(gameId || null, { autoRequest: false });
  const { info: reviewGameInfo } = useReviewGameInfo(gameId || null);

  useEffect(() => {
    if (!gameId) return;

    let isMounted = true;
    async function loadResult() {
      try {
        const [gameData, resultData] = await Promise.all([
          gameService.getGame(gameId).catch(() => null),
          gameService.getGameResult(gameId).catch(() => null),
        ]);
        if (isMounted) {
          if (gameData) {
            setGame({
              ...gameData,
              ratingApplied: resultData?.rating?.applied ?? gameData.ratingApplied,
              whiteRatingChange:
                resultData?.rating?.whiteRatingChange ?? gameData.whiteRatingChange,
              blackRatingChange:
                resultData?.rating?.blackRatingChange ?? gameData.blackRatingChange,
            });
          }
          if (resultData) {
            setResultInfo(resultData);
          }
        }
      } catch (err) {
        console.warn('Failed to load result:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    loadResult();
    return () => {
      isMounted = false;
    };
  }, [gameId]);

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.loadingText}>Finalizing match result...</Text>
        </View>
      </SafeAreaView>
    );
  }

  const currentUserId = user?.id ? parseInt(user.id, 10) : null;
  const winnerId = game?.winnerId;
  const isDraw = game?.result === 'DRAW';
  const isWinner = winnerId && currentUserId && winnerId === currentUserId;
  const isLoser = winnerId && currentUserId && winnerId !== currentUserId;

  const isPvP = game?.gameType === 'PLAYER_VS_PLAYER';
  const isRatingApplied = resultInfo?.rating?.applied ?? Boolean(game?.ratingApplied);
  const whiteChange =
    resultInfo?.rating?.whiteRatingChange ?? game?.whiteRatingChange ?? null;
  const blackChange =
    resultInfo?.rating?.blackRatingChange ?? game?.blackRatingChange ?? null;

  const isUserWhite = Boolean(currentUserId && game?.whitePlayerId === currentUserId);
  const isUserBlack = Boolean(currentUserId && game?.blackPlayerId === currentUserId);
  const myChange = isUserWhite ? whiteChange : isUserBlack ? blackChange : null;

  const titleText = isDraw
    ? 'Draw'
    : isWinner
    ? 'Victory!'
    : isLoser
    ? 'Defeat'
    : winnerId
    ? `${game?.winner?.name || 'Winner'} won!`
    : 'Game Finished';

  const titleIcon = isDraw ? '🤝' : isWinner ? '🏆' : isLoser ? '💔' : '🏁';

  // Format result description (e.g. "by checkmate", "by resignation", "by timeout")
  const formatEndReason = () => {
    if (game?.result === 'CHECKMATE') return 'Checkmate';
    if (game?.result === 'RESIGNATION') return 'Resignation';
    if (game?.result === 'TIMEOUT') return 'Time Out';
    if (game?.result === 'STALEMATE') return 'Stalemate';
    if (game?.result === 'DRAW') return 'Draw by Agreement';
    return 'Match Completed';
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" />

      {/* Header */}
      <AppHeader
        title="Match Overview"
        subtitle={`Game #${gameId} Summary`}
        showBack={true}
        onBack={() => router.replace('/play' as any)}
      />

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Banner Card */}
        <View
          style={[
            styles.outcomeBanner,
            isWinner
              ? styles.outcomeWin
              : isLoser
              ? styles.outcomeLoss
              : styles.outcomeDraw,
          ]}
        >
          <Text style={styles.outcomeIcon}>{titleIcon}</Text>
          <Text style={styles.outcomeTitle}>{titleText}</Text>
          <Text style={styles.outcomeReason}>{formatEndReason()}</Text>
        </View>

        {/* Rating Summary Card for User */}
        {isPvP && isRatingApplied && myChange !== null && (
          <View style={styles.ratingSummaryCard}>
            <Text style={styles.ratingSummaryLabel}>Your Rating Change</Text>
            <RatingChange change={myChange} />
          </View>
        )}

        {/* Players Card */}
        <View style={styles.playersCard}>
          {/* White Player */}
          <View style={styles.playerRow}>
            <View style={styles.playerColorIcon}>
              <Text style={styles.pieceSym}>♔</Text>
            </View>
            <View style={styles.playerInfo}>
              <View style={styles.playerNameRow}>
                <Text style={styles.playerName}>
                  {game?.whitePlayer?.name || 'White Player'}
                  {game?.whitePlayer?.rating ? ` (${game.whitePlayer.rating})` : ''}
                </Text>
                {isPvP && isRatingApplied && whiteChange !== null && (
                  <RatingChange change={whiteChange} />
                )}
              </View>
              <Text style={styles.playerSub}>White</Text>
            </View>
            <View style={styles.playerScore}>
              <Text style={styles.scoreText}>
                {game?.winnerId === game?.whitePlayerId ? '1' : isDraw ? '½' : '0'}
              </Text>
            </View>
          </View>

          <View style={styles.divider} />

          {/* Black Player */}
          <View style={styles.playerRow}>
            <View style={[styles.playerColorIcon, styles.blackIconBox]}>
              <Text style={[styles.pieceSym, styles.blackPieceSym]}>♚</Text>
            </View>
            <View style={styles.playerInfo}>
              <View style={styles.playerNameRow}>
                <Text style={styles.playerName}>
                  {game?.gameType === 'PLAYER_VS_AI'
                    ? `AI (${game.aiDifficulty ? game.aiDifficulty.charAt(0).toUpperCase() + game.aiDifficulty.slice(1).toLowerCase() : 'Medium'})`
                    : `${game?.blackPlayer?.name || 'Black Player'}${game?.blackPlayer?.rating ? ` (${game.blackPlayer.rating})` : ''}`}
                </Text>
                {isPvP && isRatingApplied && blackChange !== null && (
                  <RatingChange change={blackChange} />
                )}
              </View>
              <Text style={styles.playerSub}>Black</Text>
            </View>
            <View style={styles.playerScore}>
              <Text style={styles.scoreText}>
                {game?.winnerId === game?.blackPlayerId ? '1' : isDraw ? '½' : '0'}
              </Text>
            </View>
          </View>
        </View>

        {/* Review Preview Card */}
        {(() => {
          const isCompletedGame = !game?.status || game.status === 'COMPLETED';
          if (!isCompletedGame || reviewStatus === 'FAILED' || reviewError) {
            return null;
          }

          if (reviewStatus === 'DONE' && review) {
            const youColor = reviewGameInfo?.youColor ?? 'w';
            const myCounts = review.counts[youColor];
            const accWhite =
              review.accuracyWhite !== null ? `${Math.round(review.accuracyWhite)}%` : '—';
            const accBlack =
              review.accuracyBlack !== null ? `${Math.round(review.accuracyBlack)}%` : '—';

            return (
              <View style={styles.reviewPreviewCard}>
                <Text style={styles.reviewPreviewTitle}>Review preview</Text>
                <View style={styles.reviewAccRow}>
                  <Text style={styles.reviewAccText}>White {accWhite}</Text>
                  <Text style={styles.reviewAccDot}>•</Text>
                  <Text style={styles.reviewAccText}>Black {accBlack}</Text>
                </View>
                <View style={styles.reviewPillsRow}>
                  <View
                    style={[
                      styles.reviewPill,
                      { backgroundColor: `${MOVE_LABELS.BRILLIANT.color}1F`, borderColor: MOVE_LABELS.BRILLIANT.color },
                    ]}
                  >
                    <Text style={[styles.reviewPillText, { color: MOVE_LABELS.BRILLIANT.color }]}>
                      {MOVE_LABELS.BRILLIANT.symbol} {myCounts.BRILLIANT ?? 0} Brilliant
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.reviewPill,
                      { backgroundColor: `${MOVE_LABELS.MISTAKE.color}1F`, borderColor: MOVE_LABELS.MISTAKE.color },
                    ]}
                  >
                    <Text style={[styles.reviewPillText, { color: MOVE_LABELS.MISTAKE.color }]}>
                      {MOVE_LABELS.MISTAKE.symbol} {myCounts.MISTAKE ?? 0} Mistake
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.reviewPill,
                      { backgroundColor: `${MOVE_LABELS.BLUNDER.color}1F`, borderColor: MOVE_LABELS.BLUNDER.color },
                    ]}
                  >
                    <Text style={[styles.reviewPillText, { color: MOVE_LABELS.BLUNDER.color }]}>
                      {MOVE_LABELS.BLUNDER.symbol} {myCounts.BLUNDER ?? 0} Blunder
                    </Text>
                  </View>
                </View>
              </View>
            );
          }

          if (reviewStatus === 'PENDING' || reviewStatus === 'RUNNING') {
            const pct = Math.max(0, Math.min(100, Math.round(reviewProgress)));
            return (
              <View style={styles.reviewPreviewCard}>
                <Text style={styles.reviewPreviewTitle}>Review preview</Text>
                <Text style={styles.reviewPreviewSub}>Analysing… {pct}%</Text>
                <View style={styles.reviewProgressTrack}>
                  <View style={[styles.reviewProgressFill, { width: `${pct}%` }]} />
                </View>
              </View>
            );
          }

          if (reviewStatus === 'IDLE') {
            return (
              <View style={styles.reviewPreviewCard}>
                <Text style={styles.reviewPreviewTitle}>Review preview</Text>
                <Text style={styles.reviewPreviewSub}>
                  Get your accuracy and move-by-move feedback.
                </Text>
              </View>
            );
          }

          return null;
        })()}

        {/* Action Buttons */}
        <View style={styles.actionsCol}>
          <ReviewGameButton
            gameId={gameId}
            gameStatus={game?.status}
            variant="primary"
          />

          <TouchableOpacity
            style={styles.primaryBtn}
            activeOpacity={0.85}
            onPress={() => router.push('/play/create' as any)}
          >
            <Text style={styles.primaryBtnText}>Play Again</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            activeOpacity={0.75}
            onPress={() => router.replace('/play' as any)}
          >
            <Text style={styles.secondaryBtnText}>Back to Play Hub</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Persistent Bottom Footer */}
      <AppFooter activeTab="home" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.white,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.white,
    justifyContent: 'center',
    alignItems: 'center',
  },
  backText: {
    fontSize: 26,
    color: COLORS.textHeading,
    lineHeight: 28,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  spacer: {
    width: 40,
  },
  content: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 40,
  },
  outcomeBanner: {
    borderRadius: 20,
    padding: 24,
    alignItems: 'center',
    marginBottom: 20,
    borderWidth: 1,
  },
  outcomeWin: {
    backgroundColor: '#ECFDF5',
    borderColor: '#059669',
  },
  outcomeLoss: {
    backgroundColor: '#FEF2F2',
    borderColor: '#DC2626',
  },
  outcomeDraw: {
    backgroundColor: COLORS.border,
    borderColor: '#475569',
  },
  outcomeIcon: {
    fontSize: 44,
    marginBottom: 8,
  },
  outcomeTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: COLORS.textHeading,
    marginBottom: 4,
  },
  outcomeReason: {
    fontSize: 14,
    color: COLORS.textBody,
    fontWeight: '600',
  },
  playersCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    borderColor: '#2F3642',
    marginBottom: 20,
  },
  playerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  playerColorIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  blackIconBox: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: '#334155',
  },
  pieceSym: {
    fontSize: 22,
    color: '#0F172A',
  },
  blackPieceSym: {
    color: COLORS.textHeading,
  },
  playerInfo: {
    flex: 1,
  },
  playerName: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textHeading,
    marginBottom: 2,
  },
  playerSub: {
    fontSize: 12,
    color: COLORS.textBody,
  },
  playerScore: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: COLORS.white,
    borderRadius: 8,
  },
  scoreText: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.textHeading,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.white,
    marginVertical: 14,
  },
  actionsCol: {
    gap: 12,
  },
  reviewPreviewCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 16,
  },
  reviewPreviewTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
    marginBottom: 6,
  },
  reviewPreviewSub: {
    fontSize: 13,
    color: COLORS.textBody,
  },
  reviewAccRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  reviewAccText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  reviewAccDot: {
    fontSize: 14,
    color: COLORS.textBody,
  },
  reviewPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  reviewPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  reviewPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  reviewProgressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.border,
    overflow: 'hidden',
    marginTop: 10,
  },
  reviewProgressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 3,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    height: 52,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryBtnText: {
    color: COLORS.textHeading,
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: COLORS.white,
    height: 52,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  secondaryBtnText: {
    color: COLORS.textBody,
    fontSize: 16,
    fontWeight: '600',
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  loadingText: {
    fontSize: 15,
    color: COLORS.textBody,
    marginTop: 14,
  },
  playerNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  ratingSummaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.white,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 16,
  },
  ratingSummaryLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
});
