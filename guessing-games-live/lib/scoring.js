"use strict";

/**
 * Faster correct answers score more.
 * Instant correct answer: maxPoints.
 * Correct at the buzzer: minCorrectPoints.
 * Wrong or late: 0.
 */
function scoreAnswer({ correct, elapsedMs, limitMs, maxPoints, minCorrectPoints }) {
  if (!correct) return 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return 0;
  if (elapsedMs > limitMs) return 0;

  const remainingRatio = Math.max(0, Math.min(1, 1 - elapsedMs / limitMs));
  const span = maxPoints - minCorrectPoints;
  return Math.round(minCorrectPoints + span * remainingRatio);
}

function rankPlayers(players) {
  return [...players].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.nickname.localeCompare(b.nickname);
  });
}

module.exports = { scoreAnswer, rankPlayers };
