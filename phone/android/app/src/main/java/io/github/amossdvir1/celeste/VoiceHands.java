package io.github.amossdvir1.celeste;

import android.accessibilityservice.AccessibilityService;
import android.app.AlarmManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Rect;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.AlarmClock;
import android.provider.Settings;
import android.util.Log;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The phone's side of voice control of a phone (docs/plans/VOICE_CONTROL_PLAN.md, 7.2; src/shared/phone-hands.ts says what goes to and fro). It asks the
 * computer what to do, does it, waits until the screen stands still, and brings that along when it asks again. It keeps the rules of phone control
 * itself, whatever it is told: nothing while locked, nothing in the apps that Celeste never touches, no password fields, never Celeste's own Stop, no
 * word like Send or Pay without the person's yes, and nothing more once they have touched the screen, until they ask for something new.
 */
final class VoiceHands {
    static volatile VoiceHands live;
    /** So long the computer may be gone. The question itself waits there for 20 seconds. */
    private static final long LOST_MS = 45_000;
    /** With nothing new on the screen for so long, it stands still. */
    private static final long QUIET_MS = 100;
    /** So much of an app is read in one go. The computer takes a phone that is silent for 20 seconds for lost. */
    private static final int MOST_PAGES = 12;
    private static final long READS_MS = 12_000;
    /** So long a new window slides into its place, and a finger would hit something else or nothing. */
    private static final long SLIDES_MS = 450;

    private final Context ctx;
    private final PhoneLine line;
    final String go;
    private volatile boolean closed, touched;
    /** When the last thing on the screen changed. */
    private volatile long changedAt;
    /** When another window came. */
    private volatile long windowAt;
    /** Of apps that were opened, and showed a part with another package: which one. */
    private final Map<String, String> parts = new ConcurrentHashMap<>();
    private int last, gens;
    private JSONObject done;
    private VoiceScreen screen, before;
    /** When it has to stop reading. */
    private long readBy;
    /** How many screens it has gone while reading. */
    private float far;
    /** For the log, in numbers only: what the last thing that was done met with. */
    private String met = "";
    /** What stands under the icons of all apps. Android takes seconds to look that up the first time, so it is done before anybody asks. */
    private static volatile Map<String, String> labels = new ConcurrentHashMap<>();

    private VoiceHands(Context ctx, PhoneLine line, String go) {
        this.ctx = ctx;
        this.line = line;
        this.go = go;
    }

    static void start(Context ctx, PhoneLine line, String go) {
        VoiceHands h = new VoiceHands(ctx, line, go);
        live = h;
        new Thread(h::run, "celeste-voice").start();
        new Thread(() -> learn(ctx.getPackageManager()), "celeste-voice-apps").start();
    }

    /** It ended on this phone: the computer is told at once, whatever it is waiting for. */
    static void end(String why) {
        VoiceHands h = live;
        live = null;
        if (h == null || h.closed) return;
        h.closed = true;
        new Thread(() -> {
            for (int i = 0; i < 3; i++) {
                try {
                    h.line.call("phone.hands", new JSONArray().put(new JSONObject().put("go", h.go).put("last", h.last).put("over", why)));
                    return;
                } catch (Exception e) {
                    // It finds out by itself when nobody asks any more.
                    SystemClock.sleep(500);
                }
            }
        }, "celeste-voice-end").start();
    }

    /** The person touched the screen: nothing more is done of what they asked for. */
    static void touched() {
        VoiceHands h = live;
        if (h != null) h.touched = true;
    }

    /** Something on the screen changed. */
    static void changed(int type) {
        VoiceHands h = live;
        if (h == null) return;
        h.changedAt = SystemClock.uptimeMillis();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) h.windowAt = h.changedAt;
    }

    private void run() {
        long heard = SystemClock.uptimeMillis();
        while (!closed) {
            JSONObject next;
            try {
                JSONObject ask = new JSONObject().put("go", go).put("last", last);
                if (done != null) ask.put("done", done);
                next = line.call("phone.hands", new JSONArray().put(ask)).optJSONObject("result");
                heard = SystemClock.uptimeMillis();
            } catch (Exception e) {
                if (closed) return;
                if (SystemClock.uptimeMillis() - heard > LOST_MS) {
                    PhoneControl.end(ctx, "The line to the computer was lost, so voice control ended.");
                    return;
                }
                SystemClock.sleep(400);
                continue;
            }
            if (closed) return;
            // Nothing yet.
            if (next == null) continue;
            if (next.optBoolean("over")) {
                closed = true;
                PhoneControl.end(ctx, next.optString("why", "It was ended at the computer."));
                return;
            }
            // That is done already, and only the answer got lost.
            if (next.optInt("n") == last) continue;
            JSONObject deed = next.optJSONObject("deed");
            if (next.optBoolean("fresh")) touched = false;
            long began = SystemClock.uptimeMillis();
            met = "";
            try {
                done = deed == null ? no("failed") : does(deed);
            } catch (Exception e) {
                Log.w("CelesteVoice", "It did not work: " + e.getClass().getSimpleName());
                done = failed();
            }
            last = next.optInt("n");
            // Never what it was about.
            if (deed != null) Log.i("CelesteVoice", deed.optString("do") + (done.optBoolean("ok") ? " " : " " + done.optString("why") + " ") + (SystemClock.uptimeMillis() - began) + " ms" + met);
        }
    }

    private static JSONObject failed() {
        try {
            return new JSONObject().put("ok", false).put("why", "failed");
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private JSONObject no(String why) throws JSONException {
        JSONObject o = new JSONObject().put("ok", false).put("why", why);
        CelesteAccessibilityService s = CelesteAccessibilityService.live;
        if (s != null) o.put("screen", see(s).json());
        return o;
    }

    private JSONObject yes() throws JSONException {
        return new JSONObject().put("ok", true).put("screen", screen.json());
    }

    /** What is on the screen now. It gets another number only when it is another one. */
    private VoiceScreen see(CelesteAccessibilityService s) {
        VoiceScreen now = VoiceScreen.read(s);
        if (screen != null && screen.sign.equals(now.sign)) now.gen = screen.gen;
        else {
            now.gen = ++gens;
            before = screen;
        }
        return screen = now;
    }

    private JSONObject does(JSONObject d) throws JSONException {
        CelesteAccessibilityService s = CelesteAccessibilityService.live;
        if (s == null || closed) return failed();
        String what = d.optString("do");
        if ("look".equals(what)) {
            int than = d.optInt("than", -1);
            long until = SystemClock.uptimeMillis() + Math.min(d.optLong("wait"), 2_000);
            int old = screen == null ? -1 : screen.gen;
            while (see(s).gen == than && SystemClock.uptimeMillis() < until && !closed) SystemClock.sleep(60);
            // While an app starts there is nothing of it either.
            for (int i = 0; i < 8 && screen.hidden && screen.gen != old && !closed; i++) {
                SystemClock.sleep(75);
                see(s);
            }
            return yes();
        }
        if (touched) return no("touched");
        if (!PhoneControl.acts()) return failed();
        String shut = VoiceScreen.shut(ctx, s.foregroundPackage());
        if ("locked".equals(shut)) return no(shut);
        switch (what) {
            case "tap": return shut != null ? no(shut) : tap(s, d);
            case "write": return shut != null ? no(shut) : write(s, d);
            case "scroll": return shut != null ? no(shut) : scroll(s, d);
            case "read": return shut != null ? no(shut) : read(s, d);
            // The way out of an app that is never touched, and into another one.
            case "key": return key(s, d.optString("key"), Math.max(1, Math.min(20, d.optInt("times", 1))));
            case "app": return d.optBoolean("list") ? no("missing").put("apps", apps(ctx.getPackageManager())) : app(s, d.optString("name"));
            case "site": return site(s, d.optString("url"));
            case "device": return device(s, d);
            default: return no("failed");
        }
    }

    // ---- Finding it again ----

    /** The thing that is meant, where it is now. Null when it is not there any more, whatever has its place. */
    private VoiceScreen.Thing find(CelesteAccessibilityService s, JSONObject d) {
        int gen = d.optInt("gen");
        String name = d.optString("name");
        VoiceScreen from = screen != null && screen.gen == gen ? screen : before != null && before.gen == gen ? before : null;
        VoiceScreen.Thing t = from == null ? null : from.thing(d.optInt("id"));
        if (t != null && t.name.equals(name) && VoiceScreen.again(t)) {
            // It may still be on its way to its place.
            Rect was = new Rect(t.at);
            for (int i = 0; i < 8 && SystemClock.uptimeMillis() - changedAt < 600; i++) {
                SystemClock.sleep(40);
                if (!VoiceScreen.again(t)) return null;
                if (t.at.equals(was)) break;
                was.set(t.at);
            }
            return t;
        }
        return see(s).like(name, t == null || !t.name.equals(name) ? null : t.more, d.optInt("x"), d.optInt("y"));
    }

    private static boolean risky(String words) {
        return PhoneControl.RISKY.matcher(words).find();
    }

    // ---- Doing it ----

    private JSONObject tap(CelesteAccessibilityService s, JSONObject d) throws JSONException {
        VoiceScreen.Thing t0 = screen != null && screen.gen == d.optInt("gen") ? screen.thing(d.optInt("id")) : null;
        Rect old = t0 == null ? null : new Rect(t0.at);
        VoiceScreen.Thing t = find(s, d);
        if (t == null) return no("stale");
        // Beside what else is in it, which the computer has worked out, and moved along with it.
        int x = t.at.centerX(), y = t.at.centerY();
        if (old != null && old.width() == t.at.width() && old.height() == t.at.height()) {
            x = Math.max(t.at.left, Math.min(t.at.right - 1, d.optInt("x") + t.at.left - old.left));
            y = Math.max(t.at.top, Math.min(t.at.bottom - 1, d.optInt("y") + t.at.top - old.top));
        }
        if (!d.optBoolean("asked")) {
            String under = s.labelAt(x, y);
            // The whole row again tells nothing new, but something of its own that lies there does.
            if (under.equals(CelesteAccessibilityService.labelOf(t.node))) under = "";
            if (VoiceScreen.risky(t) || risky(under)) return no("ask").put("name", VoiceScreen.risky(t) ? t.name : under);
        }
        String how = d.optString("how");
        long mark = SystemClock.uptimeMillis();
        s.dot(x, y);
        boolean ok;
        // Celeste's own Stop is there: the tap goes to the thing itself, and the pill stays where the person looks for it. The same while a new
        // window is still on its way to its place, and while their finger is on the bar.
        if (s.onStop(x, y) || (how.isEmpty() && (s.held() || mark - windowAt < SLIDES_MS) && t.node.isClickable())) ok = s.press(t.node, "long".equals(how) ? AccessibilityNodeInfo.ACTION_LONG_CLICK : AccessibilityNodeInfo.ACTION_CLICK);
        else {
            free(s);
            ok = s.touch(x, y, how);
            boolean again = !ok && !"double".equals(how) && brokenOff(t);
            if (again) {
                mark = SystemClock.uptimeMillis();
                if (how.isEmpty() && t.node.isClickable()) ok = s.press(t.node, AccessibilityNodeInfo.ACTION_CLICK);
                else {
                    free(s);
                    ok = !touched && s.touch(x, y, how);
                }
            }
            // It hit the bar, or not one thing has happened since: the finger hit nothing. What they were asked about is done once at most.
            else if (ok && how.isEmpty() && t.node.isClickable()) {
                settle(s, mark, 350, 1_800);
                boolean missed = s.struck() || (!d.optBoolean("asked") && changedAt < mark);
                if (!missed || touched || !VoiceScreen.again(t)) return yes();
                mark = SystemClock.uptimeMillis();
                s.press(t.node, AccessibilityNodeInfo.ACTION_CLICK);
            } else if (ok && s.struck()) ok = "long".equals(how) && s.press(t.node, AccessibilityNodeInfo.ACTION_LONG_CLICK);
        }
        if (!ok) return no(touched ? "touched" : "failed");
        settle(s, mark, 350, 1_800);
        return yes();
    }

    /** Waits until their finger is off the bar, but not for ever. */
    private void free(CelesteAccessibilityService s) {
        for (long end = SystemClock.uptimeMillis() + 4_000; s.held() && !touched && !closed && SystemClock.uptimeMillis() < end; ) SystemClock.sleep(40);
    }

    /** A finger broke it off, so nothing was pressed. It is done again when that finger was on the bar and the thing is still there. */
    private boolean brokenOff(VoiceScreen.Thing t) {
        // The news of a touch somewhere else may still be on its way.
        SystemClock.sleep(120);
        return !touched && !closed && VoiceScreen.again(t);
    }

    private JSONObject write(CelesteAccessibilityService s, JSONObject d) throws JSONException {
        VoiceScreen.Thing t = find(s, d);
        if (t == null) return no("stale");
        AccessibilityNodeInfo n = t.node;
        if (n.isPassword()) return no("password");
        long mark = SystemClock.uptimeMillis();
        if (!n.isFocused()) {
            s.dot(t.at.centerX(), t.at.centerY());
            s.press(n, AccessibilityNodeInfo.ACTION_CLICK);
            n.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            // What looks like a field is often only the way to one: a tap opens the real one somewhere else.
            for (int i = 0; i < 20; i++) {
                SystemClock.sleep(50);
                if (n.refresh() && n.isFocused()) break;
                AccessibilityNodeInfo root = s.front(), other = root == null ? null : root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (other != null && other.isEditable() && !other.equals(n) && i >= 3) {
                    n = other;
                    break;
                }
            }
        }
        if (!n.refresh() || !n.isEditable()) return no("failed");
        if (n.isPassword()) return no("password");
        if (touched) return no("touched");
        String had = d.optBoolean("replace") ? "" : VoiceScreen.written(n);
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, had + (had.isEmpty() || Character.isWhitespace(had.charAt(had.length() - 1)) ? "" : " ") + d.optString("text"));
        if (!n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return no("failed");
        if (d.optBoolean("enter")) {
            settle(s, mark, 150, 500);
            mark = SystemClock.uptimeMillis();
            boolean sent = Build.VERSION.SDK_INT >= 30 && n.refresh() && n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
            if (!sent) return no("noenter");
            settle(s, mark, 1_500, 3_000);
        } else settle(s, mark, 200, 800);
        return yes();
    }

    private JSONObject scroll(CelesteAccessibilityService s, JSONObject d) throws JSONException {
        boolean down = d.optBoolean("down");
        int x = d.optInt("x"), y = d.optInt("y"), words = (screen == null ? see(s) : screen).words;
        long mark = SystemClock.uptimeMillis();
        // What they are looking for is often there already, only further up or down the page: then it goes there at once.
        String name = d.optString("name");
        VoiceScreen.Text.Row row = name.isEmpty() ? null : VoiceScreen.Text.read(s).named(name);
        if (row != null && show(row)) {
            settle(s, mark, 400, 1_500);
            return yes().put("moved", true).put("there", true);
        }
        if (!name.isEmpty() && !down && top(s, x, y)) {
            settle(s, mark, 50, 1_500);
            return yes().put("moved", true).put("top", true);
        }
        mark = SystemClock.uptimeMillis();
        AccessibilityNodeInfo n = scroller(s.front(), x, y, down, 0);
        boolean ok = n != null && n.performAction(goes(n, down));
        // Only looking for something: a pull at what does not scroll could move or open it.
        if (!ok && !d.optBoolean("looks")) {
            free(s);
            ok = !touched && s.drag(x, y, down);
        }
        if (!ok) return no(touched ? "touched" : "failed");
        settle(s, mark, 400, 1_500);
        return yes().put("moved", screen.words != words);
    }

    /**
     * Everything that is written in the app in front, to the end of it (sections 24 and 25 of the plan). What a list holds is often only text, and nothing
     * of that is among what can be tapped. What Android has ready is taken in one go. A list that makes its rows only when they come into sight is scrolled,
     * as a screen reader does it, so nothing can be pressed on the way.
     */
    private JSONObject read(CelesteAccessibilityService s, JSONObject d) throws JSONException {
        int x = d.optInt("x"), y = d.optInt("y"), back = Math.min(40, d.optInt("back")), went = 0;
        int most = Math.max(1, Math.min(MOST_PAGES, d.optInt("most", MOST_PAGES))), enough = d.optInt("enough", Integer.MAX_VALUE), letters = 0;
        boolean up = d.optBoolean("up");
        long until = readBy = SystemClock.uptimeMillis() + READS_MS;
        String pkg = s.foregroundPackage();
        if (back > 1 && top(s, x, y)) went = back;
        while (went < back && SystemClock.uptimeMillis() < until && !stopped(s, pkg) && up(s, x, y)) went++;
        // It can have jumped over many screens in one go.
        if (went > 0 && scroller(s.front(), x, y, false, 0) == null) went = back;
        VoiceScreen.Text now = still(s, 3_000);
        // An app in front always has something written in it. When there is nothing, Android has told of an older screen or of a page that is not there yet.
        int again = 0;
        for (long by = SystemClock.uptimeMillis() + 1_500; now.size() == 0 && SystemClock.uptimeMillis() < by && !stopped(s, pkg) && !(again > 1 && s.hidden()); again++) {
            s.forgetScreen();
            SystemClock.sleep(150);
            now = still(s, 1_000);
        }
        met = ", " + now.numbers() + (again > 0 ? ", " + again + " times again, " + s.getWindows().size() + " windows" + (s.hidden() ? ", hidden" : "") : "");
        boolean above = !up && now.end(false) == null && scroller(s.front(), x, y, false, 0) != null, more = false;
        JSONArray pages = new JSONArray();
        String had = "";
        far = 0;
        while (!stopped(s, pkg)) {
            // At the end of a page that was there as a whole, all of it is told again.
            String words = now.words();
            if (!words.equals(had)) {
                pages.put(now.json());
                letters += words.length();
            }
            had = words;
            if (pages.length() >= most || letters >= enough || SystemClock.uptimeMillis() > until) {
                more = scroller(s.front(), x, y, !up, 0) != null;
                break;
            }
            now = on(s, x, y, !up, now);
            if (now == null) break;
        }
        if (touched) return no("touched");
        String shut = VoiceScreen.shut(ctx, s.foregroundPackage());
        // Something else came to the front, such as a call: that is not what was asked about.
        if (shut != null || stopped(s, pkg)) return no(shut != null ? shut : "failed");
        see(s);
        return yes().put("pages", pages).put("more", more).put("above", above).put("back", went).put("went", Math.round(far));
    }

    private boolean stopped(CelesteAccessibilityService s, String pkg) {
        return closed || touched || !pkg.equals(s.foregroundPackage());
    }

    /** All the way back up in one go, where a list can do that. False: it cannot, or it did not get there. */
    private boolean top(CelesteAccessibilityService s, int x, int y) {
        AccessibilityNodeInfo n = scroller(s.front(), x, y, false, 0);
        AccessibilityNodeInfo.AccessibilityAction jump = AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_TO_POSITION;
        // The lists of Android itself only roll there, and that takes longer than going back screen by screen.
        if (n == null || n.getClassName() == null || n.getClassName().toString().startsWith("android.widget.") || !n.getActionList().contains(jump)) return false;
        Bundle first = new Bundle();
        first.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_ROW_INT, 0);
        first.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_COLUMN_INT, 0);
        long mark = SystemClock.uptimeMillis();
        if (!n.performAction(jump.getId(), first)) return false;
        calm(mark, 300, 1_000);
        return scroller(s.front(), x, y, false, 0) == null;
    }

    /** One screen back up. What is written there was read before or comes later, so it is not looked at: that is what takes long. False: nothing moved. */
    private boolean up(CelesteAccessibilityService s, int x, int y) {
        long mark = SystemClock.uptimeMillis();
        VoiceScreen.Text.Row first = VoiceScreen.Text.read(s).end(false);
        if (first != null && show(first)) {
            calm(mark, 300, 1_200);
            if (changedAt >= mark) return true;
        }
        mark = SystemClock.uptimeMillis();
        AccessibilityNodeInfo n = scroller(s.front(), x, y, false, 0);
        if (n == null || !n.performAction(goes(n, false))) return false;
        calm(mark, 600, 1_200);
        return changedAt >= mark;
    }

    /** Brings a row that is out of sight onto the screen, however far away it is. */
    private boolean show(VoiceScreen.Text.Row r) {
        return r.node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId());
    }

    /** Further on, by one screen or to the end of what is there already, once that stands still. Null: it was the end. */
    private VoiceScreen.Text on(CelesteAccessibilityService s, int x, int y, boolean down, VoiceScreen.Text was) {
        String sign = was.sign();
        // A list that fetches the next part when somebody comes to its end has nothing further for a moment.
        for (int i = 0; i < 2 && !closed && !touched; i++) {
            long mark = SystemClock.uptimeMillis();
            VoiceScreen.Text.Row end = i == 0 ? was.end(down) : null;
            int[] had = end == null ? null : end.around();
            if (end != null && show(end)) {
                calm(mark, 300, 1_200);
                // Only an edge without words can be left.
                for (int k = 0; k < 3; k++) {
                    AccessibilityNodeInfo n = scroller(s.front(), x, y, down, 0);
                    long then = SystemClock.uptimeMillis();
                    if (n == null || !n.performAction(goes(n, down))) break;
                    calm(then, 150, 800);
                }
                // All of it was there before, and nothing more has come: then it need not be looked through once more.
                if (Arrays.equals(had, end.around()) && scroller(s.front(), x, y, down, 0) == null && !VoiceScreen.Text.read(s, true).loads) {
                    far += Math.abs(down ? end.at.bottom - end.list.bottom : end.at.top - end.list.top) / (float) Math.max(1, end.list.height());
                    return null;
                }
                VoiceScreen.Text now = still(s, 1_500);
                if (!now.sign().equals(sign)) {
                    far += Math.abs(down ? end.at.bottom - end.list.bottom : end.at.top - end.list.top) / (float) Math.max(1, end.list.height());
                    return now;
                }
                mark = SystemClock.uptimeMillis();
            }
            AccessibilityNodeInfo n = scroller(s.front(), x, y, down, 0);
            if (n != null && n.performAction(goes(n, down))) {
                calm(mark, 300, 1_200);
                VoiceScreen.Text now = still(s, 1_500);
                if (!now.sign().equals(sign)) {
                    far++;
                    return now;
                }
            }
            if (i == 0 && !still(s, 2_500).loads && n == null) SystemClock.sleep(150);
        }
        return null;
    }

    /** What is written there, as soon as nothing on it says that it is still being fetched. */
    private VoiceScreen.Text still(CelesteAccessibilityService s, long most) {
        long until = Math.min(SystemClock.uptimeMillis() + most, readBy);
        VoiceScreen.Text t = VoiceScreen.Text.read(s);
        while (t.loads && SystemClock.uptimeMillis() < until && !closed && !touched) {
            SystemClock.sleep(120);
            t = VoiceScreen.Text.read(s);
        }
        return t;
    }

    /** Waits until something has moved and stands still. */
    private void calm(long mark, long first, long most) {
        for (long now = mark; now - mark < most && !closed && !touched; now = SystemClock.uptimeMillis()) {
            if (changedAt < mark ? now - mark >= first : now - changedAt >= QUIET_MS) return;
            SystemClock.sleep(20);
        }
    }

    /** The innermost thing at that place that scrolls up and down, and still has something that way. */
    private static AccessibilityNodeInfo scroller(AccessibilityNodeInfo n, int x, int y, boolean down, int depth) {
        if (n == null || depth > 40) return null;
        Rect r = new Rect();
        for (int i = n.getChildCount() - 1; i >= 0; i--) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c == null || !c.isVisibleToUser()) continue;
            c.getBoundsInScreen(r);
            if (!r.contains(x, y)) continue;
            AccessibilityNodeInfo found = scroller(c, x, y, down, depth + 1);
            if (found != null) return found;
        }
        return n.isScrollable() && goes(n, down) != 0 ? n : null;
    }

    /** What takes it further that way, or 0. A list often knows only forward and back, and that is sideways for a row of pictures. */
    static int goes(AccessibilityNodeInfo n, boolean down) {
        AccessibilityNodeInfo.AccessibilityAction way = down ? AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN : AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP;
        if (n.getActionList().contains(way)) return way.getId();
        AccessibilityNodeInfo.CollectionInfo list = n.getCollectionInfo();
        way = down ? AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD : AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD;
        return list != null && list.getRowCount() > 1 && n.getActionList().contains(way) ? way.getId() : 0;
    }

    private JSONObject key(CelesteAccessibilityService s, String key, int times) throws JSONException {
        AudioManager audio = ctx.getSystemService(AudioManager.class);
        int global = 0, media = 0, volume = 0;
        switch (key) {
            case "back": global = AccessibilityService.GLOBAL_ACTION_BACK; break;
            case "home": global = AccessibilityService.GLOBAL_ACTION_HOME; break;
            case "recents": global = AccessibilityService.GLOBAL_ACTION_RECENTS; break;
            case "notifications": global = AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS; break;
            case "playpause": media = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE; break;
            case "nexttrack": media = KeyEvent.KEYCODE_MEDIA_NEXT; break;
            case "previoustrack": media = KeyEvent.KEYCODE_MEDIA_PREVIOUS; break;
            case "volumeup": volume = AudioManager.ADJUST_RAISE; break;
            case "volumedown": volume = AudioManager.ADJUST_LOWER; break;
            case "mute": volume = AudioManager.ADJUST_TOGGLE_MUTE; break;
            default: return no("failed");
        }
        long mark = SystemClock.uptimeMillis();
        for (int i = 0; i < times && !closed && !touched; i++) {
            if (global != 0) {
                if (i > 0) SystemClock.sleep(300);
                mark = SystemClock.uptimeMillis();
                if (!s.performGlobalAction(global)) return no("failed");
            } else if (media != 0) {
                if (i > 0) SystemClock.sleep(150);
                audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, media));
                audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, media));
            } else audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, volume, i == times - 1 ? AudioManager.FLAG_SHOW_UI : 0);
        }
        if (global != 0) settle(s, mark, 700, 1_800);
        else see(s);
        return yes();
    }

    private JSONObject app(CelesteAccessibilityService s, String name) throws JSONException {
        PackageManager pm = ctx.getPackageManager();
        ResolveInfo app = named(pm, name);
        // It was only heard: the computer finds out which of these sounds like it. They stay there.
        if (app == null) return no("missing").put("apps", apps(pm));
        String pkg = app.activityInfo.packageName, label = label(pm, app);
        boolean own = pkg.equals(ctx.getPackageName());
        if (!own && PhoneControl.never(ctx, pkg)) return no("never").put("name", label);
        if (pkg.equals(s.foregroundPackage())) {
            see(s);
            return yes().put("name", label).put("same", true);
        }
        Intent open = pm.getLaunchIntentForPackage(pkg);
        if (open == null) return no("missing");
        String was = s.foregroundPackage();
        long mark = SystemClock.uptimeMillis();
        // A service that Android itself holds may open an app from behind another one.
        s.startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED));
        arrives(s, mark, pkg, was);
        return yes().put("name", label);
    }

    private JSONObject site(CelesteAccessibilityService s, String url) throws JSONException {
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) return no("failed");
        String was = s.foregroundPackage();
        long mark = SystemClock.uptimeMillis();
        s.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        arrives(s, mark, null, was);
        return yes();
    }

    /**
     * Waits for an app that was opened: until it is in front, shows something, and stands still. Null: whichever app takes it. `was`: what was in front
     * before.
     */
    private void arrives(CelesteAccessibilityService s, long mark, String pkg, String was) {
        long until = mark + 5_000;
        // An app opens where it was left, and that can be a part of it with a package of its own. When that part is in front already, nothing at all moves. It is
        // known from the last time, or comes from the same maker, but then this could also be another app that is slow to start.
        long part = pkg == null || was.isEmpty() || home(was) ? 0 : was.equals(parts.get(pkg)) ? 1_000 : ctx.getPackageManager().checkSignatures(pkg, was) == PackageManager.SIGNATURE_MATCH ? 2_000 : 0;
        String front = was;
        int first = s.frontWindow(), hides = -1;
        long since = 0;
        for (long now = SystemClock.uptimeMillis(); now < until && !closed; now = SystemClock.uptimeMillis()) {
            front = s.foregroundPackage();
            if (front.equals(pkg) || (!front.isEmpty() && !was.equals(front)) || (pkg == null && !front.isEmpty() && now - mark > 1_500)) break;
            if (part > 0 && !front.isEmpty() && windowAt < mark && now - mark > part) break;
            // Its window is there, and stays empty: Android hides this page, and will not show it later.
            int window = front.isEmpty() ? s.frontWindow() : -1;
            if (window != hides) {
                hides = window;
                since = now;
            }
            if (hides >= 0 && (hides != first || was.isEmpty()) && now - since > (hides != first ? 1_000 : 2_000)) break;
            SystemClock.sleep(40);
        }
        boolean hidden = front.isEmpty() && s.hidden();
        met = ", in front after " + (SystemClock.uptimeMillis() - mark) + (hidden ? " hidden" : front.equals(was) ? " the same" : "");
        // Some screens only tell something, and there is nothing to tap on them. A page can also be seen for a moment before its app marks it as sensitive.
        long there = SystemClock.uptimeMillis();
        do settle(s, mark, 300, 2_000);
        while (screen.things.isEmpty() && screen.shut == null && !(screen.hidden && (hidden || SystemClock.uptimeMillis() - there > 800)) && SystemClock.uptimeMillis() < until && !closed && !(SystemClock.uptimeMillis() - mark > 1_500 && VoiceScreen.Text.read(s, true).size() > 0));
        // Not the home screen or the app before, when it was only slow.
        if (pkg != null && !front.isEmpty() && !front.equals(pkg) && !front.equals(was) && !home(front) && screen.shut == null) parts.put(pkg, front);
    }

    private boolean home(String pkg) {
        return "Home screen".equals(VoiceScreen.nameOf(ctx, pkg));
    }

    /** What belongs to the phone itself, asked or done at once (src/shared/voice-device.ts and section 26 of the plan). Nothing of it needs a permission. */
    private JSONObject device(CelesteAccessibilityService s, JSONObject d) throws JSONException {
        JSONObject facts = new JSONObject();
        switch (d.optString("what")) {
            case "battery": {
                Intent is = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                int level = is == null ? -1 : is.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), of = is == null ? 0 : is.getIntExtra(BatteryManager.EXTRA_SCALE, 0);
                if (level < 0 || of <= 0) return no("failed");
                int state = is.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                facts.put("percent", Math.round(level * 100f / of)).put("charging", state == BatteryManager.BATTERY_STATUS_CHARGING);
                facts.put("saver", ctx.getSystemService(PowerManager.class).isPowerSaveMode());
                long full = Build.VERSION.SDK_INT >= 28 ? ctx.getSystemService(BatteryManager.class).computeChargeTimeRemaining() : -1;
                if (state == BatteryManager.BATTERY_STATUS_CHARGING && full > 0) facts.put("minutes", Math.round(full / 60_000f));
                break;
            }
            case "storage": {
                StatFs disk = new StatFs(Environment.getDataDirectory().getPath());
                facts.put("free", disk.getAvailableBytes()).put("total", disk.getTotalBytes());
                break;
            }
            case "time":
                facts.put("at", clock(System.currentTimeMillis()));
                break;
            case "volume": {
                AudioManager audio = ctx.getSystemService(AudioManager.class);
                int most = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (d.has("to")) audio.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(Math.max(0, Math.min(100, d.optInt("to"))) * most / 100f), AudioManager.FLAG_SHOW_UI);
                facts.put("volume", Math.round(audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / most)).put("muted", audio.isStreamMute(AudioManager.STREAM_MUSIC));
                break;
            }
            case "flashlight":
                if (!light(d.optBoolean("to"))) return no("missing");
                break;
            case "timer": {
                int length = d.optInt("to");
                if (length < 1 || length > 86_400) return no("failed");
                return clockApp(s, new Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, length), facts);
            }
            case "alarm": {
                if (!d.has("to")) {
                    AlarmManager.AlarmClockInfo next = ctx.getSystemService(AlarmManager.class).getNextAlarmClock();
                    if (next == null) facts.put("none", true);
                    else facts.put("at", clock(next.getTriggerTime()));
                    break;
                }
                String at = d.optString("to");
                if (!at.matches("([01]\\d|2[0-3]):[0-5]\\d")) return no("failed");
                return clockApp(s, new Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, Integer.parseInt(at.substring(0, 2))).putExtra(AlarmClock.EXTRA_MINUTES, Integer.parseInt(at.substring(3))), facts);
            }
            case "settings": {
                String page = PAGES.get(d.optString("to"));
                return page == null ? no("missing") : opens(s, new Intent(page), facts);
            }
            default: return no("missing");
        }
        see(s);
        return yes().put("facts", facts);
    }

    private static String clock(long at) {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.ROOT).format(new Date(at));
    }

    /** Where Android has these pages of its settings. */
    private static final Map<String, String> PAGES = new HashMap<>();

    static {
        PAGES.put("wifi", Settings.ACTION_WIFI_SETTINGS);
        PAGES.put("bluetooth", Settings.ACTION_BLUETOOTH_SETTINGS);
        PAGES.put("network", Settings.ACTION_WIRELESS_SETTINGS);
        PAGES.put("airplane", Settings.ACTION_AIRPLANE_MODE_SETTINGS);
        PAGES.put("display", Settings.ACTION_DISPLAY_SETTINGS);
        PAGES.put("sound", Settings.ACTION_SOUND_SETTINGS);
        PAGES.put("notifications", "android.settings.NOTIFICATION_SETTINGS");
        PAGES.put("battery", Intent.ACTION_POWER_USAGE_SUMMARY);
        PAGES.put("storage", Settings.ACTION_INTERNAL_STORAGE_SETTINGS);
        PAGES.put("apps", Settings.ACTION_APPLICATION_SETTINGS);
        PAGES.put("location", Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        PAGES.put("security", Settings.ACTION_SECURITY_SETTINGS);
        PAGES.put("privacy", Settings.ACTION_PRIVACY_SETTINGS);
        PAGES.put("accounts", Settings.ACTION_SYNC_SETTINGS);
        PAGES.put("date", Settings.ACTION_DATE_SETTINGS);
        PAGES.put("language", Settings.ACTION_LOCALE_SETTINGS);
        PAGES.put("keyboard", Settings.ACTION_INPUT_METHOD_SETTINGS);
        PAGES.put("accessibility", Settings.ACTION_ACCESSIBILITY_SETTINGS);
        PAGES.put("update", "android.settings.SYSTEM_UPDATE_SETTINGS");
        PAGES.put("about", Settings.ACTION_DEVICE_INFO_SETTINGS);
    }

    /** Opens a page that belongs to Android, and waits for it. */
    private JSONObject opens(CelesteAccessibilityService s, Intent page, JSONObject facts) throws JSONException {
        ResolveInfo app = ctx.getPackageManager().resolveActivity(page, PackageManager.MATCH_DEFAULT_ONLY);
        if (app == null || app.activityInfo == null) return no("missing");
        String pkg = app.activityInfo.packageName, was = s.foregroundPackage();
        if (PhoneControl.never(ctx, pkg)) return no("never");
        long mark = SystemClock.uptimeMillis();
        try {
            s.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
        } catch (ActivityNotFoundException | SecurityException e) {
            return no("missing");
        }
        // Another page of the app that is in front already: that takes a moment to begin.
        if (pkg.equals(was)) settle(s, mark, 900, 2_500);
        else arrives(s, mark, pkg, was);
        return yes().put("facts", facts);
    }

    /** Gives the clock app something to do. It does it without showing itself, where it can. */
    private JSONObject clockApp(CelesteAccessibilityService s, Intent what, JSONObject facts) throws JSONException {
        ResolveInfo app = ctx.getPackageManager().resolveActivity(what, PackageManager.MATCH_DEFAULT_ONLY);
        if (app == null || app.activityInfo == null) return no("missing");
        if (PhoneControl.never(ctx, app.activityInfo.packageName)) return no("never");
        long mark = SystemClock.uptimeMillis();
        try {
            s.startActivity(what.putExtra(AlarmClock.EXTRA_SKIP_UI, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException | SecurityException e) {
            return no("missing");
        }
        settle(s, mark, 600, 1_500);
        return yes().put("facts", facts);
    }

    private boolean light(boolean on) {
        CameraManager cameras = ctx.getSystemService(CameraManager.class);
        try {
            for (String id : cameras.getCameraIdList()) {
                CameraCharacteristics is = cameras.getCameraCharacteristics(id);
                Integer facing = is.get(CameraCharacteristics.LENS_FACING);
                if (!Boolean.TRUE.equals(is.get(CameraCharacteristics.FLASH_INFO_AVAILABLE)) || facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) continue;
                cameras.setTorchMode(id, on);
                return true;
            }
        } catch (CameraAccessException | IllegalArgumentException e) {
            // Another app has the camera.
        }
        return false;
    }

    /** An app by what stands under its icon: that name exactly, one that begins with it, or one that has all of it as whole words. */
    private static ResolveInfo named(PackageManager pm, String name) {
        String want = squeezed(name);
        if (want.isEmpty()) return null;
        ResolveInfo best = null;
        int rank = 0, length = 0;
        for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) {
            String label = squeezed(label(pm, r));
            if (label.isEmpty()) continue;
            int is = label.equals(want) || label.replace(" ", "").equals(want.replace(" ", "")) ? 4 : label.startsWith(want + " ") ? 3 : (" " + label + " ").contains(" " + want + " ") ? 2 : (" " + want + " ").contains(" " + label + " ") && label.length() > 3 ? 1 : 0;
            if (is > rank || (is == rank && is > 0 && label.length() < length)) {
                best = r;
                rank = is;
                length = label.length();
            }
        }
        return best;
    }

    /** An app can have got another name since the last time, so all of them are asked again each time. */
    private static void learn(PackageManager pm) {
        Map<String, String> now = new ConcurrentHashMap<>();
        for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) {
            now.put(r.activityInfo.packageName + '/' + r.activityInfo.name, r.loadLabel(pm).toString());
        }
        labels = now;
    }

    private static String label(PackageManager pm, ResolveInfo r) {
        return labels.computeIfAbsent(r.activityInfo.packageName + '/' + r.activityInfo.name, (k) -> r.loadLabel(pm).toString());
    }

    /** What stands under all icons, without the apps that Celeste never touches. */
    private JSONArray apps(PackageManager pm) {
        Set<String> names = new TreeSet<>();
        for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) {
            String pkg = r.activityInfo.packageName;
            if (pkg.equals(ctx.getPackageName()) || !PhoneControl.never(ctx, pkg)) names.add(label(pm, r));
        }
        return new JSONArray(names);
    }

    private static String squeezed(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]+", " ").trim();
    }

    /** Whether a new window is still on its way to its place. What is not on the screen yet would not be read, such as the switch at the end of a row. */
    private boolean slides(CelesteAccessibilityService s) {
        if (SystemClock.uptimeMillis() - windowAt > 1_000) return false;
        Rect was = new Rect(), is = new Rect();
        AccessibilityNodeInfo root = s.front();
        if (root == null) return false;
        root.getBoundsInScreen(was);
        SystemClock.sleep(35);
        root = s.front();
        if (root == null) return false;
        root.getBoundsInScreen(is);
        return !was.equals(is);
    }

    /**
     * Waits until what was done has shown on the screen and that stands still, and reads it. `first`: how long it may take to begin; many taps change
     * nothing at all. `most`: a film or a clock never stands still. Then what can be tapped has to be the same twice.
     */
    private void settle(CelesteAccessibilityService s, long mark, long first, long most) {
        int was = screen == null ? -1 : screen.gen;
        long read = SystemClock.uptimeMillis();
        while (!closed) {
            long now = SystemClock.uptimeMillis();
            if (now - mark >= most) break;
            if (changedAt < mark) {
                if (now - mark >= first) break;
            } else if (now - changedAt >= QUIET_MS && !slides(s)) break;
            else if (now - read >= 250) {
                int seen = screen == null ? -1 : screen.gen;
                see(s);
                read = SystemClock.uptimeMillis();
                if (screen.gen == seen && seen != was) return;
            }
            SystemClock.sleep(20);
        }
        see(s);
    }
}
