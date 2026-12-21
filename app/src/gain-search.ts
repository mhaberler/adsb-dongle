// "Find best gain": tries gains in turns with live traffic and keeps the one
// that brings the most messages. Pure: every call takes the time (ms).

const SETTLE_MS = 500; // of each turn, not counted
const COUNT_MS = 3_000;
const TURN_MS = SETTLE_MS + COUNT_MS;
const FINAL_ROUNDS = 4;
// A lower gain this close to the best wins: headroom for close aircraft.
const CLOSE_ENOUGH = 0.95;
// Messages the winner needs for the result to mean anything.
const MIN_FRAMES = 50;
// Longer between two ticks: the app was paused, the counts are worthless.
const MAX_GAP_MS = 1_000;

export interface GainRate {
  gain: number;
  /** Messages per second. */
  rate: number;
}

export type SearchResult =
  | { kind: "best"; best: GainRate; others: GainRate[] }
  | { kind: "inconclusive" }
  | { kind: "interrupted" };

/** The gains to try, highest first: the tuner's steps closest to its maximum and 5, 10, 15, 20 dB below. */
export function candidates(gains: number[]): number[] {
  const max = Math.max(...gains);
  const picks = [0, 50, 100, 150, 200].map((down) =>
    gains.reduce((a, b) => (Math.abs(b - (max - down)) < Math.abs(a - (max - down)) ? b : a)),
  );
  return [...new Set(picks)];
}

export class GainSearch {
  private readonly tries: { gain: number; frames: number; ms: number }[];
  private turns: number[]; // indices into tries, in order
  private readonly total: number;
  private turn = 0;
  private turnStart: number;
  private lastTick: number;

  constructor(gains: number[], ms: number) {
    this.tries = candidates(gains).map((gain) => ({ gain, frames: 0, ms: 0 }));
    // Everyone twice, back in reverse order so that a drift in traffic evens
    // out; the swap keeps a gain from having two turns in a row.
    const there = this.tries.map((_, i) => i);
    const back = [...there].reverse();
    if (back.length > 1) [back[0], back[1]] = [back[1], back[0]];
    this.turns = [...there, ...back];
    this.total = this.turns.length + 2 * FINAL_ROUNDS;
    this.turnStart = this.lastTick = ms;
  }

  /** The gain that should be in use now. */
  get gain(): number {
    return this.tries[this.turns[this.turn]].gain;
  }

  secondsLeft(ms: number): number {
    return Math.max(0, Math.ceil(((this.total - this.turn) * TURN_MS - (ms - this.turnStart)) / 1000));
  }

  addFrames(ms: number, frames: number): void {
    // A batch holds what came in before it.
    if (ms - this.turnStart > SETTLE_MS) this.tries[this.turns[this.turn]].frames += frames;
  }

  /** Call several times a second and apply `gain` afterwards; returns the result once done. */
  tick(ms: number): SearchResult | undefined {
    const gap = ms - this.lastTick;
    this.lastTick = ms;
    if (gap > MAX_GAP_MS) return { kind: "interrupted" };
    if (ms - this.turnStart < TURN_MS) return undefined;

    this.tries[this.turns[this.turn]].ms += ms - this.turnStart - SETTLE_MS;
    this.turnStart = ms;
    this.turn++;
    if (this.turn === this.turns.length && this.turn < this.total) this.startFinal();
    return this.turn < this.total ? undefined : this.result();
  }

  private byRate(): { gain: number; frames: number; rate: number }[] {
    return this.tries
      .map(({ gain, frames, ms }) => ({ gain, frames, rate: ms ? (frames * 1000) / ms : 0 }))
      .sort((a, b) => b.rate - a.rate);
  }

  // The two best in alternation, starting with the one that wasn't just on.
  private startFinal(): void {
    const last = this.turns[this.turns.length - 1];
    const pair = this.byRate()
      .slice(0, 2)
      .map(({ gain }) => this.tries.findIndex((t) => t.gain === gain));
    if (pair[0] === last) pair.reverse();
    for (let i = 0; i < FINAL_ROUNDS; i++) this.turns.push(...pair);
  }

  private result(): SearchResult {
    const ranked = this.byRate();
    const finalists = new Set(this.turns.slice(-2).map((i) => this.tries[i].gain));
    // Only the finalists were measured long enough to win.
    const [first, second] = ranked.filter((r) => finalists.has(r.gain));
    const best = second && second.gain < first.gain && second.rate >= CLOSE_ENOUGH * first.rate ? second : first;
    if (best.frames < MIN_FRAMES) return { kind: "inconclusive" };
    const others = ranked.filter((r) => r !== best).sort((a, b) => b.gain - a.gain);
    const plain = ({ gain, rate }: GainRate): GainRate => ({ gain, rate });
    return { kind: "best", best: plain(best), others: others.map(plain) };
  }
}
