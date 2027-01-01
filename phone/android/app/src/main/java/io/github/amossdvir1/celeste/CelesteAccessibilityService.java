package io.github.amossdvir1.celeste;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;

/**
 * The phone-control service (step A3). Android lets an app see the screen and tap only through an accessibility service,
 * which the person switches on in Android's settings. It acts only while PhoneControl has a grant; then it draws a
 * coloured border and a Stop button over everything, and three presses of volume down stop it too. A touch from the
 * person pauses it until they press Continue.
 */
public class CelesteAccessibilityService extends AccessibilityService {
    static volatile CelesteAccessibilityService live;

    private final Handler main = new Handler(Looper.getMainLooper());
    private View border;
    /** The pill at the top: Stop, and Continue while paused. It also hears every touch outside it (pausing control). */
    private LinearLayout pill;
    /** The same pill, when the person controls the phone from here: it has Talk and Write too. */
    private HerePill here;
    private TextView stop, resume;
    /** Where the pill is on the screen (screen pixels), kept so a tap aimed at it can be told apart. Replaced, never changed. */
    private volatile Rect pillRect = new Rect();
    private boolean pillAtTop = true;
    /** Touches before this time are not the person taking the phone back: the keyboard of the bar. In SystemClock.uptimeMillis, as every touch says when it was. */
    private volatile long quietUntil;
    /** Celeste's own gesture, the last one. */
    private volatile Own own;
    /** Where voice control has just tapped, and when. */
    private volatile int dotX, dotY;
    private volatile long dotAt;
    private final long[] volumeDowns = new long[3];
    private int volumeIndex;

    /** What phone_screen listed last: the assistant taps by these numbers. */
    static final class Element {
        int id;
        String role, text;
        Rect bounds;
        boolean clickable, editable, password, scrollable;
        AccessibilityNodeInfo node;
    }
    private final List<Element> lastScreen = new ArrayList<>();

    @Override
    protected void onServiceConnected() {
        live = this;
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        live = null;
        hideOverlay();
        PhoneControl.end(this, "Phone control was switched off in Android's settings.");
        return super.onUnbind(intent);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Nothing to do between actions: the screen is read only when somebody asks. Voice control waits for it to stand still.
        if (PhoneControl.voice() && !getPackageName().contentEquals(event.getPackageName() == null ? "" : event.getPackageName())) VoiceHands.changed(event.getEventType());
    }

    @Override
    public void onInterrupt() {}

    /** While the person controls the phone with their voice, Android tells about every change on the screen, and soon. */
    void listens(boolean on) {
        android.accessibilityservice.AccessibilityServiceInfo info = getServiceInfo();
        if (info == null) return;
        info.notificationTimeout = on ? 20 : 200;
        int usual = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
        info.eventTypes = on ? usual | AccessibilityEvent.TYPE_WINDOWS_CHANGED | AccessibilityEvent.TYPE_VIEW_SCROLLED | AccessibilityEvent.TYPE_VIEW_CLICKED : usual;
        setServiceInfo(info);
    }

    /** Volume down three times within a second and a half stops control, wherever the person is. */
    @Override
    protected boolean onKeyEvent(KeyEvent e) {
        if (!PhoneControl.active() || e.getKeyCode() != KeyEvent.KEYCODE_VOLUME_DOWN || e.getAction() != KeyEvent.ACTION_DOWN) return false;
        long now = System.currentTimeMillis();
        volumeDowns[volumeIndex++ % 3] = now;
        long oldest = Math.min(volumeDowns[0], Math.min(volumeDowns[1], volumeDowns[2]));
        if (volumeIndex >= 3 && now - oldest < 1500) PhoneControl.end(this, "The user stopped it with the volume key.");
        return false;
    }

    static boolean enabled(Context ctx) {
        String on = android.provider.Settings.Secure.getString(ctx.getContentResolver(), "enabled_accessibility_services");
        return on != null && on.contains(ctx.getPackageName() + "/");
    }

    // ---- The overlay: a border round the screen and a Stop button, while control lasts ----

    void showOverlay() {
        main.post(() -> {
            if (border != null) return;
            WindowManager wm = getSystemService(WindowManager.class);
            border = new View(this) {
                private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                @Override
                protected void onDraw(Canvas c) {
                    float w = getWidth(), h = getHeight(), s = 6 * getResources().getDisplayMetrics().density;
                    p.setStyle(Paint.Style.STROKE);
                    p.setStrokeWidth(s);
                    p.setShader(new LinearGradient(0, 0, w, h, new int[]{0xFF4D6DF0, 0xFFA04BD8, 0xFFF5487F}, null, Shader.TileMode.CLAMP));
                    float r = 28 * getResources().getDisplayMetrics().density;
                    c.drawRoundRect(new RectF(s / 2, s / 2, w - s / 2, h - s / 2), r, r, p);
                    // Where it has just tapped: a ring that grows and is gone.
                    float gone = (android.os.SystemClock.uptimeMillis() - dotAt) / 420f;
                    if (dotAt == 0 || gone >= 1) return;
                    float dp = getResources().getDisplayMetrics().density;
                    int[] here = new int[2];
                    getLocationOnScreen(here);
                    p.setShader(null);
                    p.setColor(0xFFF5487F);
                    p.setAlpha((int) (230 * (1 - gone)));
                    p.setStrokeWidth(3 * dp);
                    c.drawCircle(dotX - here[0], dotY - here[1], (10 + 18 * gone) * dp, p);
                    p.setStyle(Paint.Style.FILL);
                    p.setAlpha((int) (110 * (1 - gone)));
                    c.drawCircle(dotX - here[0], dotY - here[1], 9 * dp, p);
                    postInvalidateOnAnimation();
                }
            };
            WindowManager.LayoutParams full = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            // Nobody touches it while they talk, and nothing is done on a phone that has gone dark and locked itself.
                            | (PhoneControl.voice() ? WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON : 0),
                    PixelFormat.TRANSLUCENT);
            wm.addView(border, full);

            float dp = getResources().getDisplayMetrics().density;
            if (Here.on()) {
                pill = here = new HerePill(this, wm);
                here.setOnTouchListener((v, ev) -> {
                    if (ev.getActionMasked() != MotionEvent.ACTION_OUTSIDE) return here != null && here.pull(ev, this::measurePill);
                    // The keyboard belongs to the bar while something is written there.
                    if (here != null && !here.writing()) personTouched(ev);
                    return false;
                });
                here.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> measurePill());
                WindowManager.LayoutParams at = new WindowManager.LayoutParams(
                        here.width(), WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
                        PixelFormat.TRANSLUCENT);
                at.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                at.y = (int) (40 * dp);
                at.setTitle("Celeste");
                wm.addView(here, at);
                return;
            }
            int pad = (int) (14 * dp);
            pill = new LinearLayout(this);
            pill.setOrientation(LinearLayout.HORIZONTAL);
            pill.setGravity(Gravity.CENTER_VERTICAL);
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xF0111111);
            bg.setCornerRadius(100);
            bg.setStroke(3, 0xFFF5487F);
            pill.setBackground(bg);

            resume = new TextView(this);
            resume.setText("▶  Continue");
            resume.setTextColor(0xFF7CF0B0);
            resume.setTextSize(15);
            resume.setPadding(pad * 2, pad, pad, pad);
            resume.setVisibility(View.GONE);
            resume.setOnClickListener(v -> PhoneControl.resume(this));
            pill.addView(resume);

            stop = new TextView(this);
            stop.setText("■  Stop Celeste");
            stop.setTextColor(Color.WHITE);
            stop.setTextSize(15);
            stop.setPadding(pad * 2, pad, pad * 2, pad);
            stop.setOnClickListener(v -> PhoneControl.end(this, "The user pressed Stop on the phone."));
            pill.addView(stop);

            // The person's own touch wins: Android tells this window about every touch outside it (where, it does not say
            // for other apps' windows). Celeste's own gestures are told apart in personTouched.
            pill.setOnTouchListener((v, ev) -> {
                if (ev.getActionMasked() == MotionEvent.ACTION_OUTSIDE) personTouched(ev);
                return false;
            });
            WindowManager.LayoutParams top = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
                    PixelFormat.TRANSLUCENT);
            pillAtTop = true;
            top.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            top.y = (int) (40 * dp);
            wm.addView(pill, top);
            measurePill();
        });
    }

    /** What stands on the bar, when the person controls the phone from here. */
    void show(org.json.JSONObject o) {
        main.post(() -> {
            if (here != null) here.show(o);
        });
    }

    /** What they wrote could not be sent. */
    void back(String words) {
        main.post(() -> {
            if (here != null) here.back(words);
        });
    }

    /** How loud they talk, from 0 to 1. */
    void loud(float level) {
        main.post(() -> {
            if (here != null) here.loud(level);
        });
    }

    /** For so long a touch is not the person's own: the keyboard comes or goes. */
    void quiet(long ms) {
        quietUntil = Math.max(quietUntil, SystemClock.uptimeMillis() + ms);
    }

    /** True while their finger is on the bar. A gesture would take it off the button, and the finger would break off the gesture. */
    boolean held() {
        HerePill h = here;
        return h != null && h.held;
    }

    /** True when the last gesture hit the bar, which had grown in that moment, and not the app. */
    private volatile boolean struck;

    boolean struck() {
        return struck;
    }

    /** True for a touch of Celeste's own that came to the bar. It presses nothing there, least of all a Yes. */
    boolean strikes(MotionEvent ev) {
        Own o = own;
        long at = ev.getEventTime();
        if (ev.getDeviceId() > 0 || o == null || at < o.from || at > o.to) return false;
        struck = true;
        return true;
    }

    /** One gesture of Celeste's. A finger on the screen breaks it off, so a touch that came before it was done is the person's only then. */
    private static final class Own {
        final long from = SystemClock.uptimeMillis();
        /** So long before the end its last touch was at the latest. */
        final long last;
        long to = Long.MAX_VALUE, finger;
        boolean broken;

        Own(long last) {
            this.last = last;
        }

        boolean theirs(long at) {
            return broken || at > to - last;
        }
    }

    /** It is over. (On the main thread, as every touch.) */
    private void over(Own o, boolean broken) {
        o.to = SystemClock.uptimeMillis();
        o.broken = broken;
        if (o.finger != 0 && o.theirs(o.finger)) tookBack();
    }

    /** Works out where the pill is on the screen. (Not getGlobalVisibleRect: for a window of its own that is relative to the window.) */
    private void measurePill() {
        if (pill == null) return;
        pill.post(() -> {
            if (pill == null) return;
            int[] xy = new int[2];
            pill.getLocationOnScreen(xy);
            pillRect = new Rect(xy[0], xy[1], xy[0] + pill.getWidth(), xy[1] + pill.getHeight());
        });
    }

    private void placePill() {
        if (pill == null) return;
        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) pill.getLayoutParams();
        float dp = getResources().getDisplayMetrics().density;
        lp.gravity = (pillAtTop ? Gravity.TOP : Gravity.BOTTOM) | Gravity.CENTER_HORIZONTAL;
        lp.y = (int) ((pillAtTop ? 40 : 72) * dp);
        try { getSystemService(WindowManager.class).updateViewLayout(pill, lp); } catch (Exception ignored) {}
        measurePill();
    }

    /**
     * The assistant is about to tap (x, y). If that is where Celeste's own Stop pill is (a tab or button at the top of an app
     * often is), the pill moves to the other end of the screen first, so the tap reaches the app and never the Stop.
     */
    void clearPillFor(int x, int y, Runnable then) {
        main.post(() -> {
            Rect r = new Rect(pillRect);
            r.inset(-24, -24);
            if (pill == null || r.isEmpty() || !r.contains(x, y)) {
                then.run();
                return;
            }
            pillAtTop = !pillAtTop;
            placePill();
            // Go ahead once the window has moved and been measured again.
            main.postDelayed(then, 450);
        });
    }

    /**
     * Only a finger has a device of its own. Celeste's own touches have none, and neither has what Android tells every window
     * when a button is pressed for it; that can come late when the phone is busy, so the time alone does not tell them apart.
     */
    private void personTouched(MotionEvent ev) {
        long at = ev.getEventTime();
        if (ev.getDeviceId() <= 0 || at < quietUntil) return;
        Own o = own;
        if (o == null || at < o.from) tookBack();
        else if (o.to == Long.MAX_VALUE) o.finger = at;
        else if (o.theirs(at)) tookBack();
    }

    private void tookBack() {
        if (!PhoneControl.active() || PhoneControl.paused() || PhoneControl.asking()) return;
        // In Celeste itself the person is watching or answering, not taking the phone back.
        if (getPackageName().equals(foregroundPackage())) return;
        PhoneControl.pause(this);
    }

    /** While paused the border fades and Continue shows beside Stop. */
    void showPaused(boolean on) {
        main.post(() -> {
            if (border != null) border.setAlpha(on ? 0.35f : 1f);
            if (resume != null) resume.setVisibility(on ? View.VISIBLE : View.GONE);
            if (stop != null) {
                stop.setText(on ? "■  Stop" : "■  Stop Celeste");
                int pad = (int) (14 * getResources().getDisplayMetrics().density);
                stop.setPadding(on ? pad : pad * 2, pad, pad * 2, pad);
            }
            measurePill();
        });
    }

    void hideOverlay() {
        main.post(() -> {
            WindowManager wm = getSystemService(WindowManager.class);
            if (border != null) try { wm.removeView(border); } catch (Exception ignored) {}
            if (pill != null) try { wm.removeView(pill); } catch (Exception ignored) {}
            border = null;
            pill = null;
            here = null;
            stop = null;
            resume = null;
            pillRect = new Rect();
            pillAtTop = true;
        });
    }

    /** True when (x, y) is on Celeste's own Stop button, which the assistant may never press. */
    boolean onStop(int x, int y) {
        Rect r = new Rect(pillRect);
        r.inset(-24, -24);
        return !pillRect.isEmpty() && r.contains(x, y);
    }

    // ---- Reading the screen ----

    /**
     * What a person sees as the app in front. Android calls the window active that is touched or has the keyboard, and that can be Celeste's own pill:
     * then it is the app behind it.
     */
    AccessibilityNodeInfo front() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root != null && !getPackageName().contentEquals(root.getPackageName() == null ? "" : root.getPackageName())) return root;
        for (android.view.accessibility.AccessibilityWindowInfo w : getWindows()) {
            if (w.getType() != android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION || (Build.VERSION.SDK_INT >= 26 && w.isInPictureInPictureMode())) continue;
            AccessibilityNodeInfo r = w.getRoot();
            if (r != null) return r;
        }
        return root;
    }

    /** The number of the app window in front, or -1. */
    int frontWindow() {
        for (android.view.accessibility.AccessibilityWindowInfo w : getWindows()) {
            if (w.getType() == android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION && w.isActive()) return w.getId();
        }
        return -1;
    }

    /**
     * An app is in front, and Android gives nothing of it. For a moment that is so while an app starts. When it stays so, the page is marked as sensitive:
     * since Android 14 only aids for people with a disability see such pages, and Celeste is none (isAccessibilityTool in celeste_accessibility.xml).
     */
    boolean hidden() {
        return front() == null && frontWindow() >= 0;
    }

    /** The other windows of apps, the largest first: what is written can be in one of these when the one in front has nothing. */
    List<AccessibilityNodeInfo> behind() {
        List<android.view.accessibility.AccessibilityWindowInfo> all = new ArrayList<>();
        for (android.view.accessibility.AccessibilityWindowInfo w : getWindows()) {
            if (w.getType() == android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION && !(Build.VERSION.SDK_INT >= 26 && w.isInPictureInPictureMode())) all.add(w);
        }
        Rect a = new Rect(), b = new Rect();
        all.sort((v, w) -> {
            v.getBoundsInScreen(a);
            w.getBoundsInScreen(b);
            return Long.compare((long) b.width() * b.height(), (long) a.width() * a.height());
        });
        List<AccessibilityNodeInfo> roots = new ArrayList<>();
        for (android.view.accessibility.AccessibilityWindowInfo w : all) {
            AccessibilityNodeInfo r = w.getRoot();
            if (r != null && !getPackageName().contentEquals(r.getPackageName() == null ? "" : r.getPackageName())) roots.add(r);
        }
        return roots;
    }

    /** Android keeps what it was told of the screen, and that can be older than the screen. */
    void forgetScreen() {
        if (Build.VERSION.SDK_INT >= 33) clearCache();
    }

    String foregroundPackage() {
        AccessibilityNodeInfo root = front();
        return root != null && root.getPackageName() != null ? root.getPackageName().toString() : "";
    }

    /** The elements on screen, numbered; kept for taps and typing by number. */
    List<Element> readScreen() {
        lastScreen.clear();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root != null) walk(root, 0);
        return lastScreen;
    }

    private void walk(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 40 || lastScreen.size() >= 150 || !n.isVisibleToUser()) return;
        CharSequence t = n.getText(), d = n.getContentDescription();
        boolean interesting = n.isClickable() || n.isEditable() || n.isCheckable() || n.isScrollable() || (t != null && t.length() > 0) || (d != null && d.length() > 0);
        if (interesting) {
            Element e = new Element();
            e.id = lastScreen.size() + 1;
            String cls = n.getClassName() != null ? n.getClassName().toString() : "View";
            e.role = cls.substring(cls.lastIndexOf('.') + 1);
            e.password = n.isPassword();
            String text = t != null ? t.toString() : "";
            String desc = d != null ? d.toString() : "";
            e.text = e.password ? "(password field)" : (text.isEmpty() ? desc : (desc.isEmpty() || desc.equals(text) ? text : text + " — " + desc));
            if (e.text.length() > 120) e.text = e.text.substring(0, 119) + "…";
            if (n.isCheckable()) e.text += n.isChecked() ? " [on]" : " [off]";
            e.bounds = new Rect();
            n.getBoundsInScreen(e.bounds);
            e.clickable = n.isClickable();
            e.editable = n.isEditable();
            e.scrollable = n.isScrollable();
            e.node = n;
            lastScreen.add(e);
        }
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), depth + 1);
    }

    Element element(int id) {
        for (Element e : lastScreen) if (e.id == id) return e;
        return null;
    }

    /** What the person would read as the label of the button at (x, y), read fresh from the screen: "" when there is none. */
    String labelAt(int x, int y) {
        AccessibilityNodeInfo root = front();
        if (root == null) return "";
        AccessibilityNodeInfo hit = null, deepest = null, n = root;
        Rect r = new Rect();
        // Down through the children under the point; the deepest tappable one is what a tap there presses.
        for (int depth = 0; n != null && depth < 40; depth++) {
            if (n.isClickable() || n.isLongClickable()) hit = n;
            if (depth > 0) deepest = n;
            AccessibilityNodeInfo next = null;
            for (int i = n.getChildCount() - 1; i >= 0 && next == null; i--) {
                AccessibilityNodeInfo c = n.getChild(i);
                if (c == null || !c.isVisibleToUser()) continue;
                c.getBoundsInScreen(r);
                if (r.contains(x, y)) next = c;
            }
            n = next;
        }
        if (hit != null && hit != root) return labelOf(hit);
        // Nothing tappable under the point: only the words right there, never the whole screen's (one "send" anywhere on
        // it would ask again for nothing).
        return deepest != null ? ownLabel(deepest) : "";
    }

    /** The node's own text and description, without what is inside it. */
    private static String ownLabel(AccessibilityNodeInfo n) {
        if (n.isPassword()) return "";
        StringBuilder b = new StringBuilder();
        if (n.getText() != null) b.append(n.getText()).append(' ');
        if (n.getContentDescription() != null) b.append(n.getContentDescription());
        return b.toString().trim();
    }

    /** The text and description of a node and what is inside it (a button's words are often in a child). */
    static String labelOf(AccessibilityNodeInfo n) {
        StringBuilder b = new StringBuilder();
        collect(n, b, 0);
        return b.toString().trim();
    }

    private static void collect(AccessibilityNodeInfo n, StringBuilder b, int depth) {
        if (n == null || depth > 6 || b.length() > 200) return;
        if (!n.isPassword()) {
            if (n.getText() != null) b.append(n.getText()).append(' ');
            if (n.getContentDescription() != null) b.append(n.getContentDescription()).append(' ');
        }
        for (int i = 0; i < n.getChildCount(); i++) collect(n.getChild(i), b, depth + 1);
    }

    /** Calls back once the app on screen is no longer `before` (a key's animation has finished), or after `maxMs`. */
    void afterChange(String before, long minMs, long maxMs, Runnable done) {
        long start = System.currentTimeMillis();
        main.postDelayed(new Runnable() {
            @Override public void run() {
                long gone = System.currentTimeMillis() - start;
                if (gone >= maxMs || !before.equals(foregroundPackage())) main.postDelayed(done, 250);
                else main.postDelayed(this, 100);
            }
        }, minMs);
    }

    /** A picture of the screen, shrunk by PhoneControl.pictureScale, as base64 JPEG. Calls back with null when it cannot. */
    void screenshot(java.util.function.Consumer<String> done) {
        if (Build.VERSION.SDK_INT < 30) {
            done.accept(null);
            return;
        }
        Executor ex = main::post;
        takeScreenshot(Display.DEFAULT_DISPLAY, ex, new TakeScreenshotCallback() {
            @Override
            public void onSuccess(ScreenshotResult r) {
                try {
                    Bitmap hw = Bitmap.wrapHardwareBuffer(r.getHardwareBuffer(), r.getColorSpace());
                    Bitmap sw = hw.copy(Bitmap.Config.ARGB_8888, false);
                    float k = PhoneControl.pictureScale(sw.getWidth(), sw.getHeight());
                    int w = Math.round(sw.getWidth() * k), h = Math.round(sw.getHeight() * k);
                    Bitmap small = Bitmap.createScaledBitmap(sw, w, h, true);
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    small.compress(Bitmap.CompressFormat.JPEG, 60, out);
                    r.getHardwareBuffer().close();
                    done.accept(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                } catch (Exception e) {
                    done.accept(null);
                }
            }

            @Override
            public void onFailure(int code) {
                done.accept(null);
            }
        });
    }

    // ---- Acting ----

    void tap(int x, int y, boolean longPress, Runnable done) {
        Path p = new Path();
        p.moveTo(x, y);
        GestureDescription g = new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, longPress ? 700 : 60)).build();
        gesture(g, done);
    }

    /** Shows where voice control taps. */
    void dot(int x, int y) {
        dotX = x;
        dotY = y;
        dotAt = android.os.SystemClock.uptimeMillis();
        View b = border;
        if (b != null) b.postInvalidate();
    }

    /** Presses the thing itself, wherever it is. Android tells every window of a touch then too, as if a finger had done it. */
    boolean press(AccessibilityNodeInfo n, int action) {
        return n.performAction(action);
    }

    /** One tap for voice control, a long one or two. Comes back when Android has done it, so not for the main thread. False: a finger broke it off. */
    boolean touch(int x, int y, String how) {
        Path p = new Path();
        p.moveTo(x, y);
        GestureDescription.Builder b = new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, "long".equals(how) ? 700 : 40));
        if ("double".equals(how)) b.addStroke(new GestureDescription.StrokeDescription(p, 130, 40));
        return waits(b.build(), 800);
    }

    /** Pulls what is at that place up or down, for something that cannot be scrolled in another way. */
    boolean drag(int x, int y, boolean down) {
        int h = getResources().getDisplayMetrics().heightPixels;
        float from = down ? h * 0.7f : h * 0.35f, to = down ? h * 0.35f : h * 0.7f;
        Path p = new Path();
        p.moveTo(x, from);
        p.lineTo(x, to);
        return waits(new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, 320)).build(), 400);
    }

    private boolean waits(GestureDescription g, long ms) {
        java.util.concurrent.CountDownLatch over = new java.util.concurrent.CountDownLatch(1);
        boolean[] did = {false};
        struck = false;
        Own o = own = new Own(lasts(g));
        boolean sent = dispatchGesture(g, new GestureResultCallback() {
            @Override public void onCompleted(GestureDescription d) { did[0] = true; over(o, false); over.countDown(); }
            @Override public void onCancelled(GestureDescription d) { over(o, true); over.countDown(); }
        }, main);
        if (!sent) main.post(() -> over(o, true));
        try {
            return sent && over.await(ms + 2_000, java.util.concurrent.TimeUnit.MILLISECONDS) && did[0];
        } catch (InterruptedException e) {
            return false;
        }
    }

    void swipe(String direction, Runnable done) {
        int w = getResources().getDisplayMetrics().widthPixels, h = getResources().getDisplayMetrics().heightPixels;
        int cx = w / 2, cy = h / 2, dx = 0, dy = 0;
        switch (direction) {
            case "up": dy = -h / 3; break;
            case "down": dy = h / 3; break;
            case "left": dx = -w / 3; break;
            default: dx = w / 3;
        }
        Path p = new Path();
        p.moveTo(cx - dx / 2f, cy - dy / 2f);
        p.lineTo(cx + dx / 2f, cy + dy / 2f);
        gesture(new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, 350)).build(), done);
    }

    private void gesture(GestureDescription g, Runnable done) {
        Own o = own = new Own(lasts(g));
        boolean sent = dispatchGesture(g, new GestureResultCallback() {
            @Override public void onCompleted(GestureDescription d) { over(o, false); main.postDelayed(done, 600); }
            @Override public void onCancelled(GestureDescription d) { over(o, true); main.postDelayed(done, 300); }
        }, main);
        if (!sent) main.post(() -> over(o, true));
    }

    /** How long the finger of its last part is down. */
    private static long lasts(GestureDescription g) {
        return g.getStroke(g.getStrokeCount() - 1).getDuration();
    }
}
