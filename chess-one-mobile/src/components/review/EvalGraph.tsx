import React, { memo, useState, useMemo, useCallback } from 'react';
import { Pressable, StyleSheet, LayoutChangeEvent, GestureResponderEvent } from 'react-native';
import Svg, { Rect, Path, Line, Circle } from 'react-native-svg';
import { COLORS, SIZES } from '../../constants/chessone-theme';
import { MOVE_LABELS } from '../../constants/moveLabels';
import { ReviewKeyMoment } from '../../types/review.types';

export interface EvalGraphProps {
  evalGraph: number[];
  keyMoments: ReviewKeyMoment[];
  currentPly?: number;
  onSelectPly?: (ply: number) => void;
  height?: number;
  orientation?: 'w' | 'b';
}

const CLAMP_CP = 1000;

function clampCp(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(-CLAMP_CP, Math.min(CLAMP_CP, val));
}

const EvalGraphComponent: React.FC<EvalGraphProps> = ({
  evalGraph,
  keyMoments,
  currentPly,
  onSelectPly,
  height = 80,
  orientation = 'w',
}) => {
  const [width, setWidth] = useState<number>(0);

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0) setWidth(w);
  }, []);

  const totalCount = evalGraph?.length ?? 0;
  const maxPly = Math.max(1, totalCount - 1);

  const calcY = useCallback(
    (cpWhite: number): number => {
      const norm = clampCp(cpWhite) / CLAMP_CP; // -1..+1
      // orientation='w': +1000 -> y=0 (top, White up); -1000 -> y=height
      // orientation='b': -1000 -> y=0 (top, Black up); +1000 -> y=height
      return orientation === 'w'
        ? (height / 2) * (1 - norm)
        : (height / 2) * (1 + norm);
    },
    [height, orientation]
  );

  const calcX = useCallback(
    (ply: number): number => {
      if (width <= 0) return 0;
      const clamped = Math.max(0, Math.min(maxPly, ply));
      return (clamped / maxPly) * width;
    },
    [width, maxPly]
  );

  const areaPath = useMemo(() => {
    if (width <= 0 || totalCount === 0) return '';

    const pts: string[] = [];
    for (let i = 0; i < totalCount; i++) {
      const x = calcX(i).toFixed(1);
      const y = calcY(evalGraph[i]).toFixed(1);
      pts.push(`${i === 0 ? 'M' : 'L'} ${x} ${y}`);
    }

    // White fills from bottom when 'w', or from top when 'b' (so Dark/Black fills from bottom when 'b')
    const baseY = orientation === 'w' ? height : 0;
    const lastX = calcX(totalCount - 1).toFixed(1);
    const firstX = calcX(0).toFixed(1);
    return `${pts.join(' ')} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;
  }, [width, totalCount, evalGraph, calcX, calcY, orientation, height]);

  const momentDots = useMemo(() => {
    if (width <= 0 || !Array.isArray(keyMoments) || totalCount === 0) return [];
    return keyMoments
      .filter((km) => km.ply >= 0 && km.ply < totalCount)
      .map((km) => ({
        ply: km.ply,
        cx: calcX(km.ply),
        cy: calcY(evalGraph[km.ply] ?? 0),
        color: MOVE_LABELS[km.label]?.color ?? COLORS.accentPeach,
      }));
  }, [width, keyMoments, totalCount, calcX, calcY, evalGraph]);

  const handlePress = useCallback(
    (e: GestureResponderEvent) => {
      if (!onSelectPly || width <= 0 || totalCount === 0) return;
      const nativeEvent = e.nativeEvent as unknown as {
        locationX?: number;
        offsetX?: number;
      };
      const rawX = nativeEvent.locationX ?? nativeEvent.offsetX ?? 0;
      const ratio = Math.max(0, Math.min(1, rawX / width));
      const nearestPly = Math.round(ratio * maxPly);
      onSelectPly(nearestPly);
    },
    [onSelectPly, width, totalCount, maxPly]
  );

  const markerX =
    currentPly !== undefined && currentPly !== null && totalCount > 0
      ? calcX(currentPly)
      : null;

  const midY = height / 2;

  return (
    <Pressable
      onPress={handlePress}
      disabled={!onSelectPly}
      onLayout={handleLayout}
      accessible
      accessibilityRole={onSelectPly ? 'button' : 'image'}
      accessibilityLabel="Evaluation advantage graph across the game"
      style={[styles.container, { height: Math.max(44, height) }]}
    >
      {width > 0 && totalCount > 0 ? (
        <Svg width={width} height={height}>
          {/* Dark background representing Black's side */}
          <Rect x={0} y={0} width={width} height={height} fill="#2A332D" />

          {/* White territory area */}
          {areaPath ? <Path d={areaPath} fill="#F5F7F2" /> : null}

          {/* Dashed equal evaluation midline */}
          <Line
            x1={0}
            y1={midY}
            x2={width}
            y2={midY}
            stroke="rgba(107, 116, 109, 0.55)"
            strokeWidth={1}
            strokeDasharray="4 4"
          />

          {/* Vertical marker at currently inspected ply */}
          {markerX !== null ? (
            <Line
              x1={markerX}
              y1={0}
              x2={markerX}
              y2={height}
              stroke={COLORS.primary}
              strokeWidth={2}
            />
          ) : null}

          {/* Key moment dots colored by label */}
          {momentDots.map((dot) => (
            <Circle
              key={`km-${dot.ply}`}
              cx={dot.cx}
              cy={dot.cy}
              r={4}
              fill={dot.color}
              stroke="#FFFFFF"
              strokeWidth={1.25}
            />
          ))}
        </Svg>
      ) : null}
    </Pressable>
  );
};

export const EvalGraph = memo(EvalGraphComponent);

const styles = StyleSheet.create({
  container: {
    width: '100%',
    borderRadius: SIZES.radiusChip,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: '#2A332D',
  },
});
