import { isAxiosError } from 'axios';
import { apiClient } from './apiClient';
import { GameReviewResponse, ReviewApiError } from '../types/review.types';

interface EnvelopeResponse {
  success: boolean;
  data?: GameReviewResponse;
  gameId?: number;
}

function unwrapReviewPayload(body: EnvelopeResponse): GameReviewResponse {
  if (body && body.data && typeof body.data.gameId === 'number') {
    return body.data;
  }
  return body as unknown as GameReviewResponse;
}

export async function requestReview(gameId: number | string): Promise<GameReviewResponse> {
  const res = await apiClient.post<EnvelopeResponse>(
    `/api/games/${gameId}/review`,
    {},
    { timeout: 30000 }
  );
  return unwrapReviewPayload(res.data);
}

export async function getReview(gameId: number | string): Promise<GameReviewResponse | null> {
  try {
    const res = await apiClient.get<EnvelopeResponse>(`/api/games/${gameId}/review`);
    return unwrapReviewPayload(res.data);
  } catch (err: unknown) {
    const parsed = toReviewError(err);
    if (parsed.status === 404 && parsed.code === 'REVIEW_NOT_FOUND') {
      return null;
    }
    throw err;
  }
}

export function toReviewError(err: unknown): ReviewApiError {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      code?: string;
      errorCode?: string;
      status?: number;
      message?: string;
      userFriendlyMessage?: string;
      isAxiosError?: boolean;
      response?: {
        status?: number;
        data?: {
          error?: {
            code?: string;
            message?: string;
          };
        };
      };
    };

    // Custom ForbiddenError created by apiClient response interceptor
    if (anyErr.code === 'FORBIDDEN' || anyErr.errorCode === 'FORBIDDEN') {
      return {
        code: 'FORBIDDEN',
        message: anyErr.userFriendlyMessage || anyErr.message || 'You can only review your own games.',
        status: anyErr.status ?? 403,
      };
    }

    if (isAxiosError(err) || anyErr.isAxiosError) {
      const status = anyErr.response?.status;
      const serverCode = anyErr.response?.data?.error?.code || anyErr.errorCode;
      const serverMsg = anyErr.response?.data?.error?.message || anyErr.userFriendlyMessage;

      // Timeout detection
      if (
        anyErr.code === 'ECONNABORTED' ||
        (typeof anyErr.message === 'string' && anyErr.message.toLowerCase().includes('timeout'))
      ) {
        return {
          code: 'TIMEOUT',
          message: serverMsg || 'Request timed out. Please try again.',
          status,
        };
      }

      // Network / offline detection (no HTTP response received)
      if (!anyErr.response || anyErr.code === 'ERR_NETWORK') {
        return {
          code: 'NETWORK_ERROR',
          message: 'No connection. Check your internet and try again.',
          status: undefined,
        };
      }

      if (serverCode) {
        return {
          code: serverCode,
          message: serverMsg || anyErr.message || 'Review request failed.',
          status,
        };
      }

      return {
        code: `HTTP_${status ?? 'ERROR'}`,
        message: serverMsg || anyErr.message || 'Review request failed.',
        status,
      };
    }

    if (err instanceof Error) {
      return {
        code: anyErr.code || 'UNKNOWN_ERROR',
        message: err.message || 'An unexpected error occurred.',
        status: anyErr.status,
      };
    }
  }

  return {
    code: 'UNKNOWN_ERROR',
    message: "Couldn't analyse this game right now. Please try again.",
  };
}

export function reviewErrorText(code: string): string {
  switch (code) {
    case 'GAME_NOT_FINISHED':
      return 'Game review is available after the game ends.';
    case 'GAME_TOO_SHORT':
      return 'Not enough moves to review this game.';
    case 'FORBIDDEN':
      return 'You can only review your own games.';
    case 'TOO_MANY_REVIEWS':
      return 'You have reviews in progress. Please wait a moment.';
    case 'NETWORK_ERROR':
      return 'No connection. Check your internet and try again.';
    default:
      return "Couldn't analyse this game right now. Please try again.";
  }
}

export const reviewService = {
  requestReview,
  getReview,
  toReviewError,
  reviewErrorText,
};
