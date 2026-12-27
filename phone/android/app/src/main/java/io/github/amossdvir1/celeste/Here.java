package io.github.amossdvir1.celeste;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.widget.Toast;

import androidx.annotation.Nullable;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;

/**
 * Voice control of this phone from the phone itself (docs/plans/VOICE_CONTROL_PLAN.md, 7.2): Celeste's bar lies over whatever app is open, with Talk,
 * Write and Stop. The app's page goes on behind it (phone/src/here.ts): it has the line to the computer, so it sends the voice and the words, and says
 * what stands on the bar. Here is what a page cannot do from behind another app: the microphone, and the service that Android wants for it, which shows
 * Android's own microphone sign for as long as somebody holds Talk. The taps are made by VoiceHands, as when the computer has the phone.
 */
public final class Here extends Service {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    /** 16 kHz, one channel, 16 bits, in pieces of 80 milliseconds: what src/shared/phone-talk.ts sends on. */
    private static final int RATE = 16_000, PIECE = RATE / 25 * 2 * 2;

    private static volatile boolean on;
    /** Which time the microphone was opened, so one that was closed while it opened is not used any more. */
    private static volatile int turn;

    static boolean on() {
        return on;
    }

    /** They pressed Start in the app, which is on the screen now: from behind another app Android would give neither the service nor the microphone. */
    static void begin(Context ctx, PhoneLine line, String go) {
        on = true;
        CelesteWebView.stays(true);
        PhoneControl.startVoice(ctx, line, go);
        try {
            ContextCompat.startForegroundService(ctx, new Intent(ctx, Here.class));
        } catch (Exception e) {
            Log.w("CelesteVoice", "No service: " + e.getClass().getSimpleName());
        }
    }

    /** It is over, whoever ended it. */
    static void end(Context ctx, String why) {
        if (!on) return;
        on = false;
        turn++;
        ctx.stopService(new Intent(ctx, Here.class));
        CelesteWebView.stays(false);
        tell("over", why);
        // They cannot see the app now, only that the bar is gone.
        if (!why.startsWith("You ") && !MainActivity.visible) MAIN.post(() -> Toast.makeText(ctx.getApplicationContext(), why, Toast.LENGTH_LONG).show());
    }

    /** Something was pressed or written on the bar, for the page. */
    static void tell(String what, @Nullable String text) {
        JSObject o = new JSObject();
        o.put("what", what);
        if (text != null) o.put("text", text);
        CelesteNativePlugin p = CelesteNativePlugin.live;
        if (p != null) p.here(o);
    }

    static boolean mayHear(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    interface Opened {
        /** False: it cannot be had. */
        void done(boolean open);
    }

    /** Opens the microphone. What it hears goes to the page until it is closed. */
    @SuppressLint("MissingPermission")
    static void open(Context ctx, Opened opened) {
        int mine = ++turn;
        if (!on || !mayHear(ctx)) {
            opened.done(false);
            return;
        }
        new Thread(() -> {
            AudioRecord mic = null;
            boolean told = false;
            try {
                int least = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(least, PIECE * 4));
                if (mic.getState() != AudioRecord.STATE_INITIALIZED || mine != turn) return;
                mic.startRecording();
                byte[] piece = new byte[PIECE];
                while (mine == turn) {
                    int n = 0;
                    while (n < PIECE && mine == turn) {
                        int got = mic.read(piece, n, PIECE - n);
                        if (got <= 0) return;
                        n += got;
                        // It hears, so they can talk. The first sound of a word is in this piece already.
                        if (!told) {
                            told = true;
                            opened.done(true);
                        }
                    }
                    if (mine != turn) return;
                    JSObject o = new JSObject();
                    o.put("what", "sound");
                    o.put("sound", Base64.encodeToString(piece, 0, n, Base64.NO_WRAP));
                    CelesteNativePlugin p = CelesteNativePlugin.live;
                    if (p != null) p.here(o);
                    CelesteAccessibilityService s = CelesteAccessibilityService.live;
                    if (s != null) s.loud(loudness(piece, n));
                }
            } catch (Exception e) {
                Log.w("CelesteVoice", "No microphone: " + e.getClass().getSimpleName());
            } finally {
                if (mic != null) {
                    try { mic.stop(); } catch (IllegalStateException ignored) {}
                    mic.release();
                }
                // Let go before it was open: nothing went wrong, and nobody waits for it any more.
                if (!told) opened.done(mine != turn);
            }
        }, "celeste-mic").start();
    }

    static void close() {
        turn++;
    }

    /** From 0 to 1, as src/shared/phone-talk.ts counts it. */
    private static float loudness(byte[] b, int n) {
        double sum = 0;
        for (int i = 0; i + 1 < n; i += 2) {
            int v = (short) ((b[i] & 0xFF) | (b[i + 1] << 8));
            sum += (double) v * v;
        }
        double db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, n / 2)) / 32_768 + 1e-6);
        return (float) Math.max(0, Math.min(1, (db + 55) / 40));
    }

    // ---- The service ----

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        int kind = Build.VERSION.SDK_INT < 30 ? 0 : mayHear(this) ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING : 0;
        try {
            ServiceCompat.startForeground(this, PhoneControl.NOTE_ID, PhoneControl.note(this), kind);
        } catch (Exception e) {
            // It goes on without: until Android wants the app's memory, and without a microphone from behind other apps.
            Log.w("CelesteVoice", "No service: " + e.getClass().getSimpleName());
            stopSelf();
        }
        if (!on) stopSelf();
        return START_NOT_STICKY;
    }

    /** They swiped Celeste away, and its page with it. */
    @Override
    public void onTaskRemoved(Intent root) {
        PhoneControl.end(this, "You closed Celeste on the phone.");
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
