package io.github.mhaberler.adsbdongle.rtlsdr;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Tuner arithmetic, same expectations as webapp/src/rtlsdr.test.ts. */
public class RtlSdrDriverTest {
    @Test
    public void tunerMathMatchesTypeScript() {
        long lo = RtlSdrDriver.ADSB_FREQ_HZ + 3_570_000L;
        long[] p = RtlSdrDriver.pllPlan(lo, 28_800_000L, 2, 2);
        assertEquals(1, p[4]);
        double f = 2.0 * 28_800_000L * (p[2] + p[3] / 65536.0) / p[0];
        assertTrue(Math.abs(f - lo) < 1000);
        assertArrayEquals(new int[] {15, 14, 496}, RtlSdrDriver.gainSteps(488)); // the webapp's fixed gain
        assertEquals(20, RtlSdrDriver.firBytes().length);
    }

    @Test
    public void everyGainInTheTableIsReachedExactly() {
        for (int g : RtlSdrDriver.GAINS_TENTH_DB) assertEquals(g, RtlSdrDriver.gainSteps(g)[2]);
        assertArrayEquals(new int[] {0, 0, 0}, RtlSdrDriver.gainSteps(0));
        assertArrayEquals(new int[] {15, 14, 496}, RtlSdrDriver.gainSteps(496));
    }

    @Test
    public void gainStepsAreClampedToTheTable() {
        assertEquals(297, RtlSdrDriver.gainAfter(RtlSdrDriver.GAINS_TENTH_DB, 300, 0));
        assertEquals(328, RtlSdrDriver.gainAfter(RtlSdrDriver.GAINS_TENTH_DB, 300, 1));
        assertEquals(496, RtlSdrDriver.gainAfter(RtlSdrDriver.GAINS_TENTH_DB, 480, 8));
        assertEquals(0, RtlSdrDriver.gainAfter(RtlSdrDriver.GAINS_TENTH_DB, 9, -2));
    }
}
