package io.github.mhaberler.adsbdongle.rtlsdr;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SdrHealthTest {
    private static final int SAMPLES = 32768;
    private static final long BUF_NS = (long) (SAMPLES * 1e9 / RtlSdrDriver.SAMPLE_RATE_HZ);

    private long now = 0;

    /** Buffers for some seconds, every one taking period to arrive, some late by jitter; returns the last report. */
    private SdrHealth.Report run(SdrHealth h, double seconds, long period, long busy, long jitter) {
        SdrHealth.Report last = null;
        int n = (int) (seconds * 1e9 / period);
        for (int i = 0; i < n; i++) {
            now += period;
            SdrHealth.Report r = h.add(now + (i % 3 == 0 ? 0 : jitter), busy, SAMPLES);
            if (r != null) last = r;
        }
        return last;
    }

    @Test
    public void healthyLinkWithJitter() {
        SdrHealth.Report r = run(new SdrHealth(), 6, BUF_NS, BUF_NS / 4, 50_000_000L);
        assertEquals(0.25, r.load, 0.01);
        assertEquals(0, r.lost, 0.001);
    }

    @Test
    public void missingSamplesAreLostAndForgotten() {
        SdrHealth h = new SdrHealth();
        run(h, 4, BUF_NS, BUF_NS / 4, 0);
        // a tenth of the samples missing: buffers take 1/0.9 as long to fill
        SdrHealth.Report r = run(h, 6, (long) (BUF_NS / 0.9), (long) (BUF_NS * 1.1), 0);
        assertEquals(0.1, r.lost, 0.01);
        assertTrue(r.load > 1);
        r = run(h, 6, BUF_NS, BUF_NS / 4, 0);
        assertEquals(0, r.lost, 0.001);
        assertEquals(0.25, r.load, 0.01);
    }
}
