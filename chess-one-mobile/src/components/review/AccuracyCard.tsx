import React, { memo, useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../constants/chessone-theme';

export interface AccuracyCardProps {
  name: string;
  rating?: number | null;
  accuracy: number | null;
  side: 'w' | 'b';
  isYou?: boolean;
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const AccuracyCardComponent: React.FC<AccuracyCardProps> = ({
  name,
  rating,
  accuracy,
  side,
  isYou = false,
}) => {
  const initials = useMemo(() => getInitials(name), [name]);
  const formattedAcc =
    accuracy !== null && accuracy !== undefined && Number.isFinite(accuracy)
      ? `${accuracy.toFixed(1)}%`
      : '—';

  const isWhite = side === 'w';
  const displayName = isYou ? `${name} (you)` : name;
  const a11yLabel = `${displayName}, ${
    rating !== null && rating !== undefined ? `rating ${rating}, ` : ''
  }accuracy ${formattedAcc}`;

  return (
    <View
      accessible
      accessibilityLabel={a11yLabel}
      style={[styles.card, SHADOWS.soft]}
    >
      <View style={styles.headerRow}>
        <View
          style={[
            styles.avatar,
            isWhite ? styles.avatarWhite : styles.avatarBlack,
          ]}
        >
          <Text
            style={[
              styles.avatarText,
              isWhite ? styles.avatarTextWhite : styles.avatarTextBlack,
            ]}
          >
            {initials}
          </Text>
        </View>

        <View style={styles.nameBlock}>
          <Text numberOfLines={1} style={styles.name}>
            {name}
            {isYou ? <Text style={styles.youTag}> (you)</Text> : null}
          </Text>
          {rating !== null && rating !== undefined ? (
            <Text style={styles.rating}>{rating}</Text>
          ) : (
            <Text style={styles.rating}>{isWhite ? 'White' : 'Black'}</Text>
          )}
        </View>
      </View>

      <View style={styles.metricBlock}>
        <Text style={styles.accuracyValue}>{formattedAcc}</Text>
        <Text style={styles.caption}>ACCURACY</Text>
      </View>
    </View>
  );
};

export const AccuracyCard = memo(AccuracyCardComponent);

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
  avatarWhite: {
    backgroundColor: COLORS.hero,
    borderColor: COLORS.border,
  },
  avatarBlack: {
    backgroundColor: COLORS.textHeading,
    borderColor: COLORS.textHeading,
  },
  avatarText: {
    fontSize: 12,
    fontWeight: '800',
  },
  avatarTextWhite: {
    color: COLORS.textHeading,
  },
  avatarTextBlack: {
    color: COLORS.white,
  },
  nameBlock: {
    flex: 1,
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  youTag: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
  },
  rating: {
    fontSize: 12,
    color: COLORS.textBody,
    marginTop: 1,
  },
  metricBlock: {
    backgroundColor: COLORS.background,
    borderRadius: SIZES.radiusChip,
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  accuracyValue: {
    fontSize: 24,
    fontWeight: FONTS.headingWeight,
    color: COLORS.textHeading,
  },
  caption: {
    fontSize: 10,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.textBody,
    marginTop: 2,
  },
});
