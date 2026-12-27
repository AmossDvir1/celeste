package io.github.amossdvir1.celeste;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Rect;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Locale;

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
    private int last, gens;
    private JSONObject done;
    private VoiceScreen screen, before;

    private VoiceHands(Context ctx, PhoneLine line, String go) {
        this.ctx = ctx;
        this.line = line;
        this.go = go;
    }

    static void start(Context ctx, PhoneLine line, String go) {
        VoiceHands h = new VoiceHands(ctx, line, go);
        live = h;
        new Thread(h::run, "celeste-voice").start();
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
            try {
                done = deed == null ? no("failed") : does(deed);
            } catch (Exception e) {
                Log.w("CelesteVoice", "It did not work: " + e.getClass().getSimpleName());
                done = failed();
            }
            last = next.optInt("n");
            // Never what it was about.
            if (deed != null) Log.i("CelesteVoice", deed.optString("do") + (done.optBoolean("ok") ? " " : " " + done.optString("why") + " ") + (SystemClock.uptimeMillis() - began) + " ms");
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
            while (see(s).gen == than && SystemClock.uptimeMillis() < until && !closed) SystemClock.sleep(60);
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
            // The way out of an app that is never touched, and into another one.
            case "key": return key(s, d.optString("key"), Math.max(1, Math.min(20, d.optInt("times", 1))));
            case "app": return app(s, d.optString("name"));
            case "site": return site(s, d.optString("url"));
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
        int x = d.optInt("x"), y = d.optInt("y");
        long mark = SystemClock.uptimeMillis();
        AccessibilityNodeInfo n = scroller(s.front(), x, y, down, 0);
        boolean ok = n != null && n.performAction(goes(n, down));
        // Only looking for something: a pull at what does not scroll could move or open it.
        if (!ok && !d.optBoolean("looks")) {
            free(s);
            ok = !touched && s.drag(x, y, down);
        }
        if (!ok) return no(touched ? "touched" : "failed");
        settle(s, mark, 400, 1_500);
        return yes();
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
    private static int goes(AccessibilityNodeInfo n, boolean down) {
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
        if (app == null) return no("missing");
        String pkg = app.activityInfo.packageName, label = app.loadLabel(pm).toString();
        boolean own = pkg.equals(ctx.getPackageName());
        if (!own && PhoneControl.never(ctx, pkg)) return no("never").put("name", label);
        if (pkg.equals(s.foregroundPackage())) {
            see(s);
            return yes().put("name", label).put("same", true);
        }
        Intent open = pm.getLaunchIntentForPackage(pkg);
        if (open == null) return no("missing");
        long mark = SystemClock.uptimeMillis();
        // A service that Android itself holds may open an app from behind another one.
        s.startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED));
        arrives(s, mark, pkg);
        return yes().put("name", label);
    }

    private JSONObject site(CelesteAccessibilityService s, String url) throws JSONException {
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) return no("failed");
        long mark = SystemClock.uptimeMillis();
        s.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        arrives(s, mark, null);
        return yes();
    }

    /** Waits for an app that was opened: until it is in front, shows something to tap, and stands still. Null: whichever app takes it. */
    private void arrives(CelesteAccessibilityService s, long mark, String pkg) {
        long until = mark + 5_000;
        String was = s.foregroundPackage();
        while (SystemClock.uptimeMillis() < until && !closed) {
            String front = s.foregroundPackage();
            // An app opens where it was left, and that can be a part of it with a package of its own.
            if (front.equals(pkg) || (!front.isEmpty() && (!was.equals(front) || (pkg == null && SystemClock.uptimeMillis() - mark > 1_500)))) break;
            SystemClock.sleep(40);
        }
        do settle(s, mark, 300, 2_000);
        while (screen.things.isEmpty() && screen.shut == null && SystemClock.uptimeMillis() < until && !closed);
    }

    /** An app by what stands under its icon: that name exactly, one that begins with it, or one that has all of it as whole words. */
    private static ResolveInfo named(PackageManager pm, String name) {
        String want = squeezed(name);
        if (want.isEmpty()) return null;
        ResolveInfo best = null;
        int rank = 0, length = 0;
        for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) {
            String label = squeezed(r.loadLabel(pm).toString());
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
