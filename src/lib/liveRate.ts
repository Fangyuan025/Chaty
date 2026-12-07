/**
 * The tokens-per-second figure shown while a reply streams, measured the way
 * the engine measures the one it reports at the end: tokens over the time
 * spent making them. Read from the call, it also counted the wait for the
 * prompt — on a short Code step most of the time — and the figure then leapt
 * when the engine's own replaced it, the further the faster decoding was.
 *
 * The clock starts at the second token event, not the first: a reply whose
 * thought the template opened gets that opening as its first event, sent
 * before the prompt is read, and a first event held back behind a stop
 * sequence carries several tokens at once. Either way the second event comes
 * when the reply is under way, and each event after it is about one token.
 *
 * Call it once per token event; it gives the rate, or null while there is
 * too little time in it to mean anything (one token over next to nothing).
 */
export function liveRate(): (now: number) => number | null {
  let events = 0;
  let from = 0;
  return (now) => {
    events++;
    if (events === 2) from = now;
    if (events < 3 || now - from < 350) return null;
    return (events - 2) / ((now - from) / 1000);
  };
}
