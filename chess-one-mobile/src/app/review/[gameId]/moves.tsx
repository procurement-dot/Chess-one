import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
} from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter, useIsFocused } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Chess, PieceSymbol, Square } from 'chess.js';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../../constants/chessone-theme';
import { MOVE_LABELS, isBadLabel } from '../../../constants/moveLabels';
import { useGameReview } from '../../../hooks/useGameReview';
import { useReviewGameInfo } from '../../../hooks/useReviewGameInfo';
import { reviewErrorText } from '../../../services/review.service';
import { learnStore } from '../../../features/learn/learnStore';
import {
  EvalBar,
  EvalGraph,
  MoveLabelBadge,
} from '../../../components/review';
import {
  ChessBoard,
  ChessBoardArrow,
  ChessBoardSquareBadge,
} from '../../../components/chess/ChessBoard';
import { PromotionModal } from '../../../components/chess/PromotionModal';
import { LastMove } from '../../../types/chess.types';
import { ReviewMove } from '../../../types/review.types';
import {
  evalForPly,
  fenForPly,
  findNextBadPly,
  formatEpLossPercent,
  judgeRetry,
  labelSentence,
  moveTitle,
  uciToSquares,
} from '../../../utils/review.utils';
import { DEFAULT_FEN } from '../../../utils/chess.utils';

type ScreenMode = 'review' | 'bestLine' | 'retry';

interface PvStep {
  fen: string;
  san: string;
  from: Square;
  to: Square;
}

interface RetryFeedback {
  kind: 'idle' | 'best' | 'alt' | 'wrong' | 'revealed';
  text: string;
}

const NO_RETRY_CODES = new Set([
  'GAME_NOT_FINISHED',
  'GAME_TOO_SHORT',
  'FORBIDDEN',
]);

export default function GameReviewMovesScreen() {
  const router = useRouter();
  const isFocused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const params = useLocalSearchParams<{
    gameId?: string | string[];
    ply?: string | string[];
  }>();

  const rawGameId = Array.isArray(params.gameId)
    ? params.gameId[0]
    : params.gameId ?? '';
  const gameId = rawGameId.trim() || null;

  const rawPlyParam = Array.isArray(params.ply)
    ? params.ply[0]
    : params.ply ?? '1';
  const parsedPlyParam = Number.isFinite(Number(rawPlyParam))
    ? Math.max(0, Math.floor(Number(rawPlyParam)))
    : 1;

  const { status, progress, review, error, retry } = useGameReview(gameId, {
    autoRequest: false,
  });
  const { info } = useReviewGameInfo(gameId);

  // If review was never requested yet (IDLE), trigger request once
  const requestedIdleForRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      status === 'IDLE' &&
      gameId &&
      requestedIdleForRef.current !== gameId
    ) {
      requestedIdleForRef.current = gameId;
      retry();
    }
  }, [status, gameId, retry]);

  // Animated progress bar for non-DONE fallback
  const animatedProgress = useSharedValue(progress);
  useEffect(() => {
    animatedProgress.value = withTiming(Math.max(0, Math.min(100, progress)), {
      duration: 280,
    });
  }, [progress, animatedProgress]);
  const progressBarStyle = useAnimatedStyle(() => ({
    width: `${animatedProgress.value}%`,
  }));

  const moves = useMemo(() => review?.moves ?? [], [review]);
  const totalPlies = moves.length;
  const totalMoveNumbers = Math.ceil(totalPlies / 2);

  const [rawPly, setRawPly] = useState<number>(parsedPlyParam);
  const currentPly =
    totalPlies > 0 ? Math.max(0, Math.min(totalPlies, rawPly)) : 0;
  const currentMove: ReviewMove | null =
    currentPly > 0 && currentPly <= totalPlies ? moves[currentPly - 1] : null;

  const recordedBadgeRef = useRef<boolean>(false);
  useEffect(() => {
    if (
      status === 'DONE' &&
      totalPlies > 0 &&
      currentPly === totalPlies &&
      !recordedBadgeRef.current
    ) {
      recordedBadgeRef.current = true;
      learnStore.recordGameReview();
    }
  }, [status, totalPlies, currentPly]);

  const [orientationOverride, setOrientationOverride] = useState<'w' | 'b' | null>(null);
  const baseOrientation: 'w' | 'b' =
    orientationOverride ?? info?.youColor ?? 'w';

  const [mode, setMode] = useState<ScreenMode>('review');

  // --- Best Line state ---
  const [bestLineStep, setBestLineStep] = useState<number>(0);
  const [bestLinePlaying, setBestLinePlaying] = useState<boolean>(false);

  const pvSteps = useMemo<PvStep[]>(() => {
    if (!currentMove || !currentMove.bestMove?.pv?.length) return [];
    const list: PvStep[] = [];
    try {
      const chess = new Chess(currentMove.fenBefore);
      const maxSteps = currentMove.bestMove.pv.slice(0, 6);
      for (const uci of maxSteps) {
        const parsed = uciToSquares(uci);
        if (!parsed) break;
        let moveRes = null;
        try {
          moveRes = chess.move(parsed);
        } catch {
          moveRes = null;
        }
        if (!moveRes) break;
        list.push({
          fen: moveRes.after,
          san: moveRes.san,
          from: moveRes.from,
          to: moveRes.to,
        });
      }
    } catch {
      return [];
    }
    return list;
  }, [currentMove]);

  useEffect(() => {
    if (mode !== 'bestLine' || !bestLinePlaying || pvSteps.length === 0) {
      return;
    }
    const timer = setInterval(() => {
      setBestLineStep((prev) => {
        if (prev >= pvSteps.length) {
          setBestLinePlaying(false);
          return prev;
        }
        const next = prev + 1;
        if (next >= pvSteps.length) {
          setBestLinePlaying(false);
        }
        return next;
      });
    }, 700);

    return () => clearInterval(timer);
  }, [mode, bestLinePlaying, pvSteps.length]);

  // --- Retry Move state ---
  const [retrySelected, setRetrySelected] = useState<Square | null>(null);
  const [retryPossibleMoves, setRetryPossibleMoves] = useState<Square[]>([]);
  const [retryPendingPromo, setRetryPendingPromo] = useState<{
    from: Square;
    to: Square;
  } | null>(null);
  const [retryPreviewFen, setRetryPreviewFen] = useState<string | null>(null);
  const [retryPreviewLastMove, setRetryPreviewLastMove] =
    useState<LastMove | null>(null);
  const [retryWrongCount, setRetryWrongCount] = useState<number>(0);
  const [retryFeedback, setRetryFeedback] = useState<RetryFeedback>({
    kind: 'idle',
    text: 'Find the best move.',
  });
  const [retryShowBestArrow, setRetryShowBestArrow] = useState<boolean>(false);
  const [retryBusyUndo, setRetryBusyUndo] = useState<boolean>(false);

  const retryUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryTimer = useCallback(() => {
    if (retryUndoTimerRef.current) {
      clearTimeout(retryUndoTimerRef.current);
      retryUndoTimerRef.current = null;
    }
  }, []);

  const resetRetryState = useCallback(() => {
    clearRetryTimer();
    setRetrySelected(null);
    setRetryPossibleMoves([]);
    setRetryPendingPromo(null);
    setRetryPreviewFen(null);
    setRetryPreviewLastMove(null);
    setRetryWrongCount(0);
    setRetryFeedback({ kind: 'idle', text: 'Find the best move.' });
    setRetryShowBestArrow(false);
    setRetryBusyUndo(false);
  }, [clearRetryTimer]);

  useEffect(() => {
    return () => {
      clearRetryTimer();
    };
  }, [clearRetryTimer]);

  // Navigate to a ply and always restore review mode cleanly
  const goToPly = useCallback(
    (targetPly: number) => {
      const clamped =
        totalPlies > 0 ? Math.max(0, Math.min(totalPlies, targetPly)) : 0;
      setMode('review');
      setBestLinePlaying(false);
      setBestLineStep(0);
      resetRetryState();
      setRawPly(clamped);
    },
    [totalPlies, resetRetryState]
  );

  // Enter Best Line mode
  const startBestLine = useCallback(() => {
    if (!currentMove || pvSteps.length === 0) return;
    resetRetryState();
    setBestLineStep(1);
    setBestLinePlaying(pvSteps.length > 1);
    setMode('bestLine');
  }, [currentMove, pvSteps.length, resetRetryState]);

  // Enter Retry mode
  const startRetry = useCallback(() => {
    if (!currentMove) return;
    setBestLinePlaying(false);
    setBestLineStep(0);
    resetRetryState();
    setMode('retry');
  }, [currentMove, resetRetryState]);

  const executeRetryAttempt = useCallback(
    (from: Square, to: Square, promotion?: PieceSymbol) => {
      if (!currentMove) return;
      try {
        const chess = new Chess(currentMove.fenBefore);
        const played = chess.move({ from, to, promotion });
        if (!played) {
          setRetrySelected(null);
          setRetryPossibleMoves([]);
          return;
        }

        const attemptUci = (
          played.from +
          played.to +
          (played.promotion ?? '')
        ).toLowerCase();
        const judgement = judgeRetry(currentMove, attemptUci);

        setRetrySelected(null);
        setRetryPossibleMoves([]);
        setRetryPreviewFen(played.after);
        setRetryPreviewLastMove({ from: played.from, to: played.to });

        if (judgement.status === 'best') {
          setRetryFeedback({
            kind: 'best',
            text: `Correct! ${played.san} is the best move.`,
          });
          return;
        }

        if (judgement.status === 'alt') {
          setRetryFeedback({
            kind: 'alt',
            text: `Good find! ${played.san} also works.`,
          });
          return;
        }

        // Wrong move: show for 600ms then undo
        const nextWrong = retryWrongCount + 1;
        setRetryWrongCount(nextWrong);
        setRetryBusyUndo(true);
        setRetryFeedback({
          kind: 'wrong',
          text: 'Not quite — try again.',
        });

        clearRetryTimer();
        retryUndoTimerRef.current = setTimeout(() => {
          retryUndoTimerRef.current = null;
          setRetryPreviewFen(null);
          setRetryPreviewLastMove(null);
          setRetryBusyUndo(false);

          if (nextWrong >= 2) {
            setRetryShowBestArrow(true);
            setRetryFeedback({
              kind: 'revealed',
              text: `The best move was ${currentMove.bestMove.san}.`,
            });
          }
        }, 600);
      } catch {
        setRetrySelected(null);
        setRetryPossibleMoves([]);
      }
    },
    [currentMove, retryWrongCount, clearRetryTimer]
  );

  const handleRetrySquarePress = useCallback(
    (sq: Square) => {
      if (mode !== 'retry' || !currentMove) return;
      if (
        retryBusyUndo ||
        retryFeedback.kind === 'best' ||
        retryFeedback.kind === 'alt' ||
        retryFeedback.kind === 'revealed'
      ) {
        return;
      }

      try {
        const chess = new Chess(currentMove.fenBefore);
        const moverColor = chess.turn(); // equals currentMove.color

        if (retrySelected && retryPossibleMoves.includes(sq)) {
          const piece = chess.get(retrySelected);
          const isPromo =
            piece?.type === 'p' &&
            ((piece.color === 'w' && sq[1] === '8') ||
              (piece.color === 'b' && sq[1] === '1'));

          if (isPromo) {
            setRetryPendingPromo({ from: retrySelected, to: sq });
            return;
          }
          executeRetryAttempt(retrySelected, sq);
          return;
        }

        const clickedPiece = chess.get(sq);
        if (clickedPiece && clickedPiece.color === moverColor) {
          const legalTargets = chess
            .moves({ square: sq, verbose: true })
            .map((m) => m.to);
          setRetrySelected(sq);
          setRetryPossibleMoves(legalTargets);
        } else {
          setRetrySelected(null);
          setRetryPossibleMoves([]);
        }
      } catch {
        setRetrySelected(null);
        setRetryPossibleMoves([]);
      }
    },
    [
      mode,
      currentMove,
      retryBusyUndo,
      retryFeedback.kind,
      retrySelected,
      retryPossibleMoves,
      executeRetryAttempt,
    ]
  );

  // Web keyboard shortcuts: Left / Right arrow keys
  useEffect(() => {
    if (Platform.OS !== 'web' || !isFocused || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPly(currentPly - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToPly(currentPly + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFocused, currentPly, goToPly]);

  // Horizontal move chips auto-scroll on phone
  const chipsScrollRef = useRef<ScrollView | null>(null);
  const chipLayoutsRef = useRef<Map<number, { x: number; width: number }>>(
    new Map()
  );

  useEffect(() => {
    if (currentPly <= 0) {
      chipsScrollRef.current?.scrollTo({ x: 0, animated: true });
      return;
    }
    const layout = chipLayoutsRef.current.get(currentPly);
    if (layout) {
      chipsScrollRef.current?.scrollTo({
        x: Math.max(0, layout.x - 80),
        animated: true,
      });
    }
  }, [currentPly]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else if (gameId) {
      router.replace({
        pathname: '/review/[gameId]',
        params: { gameId: String(gameId) },
      });
    } else {
      router.replace('/');
    }
  }, [router, gameId]);

  // Layout responsiveness
  const isWide = width >= 768;
  const boardSize = useMemo(() => {
    if (isWide) {
      const maxLeftW = Math.floor(width * 0.48) - 48;
      const maxH = height - 230;
      return Math.max(260, Math.min(maxLeftW, maxH, 440));
    }
    const maxW = width - 16 - 14 - 8 - 16; // outer padding + evalBar(14) + gap(8)
    const maxH = height - 350; // keep header, strips, coach, chips, controls visible without scroll
    return Math.max(200, Math.min(maxW, maxH, 400));
  }, [width, height, isWide]);

  const activeOrientation: 'w' | 'b' =
    mode === 'retry' && currentMove ? currentMove.color : baseOrientation;

  // Compute board visuals for current mode
  const boardState = useMemo(() => {
    if (mode === 'bestLine' && currentMove) {
      const activePv =
        bestLineStep > 0 && bestLineStep <= pvSteps.length
          ? pvSteps[bestLineStep - 1]
          : null;
      return {
        fen: activePv ? activePv.fen : currentMove.fenBefore,
        lastMove: activePv
          ? { from: activePv.from, to: activePv.to }
          : (null as LastMove | null),
        squareBadge: null as ChessBoardSquareBadge | null,
        arrows: [] as ChessBoardArrow[],
        evalScore: currentMove.evalBefore,
        interactive: false,
      };
    }

    if (mode === 'retry' && currentMove) {
      const bestParsed = uciToSquares(currentMove.bestMove?.uci);
      const arrows: ChessBoardArrow[] =
        retryShowBestArrow && bestParsed
          ? [{ from: bestParsed.from, to: bestParsed.to }]
          : [];
      return {
        fen: retryPreviewFen || currentMove.fenBefore,
        lastMove: retryPreviewLastMove,
        squareBadge: null as ChessBoardSquareBadge | null,
        arrows,
        evalScore: currentMove.evalBefore,
        interactive: true,
      };
    }

    // Default 'review' mode
    const fen = fenForPly(moves, currentPly);
    const playedParsed = uciToSquares(currentMove?.uci);
    const bestParsed = uciToSquares(currentMove?.bestMove?.uci);

    const arrows: ChessBoardArrow[] =
      currentMove && isBadLabel(currentMove.label) && bestParsed
        ? [{ from: bestParsed.from, to: bestParsed.to }]
        : [];

    const squareBadge: ChessBoardSquareBadge | null =
      currentMove && playedParsed
        ? { square: playedParsed.to, label: currentMove.label }
        : null;

    return {
      fen,
      lastMove: playedParsed
        ? { from: playedParsed.from, to: playedParsed.to }
        : (null as LastMove | null),
      squareBadge,
      arrows,
      evalScore: evalForPly(moves, currentPly),
      interactive: false,
    };
  }, [
    mode,
    currentMove,
    bestLineStep,
    pvSteps,
    retryShowBestArrow,
    retryPreviewFen,
    retryPreviewLastMove,
    moves,
    currentPly,
  ]);

  const topPlayer =
    activeOrientation === 'w'
      ? {
          name: info?.black.name ?? 'Black',
          rating: info?.black.rating ?? review?.blackRating ?? null,
        }
      : {
          name: info?.white.name ?? 'White',
          rating: info?.white.rating ?? review?.whiteRating ?? null,
        };

  const bottomPlayer =
    activeOrientation === 'w'
      ? {
          name: info?.white.name ?? 'White',
          rating: info?.white.rating ?? review?.whiteRating ?? null,
        }
      : {
          name: info?.black.name ?? 'Black',
          rating: info?.black.rating ?? review?.blackRating ?? null,
        };

  const nextBadPly = useMemo(
    () => findNextBadPly(moves, currentPly, info?.youColor ?? null),
    [moves, currentPly, info?.youColor]
  );

  // Move pairs for wide/tablet 2-column vertical move list
  const movePairs = useMemo(() => {
    const byNum = new Map<number, { white?: ReviewMove; black?: ReviewMove }>();
    for (const m of moves) {
      let entry = byNum.get(m.moveNumber);
      if (!entry) {
        entry = {};
        byNum.set(m.moveNumber, entry);
      }
      if (m.color === 'w') entry.white = m;
      else entry.black = m;
    }
    return Array.from(byNum.entries()).map(([moveNumber, cols]) => ({
      moveNumber,
      white: cols.white,
      black: cols.black,
    }));
  }, [moves]);

  const isAnalysing =
    status === 'LOADING' || status === 'PENDING' || status === 'RUNNING' || status === 'IDLE';
  const showError = status === 'FAILED' || (error !== null && status !== 'DONE');
  const canRetryApi = error ? !NO_RETRY_CODES.has(error.code) : true;

  // Coach Bubble renderer shared between phone and tablet/web
  const renderCoachBubble = () => {
    if (mode === 'bestLine' && currentMove) {
      return (
        <View style={[styles.coachBubble, { borderTopColor: COLORS.primary }, SHADOWS.soft]}>
          <Text style={styles.coachSentence}>Best line:</Text>
          <View style={styles.pvTokensRow}>
            {pvSteps.map((step, idx) => {
              const active = idx === bestLineStep - 1;
              return (
                <View
                  key={`pv-${idx}-${step.san}`}
                  style={[styles.pvToken, active && styles.pvTokenActive]}
                >
                  <Text
                    style={[
                      styles.pvTokenText,
                      active && styles.pvTokenTextActive,
                    ]}
                  >
                    {step.san}
                  </Text>
                </View>
              );
            })}
          </View>
          <View style={styles.bubbleActionsRow}>
            <Pressable
              onPress={() => {
                if (bestLinePlaying) {
                  setBestLinePlaying(false);
                } else {
                  setBestLineStep(0);
                  setBestLinePlaying(true);
                }
              }}
              accessibilityRole="button"
              accessibilityLabel={bestLinePlaying ? 'Stop best line' : 'Replay best line'}
              style={styles.bubbleSecondaryBtn}
            >
              <Text style={styles.bubbleSecondaryBtnText}>
                {bestLinePlaying ? 'Stop' : 'Replay'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setBestLinePlaying(false);
                setMode('review');
              }}
              accessibilityRole="button"
              accessibilityLabel="Back to game"
              style={styles.bubblePrimaryBtn}
            >
              <Text style={styles.bubblePrimaryBtnText}>Back to game</Text>
            </Pressable>
          </View>
        </View>
      );
    }

    if (mode === 'retry' && currentMove) {
      const isSuccess =
        retryFeedback.kind === 'best' || retryFeedback.kind === 'alt';
      const isFail =
        retryFeedback.kind === 'wrong' || retryFeedback.kind === 'revealed';
      const borderColor = isSuccess
        ? '#6FA33A'
        : isFail
        ? '#CA3431'
        : COLORS.primary;

      return (
        <View style={[styles.coachBubble, { borderTopColor: borderColor }, SHADOWS.soft]}>
          <Text
            style={[
              styles.coachSentence,
              isSuccess && styles.feedbackSuccessText,
              isFail && styles.feedbackErrorText,
            ]}
          >
            {retryFeedback.text}
          </Text>
          <View style={styles.bubbleActionsRow}>
            {isSuccess ? (
              <Pressable
                onPress={startBestLine}
                accessibilityRole="button"
                accessibilityLabel="Show best line"
                style={styles.bubbleSecondaryBtn}
              >
                <Text style={styles.bubbleSecondaryBtnText}>Show best line</Text>
              </Pressable>
            ) : null}

            {isSuccess || retryFeedback.kind === 'revealed' ? (
              <Pressable
                onPress={() => goToPly(currentPly + 1)}
                accessibilityRole="button"
                accessibilityLabel="Continue"
                style={styles.bubblePrimaryBtn}
              >
                <Text style={styles.bubblePrimaryBtnText}>Continue</Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                resetRetryState();
                setMode('review');
              }}
              accessibilityRole="button"
              accessibilityLabel="Cancel retry"
              style={styles.bubbleSecondaryBtn}
            >
              <Text style={styles.bubbleSecondaryBtnText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      );
    }

    // Default 'review' mode
    if (!currentMove) {
      return (
        <View style={[styles.coachBubble, { borderTopColor: COLORS.primary }, SHADOWS.soft]}>
          <Text style={styles.coachBody}>
            Starting position. Tap ▶ to begin.
          </Text>
        </View>
      );
    }

    const meta = MOVE_LABELS[currentMove.label];
    const isBad = isBadLabel(currentMove.label);
    const bodyText = currentMove.comment
      ? currentMove.comment
      : isBad
      ? `Best was ${currentMove.bestMove.san}. ${meta.short}`
      : meta.short;

    return (
      <View
        style={[
          styles.coachBubble,
          { borderTopColor: meta.color },
          SHADOWS.soft,
        ]}
      >
        <View style={styles.coachHeaderRow}>
          <MoveLabelBadge label={currentMove.label} size="md" />
          <Text numberOfLines={1} style={styles.coachSentence}>
            {labelSentence(currentMove.san, currentMove.label)}
          </Text>
          {isBad ? (
            <Text style={styles.epLossText}>
              {formatEpLossPercent(currentMove.epLoss)}
            </Text>
          ) : null}
        </View>

        <Text numberOfLines={3} style={styles.coachBody}>
          {bodyText}
        </Text>

        {isBad ? (
          <View style={styles.bubbleActionsRow}>
            <Pressable
              onPress={startBestLine}
              disabled={pvSteps.length === 0}
              accessibilityRole="button"
              accessibilityLabel="Show best line"
              style={[
                styles.bubbleSecondaryBtn,
                pvSteps.length === 0 && styles.disabledBtn,
              ]}
            >
              <Text style={styles.bubbleSecondaryBtnText}>Show best line</Text>
            </Pressable>
            <Pressable
              onPress={startRetry}
              accessibilityRole="button"
              accessibilityLabel="Retry move"
              style={styles.bubblePrimaryBtn}
            >
              <Text style={styles.bubblePrimaryBtnText}>Retry move</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  };

  // Controls Bar shared between phone and tablet/web
  const renderControlsBar = () => {
    const atStart = currentPly <= 0;
    const atEnd = currentPly >= totalPlies;

    return (
      <View style={styles.controlsBar}>
        <Pressable
          onPress={() => goToPly(0)}
          disabled={atStart}
          accessibilityRole="button"
          accessibilityLabel="First move"
          style={[styles.ctrlBtn, atStart && styles.disabledBtn]}
        >
          <Ionicons name="play-skip-back" size={18} color={COLORS.textHeading} />
        </Pressable>

        <Pressable
          onPress={() => goToPly(currentPly - 1)}
          disabled={atStart}
          accessibilityRole="button"
          accessibilityLabel="Previous move"
          style={[styles.ctrlBtn, atStart && styles.disabledBtn]}
        >
          <Ionicons name="chevron-back" size={20} color={COLORS.textHeading} />
        </Pressable>

        <Pressable
          onPress={() => {
            if (nextBadPly !== null) goToPly(nextBadPly);
          }}
          disabled={nextBadPly === null}
          accessibilityRole="button"
          accessibilityLabel="Next mistake or blunder"
          style={[
            styles.nextBadBtn,
            nextBadPly === null && styles.disabledBtn,
          ]}
        >
          <Text style={styles.nextBadBtnText}>Next ?</Text>
        </Pressable>

        <Pressable
          onPress={() => goToPly(currentPly + 1)}
          disabled={atEnd}
          accessibilityRole="button"
          accessibilityLabel="Next move"
          style={[styles.ctrlBtn, atEnd && styles.disabledBtn]}
        >
          <Ionicons name="chevron-forward" size={20} color={COLORS.textHeading} />
        </Pressable>

        <Pressable
          onPress={() => goToPly(totalPlies)}
          disabled={atEnd}
          accessibilityRole="button"
          accessibilityLabel="Last move"
          style={[styles.ctrlBtn, atEnd && styles.disabledBtn]}
        >
          <Ionicons name="play-skip-forward" size={18} color={COLORS.textHeading} />
        </Pressable>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Back to summary"
          style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.textHeading} />
        </Pressable>

        <Text style={styles.headerTitle}>
          {status === 'DONE'
            ? `Move ${currentMove ? currentMove.moveNumber : 0} of ${totalMoveNumbers}`
            : 'Game Review'}
        </Text>

        <Pressable
          onPress={() =>
            setOrientationOverride((prev) =>
              (prev ?? info?.youColor ?? 'w') === 'w' ? 'b' : 'w'
            )
          }
          accessibilityRole="button"
          accessibilityLabel="Flip board"
          style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
        >
          <Ionicons name="swap-vertical" size={20} color={COLORS.textHeading} />
        </Pressable>
      </View>

      {/* Non-DONE Progress State */}
      {isAnalysing && !showError ? (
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
            <Ionicons name="alert-circle-outline" size={32} color="#CA3431" />
            <Text style={styles.errorHeadline}>
              {error
                ? reviewErrorText(error.code)
                : "Couldn't analyse this game right now. Please try again."}
            </Text>
            <View style={styles.errorActions}>
              {canRetryApi ? (
                <Pressable
                  onPress={retry}
                  accessibilityRole="button"
                  accessibilityLabel="Try again"
                  style={styles.bubblePrimaryBtn}
                >
                  <Text style={styles.bubblePrimaryBtnText}>Try again</Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={handleBack}
                accessibilityRole="button"
                accessibilityLabel="Back"
                style={styles.bubbleSecondaryBtn}
              >
                <Text style={styles.bubbleSecondaryBtnText}>Back</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* DONE State */}
      {status === 'DONE' && review ? (
        <View style={[styles.mainContainer, isWide && styles.mainWide]}>
          {/* Board Column (Left on Tablet/Web, Top on Phone) */}
          <View style={[styles.boardColumn, isWide && styles.boardColumnWide]}>
            {/* Top Player Strip */}
            <View style={[styles.playerStrip, { width: boardSize + 22 }]}>
              <Text numberOfLines={1} style={styles.playerName}>
                {topPlayer.name}
              </Text>
              {topPlayer.rating !== null ? (
                <Text style={styles.playerRating}>{topPlayer.rating}</Text>
              ) : null}
            </View>

            {/* EvalBar + ChessBoard */}
            <View style={styles.boardRow}>
              <EvalBar
                cp={boardState.evalScore.cp}
                mate={boardState.evalScore.mate}
                height={boardSize}
                orientation={activeOrientation}
                width={14}
              />
              <ChessBoard
                fen={boardState.fen || DEFAULT_FEN}
                selectedSquare={boardState.interactive ? retrySelected : null}
                possibleMoves={
                  boardState.interactive ? retryPossibleMoves : []
                }
                lastMove={boardState.lastMove}
                inCheckSquare={null}
                onSquarePress={handleRetrySquarePress}
                orientation={activeOrientation}
                interactive={boardState.interactive}
                size={boardSize}
                arrows={boardState.arrows}
                squareBadge={boardState.squareBadge}
              />
            </View>

            {/* Bottom Player Strip */}
            <View style={[styles.playerStrip, { width: boardSize + 22 }]}>
              <Text numberOfLines={1} style={styles.playerName}>
                {bottomPlayer.name}
              </Text>
              {bottomPlayer.rating !== null ? (
                <Text style={styles.playerRating}>{bottomPlayer.rating}</Text>
              ) : null}
            </View>

            {/* On Wide screens, controls stay directly under the board */}
            {isWide ? renderControlsBar() : null}
          </View>

          {/* Phone Bottom Stack OR Wide Right Panel */}
          {isWide ? (
            <View style={styles.rightPanelWide}>
              {renderCoachBubble()}

              <View style={[styles.wideMoveListCard, SHADOWS.soft]}>
                <Text style={styles.panelTitle}>MOVES</Text>
                <ScrollView style={styles.wideMoveScroll}>
                  {movePairs.map((pair) => (
                    <View key={`pair-${pair.moveNumber}`} style={styles.pairRow}>
                      <Text style={styles.pairNum}>{pair.moveNumber}.</Text>
                      {pair.white ? (
                        <Pressable
                          onPress={() => goToPly(pair.white!.ply)}
                          accessibilityRole="button"
                          accessibilityLabel={moveTitle(pair.white)}
                          style={[
                            styles.pairCell,
                            currentPly === pair.white.ply && styles.pairCellActive,
                          ]}
                        >
                          <MoveLabelBadge label={pair.white.label} size="sm" />
                          <Text style={styles.pairSan}>{pair.white.san}</Text>
                        </Pressable>
                      ) : (
                        <View style={styles.pairCell} />
                      )}

                      {pair.black ? (
                        <Pressable
                          onPress={() => goToPly(pair.black!.ply)}
                          accessibilityRole="button"
                          accessibilityLabel={moveTitle(pair.black)}
                          style={[
                            styles.pairCell,
                            currentPly === pair.black.ply && styles.pairCellActive,
                          ]}
                        >
                          <MoveLabelBadge label={pair.black.label} size="sm" />
                          <Text style={styles.pairSan}>{pair.black.san}</Text>
                        </Pressable>
                      ) : (
                        <View style={styles.pairCell} />
                      )}
                    </View>
                  ))}
                </ScrollView>
              </View>

              <EvalGraph
                evalGraph={review.evalGraph}
                keyMoments={review.keyMoments}
                currentPly={currentPly}
                onSelectPly={goToPly}
                orientation={activeOrientation}
                height={80}
              />
            </View>
          ) : (
            <View style={styles.phoneBottomPanel}>
              {renderCoachBubble()}

              {/* Horizontal Move Chips */}
              <ScrollView
                ref={chipsScrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsContent}
                style={styles.chipsScroll}
              >
                {moves.map((m) => {
                  const isCurrent = m.ply === currentPly;
                  const meta = MOVE_LABELS[m.label];
                  return (
                    <Pressable
                      key={`chip-${m.ply}`}
                      onPress={() => goToPly(m.ply)}
                      onLayout={(e) => {
                        chipLayoutsRef.current.set(m.ply, {
                          x: e.nativeEvent.layout.x,
                          width: e.nativeEvent.layout.width,
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${moveTitle(m)}, ${meta.name}`}
                      style={[
                        styles.moveChip,
                        isCurrent && {
                          borderColor: meta.color,
                          borderWidth: 2,
                          backgroundColor: COLORS.hero,
                        },
                      ]}
                    >
                      <MoveLabelBadge label={m.label} size="sm" />
                      <Text style={styles.chipText}>{moveTitle(m)}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {renderControlsBar()}
            </View>
          )}
        </View>
      ) : null}

      {/* Promotion Modal for Retry Mode */}
      <PromotionModal
        visible={retryPendingPromo !== null}
        color={currentMove?.color ?? 'w'}
        onSelect={(piece) => {
          const pending = retryPendingPromo;
          setRetryPendingPromo(null);
          if (pending) {
            executeRetryAttempt(pending.from, pending.to, piece);
          }
        }}
        onCancel={() => {
          setRetryPendingPromo(null);
          setRetrySelected(null);
          setRetryPossibleMoves([]);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  headerBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.textHeading,
  },
  pressed: {
    opacity: 0.75,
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
  errorHeadline: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textHeading,
    textAlign: 'center',
  },
  errorActions: {
    flexDirection: 'row',
    gap: 10,
  },
  mainContainer: {
    flex: 1,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
    justifyContent: 'space-between',
  },
  mainWide: {
    flexDirection: 'row',
    gap: 20,
    padding: 20,
    maxWidth: 1120,
    width: '100%',
    alignSelf: 'center',
  },
  boardColumn: {
    alignItems: 'center',
    gap: 4,
  },
  boardColumnWide: {
    justifyContent: 'center',
    gap: 8,
  },
  playerStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    height: 24,
  },
  playerName: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
    flex: 1,
  },
  playerRating: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textBody,
    marginLeft: 8,
  },
  boardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  phoneBottomPanel: {
    flex: 1,
    justifyContent: 'flex-end',
    gap: 6,
    marginTop: 4,
  },
  rightPanelWide: {
    flex: 1,
    gap: 12,
  },
  coachBubble: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderTopWidth: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  coachHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  coachSentence: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.textHeading,
    flex: 1,
  },
  epLossText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#CA3431',
  },
  coachBody: {
    fontSize: 13,
    lineHeight: 18,
    color: COLORS.textBody,
  },
  feedbackSuccessText: {
    color: '#4F7A28',
  },
  feedbackErrorText: {
    color: '#CA3431',
  },
  pvTokensRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  pvToken: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: COLORS.background,
  },
  pvTokenActive: {
    backgroundColor: COLORS.primary,
  },
  pvTokenText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  pvTokenTextActive: {
    color: COLORS.white,
  },
  bubbleActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  bubblePrimaryBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  bubblePrimaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.white,
  },
  bubbleSecondaryBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  bubbleSecondaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.primary,
  },
  chipsScroll: {
    maxHeight: 44,
    flexGrow: 0,
  },
  chipsContent: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
  },
  moveChip: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: SIZES.radiusChip,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
  },
  ctrlBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextBadBtn: {
    flex: 1.4,
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  nextBadBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.primary,
  },
  disabledBtn: {
    opacity: 0.4,
  },
  wideMoveListCard: {
    flex: 1,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 8,
  },
  panelTitle: {
    fontSize: 11,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.textBody,
  },
  wideMoveScroll: {
    flex: 1,
  },
  pairRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    minHeight: 44,
  },
  pairNum: {
    width: 34,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textBody,
  },
  pairCell: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  pairCellActive: {
    backgroundColor: COLORS.hero,
  },
  pairSan: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
});
