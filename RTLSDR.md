# RTL-SDR

Everything about receiving ADS-B with an RTL-SDR stick: what works, how it is
built, how the gain is controlled, what we measured, what is open. User
instructions are in `README.md` ("RTL-SDR stick", "RTL-SDR gain").

## How it works

The stick delivers raw samples (IQ, 8 bit, 2.4 Msps at 1090 MHz, 4.8 MB/s).
They are demodulated next to the driver into raw frames `+SS<hex>;`
(`SS` = signal level), which take the same path as the frames of a serial
module. Reasons: `docs/adr/0002-sdr-link-demodulates-to-raw-frames.md`.

| | Webapp | Android app |
|---|---|---|
| Driver | WebUSB, `webapp/src/rtlsdr.ts` | native, `RtlSdrDriver.java` |
| Demodulator | `modes-demod-2400.ts`, in a Web Worker | `ModeSDemod2400.java`, on the USB thread |
| Glue | `sdr-link.ts`, `sdr-worker.ts` | `RtlSdrPlugin.java`, `app/src/rtlsdr-native.ts` |
| Tuners | R820T/R820T2, R828D, R828S | the same, plus E4000 (`E4000.java`) |
| Gain | fixed at maximum | automatic or manual |

iOS has no USB access, so no RTL-SDR there. The Java files are in
`app/android/app/src/main/java/io/github/mhaberler/adsbdongle/rtlsdr/`.

- **Driver**: from librtlsdr (via mayhem-mobile). Java and TypeScript are
  twins to be kept in sync, except for gain control and the E4000.
- **Demodulator**: port of readsb's `demod_2400.c`. DF17/18 only, CRC check
  without bit repair. It decoded about 40 % more frames than the 2 Msps
  demodulator it replaced. Both versions are tested against the same recording
  (`webapp/src/fixtures/adsb-2400.u8`).
- **Slack on Android**: 8 buffers of 64 KB, about 110 ms. If the phone falls
  behind for longer, the stick drops samples without reporting it. That is why
  the app measures load and lost samples itself (`SdrHealth.java`).

## Sticks tried with the Android app

| Stick | Tuner | Result |
|---|---|---|
| Generic RTL2838 ("stick 1") | R820T/R820T2 | works |
| Nooelec NESDR SMArt XTR ("stick 2") | E4000 | works (Android app only, not in the webapp) |
| Nooelec NESDR SMArt ("stick 3") | R820T/R820T2 | works |

All three report themselves as "Realtek RTL2838UHIDIR", so they can only be
told apart by tuner. FC0012, FC0013 and FC2580 tuners are not supported.

1090 MHz is outside the E4000's specified range (its oscillator has to run at
4.36 GHz, 3.9 GHz specified). This XTR locks there; one that doesn't gets an
error message instead of silent deafness.

An E4000 works at zero IF, i.e. the wanted frequency sits in the middle of the
sampled band, whereas the R82xx tuners use a 3.57 MHz IF. Gain here means LNA
plus mixer; its IF stages are fixed at 24 dB in total. Ported from librtlsdr's
`tuner_e4k.c`.

## Gain control on Android


- The R820T/R820T2 tuner has 29 gain steps from 0 to 49.6 dB, the E4000 14
  steps from -1 to 42 dB. The slider and the automatic use the steps of the
  stick that is plugged in.
- Too much gain distorts strong nearby aircraft and costs CPU. On the
  sensorpod this reduced decoded packets and increased overruns.
- The tuner's own AGC is unsuitable: ADS-B bursts are too short for it, it
  ends up at about maximum gain. readsb and dump1090-fa use slow gain control
  in software instead.
- The app does the same, with a port of readsb's algorithm (default), or a
  manual slider.

**Automatic** (`AutoGain.java`, port of readsb's `gainStatistics()`). It
averages the signal over windows of 56 samples (23 µs) and decides every 0.5 s,
with readsb's default thresholds 34 / 36 / 243:

- any loud window (near full scale), or less than 1 % of the windows below the
  upper noise threshold: one step down, two if there were more than 5 loud ones;
- otherwise, more than 5 % of the windows below the lower noise threshold: one
  step up, but only after 15 s, or 1.5 s when recovering from a loud signal.

It starts at 30 dB and sweeps in steps of 8, 4, 2, 1. Differences from readsb:
no switch to the tuner's AGC at the top, and 65,536 samples (27 ms) are ignored
after a change, since they may still be from the old gain.

**Manual**: the slider value is remembered (`adsb.sdrGain`, one value for all
sticks; each tuner uses its closest step), as is the mode
(`adsb.sdrAutoGain`).

**Find best gain** (`gain-search.ts`): a one-minute test with live traffic,
because the automatic does not notice when less gain would bring more
messages (stick 3 below).

- Tries the tuner's steps closest to its maximum and 5, 10, 15 and 20 dB
  below: 49.6, 44.5, 40.2, 33.8, 29.7 dB for the R820T, 42, 34, 29, 21.5 dB
  for the E4000.
- Every gain gets two turns of 3.5 s, back in reverse order; then the two best
  alternate for four more turns each. The first 0.5 s of a turn doesn't count.
- Most messages per second wins, but a lower gain within 5 % of the best is
  preferred: headroom for close aircraft.
- The winner becomes the manual setting, the automatic is off afterwards.
  Stop, a lost stick, a paused app or too little traffic (fewer than 50
  messages for the winner) leave the previous setting in place.
- Limits: it counts messages and doesn't look at whose they are. The result
  holds for this stick, antenna and place, so repeat it after changing any of
  them. The remembered value is shared by all sticks.
- In simulation it keeps 95-96 % of the best possible rate at 5 msg/s and
  98-99 % at 27 msg/s.

**What the app shows** (`gain-panel.ts`, `gain-stats.ts`):

- *Noise*: the quietest 3 % of the windows, in dB relative to the automatic's
  target. Green within ±2 dB. Only a rough guide, see stick 3 below.
- *msg/s, aircraft*: average over 10 s; "before" is the last gain that was in
  use for at least 5 s. "Better" or "worse" needs a difference of more than 2
  standard deviations.
- *CPU*: processing time as a share of the duration of the samples.
- *Lost*: samples received compared with the clock.
- *Warnings* after 6 s: load over 85 % or more than 3 % lost; in manual mode
  also noise above the green zone or loud signals.

## Measurements, 2026-12-21, stick 1

Samsung S24 Ultra (SM-S928B), generic RTL2838 stick with an R820T/R820T2
tuner, Vienna, around noon. The gain was stepped through the app's own slider
in three interleaved rounds of about 4 s per step, so that changes in traffic
affect all gains alike. The first report after each change was discarded,
which leaves about 9 s per gain. No samples were lost in either run.

Noise is the noise floor relative to the level the automatic aims for.
"Decode attempts" are slicing attempts after a preamble match, nearly all of
them false. ± is one standard deviation from counting statistics.

### Antenna at the window

| Gain | msg/s | CPU load | Decode attempts/s | Noise |
|---|---|---|---|---|
| 19.7 dB | 2.3 ± 0.5 | 7 % | 340 | −10.5 dB |
| 28.0 dB | 10.0 ± 1.1 | 7 % | 1,900 | −10.5 dB |
| 36.4 dB | 11.3 ± 1.1 | 7 % | 3,700 | −10.5 dB |
| 43.4 dB | 13.9 ± 1.2 | 8 % | 17,500 | −10.3 dB |
| 49.6 dB | 15.6 ± 1.3 | 8 % | 13,500 | −10.5 dB |

### Before the antenna was moved to the window

No frames at any gain in about 100 s. How the antenna was placed or connected
was not recorded.

| Gain | CPU load | Decode attempts/s | Noise |
|---|---|---|---|
| 0 dB | 8 % | 0 | −10.5 dB |
| 8.7 dB | 8 % | 0 | −10.5 dB |
| 22.9 dB | 8 % | 440 | −10.5 dB |
| 36.4 dB | 13 % | 35,500 | −9.4 dB |
| 49.6 dB | 17 % | 85,000 | −6.5 dB |

## Measurements, 2026-12-21, sticks 2 and 3

Same phone and method, about 10 s per gain, outside, 12:46-12:52.
Sticks must not be compared with each other: place, time and traffic differ.
No samples were lost.

### Stick 2: Nooelec NESDR SMArt XTR (E4000)

| Gain | msg/s | CPU load | Decode attempts/s | Noise |
|---|---|---|---|---|
| 9.0 dB | 0.7 ± 0.3 | 12 % | 34,200 | −7.0 dB |
| 16.5 dB | 2.7 ± 0.5 | 12 % | 35,500 | −7.0 dB |
| 24.0 dB | 6.3 ± 0.8 | 12 % | 42,600 | −6.5 dB |
| 34.0 dB | 11.8 ± 1.1 | 14 % | 60,000 | −4.8 dB |
| 42.0 dB | 13.4 ± 1.2 | 15 % | 86,400 | −1.2 dB |

### Stick 3: Nooelec NESDR SMArt (R820T/R820T2)

| Gain | msg/s | CPU load | Decode attempts/s | Noise |
|---|---|---|---|---|
| 19.7 dB | 2.2 ± 0.4 | 6 % | 400 | −10.5 dB |
| 28.0 dB | 9.2 ± 1.0 | 7 % | 2,100 | −10.5 dB |
| 36.4 dB | 17.6 ± 1.4 | 7 % | 5,700 | −10.5 dB |
| 43.4 dB | 22.1 ± 1.5 | 9 % | 20,000 | −10.1 dB |
| 49.6 dB | 17.5 ± 1.1 | 11 % | 43,600 | −8.6 dB |

Because of the drop at the top, the last two were compared directly,
alternating for about a minute (29 one-second readings each): **27.4 ± 0.7
msg/s at 43.4 dB, 22.7 ± 0.9 at 49.6 dB**, a difference of 4 standard
deviations.

### "Find best gain", stick 3

Three runs in a row, 12:59-13:04, 64 s each, about 25 msg/s. In msg/s;
the two finalists were counted for 18 s, the others for 6 s.

| Run | 49.6 dB | 44.5 dB | 40.2 dB | 33.8 dB | 29.7 dB | Finalists | Chosen |
|---|---|---|---|---|---|---|---|
| 1 | 23 | 25 | 21 | 16 | 17 | 44.5, 40.2 | 44.5 dB |
| 2 | 21 | 26 | 23 | 19 | 14 | not logged | 44.5 dB |
| 3 | 23 | 23 | 23 | 21 | 18 | 44.5, 49.6 | 44.5 dB |

## Findings

- **"Find best gain" chose 44.5 dB three times out of three** with stick 3,
  which agrees with the direct comparison (43.4 dB better than 49.6). In run 3
  the top three were practically equal.

- **Maximum gain can cost messages without any sign of overload** (stick 3:
  about 17 % fewer than at 43.4 dB). No loud signals, no lost samples, CPU at
  11 %, noise still below the target. **The automatic does not notice**: it
  goes by noise and loud signals and picks 49.6 dB. For this stick, 43.4 dB by
  hand is better. Seen with one stick at one place; the cause is not known.
- **Stick 1, antenna at the window: more gain was better.** Maximum gain
  clearly beats 28 dB (over 3 standard deviations). Its lead over 43.4 dB is
  within the scatter.
- **The automatic chose the maximum with all three sticks**, within 1 to 2 s
  of its start at about 30 dB, and stayed there.
- **Gain does drive CPU**, through false decode attempts: load doubled from
  8 % to 17 % in the run with the higher noise. With the quieter antenna
  position there was hardly any difference. This phone has ample headroom.
- **With the R820T sticks the noise reading bottoms out at −10.5 dB**: it doesn't
  move with gain, presumably because the noise is below one step of the
  stick's 8-bit converter.
- **Going back to auto from a very low gain can be slow.** From 0 dB it jumped
  to 28 dB in 2 s; from there it is designed to climb one step per 15 s, as
  readsb does (the climb itself was not timed).

## Not tested yet

- **Too much gain.** No signal was strong enough to make the automatic back
  off or to trigger a warning. Needs a better antenna, an amplifier or
  aircraft close by.
- The warning limits (85 % CPU load, 3 % lost samples, noise ±2 dB) are
  therefore still guesses.
- Slower phones, R828D and R828S tuners (RTL-SDR Blog V4, V4L) in the app.
- "Find best gain" with sticks 1 and 2, and with little traffic.

## Ideas

- Remember the manual gain per stick or tuner instead of one for all.
- E4000 support and gain control in the webapp.

## Testing on a phone

- **adb over Wi-Fi**, because the stick takes the USB port: Developer options →
  Wireless debugging, `adb pair <ip>:<pairing port>` once, then
  `adb connect <ip>:<port>`. The address changes with the network.
- `failed to connect ... No route to host` although ping works: the running adb
  server may not be allowed onto the local network by macOS. A second one
  started from the terminal helps: `export ANDROID_ADB_SERVER_PORT=5038`.
- Install and run: `cd app && bun run android`. Unit tests:
  `cd app/android && ./gradlew :app:testDebugUnitTest` and `cd app && bun test`.
- `adb logcat -s RtlSdr` prints the tuner, gain changes, and once a second
  gain, load, lost samples, noise, loud signals, decode attempts (`slices`)
  and frames.
- **Comparing gains**: step through them several times in changing order, or
  alternate A B B A, rather than once from end to end. Otherwise a change in
  traffic looks like an effect of the gain.
- **No frames at all**: check the antenna first. That was the cause here.
- **Stick not found**: plug and adapter. One of ours once dropped off the USB
  within 0.1 s of being plugged in and was fine after replugging.
