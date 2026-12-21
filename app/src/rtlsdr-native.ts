// SDR link on Android: the local Java plugin (android/.../rtlsdr/RtlSdrPlugin.java)
// drives the RTL-SDR and demodulates natively; only Raw frames cross the
// bridge (ADR 0002). Android only - not in the iOS build.
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { SdrStats } from "./gain-stats";

/** The R820T's gain steps in tenths of a dB, until a stick tells its own. Same list in RtlSdrDriver.java. */
export const GAINS_TENTH_DB = [
  0, 9, 14, 27, 37, 77, 87, 125, 144, 157, 166, 197, 207, 229, 254, 280, 297, 328, 338, 364, 372, 386, 402, 421, 434,
  439, 445, 480, 496,
];

/** gain in tenths of a dB, with auto off. */
export interface GainSetting {
  auto: boolean;
  gain?: number;
}

export interface RtlSdrPlugin {
  list(): Promise<{ devices: { deviceId: number; name: string | null }[] }>;
  start(setting: GainSetting): Promise<{ label: string; gains: number[] }>;
  setGain(setting: GainSetting): Promise<void>;
  keepScreenOn(opts: { on: boolean }): Promise<void>;
  stop(): Promise<void>;
  addListener(event: "frames", fn: (ev: { lines: string[] }) => void): Promise<PluginListenerHandle>;
  addListener(event: "stats", fn: (ev: SdrStats) => void): Promise<PluginListenerHandle>;
  addListener(event: "stopped", fn: (ev: { reason: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: "attached" | "detached", fn: () => void): Promise<PluginListenerHandle>;
}

export const RtlSdr = registerPlugin<RtlSdrPlugin>("RtlSdr");

export async function rtlSdrPresent(): Promise<boolean> {
  return RtlSdr.list()
    .then(({ devices }) => devices.length > 0)
    .catch(() => false);
}
