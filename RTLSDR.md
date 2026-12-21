# RTL-SDR gain: how it is set, and what we measured

Applies to the Android app. The webapp runs the stick at fixed maximum gain
(49.6 dB). How to use the controls: see "RTL-SDR gain" in `README.md`. Code
map: "SDR gain" in `CLAUDE.md`.

## Background

- The R820T/R820T2 tuner has 29 gain steps from 0 to 49.6 dB.
- Too much gain distorts strong nearby aircraft and costs CPU. On the
  sensorpod this reduced decoded packets and increased overruns.
- The tuner's own AGC is unsuitable: ADS-B bursts are too short for it, it
  ends up at about maximum gain. readsb and dump1090-fa use slow gain control
  in software instead.
- The app does the same, with a port of readsb's algorithm (default), or a
  manual slider.

## Measurements, 2026-12-21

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

## Findings

- **With the antenna at the window, more gain was better.** Maximum gain
  clearly beats 28 dB (over 3 standard deviations). Its lead over 43.4 dB is
  within the scatter.
- **The automatic chose the maximum too**, in 1 to 2 s from its start at
  29.7 dB, and stayed there.
- **Gain does drive CPU**, through false decode attempts: load doubled from
  8 % to 17 % in the run with the higher noise. With the quieter antenna
  position there was hardly any difference. This phone has ample headroom.
- **−10.5 dB is as low as the noise reading goes** in these runs: it doesn't
  move with gain, presumably because the noise is below one step of the
  stick's 8-bit converter.
- **Going back to auto from a very low gain can be slow.** From 0 dB it jumped
  to 28 dB in 2 s; from there it is designed to climb one step per 15 s, as
  readsb does (the climb itself was not timed).

## Not tested yet

- **Too much gain.** No signal was strong enough to make the automatic back
  off or to trigger a warning. Needs an outdoor antenna, an amplifier or
  aircraft close by.
- The warning limits (85 % CPU load, 3 % lost samples, noise ±2 dB) are
  therefore still guesses.
- Slower phones, other sticks and tuners (R828D, R828S).

## Repeating it

`adb logcat -s RtlSdr` prints one line per second with gain, load, lost
samples, noise, loud signals, decode attempts (`slices`) and frames. Step
through the gains several times in changing order rather than once from end to
end, otherwise a change in traffic looks like an effect of the gain.
