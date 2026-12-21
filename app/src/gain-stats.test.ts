import { describe, expect, test } from "bun:test";
import { compareRates, GainStats, HealthWatch, SPARK_POINTS, type SdrStats } from "./gain-stats";

const frame = (icao: string) => `+808D${icao}58C382D690C8AC2863A7;`;

// perSecond frames/s in ten batches a second, cycling through some aircraft.
function feed(g: GainStats, from: number, to: number, perSecond: number, aircraft = 3): void {
  let n = 0;
  for (let t = from; t < to; t += 100) {
    const lines = Array.from({ length: perSecond / 10 }, () => frame((0x400000 + (n++ % aircraft)).toString(16)));
    g.addFrames(t, lines);
  }
}

describe("GainStats", () => {
  test("rate and aircraft over the last 10 s", () => {
    const g = new GainStats(0);
    g.setGain(0, 496);
    feed(g, 0, 20_000, 40);
    feed(g, 20_000, 30_000, 60, 5);
    expect(g.summary(30_000)).toEqual({ now: { frames: 600, seconds: 10, aircraft: 5 } });
  });

  test("silence counts as time without frames", () => {
    const g = new GainStats(0);
    g.setGain(0, 496);
    feed(g, 0, 10_000, 40);
    expect(g.summary(15_000).now).toMatchObject({ frames: 200, seconds: 10 });
  });

  test("compares with the previous gain once there is enough to go by", () => {
    const g = new GainStats(0);
    g.setGain(0, 496);
    feed(g, 0, 20_000, 40);
    g.setGain(20_000, 364);
    feed(g, 20_000, 40_000, 60);
    expect(g.summary(22_000)).toMatchObject({ verdict: "measuring", before: { gain: 496, frames: 400, seconds: 10 } });
    expect(g.summary(27_000)).toMatchObject({ verdict: "better", now: { frames: 360, seconds: 6 } });
  });

  test("dragging across gains keeps the figure from before", () => {
    const g = new GainStats(0);
    g.setGain(0, 496);
    feed(g, 0, 20_000, 40);
    [480, 445, 439, 434].forEach((gain, i) => g.setGain(20_000 + i * 1000, gain));
    expect(g.summary(24_000).before).toMatchObject({ gain: 496, frames: 400 });
    g.setGain(25_000, 496);
    expect(g.summary(40_000).before).toBeUndefined();
  });

  test("sparkline: rate per point, nothing before the start, marks at gain changes", () => {
    const g = new GainStats(60_000);
    g.setGain(60_000, 496);
    feed(g, 60_000, 90_000, 40);
    g.setGain(90_000, 364);
    feed(g, 90_000, 120_000, 80);
    const { points, changes } = g.spark(120_000);
    expect(points).toHaveLength(SPARK_POINTS);
    expect(points.slice(0, 30)).toEqual(Array(30).fill(null));
    expect(points.slice(30, 45)).toEqual(Array(15).fill(40));
    expect(points.slice(45)).toEqual(Array(15).fill(80));
    expect(changes).toEqual([0.75]);
    // everything has scrolled out
    expect(g.spark(300_000)).toEqual({ points: Array(SPARK_POINTS).fill(0), changes: [] });
  });
});

test("compareRates ignores differences within the scatter", () => {
  const r = (frames: number) => ({ frames, seconds: 10, aircraft: 1 });
  expect(compareRates(r(50), r(60))).toBe("same");
  expect(compareRates(r(500), r(600))).toBe("better");
  expect(compareRates(r(600), r(500))).toBe("worse");
  expect(compareRates(r(0), r(0))).toBe("same");
});

describe("HealthWatch", () => {
  const ok: SdrStats = { gain: 364, load: 0.4, lost: 0, noise: 0, loud: 0 };
  const after = (n: number, s: SdrStats, auto = false) => {
    const w = new HealthWatch();
    let r;
    for (let i = 0; i < n; i++) r = w.update(s, auto);
    return r;
  };

  test("warns only once a condition has held", () => {
    expect(after(20, ok)).toBeUndefined();
    expect(after(5, { ...ok, lost: 0.1 })).toBeUndefined();
    expect(after(6, { ...ok, lost: 0.1 })).toBe("cpu");
    expect(after(6, { ...ok, load: 0.9, noise: 8 })).toBe("cpu");
    expect(after(6, { ...ok, noise: 8 })).toBe("gain");
    expect(after(6, { ...ok, loud: 1 })).toBe("gain");
  });

  test("a single good second starts over", () => {
    const w = new HealthWatch();
    for (let i = 0; i < 5; i++) w.update({ ...ok, noise: 8 }, false);
    w.update(ok, false);
    expect(w.update({ ...ok, noise: 8 }, false)).toBeUndefined();
  });

  test("no gain warning while the automatic is on", () => {
    expect(after(20, { ...ok, noise: 8 }, true)).toBeUndefined();
  });
});
