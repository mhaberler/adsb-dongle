package io.github.mhaberler.adsbdongle.rtlsdr;

/**
 * Elonics E4000 tuner (Nooelec NESDR SMArt XTR and early RTL-SDR sticks), zero-IF. Trimmed port of librtlsdr's
 * tuner_e4k.c (GPL-2.0-or-later) to what an SDR link needs: one frequency, manual gain. App only.
 *
 * 1090 MHz is outside the chip's specified range: it takes the oscillator to 4.36 GHz (3.9 specified), just below
 * the gap around 1100-1250 MHz every E4000 has. Most lock there, not all - hence the lock check in tune().
 */
final class E4000 {
    /** Access to the tuner through the RTL2832U's I2C repeater, which must be on. */
    interface I2c {
        void write(int addr, byte[] data);

        /** One byte from the register addressed by the last write; -1 if the chip didn't answer. */
        int read(int addr);
    }

    /** Tuner gains (LNA + mixer) in tenths of a dB, librtlsdr's table. */
    static final int[] GAINS_TENTH_DB = {-10, 15, 40, 65, 90, 115, 140, 165, 190, 215, 240, 290, 340, 420};

    private static final int ADDR = 0xc8;
    private static final int CHECK_REG = 0x02, CHECK_VAL = 0x40;
    private static final int MASTER1 = 0x00, CLK_INP = 0x05, REF_CLK = 0x06, SYNTH1 = 0x07, SYNTH3 = 0x09, SYNTH4 = 0x0a,
        SYNTH5 = 0x0b, SYNTH7 = 0x0d, FILT1 = 0x10, FILT2 = 0x11, FILT3 = 0x12, GAIN1 = 0x14, GAIN2 = 0x15, GAIN3 = 0x16,
        GAIN4 = 0x17, AGC1 = 0x1a, AGC4 = 0x1d, AGC5 = 0x1e, AGC6 = 0x1f, AGC7 = 0x20, AGC11 = 0x24, DC5 = 0x2d,
        DCTIME1 = 0x70, DCTIME2 = 0x71, BIAS = 0x78, CLKOUT_PWDN = 0x7a;
    private static final int BAND_UHF = 2;

    /** {gain in tenths of a dB, register value} */
    private static final int[][] LNA = {
        {-50, 0}, {-25, 1}, {0, 4}, {25, 5}, {50, 6}, {75, 7}, {100, 8}, {125, 9}, {150, 10}, {175, 11}, {200, 12},
        {250, 13}, {300, 14},
    };

    private final I2c i2c;

    E4000(I2c i2c) { this.i2c = i2c; }

    boolean present() { return read(CHECK_REG) == CHECK_VAL; }

    void init() {
        read(0); // dummy, not acknowledged
        write(MASTER1, 0x07); // reset, normal operation, clear power-on indicator
        write(CLK_INP, 0x00);
        write(REF_CLK, 0x00); // no clock output
        write(CLKOUT_PWDN, 0x96);
        int[][] magic = {
            {0x7e, 0x01}, {0x7f, 0xfe}, {0x82, 0x00}, {0x86, 0x50}, {0x87, 0x20}, {0x88, 0x01}, {0x9f, 0x7f}, {0xa0, 0x07},
        };
        for (int[] m : magic) write(m[0], m[1]);
        write(AGC4, 0x10);
        write(AGC5, 0x04);
        write(AGC6, 0x1a);
        mask(AGC1, 0x0f, 0x00); // LNA gain by hand
        mask(AGC7, 0x01, 0x00); // mixer gain by hand
        mask(AGC11, 0x07, 0x00); // no LNA gain enhancement
        // IF stages 1-6: 6, 0, 0, 0, 9, 9 dB
        mask(GAIN3, 0x7f, 0x01);
        mask(GAIN4, 0x3f, 0x12);
        // filters for 2.4 Msps: mixer 2.3 MHz, RC 2.6 MHz, channel 2.4 MHz
        write(FILT2, 0xec);
        mask(FILT3, 0x3f, 26);
        // no time-variant DC correction, no lookup table
        mask(DC5, 0x03, 0x00);
        mask(DCTIME1, 0x03, 0x00);
        mask(DCTIME2, 0x03, 0x00);
    }

    /** {Z, X} for an oscillator at four times the frequency (667-1200 MHz): Z + X/65536 reference periods. */
    static int[] pll(long freqHz, long xtalHz) {
        long vco = freqHz * 4;
        return new int[] {(int) (vco / xtalHz), (int) ((vco % xtalHz) * 65536 / xtalHz)};
    }

    /** Tune within the UHF band above 970 MHz; false if the PLL doesn't lock. */
    boolean tune(long freqHz, long xtalHz) {
        int[] p = pll(freqHz, xtalHz);
        write(SYNTH7, 0x01); // divide by 4, two-phase mixing
        write(SYNTH3, p[0]);
        write(SYNTH4, p[1] & 0xff);
        write(SYNTH5, p[1] >> 8);
        write(BIAS, 3);
        mask(SYNTH1, 0x06, 0);
        mask(SYNTH1, 0x06, BAND_UHF << 1);
        mask(FILT1, 0x0f, 15); // the highest UHF filter, 970 MHz
        for (int i = 0; i < 10; i++) {
            int v = read(SYNTH1);
            if (v >= 0 && (v & 0x01) != 0) return true;
            try { Thread.sleep(5); } catch (InterruptedException e) { return false; }
        }
        return false;
    }

    /** {LNA register, mixer bit} for one of GAINS_TENTH_DB. */
    static int[] gainRegs(int tenthDb) {
        boolean high = tenthDb > 340; // mixer 12 dB instead of 4
        int lna = Math.min(300, tenthDb - (high ? 120 : 40));
        for (int[] l : LNA) if (l[0] == lna) return new int[] {l[1], high ? 1 : 0};
        throw new IllegalArgumentException("E4000 gain " + tenthDb);
    }

    void setGain(int tenthDb) {
        int[] g = gainRegs(tenthDb);
        mask(GAIN1, 0x0f, g[0]);
        mask(GAIN2, 0x01, g[1]);
    }

    private void write(int reg, int v) { i2c.write(ADDR, new byte[] {(byte) reg, (byte) v}); }

    private int read(int reg) {
        i2c.write(ADDR, new byte[] {(byte) reg});
        return i2c.read(ADDR);
    }

    private void mask(int reg, int mask, int v) {
        int old = Math.max(0, read(reg));
        if ((old & mask) != v) write(reg, (old & ~mask) | v);
    }
}
