import { MoveLabel } from '../types/review.types';

export interface MoveLabelMeta {
  name: string;
  symbol: string;
  color: string;
  textColor: string;
  short: string;
}

export const MOVE_LABEL_ORDER: MoveLabel[] = [
  'BRILLIANT',
  'GREAT',
  'BEST',
  'EXCELLENT',
  'GOOD',
  'BOOK',
  'FORCED',
  'INACCURACY',
  'MISTAKE',
  'MISS',
  'BLUNDER',
];

export const MOVE_LABELS: Record<MoveLabel, MoveLabelMeta> = {
  BRILLIANT: {
    name: 'Brilliant',
    symbol: '!!',
    color: '#1BACA6',
    textColor: '#FFFFFF',
    short: 'A rare, creative sacrifice that wins or saves the game',
  },
  GREAT: {
    name: 'Great',
    symbol: '!',
    color: '#5C8BB0',
    textColor: '#FFFFFF',
    short: 'The only strong move in a critical position',
  },
  BEST: {
    name: 'Best',
    symbol: '★',
    color: '#6FA33A',
    textColor: '#FFFFFF',
    short: "The engine's top-rated move in this position",
  },
  EXCELLENT: {
    name: 'Excellent',
    symbol: '+',
    color: '#6FA33A',
    textColor: '#FFFFFF',
    short: 'Almost as strong as the very best move',
  },
  GOOD: {
    name: 'Good',
    symbol: '✓',
    color: '#7D9B62',
    textColor: '#FFFFFF',
    short: 'A solid, reasonable continuation',
  },
  BOOK: {
    name: 'Book',
    symbol: '≡',
    color: '#A88865',
    textColor: '#FFFFFF',
    short: 'Standard opening theory',
  },
  FORCED: {
    name: 'Forced',
    symbol: '→',
    color: '#8A8F88',
    textColor: '#FFFFFF',
    short: 'The only legal move available',
  },
  INACCURACY: {
    name: 'Inaccuracy',
    symbol: '?!',
    color: '#D9A400',
    textColor: '#1B2A22',
    short: 'Slightly weakens your position or misses a better option',
  },
  MISTAKE: {
    name: 'Mistake',
    symbol: '?',
    color: '#E58F2A',
    textColor: '#FFFFFF',
    short: 'A flawed move that gives away a noticeable advantage',
  },
  MISS: {
    name: 'Miss',
    symbol: '✕',
    color: '#E0604B',
    textColor: '#FFFFFF',
    short: 'Failed to punish an opponent error or missed a winning tactic',
  },
  BLUNDER: {
    name: 'Blunder',
    symbol: '??',
    color: '#CA3431',
    textColor: '#FFFFFF',
    short: 'A very bad move that loses material or the game',
  },
};

export function isBadLabel(label: MoveLabel): boolean {
  return (
    label === 'INACCURACY' ||
    label === 'MISTAKE' ||
    label === 'MISS' ||
    label === 'BLUNDER'
  );
}
