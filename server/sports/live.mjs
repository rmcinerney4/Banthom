// Game status. DIINE has no licensed live-score feed, so it never evaluates a game in progress: a game is
// "pregame" only when DIINE can show it hasn't started, and anything else (in progress, finished, or a
// start time it can't establish) suspends recommendations on that game.
//
// The start time comes from a sportsbook feed's commence time when one is configured, else from the
// game's date in the Kalshi ticker: a game dated after today (Eastern) hasn't started; a game dated today
// without a known start time is treated as possibly in progress.
const DURATION_H = { football: 3.75, basketball: 2.75, baseball: 3.5, hockey: 3, soccer: 2.25, tennis: 4, mma: 3 };
const etDate = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));

export function gamePhase({ date, sport, start = null, now = Date.now(), liveFeed = false }) {
  if (start != null) {
    if (now < start - 10 * 60e3) return { phase: 'pregame', basis: 'start time from the sportsbook feed', start, minutesToStart: Math.round((start - now) / 60e3) };
    const end = start + (DURATION_H[sport] || 4) * 3600e3;
    if (now < end + 3600e3) return { phase: 'live', basis: 'past the scheduled start', start, liveData: liveFeed, note: liveFeed ? null : 'No live-score feed is connected, so DIINE can’t see the score, clock or game state.' };
    return { phase: 'over', basis: 'well past the scheduled end', start };
  }
  if (!date) return { phase: 'unknown', basis: 'no game date', note: 'The game’s date and start time are unknown.' };
  const today = etDate(now);
  if (date > today) return { phase: 'pregame', basis: `the game is dated ${date}, after today (${today}, Eastern)`, start: null };
  if (date === today) return { phase: 'unknown', basis: 'the game is today and its start time is unknown', note: 'Without a start time DIINE can’t rule out that the game has begun.' };
  return { phase: 'over', basis: `the game was dated ${date}` };
}
export const canEvaluate = (ph) => ph.phase === 'pregame';
