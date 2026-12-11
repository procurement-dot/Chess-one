const { OPENROUTER_API_KEY, OPENROUTER_MODEL } = require("../../config/env");

/**
 * Generate inspiring coach commentary based strictly on verified engine facts.
 * Falls back to deterministic templates if API is unavailable, timed out, or returns invalid JSON.
 *
 * @param {object} input
 * @param {string} input.whiteName
 * @param {string} input.blackName
 * @param {number|null} input.accuracyWhite
 * @param {number|null} input.accuracyBlack
 * @param {Array} [input.keyMoments] - Up to 6 key moments sorted by epLoss desc
 * @param {Array} [input.moves] - Full move analysis array
 * @returns {Promise<{ summary: string, verdict: string, keyTakeaway: string, coachRating: string, turningPoint: string, momentComments: Array<{ ply: number, comment: string }> }>}
 */
async function generateCoachText({
  whiteName = "White",
  blackName = "Black",
  accuracyWhite = null,
  accuracyBlack = null,
  keyMoments = [],
  moves = [],
}) {
  const accW = typeof accuracyWhite === "number" ? Math.round(accuracyWhite * 10) / 10 : 0;
  const accB = typeof accuracyBlack === "number" ? Math.round(accuracyBlack * 10) / 10 : 0;
  const avgAcc = (accW + accB) / 2;

  // 1. Deterministic ratings & turning point (never decided by LLM)
  const coachRating =
    avgAcc >= 90
      ? "Master"
      : avgAcc >= 80
      ? "Advanced"
      : avgAcc >= 65
      ? "Intermediate"
      : "Beginner";

  // Build key moments summary (up to 3)
  const momentsToSend = (keyMoments || []).slice(0, 3).map((km) => {
    const move = (moves && moves[km.ply - 1]) || {};
    const moveNumber = move.moveNumber || Math.ceil(km.ply / 2);
    const color = km.color === "w" ? "White" : "Black";
    const bestSan = move.bestMove?.san || km.bestSan || km.san;
    const epLossPct = Math.round((km.epLoss || 0) * 100);

    return {
      ply: km.ply,
      moveNumber,
      color,
      san: km.san,
      label: km.label,
      bestSan,
      epLossPct,
    };
  });

  // Turning point sentence
  let turningPoint = "Evenly contested struggle throughout the game.";
  if (momentsToSend.length > 0) {
    const worst = momentsToSend[0];
    turningPoint = `Move ${worst.moveNumber}: ${worst.color} played ${worst.san}, shifting the advantage (${worst.bestSan} was stronger).`;
  }

  // Fallback defaults
  const verdictFallback = avgAcc >= 85 ? "High Precision Game" : "Tactical Battle";

  const hasBlundersOrMistakes = (keyMoments || []).some(
    (k) => k.label === "BLUNDER" || k.label === "MISTAKE"
  );
  const keyTakeawayFallback = hasBlundersOrMistakes
    ? "Before every move, check your opponent's threats."
    : "Keep your pieces coordinated and convert your advantages.";

  let summaryFallback = `${whiteName} (${accW}%) vs ${blackName} (${accB}%).`;
  if (momentsToSend.length > 0) {
    const worst = momentsToSend[0];
    summaryFallback += ` A decisive turning point occurred on move ${worst.moveNumber} when ${worst.color} played ${worst.san}.`;
  }

  const fallbackMomentComments = momentsToSend.map((m) => ({
    ply: m.ply,
    comment: `${m.san} was a ${m.label.toLowerCase()}. Best was ${m.bestSan}.`,
  }));

  // 2. If no API key, return deterministic fallback directly
  if (!OPENROUTER_API_KEY) {
    return {
      summary: summaryFallback,
      verdict: verdictFallback,
      keyTakeaway: keyTakeawayFallback,
      coachRating,
      turningPoint,
      momentComments: fallbackMomentComments,
    };
  }

  // 3. Query OpenRouter for refined prose while preserving all verified facts
  try {
    const prompt = `You are a Grandmaster Chess Coach writing an executive game summary.
VERIFIED FACTS:
- White: ${whiteName} (${accW}% accuracy)
- Black: ${blackName} (${accB}% accuracy)
- Key Moments: ${JSON.stringify(momentsToSend)}

Write an educational summary of the match.
You MUST reply strictly in valid JSON matching this schema:
{
  "summary": "2-3 sentences summarizing the game's flow and themes.",
  "verdict": "Catchy 2-4 word title (e.g. 'Sharp Tactical Battle' or 'High Precision Game')",
  "keyTakeaway": "One actionable piece of chess advice based on the game.",
  "momentComments": [
    { "ply": <number>, "comment": "1-2 sentences on this key moment" }
  ]
}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8081",
        "X-Title": "ChessOne Review",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages: [
          {
            role: "system",
            content: "You are a chess coach. Output strictly valid JSON without markdown fences.",
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (response.ok) {
      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      if (content) {
        const cleaned = content.replace(/```json/gi, "").replace(/```/g, "").trim();
        const parsed = JSON.parse(cleaned);

        return {
          summary: parsed.summary && typeof parsed.summary === "string" ? parsed.summary : summaryFallback,
          verdict: parsed.verdict && typeof parsed.verdict === "string" ? parsed.verdict : verdictFallback,
          keyTakeaway:
            parsed.keyTakeaway && typeof parsed.keyTakeaway === "string"
              ? parsed.keyTakeaway
              : keyTakeawayFallback,
          coachRating,
          turningPoint,
          momentComments:
            Array.isArray(parsed.momentComments) && parsed.momentComments.length > 0
              ? parsed.momentComments
              : fallbackMomentComments,
        };
      }
    }
  } catch (err) {
    // Graceful fallback on timeout, parse error, or network error
  }

  return {
    summary: summaryFallback,
    verdict: verdictFallback,
    keyTakeaway: keyTakeawayFallback,
    coachRating,
    turningPoint,
    momentComments: fallbackMomentComments,
  };
}

module.exports = {
  generateCoachText,
};
