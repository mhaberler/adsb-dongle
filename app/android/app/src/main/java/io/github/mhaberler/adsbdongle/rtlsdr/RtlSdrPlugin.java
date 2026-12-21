package io.github.mhaberler.adsbdongle.rtlsdr;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Log;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.Locale;

/**
 * SDR link on Android (ADR 0002): the WebView has no WebUSB and IQ at 2.4 Msps is too much for the bridge, so the
 * RTL-SDR is driven and demodulated here and only Raw frames reach JS.
 *
 * Methods: list() → {devices: [{deviceId, name}]}; start({auto, gain}) → {label, gains} once streaming (asks for USB
 * permission if needed); setGain({auto, gain}) at any time; keepScreenOn({on}); stop(). gain is in tenths of a dB and ignored with auto
 * (AutoGain). Events: "frames" {lines: string[]} per USB buffer with frames, "stats" once a second {gain, load, lost,
 * noise?, loud} (see SdrHealth.Report, AutoGain.Noise), "stopped" {reason} when the stick goes away on its own,
 * "attached" / "detached" for RTL-SDR sticks.
 */
@CapacitorPlugin(name = "RtlSdr")
public class RtlSdrPlugin extends Plugin {
    private static final String ACTION_PERMISSION = "io.github.mhaberler.adsbdongle.RTLSDR_PERMISSION";

    private UsbManager usb;
    private PluginCall pendingStart;
    private volatile RtlSdrDriver driver;
    private Thread worker;

    // Gain setting. The lock keeps a step by the automatic from overriding a manual setting made meanwhile.
    private final Object gainLock = new Object();
    private boolean autoGain = true;
    private boolean autoRestart = false;
    private int gain = AutoGain.START_TENTH_DB;

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context ctx, Intent intent) {
            UsbDevice d = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
            if (d == null || !RtlSdrDriver.isRtlSdr(d)) return;
            String action = intent.getAction();
            if (ACTION_PERMISSION.equals(action)) {
                PluginCall call = pendingStart;
                pendingStart = null;
                if (call == null) return;
                if (intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) launch(call, d);
                else call.reject("USB permission denied");
            } else if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action)) {
                notifyListeners("attached", new JSObject());
            } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
                notifyListeners("detached", new JSObject());
            }
        }
    };

    @Override
    public void load() {
        usb = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        IntentFilter f = new IntentFilter(ACTION_PERMISSION);
        f.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
        f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
        ContextCompat.registerReceiver(getContext(), receiver, f, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        halt();
        try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) { }
    }

    private UsbDevice firstStick() {
        for (UsbDevice d : usb.getDeviceList().values()) if (RtlSdrDriver.isRtlSdr(d)) return d;
        return null;
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSArray devices = new JSArray();
        for (UsbDevice d : usb.getDeviceList().values()) {
            if (!RtlSdrDriver.isRtlSdr(d)) continue;
            JSObject o = new JSObject();
            o.put("deviceId", d.getDeviceId());
            o.put("name", d.getProductName());
            devices.put(o);
        }
        JSObject ret = new JSObject();
        ret.put("devices", devices);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(PluginCall call) {
        applySetting(call, true);
        UsbDevice d = firstStick();
        if (d == null) { call.reject("No RTL-SDR attached"); return; }
        if (usb.hasPermission(d)) { launch(call, d); return; }
        pendingStart = call;
        Intent intent = new Intent(ACTION_PERMISSION).setPackage(getContext().getPackageName());
        int flags = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        usb.requestPermission(d, PendingIntent.getBroadcast(getContext(), 0, intent, flags));
    }

    @PluginMethod
    public void setGain(PluginCall call) {
        applySetting(call, false);
        call.resolve();
    }

    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    private void applySetting(PluginCall call, boolean starting) {
        boolean auto = Boolean.TRUE.equals(call.getBoolean("auto", true));
        synchronized (gainLock) {
            if (!auto) gain = call.getInt("gain", gain);
            else if (starting) gain = AutoGain.START_TENTH_DB;
            // else: the automatic carries on from the gain in use
            if (auto && !autoGain) autoRestart = true;
            autoGain = auto;
            if (driver != null) driver.setGain(gain);
        }
    }

    /** Stream thread, after each buffer: let the automatic take a step if it is on. */
    private void controlGain(RtlSdrDriver drv, AutoGain control) {
        synchronized (gainLock) {
            if (autoRestart) { control.restart(); autoRestart = false; }
            int step = control.step();
            if (autoGain && step != 0) {
                gain = RtlSdrDriver.gainAfter(drv.gains(), drv.gain(), step);
                drv.setGain(gain);
            }
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        halt();
        call.resolve();
    }

    private void halt() {
        RtlSdrDriver drv = driver;
        driver = null;
        if (drv != null) drv.stop();
        Thread t = worker;
        worker = null;
        if (t != null) {
            try { t.join(2000); } catch (InterruptedException ignored) { }
        }
    }

    /** Demodulates one link's IQ into "frames" events, steers its gain and reports "stats". Stream thread only. */
    private final class Receiver implements RtlSdrDriver.Sink {
        private final RtlSdrDriver drv;
        private final AutoGain control = new AutoGain();
        private final ModeSDemod2400 demod = new ModeSDemod2400(control);
        private final SdrHealth health = new SdrHealth();
        private int lastGain;
        private int frames = 0;
        private long lastSlices = 0;

        Receiver(RtlSdrDriver drv) {
            this.drv = drv;
            lastGain = drv.gain();
        }

        @Override
        public void onIq(byte[] buf, int len) {
            long t0 = System.nanoTime();
            List<String> lines = demod.push(buf, len);
            if (!lines.isEmpty()) {
                frames += lines.size();
                JSObject ev = new JSObject();
                ev.put("lines", new JSArray(lines));
                notifyListeners("frames", ev);
            }
            controlGain(drv, control);
            int g = drv.gain();
            if (g != lastGain) { lastGain = g; control.gainChanged(); }
            SdrHealth.Report r = health.add(t0, System.nanoTime() - t0, len >> 1);
            if (r != null) report(g, r);
        }

        private void report(int gain, SdrHealth.Report r) {
            AutoGain.Noise n = control.takeNoise();
            JSObject ev = new JSObject();
            ev.put("gain", gain);
            ev.put("load", r.load);
            ev.put("lost", r.lost);
            ev.put("loud", n == null ? 0 : n.loud);
            if (n != null) ev.put("noise", n.db);
            notifyListeners("stats", ev);
            Log.d("RtlSdr", String.format(Locale.ROOT, "gain %.1f dB, load %.0f %%, lost %.1f %%, noise %+.1f dB, loud %d, slices %d, frames %d",
                gain / 10.0, r.load * 100, r.lost * 100, n == null ? 0 : n.db, n == null ? 0 : n.loud,
                demod.slices - lastSlices, frames));
            lastSlices = demod.slices;
            frames = 0;
        }
    }

    private void launch(PluginCall call, UsbDevice d) {
        halt();
        Thread t = new Thread(() -> {
            UsbDeviceConnection conn = usb.openDevice(d);
            if (conn == null) { call.reject("Cannot open RTL-SDR"); return; }
            RtlSdrDriver drv = new RtlSdrDriver(d, conn);
            synchronized (gainLock) { drv.setGain(gain); autoRestart = false; }
            try {
                drv.open();
            } catch (Exception e) {
                conn.close();
                call.reject(e.getMessage());
                return;
            }
            synchronized (gainLock) { driver = drv; drv.setGain(gain); } // may have changed during open()
            JSObject ok = new JSObject();
            ok.put("label", drv.label());
            JSArray gains = new JSArray();
            for (int g : drv.gains()) gains.put(g);
            ok.put("gains", gains);
            call.resolve(ok);

            String reason = drv.stream(new Receiver(drv));
            conn.close();
            if (driver == drv) { // ended on its own, not by stop()
                driver = null;
                JSObject ev = new JSObject();
                ev.put("reason", reason);
                notifyListeners("stopped", ev);
            }
        }, "rtlsdr-rx");
        t.setPriority(Thread.MAX_PRIORITY);
        worker = t;
        t.start();
    }
}
