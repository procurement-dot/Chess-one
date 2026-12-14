import React, { memo, useEffect, useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { COLORS } from '../../constants/chessone-theme';

export interface EvalBarProps {
  cp: number;
  mate: number | null;
  height: number;
  orientation?: 'w' | 'b';
  width?: number;
}

function computeWhiteSharePercent(cp: number, mate: number | null): number {
  if (mate !== null && mate !== undefined) {
    if (mate > 0) return 100;
    if (mate < 0) return 0;
    return cp >= 0 ? 100 : 0;
  }
  const safeCp = Number.isFinite(cp) ? Math.max(-10000, Math.min(10000, cp)) : 0;
  const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * safeCp)) - 1);
  return Math.max(0, Math.min(100, win));
}

function formatEvalText(cp: number, mate: number | null): string {
  if (mate !== null && mate !== undefined) {
    if (mate === 0) return '#';
    return `M${Math.abs(mate)}`;
  }
  const safeCp = Number.isFinite(cp) ? cp : 0;
  return (Math.abs(safeCp) / 100).toFixed(1);
}

function buildAccessibilityLabel(cp: number, mate: number | null): string {
  if (mate !== null && mate !== undefined) {
    if (mate === 0) {
      return cp >= 0 ? 'Evaluation: White delivered checkmate' : 'Evaluation: Black delivered checkmate';
    }
    const side = mate > 0 ? 'White' : 'Black';
    return `Evaluation: ${side} has mate in ${Math.abs(mate)}`;
  }
  const safeCp = Number.isFinite(cp) ? cp : 0;
  if (Math.abs(safeCp) < 15) {
    return 'Evaluation: Equal position';
  }
  const side = safeCp > 0 ? 'White' : 'Black';
  return `Evaluation: ${side} is better by ${(Math.abs(safeCp) / 100).toFixed(1)}`;
}

const EvalBarComponent: React.FC<EvalBarProps> = ({
  cp,
  mate,
  height,
  orientation = 'w',
  width = 14,
}) => {
  const whiteShare = useMemo(
    () => computeWhiteSharePercent(cp, mate),
    [cp, mate]
  );

  const animatedWhiteHeight = useSharedValue((whiteShare / 100) * height);

  useEffect(() => {
    animatedWhiteHeight.value = withTiming((whiteShare / 100) * height, {
      duration: 250,
    });
  }, [whiteShare, height, animatedWhiteHeight]);

  const whiteBarStyle = useAnimatedStyle(() => ({
    height: animatedWhiteHeight.value,
  }));

  const evalText = useMemo(() => formatEvalText(cp, mate), [cp, mate]);
  const a11yLabel = useMemo(() => buildAccessibilityLabel(cp, mate), [cp, mate]);

  const whiteAhead = whiteShare >= 50;
  // Winning side's end:
  // If orientation === 'w': White is bottom, Black is top.
  // If orientation === 'b': White is top, Black is bottom.
  const placeLabelAtTop =
    (orientation === 'w' && !whiteAhead) ||
    (orientation === 'b' && whiteAhead);

  return (
    <View
      accessible
      accessibilityLabel={a11yLabel}
      style={[
        styles.barOuter,
        {
          width,
          height,
        },
      ]}
    >
      {/* Animated White bar */}
      <Animated.View
        style={[
          styles.whiteFill,
          orientation === 'w' ? styles.anchorBottom : styles.anchorTop,
          whiteBarStyle,
        ]}
      />

      {/* Evaluation score text at winning side's end */}
      <View
        pointerEvents="none"
        style={[
          styles.labelWrapper,
          placeLabelAtTop ? styles.labelTop : styles.labelBottom,
        ]}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[
            styles.evalText,
            { color: whiteAhead ? COLORS.textHeading : COLORS.white },
          ]}
        >
          {evalText}
        </Text>
      </View>
    </View>
  );
};

export const EvalBar = memo(EvalBarComponent);

const styles = StyleSheet.create({
  barOuter: {
    backgroundColor: '#2A332D',
    borderRadius: 4,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    position: 'relative',
  },
  whiteFill: {
    position: 'absolute',
    left: 0,
    right: 0,
    backgroundColor: '#F7F8F5',
  },
  anchorBottom: {
    bottom: 0,
  },
  anchorTop: {
    top: 0,
  },
  labelWrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 2,
  },
  labelTop: {
    top: 3,
  },
  labelBottom: {
    bottom: 3,
  },
  evalText: {
    fontSize: 7.5,
    fontWeight: '800',
    textAlign: 'center',
    includeFontPadding: false,
  },
});
