import React from 'react';
import {
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { useRouter } from 'expo-router';
import Svg, { Path, Polyline } from 'react-native-svg';
import { COLORS, FONTS, SHADOWS, SIZES } from '../../constants/chessone-theme';

export type ReviewGameButtonVariant = 'primary' | 'secondary' | 'compact';

export interface ReviewGameButtonProps {
  gameId: number | string | null | undefined;
  gameStatus?: string | null;
  variant?: ReviewGameButtonVariant;
  label?: string;
  onBeforeNavigate?: () => void;
  style?: StyleProp<ViewStyle>;
}

function ReviewSparkChartIcon({ color, size = 18 }: { color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="3 17 9 11 13 15 21 7"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M17 7h4v4"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M7 4l.8 1.8L9.6 6.6l-1.8.8L7 9.2l-.8-1.8L4.4 6.6l1.8-.8L7 4z"
        fill={color}
      />
    </Svg>
  );
}

export function ReviewGameButton({
  gameId,
  gameStatus,
  variant = 'primary',
  label,
  onBeforeNavigate,
  style,
}: ReviewGameButtonProps) {
  const router = useRouter();

  if (gameId === null || gameId === undefined || String(gameId).trim() === '') {
    return null;
  }

  if (
    gameStatus !== undefined &&
    gameStatus !== null &&
    String(gameStatus).toUpperCase() !== 'COMPLETED'
  ) {
    return null;
  }

  const defaultLabel = variant === 'compact' ? 'Review' : 'Review Game';
  const resolvedLabel = label ?? defaultLabel;

  const isPrimary = variant === 'primary';
  const isCompact = variant === 'compact';
  const iconColor = isPrimary ? COLORS.white : COLORS.primary;

  const handlePress = (event?: { stopPropagation?: () => void }) => {
    event?.stopPropagation?.();
    onBeforeNavigate?.();
    router.push({
      pathname: '/review/[gameId]' as any,
      params: { gameId: String(gameId) },
    });
  };

  return (
    <TouchableOpacity
      activeOpacity={0.82}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={resolvedLabel}
      style={[
        styles.base,
        isPrimary && styles.primary,
        variant === 'secondary' && styles.secondary,
        isCompact && styles.compact,
        style,
      ]}
    >
      <View style={styles.content}>
        <ReviewSparkChartIcon color={iconColor} size={isCompact ? 16 : 18} />
        <Text
          numberOfLines={1}
          style={[
            styles.text,
            isPrimary && styles.primaryText,
            variant === 'secondary' && styles.secondaryText,
            isCompact && styles.compactText,
          ]}
        >
          {resolvedLabel}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 44,
    borderRadius: SIZES.radiusButton,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primary: {
    backgroundColor: COLORS.primary,
    ...SHADOWS.soft,
  },
  secondary: {
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
  },
  compact: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: SIZES.radiusChip,
    backgroundColor: COLORS.hero,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  text: {
    fontWeight: FONTS.eyebrowWeight,
    fontSize: SIZES.fontBody,
  },
  primaryText: {
    color: COLORS.white,
  },
  secondaryText: {
    color: COLORS.primary,
  },
  compactText: {
    fontSize: 13,
    color: COLORS.primary,
    fontWeight: '700',
  },
});

export default ReviewGameButton;
