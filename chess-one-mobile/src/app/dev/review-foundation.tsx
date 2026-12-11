/**
 * Developer tool for verifying the Game Review foundation layer against real backend data.
 * Only reachable by direct navigation to /dev/review-foundation (not exposed in menus/tabs).
 */
import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Square } from 'chess.js';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../constants/chessone-theme';
import { MOVE_LABELS, MOVE_LABEL_ORDER, isBadLabel } from '../../constants/moveLabels';
import { useGameReview } from '../../hooks/useGameReview';
import { reviewErrorText } from '../../services/review.service';
import {
  AccuracyCard,
  EvalBar,
  EvalGraph,
  LabelCountTable,
  MoveLabelBadge,
} from '../../components/review';
import { ChessBoard, ChessBoardArrow, ChessBoardSquareBadge } from '../../components/chess/ChessBoard';
import { MoveLabel } from '../../types/review.types';
import { DEFAULT_FEN } from '../../utils/chess.utils';

export default function ReviewFoundationDevScreen() {
  const { width } = useWindowDimensions();
  const [inputText, setInputText] = useState<string>('');
  const [activeGameId, setActiveGameId] = useState<string | null>(null);
  const [selectedPly, setSelectedPly] = useState<number>(1);
  const [orientation, setOrientation] = useState<'w' | 'b'>('w');

  const { status, progress, review, error, retry } = useGameReview(activeGameId);

  const handleLoad = () => {
    const trimmed = inputText.trim();
    if (!trimmed) return;
    setSelectedPly(1);
    setActiveGameId(trimmed);
  };

  const totalPlies = review?.moves?.length ?? 0;
  const clampedPly = Math.max(0, Math.min(totalPlies, selectedPly));
  const currentMove = clampedPly > 0 && review ? review.moves[clampedPly - 1] : null;

  const boardSize = useMemo(() => {
    const available = width - 58; // padding (32) + EvalBar (16) + gap (10)
    return Math.max(220, Math.min(available, 360));
  }, [width]);

  const boardProps = useMemo(() => {
    if (!currentMove) {
      const startFen = review?.moves?.[0]?.fenBefore || DEFAULT_FEN;
      const startEval = review?.moves?.[0]?.evalBefore ?? { cp: 0, mate: null };
      return {
        fen: startFen,
        lastMove: null,
        squareBadge: null as ChessBoardSquareBadge | null,
        arrows: [] as ChessBoardArrow[],
        evalScore: startEval,
      };
    }

    const fromSq = currentMove.uci.slice(0, 2) as Square;
    const toSq = currentMove.uci.slice(2, 4) as Square;
    const arrows: ChessBoardArrow[] = [];

    if (isBadLabel(currentMove.label) && currentMove.bestMove?.uci?.length >= 4) {
      arrows.push({
        from: currentMove.bestMove.uci.slice(0, 2) as Square,
        to: currentMove.bestMove.uci.slice(2, 4) as Square,
      });
    }

    return {
      fen: currentMove.fenAfter,
      lastMove: { from: fromSq, to: toSq },
      squareBadge: { square: toSq, label: currentMove.label } as ChessBoardSquareBadge,
      arrows,
      evalScore: currentMove.evalAfter,
    };
  }, [currentMove, review]);

  const occurringLabels = useMemo<MoveLabel[]>(() => {
    if (!review?.moves) return [];
    const seen = new Set<MoveLabel>();
    for (const m of review.moves) {
      seen.add(m.label);
    }
    return MOVE_LABEL_ORDER.filter((l) => seen.has(l));
  }, [review]);

  const handleJumpToLabel = (label: MoveLabel) => {
    if (!review?.moves) return;
    const match = review.moves.find((m) => m.label === label);
    if (match) {
      setSelectedPly(match.ply);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.eyebrow}>DEVELOPER TOOL</Text>
        <Text style={styles.title}>Review Foundation Tester</Text>

        {/* Game ID / Code input */}
        <View style={[styles.card, SHADOWS.soft]}>
          <Text style={styles.label}>Game ID or Game Code</Text>
          <View style={styles.inputRow}>
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              placeholder="e.g. 123 or AB12CD"
              placeholderTextColor={COLORS.textBody}
              autoCapitalize="characters"
              style={styles.input}
              onSubmitEditing={handleLoad}
              accessibilityLabel="Game ID or Game Code"
            />
            <Pressable
              onPress={handleLoad}
              accessibilityRole="button"
              accessibilityLabel="Load review"
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.primaryBtnText}>Load review</Text>
            </Pressable>
          </View>
          <Text style={styles.statusHint}>
            Status: <Text style={styles.statusBold}>{status}</Text>
            {status === 'PENDING' || status === 'RUNNING' ? ` (${progress}%)` : ''}
          </Text>
        </View>

        {/* Loading */}
        {status === 'LOADING' ? (
          <View style={[styles.card, styles.centered, SHADOWS.soft]}>
            <ActivityIndicator size="large" color={COLORS.primary} />
            <Text style={styles.bodyText}>Requesting review from backend...</Text>
          </View>
        ) : null}

        {/* Progress Bar */}
        {status === 'PENDING' || status === 'RUNNING' ? (
          <View style={[styles.card, SHADOWS.soft]}>
            <View style={styles.progressHeader}>
              <Text style={styles.sectionTitle}>
                {status === 'PENDING' ? 'Queued for analysis...' : 'Analysing positions...'}
              </Text>
              <Text style={styles.progressPct}>{progress}%</Text>
            </View>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${Math.min(100, Math.max(0, progress))}%` }]} />
            </View>
          </View>
        ) : null}

        {/* Friendly Error */}
        {status === 'FAILED' && error ? (
          <View style={[styles.card, styles.errorCard, SHADOWS.soft]}>
            <Text style={styles.errorCode}>{error.code}</Text>
            <Text style={styles.errorMessage}>{reviewErrorText(error.code)}</Text>
            {error.message ? <Text style={styles.errorDetail}>{error.message}</Text> : null}
            <Pressable
              onPress={retry}
              accessibilityRole="button"
              accessibilityLabel="Retry game review"
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.primaryBtnText}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Completed Review Preview */}
        {status === 'DONE' && review ? (
          <View style={styles.doneSection}>
            {/* Accuracy Cards */}
            <View style={styles.accuracyRow}>
              <AccuracyCard
                name="White"
                rating={review.whiteRating}
                accuracy={review.accuracyWhite}
                side="w"
              />
              <AccuracyCard
                name="Black"
                rating={review.blackRating}
                accuracy={review.accuracyBlack}
                side="b"
              />
            </View>

            {/* Interactive Board + EvalBar + Prev/Next */}
            <View style={[styles.card, SHADOWS.soft]}>
              <View style={styles.boardToolbar}>
                <Text style={styles.sectionTitle}>
                  {currentMove
                    ? `Ply ${currentMove.ply}: ${currentMove.moveNumber}${
                        currentMove.color === 'w' ? '.' : '...'
                      } ${currentMove.san} (${MOVE_LABELS[currentMove.label].name})`
                    : `Start Position (Ply 0 / ${totalPlies})`}
                </Text>
                <Pressable
                  onPress={() => setOrientation((prev) => (prev === 'w' ? 'b' : 'w'))}
                  accessibilityRole="button"
                  accessibilityLabel="Flip board orientation"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>
                    Flip ({orientation === 'w' ? 'W' : 'B'})
                  </Text>
                </Pressable>
              </View>

              <View style={styles.boardAndBarRow}>
                <EvalBar
                  cp={boardProps.evalScore.cp}
                  mate={boardProps.evalScore.mate}
                  height={boardSize}
                  orientation={orientation}
                  width={16}
                />
                <ChessBoard
                  fen={boardProps.fen}
                  selectedSquare={null}
                  possibleMoves={[]}
                  lastMove={boardProps.lastMove}
                  inCheckSquare={null}
                  onSquarePress={() => {}}
                  orientation={orientation}
                  interactive={false}
                  size={boardSize}
                  arrows={boardProps.arrows}
                  squareBadge={boardProps.squareBadge}
                />
              </View>

              <View style={styles.navRow}>
                <Pressable
                  onPress={() => setSelectedPly((p) => Math.max(0, p - 1))}
                  disabled={clampedPly <= 0}
                  accessibilityRole="button"
                  accessibilityLabel="Previous move"
                  style={[styles.navBtn, clampedPly <= 0 && styles.navBtnDisabled]}
                >
                  <Text style={styles.navBtnText}>Prev</Text>
                </Pressable>
                <Text style={styles.plyCounter}>
                  {clampedPly} / {totalPlies}
                </Text>
                <Pressable
                  onPress={() => setSelectedPly((p) => Math.min(totalPlies, p + 1))}
                  disabled={clampedPly >= totalPlies}
                  accessibilityRole="button"
                  accessibilityLabel="Next move"
                  style={[styles.navBtn, clampedPly >= totalPlies && styles.navBtnDisabled]}
                >
                  <Text style={styles.navBtnText}>Next</Text>
                </Pressable>
              </View>
            </View>

            {/* Eval Graph */}
            <View style={[styles.card, SHADOWS.soft]}>
              <Text style={styles.sectionTitle}>Evaluation Graph (tap to jump)</Text>
              <EvalGraph
                evalGraph={review.evalGraph}
                keyMoments={review.keyMoments}
                currentPly={clampedPly}
                onSelectPly={setSelectedPly}
                orientation={orientation}
                height={90}
              />
            </View>

            {/* Occurring MoveLabelBadges */}
            {occurringLabels.length > 0 ? (
              <View style={[styles.card, SHADOWS.soft]}>
                <Text style={styles.sectionTitle}>Labels Used in Game</Text>
                <View style={styles.badgeStrip}>
                  {occurringLabels.map((lbl) => (
                    <View key={lbl} style={styles.badgeChip}>
                      <MoveLabelBadge label={lbl} size="md" />
                      <Text style={styles.badgeChipText}>{MOVE_LABELS[lbl].name}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Label Count Table */}
            <LabelCountTable
              counts={review.counts}
              youColor={orientation}
              onPressLabel={handleJumpToLabel}
            />
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  container: {
    padding: 16,
    gap: 14,
    paddingBottom: 40,
  },
  eyebrow: {
    fontSize: SIZES.fontEyebrow,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.primary,
  },
  title: {
    fontSize: 24,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
    marginBottom: 4,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  centered: {
    alignItems: 'center',
    paddingVertical: 24,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    height: 44,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radiusInput,
    paddingHorizontal: 12,
    fontSize: 15,
    color: COLORS.textHeading,
    backgroundColor: COLORS.background,
  },
  primaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: SIZES.radiusChip,
    backgroundColor: COLORS.hero,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  btnPressed: {
    opacity: 0.85,
  },
  statusHint: {
    fontSize: 13,
    color: COLORS.textBody,
  },
  statusBold: {
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
    flex: 1,
  },
  bodyText: {
    fontSize: 14,
    color: COLORS.textBody,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  progressPct: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.primary,
  },
  progressTrack: {
    height: 10,
    backgroundColor: COLORS.progressTrack,
    borderRadius: 5,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.progressFill,
  },
  errorCard: {
    borderColor: '#CA3431',
    backgroundColor: '#FEF2F2',
  },
  errorCode: {
    fontSize: 11,
    fontWeight: '700',
    color: '#CA3431',
    letterSpacing: 1,
  },
  errorMessage: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  errorDetail: {
    fontSize: 12,
    color: COLORS.textBody,
  },
  doneSection: {
    gap: 14,
  },
  accuracyRow: {
    flexDirection: 'row',
    gap: 10,
  },
  boardToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  boardAndBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  navBtn: {
    minWidth: 88,
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  navBtnDisabled: {
    opacity: 0.4,
  },
  navBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: '700',
  },
  plyCounter: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  badgeStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  badgeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.background,
    borderRadius: SIZES.radiusChip,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  badgeChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
});
