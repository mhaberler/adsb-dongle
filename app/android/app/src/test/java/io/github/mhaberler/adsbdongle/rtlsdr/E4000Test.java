package io.github.mhaberler.adsbdongle.rtlsdr;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class E4000Test {
    /** Register file behind the I2C access; answers at the E4000's address only. */
    private static final class Chip implements E4000.I2c {
        final int[] regs = new int[256];
        boolean locks = true;
        private int at;

        @Override
        public void write(int addr, byte[] data) {
            assertEquals(0xc8, addr);
            at = data[0] & 0xff;
            if (data.length > 1) regs[at] = data[1] & 0xff;
        }

        @Override
        public int read(int addr) { return at == 0x07 && locks ? regs[at] | 1 : regs[at]; }
    }

    @Test
    public void pllHits1090MHz() {
        int[] p = E4000.pll(1_090_000_000L, 28_800_000L);
        assertEquals(151, p[0]);
        assertEquals(1_090_000_000.0, 28_800_000.0 * (p[0] + p[1] / 65536.0) / 4, 200);
    }

    @Test
    public void everyGainAddsUp() {
        int[] lna = {-50, -25, 0, 0, 0, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300}; // by register value
        for (int g : E4000.GAINS_TENTH_DB) {
            int[] r = E4000.gainRegs(g);
            assertEquals(g, lna[r[0]] + (r[1] == 1 ? 120 : 40));
        }
    }

    @Test
    public void registersAfterBringUp() {
        Chip c = new Chip();
        c.regs[0x02] = 0x40;
        E4000 t = new E4000(c);
        assertTrue(t.present());
        t.init();
        assertTrue(t.tune(1_090_000_000L, 28_800_000L));
        t.setGain(420);
        assertEquals(2 << 1, c.regs[0x07] & 0x06); // UHF band
        assertArrayEquals(new int[] {0xec, 26, 14, 1, 0x01, 0x12},
            new int[] {c.regs[0x11], c.regs[0x12], c.regs[0x14], c.regs[0x15], c.regs[0x16], c.regs[0x17]});
        t.setGain(-10);
        assertArrayEquals(new int[] {0, 0}, new int[] {c.regs[0x14], c.regs[0x15]});
    }

    @Test
    public void reportsNoLockAndNoChip() {
        Chip c = new Chip();
        c.locks = false;
        assertFalse(new E4000(c).present());
        assertFalse(new E4000(c).tune(1_090_000_000L, 28_800_000L));
    }
}
