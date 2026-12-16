"use strict";

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min + "m " + sec + "s";
}

function formatClock(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" +
    p(d.getMonth() + 1) +
    "-" +
    p(d.getDate()) +
    " " +
    p(d.getHours()) +
    ":" +
    p(d.getMinutes()) +
    ":" +
    p(d.getSeconds())
  );
}

function startTimer() {
  const startMs = Date.now();
  let endMs = null;
  const end = () => {
    if (endMs === null) endMs = Date.now();
    return endMs;
  };
  return {
    startMs,
    startTime: new Date(startMs),
    startText: formatClock(startMs),
    end,
    endTime: () => new Date(end()),
    endText: () => formatClock(end()),
    elapsedMs: () => end() - startMs,
    format: () => formatDuration(end() - startMs),
    report: (prefix) => {
      const e = end();
      console.log(prefix + " start time: " + formatClock(startMs));
      console.log(prefix + " end time: " + formatClock(e));
      console.log(prefix + " total time: " + formatDuration(e - startMs));
    },
  };
}

module.exports = { startTimer, formatDuration, formatClock };
