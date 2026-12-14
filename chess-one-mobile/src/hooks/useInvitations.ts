import { useState, useEffect, useCallback, useRef } from 'react';
import { gameService } from '../services/game.service';
import { GameInvitation, Game } from '../types/game.types';
import { useAuthStore } from '../store/authStore';

export function useInvitations(enabled: boolean = true) {
  const { chessOneToken } = useAuthStore();
  const isAuthorized = enabled && Boolean(chessOneToken);

  const [invitations, setInvitations] = useState<GameInvitation[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [processingId, setProcessingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nextPollAllowedAtRef = useRef<number>(0);

  const fetchInvitations = useCallback(
    async (isBackgroundPoll: boolean = false) => {
      if (!isAuthorized) return;
      if (isBackgroundPoll && Date.now() < nextPollAllowedAtRef.current) return;

      try {
        if (!isBackgroundPoll) setIsLoading(true);
        const data = await gameService.getInvitations();
        setInvitations(data || []);
        setError(null);
        nextPollAllowedAtRef.current = 0;
      } catch (err: any) {
        const status = err?.response?.status;
        if (status === 401) {
          setInvitations([]);
        } else {
          if (status === 503 || !err?.response) {
            nextPollAllowedAtRef.current = Date.now() + 30000;
          }
          setError(err.userFriendlyMessage || err.message || 'Failed to load invitations');
        }
      } finally {
        if (!isBackgroundPoll) setIsLoading(false);
      }
    },
    [isAuthorized]
  );

  useEffect(() => {
    if (!isAuthorized) {
      return;
    }

    let cancelled = false;
    const poll = () => {
      if (Date.now() < nextPollAllowedAtRef.current) return;
      gameService
        .getInvitations()
        .then((data) => {
          if (cancelled) return;
          setInvitations(data || []);
          setError(null);
          nextPollAllowedAtRef.current = 0;
        })
        .catch((err: any) => {
          if (cancelled) return;
          const status = err?.response?.status;
          if (status === 401) {
            setInvitations([]);
          } else {
            if (status === 503 || !err?.response) {
              nextPollAllowedAtRef.current = Date.now() + 30000;
            }
            setError(err.userFriendlyMessage || err.message || 'Failed to load invitations');
          }
        });
    };

    poll();

    // Periodic refresh every 10s (with automatic 30s backoff on 503/network errors)
    const interval = setInterval(poll, 10000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isAuthorized]);

  const accept = async (invitationId: number): Promise<Game | null> => {
    setProcessingId(invitationId);
    try {
      const game = await gameService.acceptInvitation(invitationId);
      setInvitations((prev) => prev.filter((inv) => inv.id !== invitationId));
      return game;
    } catch (err: any) {
      setError(err.userFriendlyMessage || err.message || 'Failed to accept invitation');
      return null;
    } finally {
      setProcessingId(null);
    }
  };

  const decline = async (invitationId: number): Promise<boolean> => {
    setProcessingId(invitationId);
    try {
      await gameService.declineInvitation(invitationId);
      setInvitations((prev) => prev.filter((inv) => inv.id !== invitationId));
      return true;
    } catch (err: any) {
      setError(err.userFriendlyMessage || err.message || 'Failed to decline invitation');
      return false;
    } finally {
      setProcessingId(null);
    }
  };

  const visibleInvitations = isAuthorized ? invitations : [];

  return {
    invitations: visibleInvitations,
    pendingCount: visibleInvitations.length,
    isLoading: isAuthorized ? isLoading : false,
    processingId,
    error: isAuthorized ? error : null,
    refresh: () => fetchInvitations(false),
    accept,
    decline,
    acceptInvitation: accept,
    declineInvitation: decline,
  };
}
