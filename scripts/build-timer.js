"use strict";

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min + "m " + sec + "s";
}

function startTimer() {
  const start = Date.now();
  return {
    elapsedMs: () => Date.now() - start,
    format: () => formatDuration(Date.now() - start),
  };
}

module.exports = { startTimer, formatDuration };
