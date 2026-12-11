export type MoveLabel =
  | 'BRILLIANT'
  | 'GREAT'
  | 'BEST'
  | 'EXCELLENT'
  | 'GOOD'
  | 'BOOK'
  | 'FORCED'
  | 'INACCURACY'
  | 'MISTAKE'
  | 'MISS'
  | 'BLUNDER';

export type ReviewStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED';

export interface EvalScore {
  cp: number;
  mate: number | null;
}

export interface ReviewBestMove {
  san: string;
  uci: string;
  pv: string[];
}

export interface ReviewAlternative {
  san: string;
  uci: string;
  cp: number;
  mate: number | null;
}

export interface ReviewMove {
  ply: number;
  moveNumber: number;
  color: 'w' | 'b';
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  evalBefore: EvalScore;
  evalAfter: EvalScore;
  bestMove: ReviewBestMove;
  alternatives: ReviewAlternative[];
  label: MoveLabel;
  epBefore: number;
  epAfter: number;
  epLoss: number;
  winBefore: number;
  winAfter: number;
  accuracy: number;
  comment?: string;
}

export interface ReviewKeyMoment {
  ply: number;
  color: 'w' | 'b';
  san: string;
  label: MoveLabel;
  epLoss: number;
}

export interface ReviewCoach {
  summary: string;
  verdict: string;
  keyTakeaway: string;
  coachRating: string;
  turningPoint: string;
}

export interface ReviewData {
  accuracyWhite: number | null;
  accuracyBlack: number | null;
  whiteRating: number | null;
  blackRating: number | null;
  openingName?: string | null;
  openingEco?: string | null;
  counts: {
    w: Record<MoveLabel, number>;
    b: Record<MoveLabel, number>;
  };
  evalGraph: number[];
  keyMoments: ReviewKeyMoment[];
  coach: ReviewCoach | null;
  moves: ReviewMove[];
}

export interface GameReviewResponse {
  gameId: number;
  status: ReviewStatus;
  progress: number;
  depth: number;
  reviewVersion: number;
  error: string | null;
  review: ReviewData | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReviewApiError {
  code: string;
  message: string;
  status?: number;
}
