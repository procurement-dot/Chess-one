import { useState, useEffect, useRef } from 'react';
import { gameService } from '../services/game.service';
import { useAuthStore } from '../store/authStore';
import { Game, GameStatus, GameType } from '../types/game.types';

export interface ReviewPlayerInfo {
  id: number | null;
  name: string;
  rating: number | null;
  avatarUrl: string | null;
}

export interface ReviewGameInfo {
  gameId: number;
  gameCode: string;
  gameType: GameType;
  status: GameStatus;
  white: ReviewPlayerInfo;
  black: ReviewPlayerInfo;
  youColor: 'w' | 'b' | null;
  resultText: '1-0' | '0-1' | '½-½' | '—';
  resultReason: string | null;
  finishedAt: string | null;
}

function formatAiName(difficulty?: string | null): string {
  if (!difficulty) return 'Stockfish (Medium)';
  const lower = difficulty.toLowerCase();
  const cap = lower.charAt(0).toUpperCase() + lower.slice(1);
  return `Stockfish (${cap})`;
}

function buildReviewGameInfo(
  game: Game,
  loggedInUserId: string | number | null | undefined
): ReviewGameInfo {
  const whiteId = game.whitePlayerId ?? game.whitePlayer?.id ?? null;
  const blackId = game.blackPlayerId ?? game.blackPlayer?.id ?? null;
  const isAi = game.gameType === 'PLAYER_VS_AI';
  const aiLabel = formatAiName(game.aiDifficulty);

  const white: ReviewPlayerInfo = {
    id: whiteId,
    name: game.whitePlayer?.name || (isAi && !whiteId ? aiLabel : 'White'),
    rating: game.whitePlayer?.rating ?? null,
    avatarUrl: game.whitePlayer?.avatarUrl ?? null,
  };

  const black: ReviewPlayerInfo = {
    id: blackId,
    name: game.blackPlayer?.name || (isAi && !blackId ? aiLabel : 'Black'),
    rating: game.blackPlayer?.rating ?? null,
    avatarUrl: game.blackPlayer?.avatarUrl ?? null,
  };

  let youColor: 'w' | 'b' | null = null;
  if (loggedInUserId !== null && loggedInUserId !== undefined) {
    const numUserId = Number(loggedInUserId);
    if (!Number.isNaN(numUserId)) {
      if (whiteId !== null && Number(whiteId) === numUserId) {
        youColor = 'w';
      } else if (blackId !== null && Number(blackId) === numUserId) {
        youColor = 'b';
      }
    }
  }

  const winnerId = game.winnerId ?? game.winner?.id ?? null;
  let resultText: '1-0' | '0-1' | '½-½' | '—' = '—';

  if (winnerId !== null) {
    if (whiteId !== null && Number(winnerId) === Number(whiteId)) {
      resultText = '1-0';
    } else if (blackId !== null && Number(winnerId) === Number(blackId)) {
      resultText = '0-1';
    }
  } else if (game.status === 'COMPLETED') {
    const rawRes = String(game.result || '').toUpperCase();
    if (rawRes === 'WHITE_WON') {
      resultText = '1-0';
    } else if (rawRes === 'BLACK_WON') {
      resultText = '0-1';
    } else {
      resultText = '½-½';
    }
  }

  return {
    gameId: game.id,
    gameCode: game.gameCode,
    gameType: game.gameType,
    status: game.status,
    white,
    black,
    youColor,
    resultText,
    resultReason: game.result ?? null,
    finishedAt: game.finishedAt ?? null,
  };
}

export function useReviewGameInfo(gameId: number | string | null | undefined): {
  loading: boolean;
  error: string | null;
  info: ReviewGameInfo | null;
} {
  const { user } = useAuthStore();
  const normalizedId =
    gameId !== null && gameId !== undefined ? String(gameId).trim() : '';

  const [state, setState] = useState<{
    key: string;
    rawGame: Game | null;
    error: string | null;
  }>({ key: '', rawGame: null, error: null });

  const mountedRef = useRef<boolean>(true);
  const seqRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const seq = ++seqRef.current;
    if (!normalizedId) return;

    gameService
      .getGame(normalizedId)
      .then((game) => {
        if (!mountedRef.current || seq !== seqRef.current) return;
        setState({ key: normalizedId, rawGame: game, error: null });
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || seq !== seqRef.current) return;
        const msg =
          err instanceof Error ? err.message : 'Unable to load game details.';
        setState({ key: normalizedId, rawGame: null, error: msg });
      });
  }, [normalizedId]);

  const isMatched = normalizedId !== '' && state.key === normalizedId;
  const loading = normalizedId !== '' && !isMatched;
  const rawGame = isMatched ? state.rawGame : null;
  const error = isMatched ? state.error : null;

  const info = rawGame ? buildReviewGameInfo(rawGame, user?.id) : null;

  return { loading, error, info };
}
