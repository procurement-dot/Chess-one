import React, { memo } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { COLORS, SIZES, FONTS, SHADOWS } from '../../constants/chessone-theme';
import { MOVE_LABELS, MOVE_LABEL_ORDER } from '../../constants/moveLabels';
import { MoveLabel, ReviewData } from '../../types/review.types';
import { MoveLabelBadge } from './MoveLabelBadge';

export interface LabelCountTableProps {
  counts: ReviewData['counts'];
  youColor: 'w' | 'b';
  onPressLabel?: (label: MoveLabel) => void;
}

const ALWAYS_VISIBLE: ReadonlySet<MoveLabel> = new Set([
  'BEST',
  'MISTAKE',
  'BLUNDER',
]);

const LabelCountTableComponent: React.FC<LabelCountTableProps> = ({
  counts,
  youColor,
  onPressLabel,
}) => {
  const oppColor: 'w' | 'b' = youColor === 'w' ? 'b' : 'w';
  const youCounts = counts?.[youColor] ?? ({} as Record<MoveLabel, number>);
  const oppCounts = counts?.[oppColor] ?? ({} as Record<MoveLabel, number>);

  const visibleLabels = MOVE_LABEL_ORDER.filter((label) => {
    if (ALWAYS_VISIBLE.has(label)) return true;
    const y = youCounts[label] ?? 0;
    const o = oppCounts[label] ?? 0;
    return y > 0 || o > 0;
  });

  return (
    <View style={[styles.container, SHADOWS.soft]}>
      <View style={styles.headerRow}>
        <Text style={[styles.headerText, styles.labelCol]}>MOVE QUALITY</Text>
        <Text style={[styles.headerText, styles.countCol]}>YOU</Text>
        <Text style={[styles.headerText, styles.countCol]}>OPP</Text>
      </View>

      {visibleLabels.map((label, idx) => {
        const meta = MOVE_LABELS[label];
        const yCount = youCounts[label] ?? 0;
        const oCount = oppCounts[label] ?? 0;
        const isLast = idx === visibleLabels.length - 1;
        const rowA11y = `${meta.name}: You ${yCount}, Opponent ${oCount}`;

        const rowContent = (
          <>
            <View style={[styles.labelCell, styles.labelCol]}>
              <MoveLabelBadge label={label} size="md" />
              <Text style={styles.labelName}>{meta.name}</Text>
            </View>
            <Text style={[styles.countValue, styles.countCol]}>{yCount}</Text>
            <Text style={[styles.countValue, styles.countCol]}>{oCount}</Text>
          </>
        );

        if (onPressLabel) {
          return (
            <Pressable
              key={label}
              onPress={() => onPressLabel(label)}
              accessibilityRole="button"
              accessibilityLabel={rowA11y}
              style={({ pressed }) => [
                styles.row,
                !isLast && styles.rowBorder,
                pressed && styles.rowPressed,
              ]}
            >
              {rowContent}
            </Pressable>
          );
        }

        return (
          <View
            key={label}
            accessible
            accessibilityLabel={rowA11y}
            style={[styles.row, !isLast && styles.rowBorder]}
          >
            {rowContent}
          </View>
        );
      })}
    </View>
  );
};

export const LabelCountTable = memo(LabelCountTableComponent);

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radiusCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.background,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerText: {
    fontSize: 11,
    fontWeight: FONTS.eyebrowWeight,
    letterSpacing: FONTS.eyebrowSpacing,
    color: COLORS.textBody,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  rowPressed: {
    backgroundColor: COLORS.background,
  },
  labelCol: {
    flex: 1,
  },
  countCol: {
    width: 48,
    textAlign: 'right',
  },
  labelCell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  labelName: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  countValue: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
});
