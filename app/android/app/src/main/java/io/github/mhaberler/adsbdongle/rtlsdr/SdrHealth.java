package io.github.mhaberler.adsbdongle.rtlsdr;

/**
 * Does the phone keep up with the stick? The demodulator runs on the thread that reads the USB, with only ~110 ms of
 * queued reads as slack; when it falls behind, the stick drops samples without telling anyone. App only.
 */
final class SdrHealth {
    static final class Report {
        /** Processing time as a share of the duration of the samples processed; near 1 = about to lose samples. */
        final double load;
        /** Share of samples that never arrived. */
        final double lost;

        Report(double load, double lost) { this.load = load; this.lost = lost; }
    }

    private static final double SAMPLES_PER_NS = RtlSdrDriver.SAMPLE_RATE_HZ / 1e9;
    private static final long REPORT_NS = 1_000_000_000L;

    private boolean started = false;
    private long startNs, reportNs, received;
    private long busy, prevBusy;
    private long samples, prevSamples;
    // How far the samples received trail the clock, in ns. The minimum over a report period is free of scheduling
    // jitter (a late buffer only ever adds), so its growth is what was really lost.
    private double minLag = Double.MAX_VALUE, prevMinLag = Double.NaN, prevPrevMinLag = Double.NaN;

    /** Account for one USB buffer; returns a report about once a second, covering the last two, else null. */
    Report add(long arrivedNs, long busyNs, int nSamples) {
        if (!started) { // the clock starts when the first buffer is complete
            started = true;
            startNs = reportNs = arrivedNs;
            return null;
        }
        received += nSamples;
        busy += busyNs;
        samples += nSamples;
        minLag = Math.min(minLag, (arrivedNs - startNs) - received / SAMPLES_PER_NS);
        if (arrivedNs - reportNs < REPORT_NS) return null;

        double load = (busy + prevBusy) * SAMPLES_PER_NS / (samples + prevSamples);
        double lost = Double.isNaN(prevPrevMinLag) ? 0 : (minLag - prevPrevMinLag) / (2.0 * REPORT_NS);
        reportNs = arrivedNs;
        prevPrevMinLag = prevMinLag;
        prevMinLag = minLag;
        minLag = Double.MAX_VALUE;
        prevBusy = busy;
        prevSamples = samples;
        busy = samples = 0;
        return new Report(load, Math.max(0, Math.min(1, lost)));
    }
}
