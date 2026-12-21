// RTL-SDR gain in the "Advanced" section (Android only): automatic or by
// slider, remembered, with live feedback on what a setting does and a test
// that finds the best gain.
import { GAINS_TENTH_DB, type GainSetting } from "./rtlsdr-native";
import { GainStats, HealthWatch, NOISE_OK_DB, SPARK_POINTS, type Rate, type SdrStats, type Verdict } from "./gain-stats";
import { GainSearch, type SearchResult } from "./gain-search";

const AUTO_KEY = "adsb.sdrAutoGain";
const GAIN_KEY = "adsb.sdrGain";

const BAR_DB = 12; // noise bar: this much either side of the target
const SEARCH_TICK_MS = 100;
const SPARK_W = 200;
const SPARK_H = 28;

const VERDICT: Record<Verdict, string> = {
  measuring: "measuring…",
  better: "▲ better",
  worse: "▼ worse",
  same: "no clear difference",
};

const db = (tenth: number) => `${(tenth / 10).toFixed(1)} dB`;
const perSecond = (r: Rate) => (r.seconds ? (r.frames / r.seconds).toFixed(r.frames < 10 * r.seconds ? 1 : 0) : "–");

function searchText(r: SearchResult): string {
  if (r.kind === "inconclusive") return "Too little traffic to tell.";
  if (r.kind === "interrupted") return "Test interrupted, keep the app open.";
  const others = r.others.map((o) => `${db(o.gain)}: ${Math.round(o.rate)}`).join(", ");
  return `Best: ${db(r.best.gain)}, ${Math.round(r.best.rate)} msg/s (${others})`;
}

interface PanelActions {
  /** Hand a setting to the stick. */
  onChange: (s: GainSetting) => void;
  toast: (msg: string) => void;
  keepScreenOn: (on: boolean) => void;
}

export class GainPanel {
  private gains = GAINS_TENTH_DB; // the tuner's steps
  private auto = true;
  private gain: number | undefined; // manual setting, any tuner's; undefined = never set
  private liveGain: number | undefined;
  private stats: GainStats | undefined; // while an SDR link is up
  private watch = new HealthWatch();
  private warned = false;
  // While set, the test decides on the gain; auto and gain above stay what
  // the user had, to go back to.
  private search: GainSearch | undefined;
  private searchTimer: number | undefined;

  private readonly root = document.createElement("div");
  private readonly autoBox: HTMLInputElement;
  private readonly slider: HTMLInputElement;
  private readonly actions: PanelActions;

  constructor(box: HTMLElement, actions: PanelActions) {
    this.actions = actions;
    this.load();

    this.root.className = "sdr-gain";
    this.root.innerHTML =
      `<label><input type="checkbox" class="leaflet-control-layers-selector" /> RTL-SDR auto gain</label>` +
      `<div>Gain: <span class="sdr-value"></span></div>` +
      `<input type="range" min="0" step="1" aria-label="RTL-SDR gain" />` +
      `<div class="sdr-live" hidden>` +
      `<div class="sdr-search"><button type="button"></button> <span></span></div>` +
      `<div class="sdr-noise">Noise <span class="sdr-bar"><i class="ok"></i><i class="mark"></i></span> <span class="sdr-noise-text"></span></div>` +
      `<div class="sdr-rate"></div><div class="sdr-before"></div>` +
      `<svg class="sdr-spark" viewBox="0 0 ${SPARK_W} ${SPARK_H}" role="img" aria-label="Messages per second, last 2 minutes"></svg>` +
      `<div class="sdr-spark-text"><span>2 min</span><span class="sdr-peak"></span></div>` +
      `<div class="sdr-load"></div><div class="sdr-warning"></div></div>`;
    box.append(this.root);
    this.autoBox = this.el<HTMLInputElement>('input[type="checkbox"]');
    this.slider = this.el<HTMLInputElement>('input[type="range"]');
    const ok = this.el(".ok");
    ok.style.left = `${50 - (50 * NOISE_OK_DB) / BAR_DB}%`;
    ok.style.width = `${(100 * NOISE_OK_DB) / BAR_DB}%`;

    this.autoBox.addEventListener("change", () => {
      this.endSearch();
      this.auto = this.autoBox.checked;
      // First time by hand: carry on from where the automatic got to.
      if (!this.auto) this.gain ??= this.liveGain ?? this.max;
      this.changed();
    });
    this.slider.addEventListener("input", () => {
      const gain = this.gains[Number(this.slider.value)];
      this.endSearch();
      this.auto = false; // only matters when it interrupts a test
      this.gain = gain;
      this.changed();
    });
    this.el(".sdr-search button").addEventListener("click", () => {
      if (!this.search) {
        this.startSearch();
        return;
      }
      this.endSearch();
      this.apply();
    });
    box.closest("details")?.addEventListener("toggle", () => this.renderLive());
    this.renderSetting();
    this.renderSearch();
  }

  setting(): GainSetting {
    return this.auto ? { auto: true } : { auto: false, gain: this.manual };
  }

  /** The steps of the stick just connected; call before setLink(true). */
  setGains(gains: number[]): void {
    this.gains = gains;
  }

  private get max(): number {
    return this.gains[this.gains.length - 1];
  }

  /** The manual setting as this tuner does it: its closest step. */
  private get manual(): number {
    const want = this.gain ?? this.max;
    return this.gains.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
  }

  /** An SDR link came up, or went away. */
  setLink(up: boolean): void {
    this.endSearch();
    this.stats = up ? new GainStats(performance.now()) : undefined;
    if (up && !this.auto) this.stats!.setGain(performance.now(), this.manual);
    this.liveGain = undefined;
    this.watch = new HealthWatch();
    this.warned = false;
    this.el(".sdr-live").hidden = !up;
    this.el(".sdr-warning").textContent = "";
    this.renderSetting();
  }

  onFrames(lines: string[]): void {
    this.stats?.addFrames(performance.now(), lines);
    this.search?.addFrames(performance.now(), lines.length);
  }

  /** Once a second while the link is up. */
  onStats(s: SdrStats): void {
    if (!this.stats) return;
    this.liveGain = s.gain;
    // By hand the slider knows first; a report may still carry the old gain.
    if (this.auto && !this.search) this.stats.setGain(performance.now(), s.gain);
    this.renderSetting();

    // The test tries high gains on purpose.
    const warning = this.watch.update(s, this.auto || !!this.search);
    const text =
      warning === "cpu"
        ? `⚠ CPU overloaded, losing samples${this.auto || this.search ? "" : " - lower the gain"}`
        : warning === "gain"
          ? "⚠ Gain too high - lower it"
          : "";
    const el = this.el(".sdr-warning");
    el.textContent = text;
    el.dataset.level = warning ?? "";
    if (text && !this.warned) {
      this.warned = true;
      this.actions.toast(`RTL-SDR: ${text.slice(2)}`);
    }
    this.renderLive(s);
  }

  private changed(): void {
    try {
      localStorage.setItem(AUTO_KEY, this.auto ? "1" : "0");
      if (this.gain !== undefined) localStorage.setItem(GAIN_KEY, String(this.gain));
    } catch {
      // not remembered across restarts
    }
    this.apply();
  }

  // Put a setting into effect without remembering it.
  private apply(s = this.setting()): void {
    if (s.gain !== undefined) this.stats?.setGain(performance.now(), s.gain);
    this.renderSetting();
    this.renderLive();
    this.actions.onChange(s);
  }

  private startSearch(): void {
    this.endSearch();
    const search = (this.search = new GainSearch(this.gains, performance.now()));
    this.actions.keepScreenOn(true);
    this.apply({ auto: false, gain: search.gain });
    this.searchTimer = window.setInterval(() => {
      const gain = search.gain;
      const result = search.tick(performance.now());
      if (result) {
        this.finishSearch(result);
      } else {
        if (search.gain !== gain) this.apply({ auto: false, gain: search.gain });
        this.renderSearch();
      }
    }, SEARCH_TICK_MS);
    this.renderSearch();
  }

  private finishSearch(result: SearchResult): void {
    this.endSearch();
    if (result.kind === "best") {
      this.auto = false;
      this.gain = result.best.gain;
      this.changed();
      this.actions.toast(`RTL-SDR: best gain ${db(result.best.gain)}`);
    } else {
      this.apply();
      this.actions.toast(`RTL-SDR: ${searchText(result)}`);
    }
    this.renderSearch(searchText(result));
  }

  // Stops a running test and clears an old result; the caller sets the gain.
  private endSearch(): void {
    if (this.search) this.actions.keepScreenOn(false);
    window.clearInterval(this.searchTimer);
    this.search = undefined;
    this.renderSearch();
  }

  private renderSearch(result = ""): void {
    const s = this.search;
    this.el(".sdr-search button").textContent = s ? "Stop" : "Find best gain";
    let text = result;
    if (s) {
      const left = s.secondsLeft(performance.now());
      text = `testing ${db(s.gain)}, ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`;
    }
    this.el(".sdr-search span").textContent = text;
  }

  private load(): void {
    try {
      this.auto = localStorage.getItem(AUTO_KEY) !== "0";
      const stored = Number(localStorage.getItem(GAIN_KEY) ?? NaN);
      if (Number.isFinite(stored)) this.gain = stored;
    } catch {
      // storage unavailable: automatic
    }
  }

  private el<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.root.querySelector<T>(sel)!;
  }

  private renderSetting(): void {
    const auto = this.auto && !this.search;
    const gain = this.search ? this.search.gain : auto ? this.liveGain : this.manual;
    this.autoBox.checked = auto;
    this.slider.disabled = auto;
    this.slider.max = String(this.gains.length - 1);
    if (gain !== undefined) this.slider.value = String(this.gains.indexOf(gain));
    this.el(".sdr-value").textContent = gain === undefined ? "auto" : db(gain) + (auto ? " (auto)" : "");
  }

  private renderLive(s?: SdrStats): void {
    if (!this.stats || !this.root.closest("details")?.open) return;
    const ms = performance.now();

    if (s) {
      if (s.noise !== undefined) {
        const x = Math.max(-1, Math.min(1, s.noise / BAR_DB));
        this.el(".mark").style.left = `${50 + 50 * x}%`;
        this.el(".sdr-noise-text").textContent =
          s.noise > NOISE_OK_DB ? "high" : s.noise >= -NOISE_OK_DB ? "OK" : s.gain === this.max ? "low, gain at max" : "low";
      }
      this.el(".sdr-load").textContent = `CPU ${Math.round(s.load * 100)}%   lost ${(s.lost * 100).toFixed(s.lost < 0.1 ? 1 : 0)}%`;
    }

    const { now, before, verdict } = this.stats.summary(ms);
    this.el(".sdr-rate").textContent = `${perSecond(now)} msg/s   ${now.aircraft} aircraft`;
    this.el(".sdr-before").textContent = before
      ? `before (${db(before.gain)}): ${perSecond(before)} msg/s, ${before.aircraft} - ${VERDICT[verdict!]}`
      : "";
    this.renderSpark(ms);
  }

  private renderSpark(ms: number): void {
    const { points, changes } = this.stats!.spark(ms);
    const peak = Math.max(1, ...points.map((p) => p ?? 0));
    const x = (i: number) => ((i + 0.5) / SPARK_POINTS) * SPARK_W;
    const y = (v: number) => SPARK_H - 1 - (v / peak) * (SPARK_H - 3);
    const line = points.flatMap((p, i) => (p === null ? [] : [`${x(i).toFixed(1)},${y(p).toFixed(1)}`])).join(" ");
    this.el(".sdr-spark").innerHTML =
      changes.map((c) => `<line x1="${c * SPARK_W}" x2="${c * SPARK_W}" y1="0" y2="${SPARK_H}" />`).join("") +
      `<polyline points="${line}" />`;
    this.el(".sdr-peak").textContent = `peak ${Math.round(peak)} msg/s`;
  }
}
