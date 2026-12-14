import { PieceSymbol, Square } from 'chess.js';
import { EvalScore, MoveLabel, ReviewMove } from '../types/review.types';
import { DEFAULT_FEN } from './chess.utils';

const NEXT_BAD_LABELS: ReadonlySet<MoveLabel> = new Set([
  'MISTAKE',
  'BLUNDER',
  'MISS',
]);

export function uciToSquares(
  uci: string | null | undefined
): { from: Square; to: Square; promotion?: PieceSymbol } | null {
  if (!uci || typeof uci !== 'string' || uci.length < 4) {
    return null;
  }
  const clean = uci.trim().toLowerCase();
  const from = clean.slice(0, 2) as Square;
  const to = clean.slice(2, 4) as Square;
  const promo = clean.length >= 5 ? (clean[4] as PieceSymbol) : undefined;
  return promo ? { from, to, promotion: promo } : { from, to };
}

export function moveTitle(
  move: Pick<ReviewMove, 'moveNumber' | 'color' | 'san'>
): string {
  const sep = move.color === 'w' ? '.' : '…';
  return `${move.moveNumber}${sep} ${move.san}`;
}

export function labelSentence(san: string, label: MoveLabel): string {
  switch (label) {
    case 'BRILLIANT':
      return `${san} is brilliant`;
    case 'GREAT':
      return `${san} is a great move`;
    case 'BEST':
      return `${san} is best`;
    case 'EXCELLENT':
      return `${san} is excellent`;
    case 'GOOD':
      return `${san} is good`;
    case 'BOOK':
      return `${san} is a book move`;
    case 'FORCED':
      return `${san} is forced`;
    case 'INACCURACY':
      return `${san} is an inaccuracy`;
    case 'MISTAKE':
      return `${san} is a mistake`;
    case 'MISS':
      return `${san} is a miss`;
    case 'BLUNDER':
      return `${san} is a blunder`;
  }
}

export function formatEpLossPercent(epLoss: number): string {
  const pct = Math.round(Math.max(0, epLoss || 0) * 100);
  return `−${pct}%`;
}

export function winPercentFor(
  cpWhite: number,
  mate: number | null,
  color: 'w' | 'b'
): number {
  if (mate !== null && mate !== undefined) {
    if (mate > 0) return color === 'w' ? 100 : 0;
    if (mate < 0) return color === 'w' ? 0 : 100;
    return cpWhite >= 0 ? (color === 'w' ? 100 : 0) : color === 'w' ? 0 : 100;
  }
  const raw = Number.isFinite(cpWhite) ? cpWhite : 0;
  const playerCp = color === 'b' ? -raw : raw;
  const clamped = Math.max(-10000, Math.min(10000, playerCp));
  const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
  return Math.max(0, Math.min(100, win));
}

export function findNextBadPly(
  moves: ReviewMove[],
  fromPly: number,
  color: 'w' | 'b' | null
): number | null {
  if (!Array.isArray(moves) || moves.length === 0) return null;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.ply <= fromPly) continue;
    if (color !== null && m.color !== color) continue;
    if (NEXT_BAD_LABELS.has(m.label)) {
      return m.ply;
    }
  }
  return null;
}

export function fenForPly(moves: ReviewMove[], ply: number): string {
  if (!Array.isArray(moves) || moves.length === 0) {
    return DEFAULT_FEN;
  }
  if (ply <= 0) {
    return moves[0]?.fenBefore || DEFAULT_FEN;
  }
  const idx = Math.min(moves.length - 1, Math.max(0, ply - 1));
  return moves[idx]?.fenAfter || DEFAULT_FEN;
}

export function evalForPly(moves: ReviewMove[], ply: number): EvalScore {
  if (!Array.isArray(moves) || moves.length === 0) {
    return { cp: 0, mate: null };
  }
  if (ply <= 0) {
    return moves[0]?.evalBefore ?? { cp: 0, mate: null };
  }
  const idx = Math.min(moves.length - 1, Math.max(0, ply - 1));
  return moves[idx]?.evalAfter ?? { cp: 0, mate: null };
}

export function judgeRetry(
  move: ReviewMove,
  attemptUci: string
): { status: 'best' | 'alt' | 'wrong'; san?: string } {
  const normAttempt = attemptUci.trim().toLowerCase();
  if (move.bestMove?.uci && normAttempt === move.bestMove.uci.toLowerCase()) {
    return { status: 'best', san: move.bestMove.san };
  }

  const bestWin = winPercentFor(
    move.evalBefore.cp,
    move.evalBefore.mate,
    move.color
  );

  for (const alt of move.alternatives || []) {
    if (alt.uci && alt.uci.toLowerCase() === normAttempt) {
      const altWin = winPercentFor(alt.cp, alt.mate, move.color);
      if (bestWin - altWin <= 2.5) {
        return { status: 'alt', san: alt.san };
      }
    }
  }

  return { status: 'wrong' };
}
