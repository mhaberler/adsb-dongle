package io.github.mhaberler.adsbdongle.rtlsdr;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import org.junit.Test;

public class AutoGainTest {
    /** Mean magnitudes on readsb's scale: below, inside and above the 34..36 band, and near full scale. */
    private static final int QUIET = 30 * 30, GOOD = 35 * 35, NOISY = 45 * 45, LOUD = 250 * 250;

    /** One 0.5 s interval at a constant level, with some loud windows. */
    private static int interval(AutoGain g, int level, int loudWindows) {
        int[] m = new int[AutoGain.INTERVAL_WINDOWS * AutoGain.WINDOW];
        Arrays.fill(m, level);
        Arrays.fill(m, 0, loudWindows * AutoGain.WINDOW, LOUD);
        g.onMagnitudes(m, 0, m.length);
        return g.step();
    }

    /** Past the startup sweep. */
    private static AutoGain settled() {
        AutoGain g = new AutoGain();
        for (int i = 0; i < 4; i++) assertEquals(0, interval(g, GOOD, 0));
        return g;
    }

    @Test
    public void startupSweepsInShrinkingSteps() {
        AutoGain up = new AutoGain();
        for (int want : new int[] {8, 4, 2, 1, 0}) assertEquals(want, interval(up, QUIET, 0));
        AutoGain down = new AutoGain();
        for (int want : new int[] {-8, -4, -2, -1, -1}) assertEquals(want, interval(down, NOISY, 0));
    }

    @Test
    public void nothingBeforeTheIntervalIsComplete() {
        AutoGain g = new AutoGain();
        int[] m = new int[(AutoGain.INTERVAL_WINDOWS - 1) * AutoGain.WINDOW];
        g.onMagnitudes(m, 0, m.length);
        assertEquals(0, g.step());
    }

    @Test
    public void tooMuchNoiseLowersAtOnceTooLittleRaisesAfter15s() {
        AutoGain g = settled();
        assertEquals(-1, interval(g, NOISY, 0));
        for (int i = 0; i < 30; i++) assertEquals(0, interval(g, QUIET, 0));
        assertEquals(1, interval(g, QUIET, 0));
        assertEquals(0, interval(g, QUIET, 0));
    }

    @Test
    public void loudSignalsLowerAndReboundQuickly() {
        AutoGain g = settled();
        assertEquals(-1, interval(g, GOOD, 1));
        assertEquals(-2, interval(g, GOOD, 6));
        for (int i = 0; i < 3; i++) assertEquals(0, interval(g, QUIET, 0));
        assertEquals(1, interval(g, QUIET, 0)); // after 1.5 s, not 15
    }

    @Test
    public void samplesFromBeforeAGainChangeDontCount() {
        AutoGain g = settled();
        g.gainChanged();
        int[] stale = new int[AutoGain.SETTLE_SAMPLES];
        Arrays.fill(stale, LOUD);
        g.takeNoise();
        g.onMagnitudes(stale, 0, stale.length);
        assertNull(g.takeNoise());
        assertEquals(0, interval(g, GOOD, 0));
    }

    @Test
    public void noiseIsRelativeToTheBand() {
        AutoGain g = new AutoGain();
        interval(g, GOOD, 0);
        assertEquals(0, g.takeNoise().db, 0.3);
        interval(g, 2 * GOOD, 3);
        AutoGain.Noise n = g.takeNoise();
        assertEquals(6, n.db, 0.3); // twice the magnitude
        assertEquals(3, n.loud);
        interval(g, 0, 0);
        assertEquals(true, g.takeNoise().db < -20); // finite, no log of zero
    }
}
