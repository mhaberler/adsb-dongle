import { describe, expect, test } from "bun:test";
import { candidates, GainSearch, type SearchResult } from "./gain-search";
import { GAINS_TENTH_DB as R820T } from "./rtlsdr-native";

const E4000 = [-10, 15, 40, 65, 90, 115, 140, 165, 190, 215, 240, 290, 340, 420];

// Runs a search with a steady message rate per gain (drift: change per second);
// returns the result, the gains turn by turn and how long it took.
function run(rates: Record<number, number>, gains = R820T, drift = 0) {
  const s = new GainSearch(gains, 0);
  const turns: number[] = [];
  let owed = 0;
  let result: SearchResult | undefined;
  let t = 0;
  let turnAt = -Infinity;
  while (!result) {
    if (s.gain !== turns.at(-1) || t - turnAt >= 3500) {
      turns.push(s.gain);
      turnAt = t;
    }
    t += 100;
    owed += ((rates[s.gain] ?? 0) * (1 + (drift * t) / 1000)) / 10;
    s.addFrames(t, Math.floor(owed));
    owed -= Math.floor(owed);
    result = s.tick(t);
  }
  return { result, turns, seconds: t / 1000 };
}

test("candidates come from the tuner's own steps", () => {
  expect(candidates(R820T)).toEqual([496, 445, 402, 338, 297]);
  expect(candidates(E4000)).toEqual([420, 340, 290, 215]);
});

describe("GainSearch", () => {
  // measured with a Nooelec NESDR SMArt, see RTLSDR.md
  const dip = { 496: 22, 445: 27, 402: 22, 338: 16, 297: 10 };

  test("finds a best gain below the maximum", () => {
    const { result, turns, seconds } = run(dip);
    expect(result).toMatchObject({ kind: "best", best: { gain: 445 } });
    if (result.kind !== "best") throw new Error();
    expect(result.best.rate).toBeCloseTo(27, 0);
    expect(result.others.map((o) => o.gain)).toEqual([496, 402, 338, 297]);
    expect(seconds).toBeCloseTo(63, 0);
    // never the same gain twice in a row
    expect(turns.every((g, i) => g !== turns[i - 1])).toBe(true);
    expect(turns).toHaveLength(18);
  });

  test("keeps the maximum when it is clearly best", () => {
    expect(run({ 496: 30, 445: 25, 402: 20, 338: 15, 297: 10 }).result).toMatchObject({ best: { gain: 496 } });
    expect(run({ 420: 13, 340: 11, 290: 8, 215: 5 }, E4000).result).toMatchObject({ best: { gain: 420 } });
  });

  test("takes the lower gain when it is practically as good", () => {
    expect(run({ 496: 30, 445: 29.5, 402: 20, 338: 15, 297: 10 }).result).toMatchObject({ best: { gain: 445 } });
    // but a higher one that is close doesn't win over a better lower one
    expect(run({ 496: 29.5, 445: 30, 402: 20, 338: 15, 297: 10 }).result).toMatchObject({ best: { gain: 445 } });
  });

  test("steadily growing or falling traffic doesn't change the outcome", () => {
    expect(run(dip, R820T, 0.01).result).toMatchObject({ best: { gain: 445 } });
    expect(run(dip, R820T, -0.007).result).toMatchObject({ best: { gain: 445 } });
  });

  test("frames right after a gain change don't count", () => {
    const s = new GainSearch(R820T, 0);
    let result: SearchResult | undefined;
    let turnAt = 0;
    let gain = s.gain;
    for (let t = 100; !result; t += 100) {
      if (t - turnAt <= 500) s.addFrames(t, 100);
      result = s.tick(t);
      if (!result && s.gain !== gain) [gain, turnAt] = [s.gain, t];
      if (t > 100_000) throw new Error("never ends");
    }
    expect(result).toEqual({ kind: "inconclusive" });
  });

  test("too little traffic is inconclusive", () => {
    expect(run({ 496: 1, 445: 2, 402: 1 }).result).toEqual({ kind: "inconclusive" });
    expect(run({}).result).toEqual({ kind: "inconclusive" });
  });

  test("a pause of the app ends it", () => {
    const s = new GainSearch(R820T, 0);
    expect(s.tick(100)).toBeUndefined();
    expect(s.tick(1101)).toEqual({ kind: "interrupted" });
  });

  test("time left counts down from about a minute", () => {
    const s = new GainSearch(R820T, 0);
    expect(s.secondsLeft(0)).toBe(63);
    expect(s.secondsLeft(3000)).toBe(60);
  });
});
