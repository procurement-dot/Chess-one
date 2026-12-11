import React, { memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MoveLabel } from '../../types/review.types';
import { MOVE_LABELS } from '../../constants/moveLabels';

export interface MoveLabelBadgeProps {
  label: MoveLabel;
  size?: 'sm' | 'md' | 'lg';
  withBorder?: boolean;
}

const SIZE_MAP = {
  sm: { box: 16, font: 9 },
  md: { box: 22, font: 11 },
  lg: { box: 28, font: 13 },
} as const;

const MoveLabelBadgeComponent: React.FC<MoveLabelBadgeProps> = ({
  label,
  size = 'md',
  withBorder = false,
}) => {
  const meta = MOVE_LABELS[label];
  const dims = SIZE_MAP[size];

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={meta.name}
      style={[
        styles.circle,
        {
          width: dims.box,
          height: dims.box,
          borderRadius: dims.box / 2,
          backgroundColor: meta.color,
        },
        withBorder && styles.withBorder,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.symbol,
          {
            color: meta.textColor,
            fontSize: dims.font,
            lineHeight: dims.font + 2,
          },
        ]}
      >
        {meta.symbol}
      </Text>
    </View>
  );
};

export const MoveLabelBadge = memo(MoveLabelBadgeComponent);

const styles = StyleSheet.create({
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  withBorder: {
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  symbol: {
    fontWeight: '800',
    textAlign: 'center',
    includeFontPadding: false,
  },
});
