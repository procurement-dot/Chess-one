import { useState, useEffect, useRef, useCallback } from 'react';
import { reviewService } from '../services/review.service';
import { gameSocket } from '../socket/game.socket';
import {
  GameReviewResponse,
  ReviewApiError,
  ReviewData,
  ReviewStatus,
} from '../types/review.types';

export type UseGameReviewStatus = ReviewStatus | 'IDLE' | 'LOADING';

export interface UseGameReviewOptions {
  autoRequest?: boolean;
}

export interface UseGameReviewResult {
  status: UseGameReviewStatus;
  progress: number;
  review: ReviewData | null;
  data: GameReviewResponse | null;
  error: ReviewApiError | null;
  retry: () => void;
  refresh: () => Promise<void>;
}

export function useGameReview(
  gameId: number | string | null,
  options?: UseGameReviewOptions
): UseGameReviewResult {
  const autoRequest = options?.autoRequest ?? true;

  const [status, setStatus] = useState<UseGameReviewStatus>('IDLE');
  const [progress, setProgress] = useState<number>(0);
  const [data, setData] = useState<GameReviewResponse | null>(null);
  const [error, setError] = useState<ReviewApiError | null>(null);

  const mountedRef = useRef<boolean>(true);
  const reqSeqRef = useRef<number>(0);
  const resolvedGameIdRef = useRef<number | null>(null);
  const lastSocketEventAtRef = useRef<number>(0);
  const isFetchingRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyResponse = useCallback((res: GameReviewResponse | null, seq: number) => {
    if (!mountedRef.current || seq !== reqSeqRef.current) {
      return;
    }

    if (!res) {
      setStatus('IDLE');
      setProgress(0);
      setData(null);
      setError(null);
      return;
    }

    resolvedGameIdRef.current = res.gameId;
    setData(res);

    if (res.status === 'DONE') {
      setStatus('DONE');
      setProgress(100);
      setError(null);
    } else if (res.status === 'FAILED') {
      setStatus('FAILED');
      setProgress(res.progress ?? 0);
      setError({
        code: 'REVIEW_FAILED',
        message: res.error || "Couldn't analyse this game right now. Please try again.",
      });
    } else {
      setStatus(res.status);
      setProgress((prev) => Math.max(prev, res.progress ?? 0));
      setError(null);
    }
  }, []);

  const fetchInitial = useCallback(
    async (mode: 'request' | 'get') => {
      const seq = ++reqSeqRef.current;

      if (gameId === null || gameId === undefined || String(gameId).trim() === '') {
        resolvedGameIdRef.current = null;
        if (mountedRef.current) {
          setStatus('IDLE');
          setProgress(0);
          setData(null);
          setError(null);
        }
        return;
      }

      const strId = String(gameId).trim();
      resolvedGameIdRef.current = /^\d+$/.test(strId) ? Number(strId) : null;
      lastSocketEventAtRef.current = Date.now();

      if (mountedRef.current) {
        setStatus('LOADING');
        setProgress(0);
        setData(null);
        setError(null);
      }

      try {
        const res =
          mode === 'request'
            ? await reviewService.requestReview(gameId)
            : await reviewService.getReview(gameId);
        applyResponse(res, seq);
      } catch (err: unknown) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        const parsed = reviewService.toReviewError(err);
        setStatus('FAILED');
        setError(parsed);
      }
    },
    [gameId, applyResponse]
  );

  const refresh = useCallback(async () => {
    if (gameId === null || gameId === undefined || String(gameId).trim() === '') {
      return;
    }
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    const seq = reqSeqRef.current;
    const target = resolvedGameIdRef.current ?? gameId;

    try {
      const res = await reviewService.getReview(target);
      applyResponse(res, seq);
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      const parsed = reviewService.toReviewError(err);
      setStatus('FAILED');
      setError(parsed);
    } finally {
      isFetchingRef.current = false;
    }
  }, [gameId, applyResponse]);

  const retry = useCallback(() => {
    fetchInitial('request');
  }, [fetchInitial]);

  // Initial load on mount or gameId / autoRequest change
  useEffect(() => {
    fetchInitial(autoRequest ? 'request' : 'get');
  }, [fetchInitial, autoRequest]);

  // Real-time Socket listeners, fallback polling, and reconnect handling
  useEffect(() => {
    if (status !== 'LOADING' && status !== 'PENDING' && status !== 'RUNNING') {
      return;
    }
    if (gameId === null || gameId === undefined || String(gameId).trim() === '') {
      return;
    }

    const activeSeq = reqSeqRef.current;
    lastSocketEventAtRef.current = Date.now();

    const isMatchingGame = (payloadGameId: number | string) => {
      const expected = resolvedGameIdRef.current;
      if (expected === null) return false;
      return Number(payloadGameId) === Number(expected);
    };

    const unsubProgress = gameSocket.onReviewProgress((payload) => {
      if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;
      if (!isMatchingGame(payload.gameId)) return;
      lastSocketEventAtRef.current = Date.now();
      setProgress((prev) => Math.max(prev, payload.progress));
      if (payload.progress > 0) {
        setStatus((prev) => (prev === 'PENDING' ? 'RUNNING' : prev));
      }
    });

    const unsubDone = gameSocket.onReviewDone((payload) => {
      if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;
      if (!isMatchingGame(payload.gameId)) return;
      lastSocketEventAtRef.current = Date.now();
      refresh();
    });

    const unsubFailed = gameSocket.onReviewFailed((payload) => {
      if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;
      if (!isMatchingGame(payload.gameId)) return;
      lastSocketEventAtRef.current = Date.now();
      setStatus('FAILED');
      setError({
        code: 'REVIEW_FAILED',
        message: payload.message || "Couldn't analyse this game right now. Please try again.",
      });
    });

    const unsubReconnected = gameSocket.onReconnected(async () => {
      if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;
      const target = resolvedGameIdRef.current ?? gameId;
      const res = await gameSocket.requestReviewStatus(target);
      if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;

      if (res.ok) {
        lastSocketEventAtRef.current = Date.now();
        if (res.status === 'DONE') {
          refresh();
        } else if (res.status === 'FAILED') {
          setStatus('FAILED');
          setError({
            code: 'REVIEW_FAILED',
            message: res.error || "Couldn't analyse this game right now. Please try again.",
          });
        } else if (res.status === 'PENDING' || res.status === 'RUNNING') {
          setStatus(res.status);
          if (typeof res.progress === 'number') {
            setProgress((prev) => Math.max(prev, res.progress!));
          }
        }
      } else {
        refresh();
      }
    });

    // Fallback polling every 1.5s ONLY when PENDING/RUNNING and socket is disconnected or quiet for >= 3.5s
    const pollInterval =
      status === 'PENDING' || status === 'RUNNING'
        ? setInterval(() => {
            if (!mountedRef.current || activeSeq !== reqSeqRef.current) return;
            const sock = gameSocket.getSocket();
            const socketConnected = Boolean(sock && sock.connected);
            const msSinceEvent = Date.now() - lastSocketEventAtRef.current;
            if (!socketConnected || msSinceEvent >= 3500) {
              refresh();
            }
          }, 1500)
        : null;

    return () => {
      unsubProgress();
      unsubDone();
      unsubFailed();
      unsubReconnected();
      if (pollInterval) clearInterval(pollInterval);
    };
  }, [status, gameId, refresh]);

  return {
    status,
    progress,
    review: data?.review ?? null,
    data,
    error,
    retry,
    refresh,
  };
}
