package io.github.mhaberler.adsbdongle.rtlsdr;

/**
 * Software gain control for an SDR link, port of readsb's gainStatistics() (readsb.c) and the window counters in
 * demod_2400.c (wiedehopf/readsb, GPL-3.0-or-later). Keeps the noise floor in a narrow band and backs off on loud
 * signals. Thresholds are readsb's defaults (--gain=auto,0,34,36,243) and assume its magnitude scale, which is
 * ModeSDemod2400's. Left out: the final jump to the tuner's own AGC above 49.6 dB. App only - the webapp runs at
 * fixed gain.
 *
 * Also measures the noise floor for the app's gain display, in manual mode too. Not thread-safe: stream thread only.
 */
final class AutoGain implements ModeSDemod2400.MagnitudeSink {
    /** readsb's starting point; the first four intervals sweep from here in steps of 8, 4, 2, 1. */
    static final int START_TENTH_DB = 300;

    static final int WINDOW = 56; // MODES_SHORT_MSG_SAMPLES / 2
    private static final int NOISE_LOW = 34, NOISE_HIGH = 36, LOUD = 243;
    private static final int LOW_SUM = NOISE_LOW * NOISE_LOW * WINDOW;
    private static final int HIGH_SUM = NOISE_HIGH * NOISE_HIGH * WINDOW;
    private static final int LOUD_SUM = LOUD * LOUD * WINDOW;

    static final int INTERVAL_WINDOWS = RtlSdrDriver.SAMPLE_RATE_HZ / 2 / WINDOW; // 0.5 s
    private static final int RISE_INTERVALS = 30; // 15 s
    private static final int REBOUND_INTERVALS = 3; // 1.5 s

    /** Samples ignored after a gain change: buffers already filled at the old gain (not in readsb). */
    static final int SETTLE_SAMPLES = 65536;

    // current 0.5 s interval
    private int windows, low, high, loud;
    // controller state, names as in readsb
    private int startup = 8;
    private int slowRise = 0;
    private float loudRebound = 0;
    private int settle = 0;

    // display, since the last takeNoise(): windows by sqrt(mean magnitude), four bins per unit of the thresholds
    private final int[] hist = new int[1025];
    private int histCount = 0, histLoud = 0;

    @Override
    public void onMagnitudes(int[] m, int from, int to) {
        if (settle > 0) { settle -= to - from; return; }
        for (int at = from; at + WINDOW <= to; at += WINDOW) {
            int sum = 0;
            for (int i = at; i < at + WINDOW; i++) sum += m[i];
            windows++;
            if (sum < LOW_SUM) low++;
            if (sum < HIGH_SUM) high++;
            if (sum > LOUD_SUM) { loud++; histLoud++; }
            hist[(int) (4 * Math.sqrt((double) sum / WINDOW))]++;
            histCount++;
        }
    }

    /** Forget the interval in progress; call after every gain change. */
    void gainChanged() {
        windows = low = high = loud = 0;
        settle = SETTLE_SAMPLES;
    }

    /** Sweep quickly again, as at start; for switching from manual to auto. */
    void restart() {
        startup = 8;
        slowRise = 0;
        loudRebound = 0;
    }

    /** Tuner steps to go up (positive) or down once an interval is complete, 0 = leave as is. */
    int step() {
        if (windows < INTERVAL_WINDOWS) return 0;
        boolean noiseLow = low > 0.05 * windows; // too many quiet windows
        boolean noiseHigh = high < 0.01 * windows; // hardly any quiet window
        int step = 0;
        if (loud > 0 || noiseHigh) {
            step = loud > 5 && startup == 0 ? -2 : -1;
            if (loud > 0) loudRebound -= step;
        } else if (noiseLow) {
            if (startup > 0 || slowRise >= RISE_INTERVALS || (loudRebound > 1 && slowRise >= REBOUND_INTERVALS)) {
                slowRise = 0;
                step = 1;
                if (loudRebound > 0) loudRebound = loudRebound * 0.95f - 1;
            } else {
                slowRise++;
            }
        }
        if (startup > 0) step *= startup;
        startup /= 2;
        windows = low = high = loud = 0;
        return step;
    }

    /** What the display needs, over the time since the previous call. */
    static final class Noise {
        /** Noise floor in dB relative to the middle of the band step() aims for. */
        final double db;
        /** Windows (23 us each) near full scale. */
        final int loud;

        Noise(double db, int loud) { this.db = db; this.loud = loud; }
    }

    /** null if nothing was measured (right after a gain change). */
    Noise takeNoise() {
        if (histCount == 0) return null;
        // 3rd percentile: between the 1 % and 5 % step() tests
        int bin = 0;
        for (int seen = hist[0]; seen <= histCount * 0.03 && bin < hist.length - 1; ) seen += hist[++bin];
        double target = (NOISE_LOW + NOISE_HIGH) / 2.0;
        Noise n = new Noise(40 * Math.log10((bin + 0.5) / 4 / target), histLoud);
        java.util.Arrays.fill(hist, 0);
        histCount = histLoud = 0;
        return n;
    }
}
