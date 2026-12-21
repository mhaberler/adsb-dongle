// What the gain panel shows, computed from an SDR link's Raw frames and the
// native plugin's once-a-second stats. Pure: every call takes the time (ms).

const BIN_MS = 500;
// Rate and aircraft count are averages over this long.
export const AVG_MS = 10_000;
// After a gain change: ignored, buffers and tuner settle.
const SETTLE_MS = 1_000;
// Shortest stretch at one gain that is worth comparing; also keeps dragging
// the slider from replacing the "before" figure.
const MIN_MS = 5_000;
export const SPARK_MS = 120_000;
export const SPARK_POINTS = 60;
const SPARK_BINS = SPARK_MS / SPARK_POINTS / BIN_MS;
const HISTORY_BINS = SPARK_MS / BIN_MS + SPARK_BINS;

export interface Rate {
  /** Raw frames counted, over how long. */
  frames: number;
  seconds: number;
  /** Different aircraft among them. */
  aircraft: number;
}

export type Verdict = "measuring" | "better" | "worse" | "same";

export interface Summary {
  now: Rate;
  /** The gain used before the last change, and how it did. */
  before?: Rate & { gain: number };
  verdict?: Verdict;
}

// Frame counts are random (standard deviation = square root of the count):
// a difference below two standard deviations says nothing.
export function compareRates(before: Rate, after: Rate): Verdict {
  if (after.seconds < MIN_MS / 1000) return "measuring";
  const diff = after.frames / after.seconds - before.frames / before.seconds;
  const sigma = Math.sqrt(after.frames / after.seconds ** 2 + before.frames / before.seconds ** 2);
  if (Math.abs(diff) <= 2 * sigma) return "same";
  return diff > 0 ? "better" : "worse";
}

export class GainStats {
  private bins = new Map<number, { frames: number; icaos: Set<string> }>();
  private start: number;
  private gain: number | undefined;
  private gainSince: number;
  private before: (Rate & { gain: number }) | undefined;
  private changes: number[] = [];

  constructor(ms: number) {
    this.start = this.gainSince = ms;
  }

  /** Raw frames as the plugin sends them: "+SS<28 hex>;". */
  addFrames(ms: number, lines: string[]): void {
    const key = Math.floor(ms / BIN_MS);
    let bin = this.bins.get(key);
    if (!bin) {
      this.bins.set(key, (bin = { frames: 0, icaos: new Set() }));
      for (const k of this.bins.keys()) if (k < key - HISTORY_BINS) this.bins.delete(k);
    }
    bin.frames += lines.length;
    for (const line of lines) bin.icaos.add(line.slice(5, 11));
  }

  /** The gain in use, in tenths of a dB; call as often as you like. */
  setGain(ms: number, gain: number): void {
    if (gain === this.gain) return;
    if (this.gain !== undefined) {
      const rate = this.window(this.settled(), ms);
      if (rate.seconds >= MIN_MS / 1000) this.before = { gain: this.gain, ...rate };
      this.changes = this.changes.filter((t) => t > ms - SPARK_MS);
      this.changes.push(ms);
    }
    this.gain = gain;
    this.gainSince = ms;
  }

  summary(ms: number): Summary {
    const now = this.window(this.settled(), ms);
    // Back at the old gain: nothing to compare.
    if (!this.before || this.before.gain === this.gain) return { now };
    return { now, before: this.before, verdict: compareRates(this.before, now) };
  }

  /** Frames/s over the last two minutes, oldest first (null = not connected yet); gain changes as 0..1 along it. */
  spark(ms: number): { points: (number | null)[]; changes: number[] } {
    // Whole points only, on a fixed grid, so they don't change shape as they move.
    const pointMs = SPARK_BINS * BIN_MS;
    const end = Math.floor(ms / pointMs);
    const points: (number | null)[] = [];
    for (let p = end - SPARK_POINTS; p < end; p++) {
      if (p * pointMs < this.start) {
        points.push(null);
        continue;
      }
      let frames = 0;
      for (let b = 0; b < SPARK_BINS; b++) frames += this.bins.get(p * SPARK_BINS + b)?.frames ?? 0;
      points.push(frames / (pointMs / 1000));
    }
    const from = end * pointMs - SPARK_MS;
    return { points, changes: this.changes.map((t) => (t - from) / SPARK_MS).filter((x) => x >= 0 && x <= 1) };
  }

  private settled(): number {
    return this.gainSince + SETTLE_MS;
  }

  // Whole bins only, at most the last AVG_MS.
  private window(from: number, to: number): Rate {
    const last = Math.floor(to / BIN_MS);
    const first = Math.ceil(Math.max(from, to - AVG_MS) / BIN_MS);
    let frames = 0;
    const icaos = new Set<string>();
    for (let k = first; k < last; k++) {
      const bin = this.bins.get(k);
      if (!bin) continue;
      frames += bin.frames;
      for (const icao of bin.icaos) icaos.add(icao);
    }
    return { frames, seconds: (Math.max(0, last - first) * BIN_MS) / 1000, aircraft: icaos.size };
  }
}

/** The plugin's "stats" event. */
export interface SdrStats {
  /** Tenths of a dB. */
  gain: number;
  /** Processing time / duration of the samples. */
  load: number;
  /** Share of samples that never arrived. */
  lost: number;
  /** Noise floor, dB relative to what the automatic aims for; missing right after a gain change. */
  noise?: number;
  /** 23 us stretches near full scale. */
  loud: number;
}

// Starting guesses. readsb's own noise band is only ~1 dB wide, less than
// some tuner steps, so it can't always be hit by hand.
export const NOISE_OK_DB = 2;
const MAX_LOAD = 0.85;
const MAX_LOST = 0.03;
const HOLD_REPORTS = 6;

export type Warning = "cpu" | "gain";

/** Turns stats into a warning once a condition held for HOLD_REPORTS seconds. */
export class HealthWatch {
  private cpu = 0;
  private high = 0;

  update(s: SdrStats, auto: boolean): Warning | undefined {
    this.cpu = s.load > MAX_LOAD || s.lost > MAX_LOST ? this.cpu + 1 : 0;
    // The automatic deals with too much gain itself.
    this.high = !auto && ((s.noise ?? 0) > NOISE_OK_DB || s.loud > 0) ? this.high + 1 : 0;
    if (this.cpu >= HOLD_REPORTS) return "cpu";
    if (this.high >= HOLD_REPORTS) return "gain";
    return undefined;
  }
}
