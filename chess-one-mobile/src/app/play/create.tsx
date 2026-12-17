import React, { useState, useEffect, useMemo } from 'react';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../constants/chessone-theme';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  StatusBar,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { gameService } from '../../services/game.service';
import { gameSocket } from '../../socket/game.socket';
import { GameType, AIDifficulty, ColorPreference, OnlineUser } from '../../types/game.types';
import { AppHeader } from '../../components/navigation/AppHeader';
import { AppFooter } from '../../components/navigation/AppFooter';
import { CustomWheelPicker } from '../../components/ui/CustomWheelPicker';
import { InviteFriendModal } from '../../components/game/InviteFriendModal';
import { OutgoingChallengeModal } from '../../components/game/OutgoingChallengeModal';
import { MatchStartVsModal } from '../../components/game/MatchStartVsModal';
import { ConnectionStatusPill } from '../../components/ui/ConnectionStatusPill';
import { useOnlineUsers } from '../../hooks/useOnlineUsers';
import { authStore, useAuthStore } from '../../store/authStore';
import { gameStore } from '../../store/gameStore';

const TIME_CONTROLS = [
  { id: '1+0', label: '1 min', sub: 'Bullet' },
  { id: '3+0', label: '3 min', sub: 'Blitz' },
  { id: '3+2', label: '3 | 2', sub: 'Blitz' },
  { id: '5+0', label: '5 min', sub: 'Blitz' },
  { id: '10+0', label: '10 min', sub: 'Rapid' },
  { id: '15+10', label: '15 | 10', sub: 'Rapid' },
];

export default function CreateMatchScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();
  const { isAuthenticated, user } = useAuthStore();

  const initialMode: GameType =
    params.mode === 'ai' ? 'PLAYER_VS_AI' : 'PLAYER_VS_PLAYER';

  const [gameType, setGameType] = useState<GameType>(initialMode);
  const [timeControl, setTimeControl] = useState('5+0');
  const [selectedColor, setSelectedColor] = useState<ColorPreference>('WHITE');
  const [aiDifficulty, setAiDifficulty] = useState<AIDifficulty>('MEDIUM');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Online users hook (returns dynamic active players)
  const {
    users: allUsers,
    onlineCount,
    isLoading: isLoadingUsers,
    refresh: refreshOnlineUsers,
  } = useOnlineUsers(true);

  const currentUserId = user?.id ? parseInt(String(user.id), 10) : null;
  const otherUsers = useMemo(
    () =>
      allUsers.filter((u: OnlineUser) => {
        if (currentUserId && Number(u.id) === currentUserId) return false;
        if ((u as any).isMe) return false;
        return true;
      }),
    [allUsers, currentUserId]
  );
  const onlineOtherUsers = useMemo(
    () => otherUsers.filter((u: OnlineUser) => Boolean(u.isOnline)),
    [otherUsers]
  );

  // Invite modal state
  const [inviteModalVisible, setInviteModalVisible] = useState(false);
  const [invitingUserId, setInvitingUserId] = useState<number | null>(null);

  // Outgoing challenge state
  const [outgoingTarget, setOutgoingTarget] = useState<OnlineUser | null>(null);
  const [outgoingStatus, setOutgoingStatus] = useState<
    'sending' | 'waiting' | 'declined' | 'error'
  >('waiting');
  const [outgoingError, setOutgoingError] = useState('');
  const [activeCreatedGameId, setActiveCreatedGameId] = useState<number | null>(null);

  // Animated VS popup state
  const [vsModalVisible, setVsModalVisible] = useState(false);
  const [vsModalData, setVsModalData] = useState<{
    gameId: number | string;
    whitePlayerName?: string;
    blackPlayerName?: string;
    whitePlayerAvatar?: string | null;
    blackPlayerAvatar?: string | null;
    timeControl?: string;
  } | null>(null);

  // Listen for outgoing challenge acceptance
  useEffect(() => {
    if (!activeCreatedGameId) return;

    const triggerVsFaceoff = (gData?: any) => {
      const targetId = activeCreatedGameId;
      const targetUser = outgoingTarget;
      setOutgoingTarget(null);
      setActiveCreatedGameId(null);

      const myName = (authStore.getState().user?.name || 'You');
      const oppName = (targetUser?.name || targetUser?.email || 'Opponent');

      let whiteName = myName;
      let blackName = oppName;

      if (gData?.whitePlayer?.name && gData?.blackPlayer?.name) {
        whiteName = gData.whitePlayer.name;
        blackName = gData.blackPlayer.name;
      } else if (gData?.playerColor === 'BLACK') {
        whiteName = oppName;
        blackName = myName;
      }

      try {
        if (typeof window !== 'undefined' && window.sessionStorage && targetId) {
          const myColor = gData?.playerColor || (gData?.blackPlayerId === authStore.getState().user?.id ? 'BLACK' : 'WHITE');
          window.sessionStorage.setItem(`chess_game_color_${targetId}`, myColor);
        }
      } catch {}

      setVsModalData({
        gameId: targetId,
        whitePlayerName: whiteName,
        blackPlayerName: blackName,
        whitePlayerAvatar: null,
        blackPlayerAvatar: null,
        timeControl: gData?.timeControl || timeControl,
      });
      setVsModalVisible(true);
    };

    const unsubStarted = gameSocket.onGameStarted((payload: any) => {
      console.log('[CreateMatch] Outgoing challenge accepted! Starting face-off:', activeCreatedGameId);
      triggerVsFaceoff(payload);
    });

    const unsubDeclined = gameSocket.onInvitationDeclined(() => {
      console.log('[CreateMatch] Challenge declined by friend');
      setOutgoingStatus('declined');
    });

    // Polling fallback
    const pollInterval = setInterval(async () => {
      try {
        const g = await gameService.getGame(activeCreatedGameId);
        if (g.status === 'ACTIVE') {
          triggerVsFaceoff(g);
        }
      } catch {}
    }, 2500);

    return () => {
      unsubStarted();
      unsubDeclined();
      clearInterval(pollInterval);
    };
  }, [activeCreatedGameId, outgoingTarget, timeControl]);

  // Handle 1-Click invite from the InviteFriendModal
  const handleInviteOnlineFriend = async (target: OnlineUser) => {
    if (!isAuthenticated) {
      Alert.alert(
        'Sign In Required',
        'Please sign in to send game invitations to players.',
        [
          { text: 'Go to Login', onPress: () => router.push('/login' as any) },
          { text: 'Cancel', style: 'cancel' },
        ]
      );
      return;
    }
    setInvitingUserId(target.id);
    setInviteModalVisible(false);
    setOutgoingTarget(target);
    setOutgoingStatus('sending');
    setOutgoingError('');

    try {
      const res = await gameService.quickInvite(target.id, timeControl);
      setActiveCreatedGameId(res.gameId);
      setOutgoingStatus('waiting');
      gameSocket.joinGame(res.gameId);
    } catch (err: any) {
      setOutgoingStatus('error');
      setOutgoingError(
        err.userFriendlyMessage || err.message || 'Could not send challenge to friend'
      );
    } finally {
      setInvitingUserId(null);
    }
  };

  // Handle Create Room (Get 6-digit Code) or Start Match vs Computer
  const handleCreate = async () => {
    // Check authentication
    let token = authStore.getState().chessOneToken;
    if (!token && typeof window !== 'undefined' && window.localStorage) {
      token = window.localStorage.getItem('chess_one_token');
      if (token) {
        authStore.setChessOneToken(token);
      }
    }

    if (!token) {
      Alert.alert(
        'Sign In Required',
        'Please sign in to create or join a chess match.',
        [
          { text: 'Go to Login', onPress: () => router.replace('/login' as any) },
          { text: 'Cancel', style: 'cancel' },
        ]
      );
      return;
    }

    setIsSubmitting(true);
    try {
      let gameId: number;
      let gameCode: string;
      let playerColor: ColorPreference = selectedColor;

      try {
        const response = await gameService.createGame({
          gameType,
          timeControl,
          colorPreference: selectedColor,
          aiDifficulty: gameType === 'PLAYER_VS_AI' ? aiDifficulty : undefined,
        });
        gameId = Number(response.gameId);
        gameCode = response.gameCode;
        if (response.playerColor) {
          playerColor = response.playerColor as ColorPreference;
        }
      } catch (err) {
        if (gameType === 'PLAYER_VS_AI') {
          // Safe 32-bit integer fallback for offline AI games
          console.warn('[CreateMatch] Backend unavailable for AI match, starting local session:', err);
          gameId = Math.floor(10000 + Math.random() * 89999);
          gameCode = 'AI-' + Math.floor(1000 + Math.random() * 9000);
          if (playerColor === 'RANDOM') {
            playerColor = Math.random() < 0.5 ? 'WHITE' : 'BLACK';
          }
        } else {
          throw err;
        }
      }

      // Calculate initial clocks from time control (e.g. "5+0" -> 300,000 ms)
      const parts = timeControl.split('+');
      const mins = parseInt(parts[0], 10) || 5;
      const secs = parseInt(parts[1], 10) || 0;
      const initialTimeMs = (mins * 60 + secs) * 1000;

      const isUserWhite = playerColor === 'WHITE';
      const currentUser = authStore.getState().user || user;
      const currentUserId = currentUser?.id ? Number(currentUser.id) : 1;

      const compRating =
        aiDifficulty === 'EASY' ? 500 : aiDifficulty === 'MEDIUM' ? 1400 : 2000;
      const compPlayer = {
        id: -1,
        name: `Computer (${aiDifficulty === 'EASY' ? 'Easy' : aiDifficulty === 'MEDIUM' ? 'Medium' : 'Hard'})`,
        rating: compRating,
      };

      const whitePlayer = isUserWhite ? currentUser : (gameType === 'PLAYER_VS_AI' ? compPlayer : null);
      const blackPlayer = !isUserWhite ? currentUser : (gameType === 'PLAYER_VS_AI' ? compPlayer : null);

      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(`chess_game_color_${gameId}`, playerColor);
        window.sessionStorage.setItem(`chess_game_type_${gameId}`, gameType);
        if (gameType === 'PLAYER_VS_AI') {
          window.sessionStorage.setItem(`chess_game_diff_${gameId}`, aiDifficulty);
        }
      }

      // Pre-seed the store so the board and clocks appear INSTANTLY with zero loading delay
      gameStore.setGame({
        id: gameId,
        gameId,
        gameCode,
        gameType,
        status: 'ACTIVE',
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        currentTurn: 'WHITE',
        whiteTimeMs: initialTimeMs,
        blackTimeMs: initialTimeMs,
        timeControl,
        aiDifficulty: gameType === 'PLAYER_VS_AI' ? aiDifficulty : undefined,
        whitePlayerId: isUserWhite ? currentUserId : null,
        blackPlayerId: !isUserWhite ? currentUserId : null,
        whitePlayer,
        blackPlayer,
        moves: [],
      } as any);

      if (gameType === 'PLAYER_VS_AI') {
        router.replace(`/game/${gameId}` as any);
      } else {
        router.replace(`/play/waiting/${gameId}` as any);
      }
    } catch (err: any) {
      const msg = err.userFriendlyMessage || err.message || 'Could not create game';
      Alert.alert('Create Game Error', msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="dark-content" />

      {/* Top Header - Fixed & Branded with ChessOne Logo */}
      <AppHeader
        showLogo={true}
        showBack={false}
      />

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Game Mode Segment */}
        <View style={styles.segmentContainer}>
          <TouchableOpacity
            style={[styles.segmentBtn, gameType === 'PLAYER_VS_AI' && styles.segmentBtnActive]}
            activeOpacity={0.8}
            onPress={() => setGameType('PLAYER_VS_AI')}
          >
            <Text style={[styles.segmentText, gameType === 'PLAYER_VS_AI' && styles.segmentTextActive]}>
              Computer
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.segmentBtn, gameType === 'PLAYER_VS_PLAYER' && styles.segmentBtnActive]}
            activeOpacity={0.8}
            onPress={() => setGameType('PLAYER_VS_PLAYER')}
          >
            <Text style={[styles.segmentText, gameType === 'PLAYER_VS_PLAYER' && styles.segmentTextActive]}>
              Multiplayer
            </Text>
          </TouchableOpacity>
        </View>

        {/* Time Control Section */}
        <Text style={styles.sectionTitle}>Time Control</Text>
        <View style={{ flexDirection: 'row', backgroundColor: COLORS.white, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border, paddingVertical: 8, marginVertical: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 8, elevation: 2 }}>
          <CustomWheelPicker
            items={Array.from({length: 60}, (_, i) => ({ label: String(i + 1).padStart(2, '0'), value: String(i + 1) }))}
            selectedValue={timeControl.split('+')[0]}
            onValueChange={(val) => setTimeControl(val + '+' + timeControl.split('+')[1])}
            suffix="M"
          />
          <CustomWheelPicker
            items={Array.from({length: 60}, (_, i) => ({ label: String(i).padStart(2, '0'), value: String(i) }))}
            selectedValue={timeControl.split('+')[1] || '0'}
            onValueChange={(val) => setTimeControl(timeControl.split('+')[0] + '+' + val)}
            suffix="S"
          />
        </View>


        {/* Piece Color Choice */}
        <Text style={styles.sectionTitle}>Play as</Text>
        <View style={styles.colorRow}>
          <TouchableOpacity
            style={[styles.colorBtn, selectedColor === 'WHITE' && styles.colorBtnActive]}
            activeOpacity={0.8}
            onPress={() => setSelectedColor('WHITE')}
          >
            <Text style={styles.pieceSymbol}>♔</Text>
            <Text style={styles.colorLabel}>White</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.colorBtn, selectedColor === 'BLACK' && styles.colorBtnActive]}
            activeOpacity={0.8}
            onPress={() => setSelectedColor('BLACK')}
          >
            <Text style={styles.pieceSymbol}>♚</Text>
            <Text style={styles.colorLabel}>Black</Text>
          </TouchableOpacity>
        </View>

        {/* AI Difficulty (If PLAYER_VS_AI) */}
        {gameType === 'PLAYER_VS_AI' && (
          <View style={styles.sectionBlock}>
            <Text style={styles.sectionTitle}>Computer Difficulty</Text>
            <View style={styles.difficultyRow}>
              {(['EASY', 'MEDIUM', 'HARD'] as AIDifficulty[]).map((diff) => {
                const isSelected = aiDifficulty === diff;
                return (
                  <TouchableOpacity
                    key={diff}
                    style={[styles.diffBtn, isSelected && styles.diffBtnActive]}
                    activeOpacity={0.8}
                    onPress={() => setAiDifficulty(diff)}
                  >
                    <Text style={[styles.diffLabel, isSelected && styles.diffLabelActive]}>
                      {diff === 'EASY' ? 'Easy' : diff === 'MEDIUM' ? 'Medium' : 'Hard'}
                    </Text>
                    <Text style={styles.diffRating}>
                      {diff === 'EASY' ? '~500' : diff === 'MEDIUM' ? '~1400' : '~2000'}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* Multiplayer Invite Friend Section (Replacing User ID input) */}
        {gameType === 'PLAYER_VS_PLAYER' && (
          <View style={styles.sectionBlock}>
            <Text style={styles.sectionTitle}>Invite Friend</Text>

            <TouchableOpacity
              style={styles.inviteFriendCard}
              activeOpacity={0.8}
              onPress={() => {
                setInviteModalVisible(true);
              }}
            >
              <View style={styles.inviteFriendIconBox}>
                <Text style={styles.inviteFriendIcon}>👥</Text>
              </View>
              <View style={styles.inviteFriendTextBox}>
                <Text style={styles.inviteFriendTitle}>Invite Online Friend</Text>
                <Text style={styles.inviteFriendSub}>
                  {onlineOtherUsers.length > 0
                    ? `🟢 ${onlineOtherUsers.length} friend${onlineOtherUsers.length > 1 ? 's' : ''} currently online`
                    : 'Check online players & challenge directly'}
                </Text>
              </View>
              <View style={styles.inviteArrowBox}>
                <Text style={styles.inviteArrowText}>➔</Text>
              </View>
            </TouchableOpacity>

            <Text style={styles.hintText}>
              Or tap &quot;Create Room&quot; below to generate a shareable 6-digit game code.
            </Text>
          </View>
        )}

        {/* Primary Submit Button */}
        <TouchableOpacity
          style={styles.submitBtn}
          activeOpacity={0.85}
          disabled={isSubmitting}
          onPress={handleCreate}
        >
          {isSubmitting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.submitText}>
              {gameType === 'PLAYER_VS_AI' ? 'Start Match' : 'Create Room (Get Code)'}
            </Text>
          )}
        </TouchableOpacity>
      </ScrollView>

      {/* Invite Online Friend Modal */}
      <InviteFriendModal
        visible={inviteModalVisible}
        onlineUsers={onlineOtherUsers}
        allUsers={otherUsers}
        isLoading={isLoadingUsers}
        timeControl={timeControl}
        invitingUserId={invitingUserId}
        onInvite={handleInviteOnlineFriend}
        onRefresh={refreshOnlineUsers}
        onClose={() => setInviteModalVisible(false)}
      />

      {/* Outgoing Challenge Waiting Modal */}
      <OutgoingChallengeModal
        visible={Boolean(outgoingTarget)}
        targetUser={outgoingTarget}
        status={outgoingStatus}
        timeControl={timeControl}
        errorMessage={outgoingError}
        onCancel={() => {
          setOutgoingTarget(null);
          setActiveCreatedGameId(null);
        }}
      />

      {/* Animated Match Face-Off VS Popup */}
      {vsModalData && (
        <MatchStartVsModal
          visible={vsModalVisible}
          gameId={vsModalData.gameId}
          whitePlayerName={vsModalData.whitePlayerName}
          blackPlayerName={vsModalData.blackPlayerName}
          whitePlayerAvatar={vsModalData.whitePlayerAvatar}
          blackPlayerAvatar={vsModalData.blackPlayerAvatar}
          timeControl={vsModalData.timeControl}
          durationMs={2000}
          onComplete={() => {
            setVsModalVisible(false);
            gameStore.reset();
            router.replace(`/game/${vsModalData.gameId}` as any);
          }}
        />
      )}

      {/* Persistent Bottom Footer */}
      <AppFooter activeTab="create" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  segmentContainer: {
    flexDirection: 'row',
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    padding: 4,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    ...SHADOWS.soft,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    borderRadius: SIZES.radiusButton,
  },
  segmentBtnActive: {
    backgroundColor: COLORS.primary,
  },
  segmentText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textBody,
  },
  segmentTextActive: {
    color: COLORS.white,
    fontWeight: '700',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textHeading,
    marginBottom: 10,
    marginTop: 4,
  },
  sectionBlock: {
    marginTop: 8,
  },
  timeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 18,
  },
  timeBtn: {
    width: '31%',
    backgroundColor: COLORS.white,
    paddingVertical: 12,
    borderRadius: SIZES.radiusButton,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  timeBtnActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.hero,
  },
  timeLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  timeLabelActive: {
    color: COLORS.primary,
  },
  timeSub: {
    fontSize: 11,
    color: COLORS.textBody,
    marginTop: 2,
  },
  timeSubActive: {
    color: COLORS.primary,
  },
  colorRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
  },
  colorBtn: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingVertical: 14,
    borderRadius: SIZES.radiusButton,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  colorBtnActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.hero,
  },
  pieceSymbol: {
    fontSize: 26,
    color: COLORS.textHeading,
    marginBottom: 4,
  },
  colorLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textBody,
  },
  difficultyRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
  },
  diffBtn: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingVertical: 12,
    borderRadius: SIZES.radiusButton,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  diffBtnActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.hero,
  },
  diffLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  diffLabelActive: {
    color: COLORS.primary,
  },
  diffRating: {
    fontSize: 11,
    color: COLORS.textBody,
    marginTop: 2,
  },
  inviteFriendCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
    marginBottom: 8,
    ...SHADOWS.soft,
  },
  inviteFriendIconBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.hero,
    justifyContent: 'center',
    alignItems: 'center',
  },
  inviteFriendIcon: {
    fontSize: 20,
    color: COLORS.primary,
  },
  inviteFriendTextBox: {
    flex: 1,
  },
  inviteFriendTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textHeading,
    marginBottom: 2,
  },
  inviteFriendSub: {
    fontSize: 12,
    color: COLORS.textBody,
  },
  inviteArrowBox: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: COLORS.background,
    justifyContent: 'center',
    alignItems: 'center',
  },
  inviteArrowText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '800',
  },
  hintText: {
    fontSize: 12,
    color: COLORS.textBody,
    lineHeight: 18,
    marginBottom: 18,
  },
  submitBtn: {
    backgroundColor: COLORS.primary,
    height: 52,
    borderRadius: SIZES.radiusButton,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 6,
  },
  submitText: {
    color: COLORS.white,
    fontSize: 16,
    fontWeight: '700',
  },
});
