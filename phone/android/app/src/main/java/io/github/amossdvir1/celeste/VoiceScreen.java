package io.github.amossdvir1.celeste;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Rect;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * What can be tapped or written in on the screen now, by name, for a person who controls this phone with their voice
 * (docs/plans/VOICE_CONTROL_PLAN.md, 7.2; the shape is PhoneScreen in src/shared/phone-hands.ts). Names only: what is written in a
 * field is not told, only that something is, and a password field is left out altogether.
 */
final class VoiceScreen {
    private static final int MOST = 200, MOST_NODES = 4000, NAME = 160, MORE = 80;

    static final class Thing {
        int id;
        String name, role;
        /** What else is in it: "Dark theme, font size" under "Display". Two rows can share their first line, and then this tells them apart. */
        String more = "";
        List<String> words = new ArrayList<>();
        final Rect at = new Rect();
        /** Null: it is neither a switch nor a tab. */
        Boolean on;
        boolean filled;
        AccessibilityNodeInfo node;
    }

    final int w, h;
    String pkg = "", app = "", shut;
    boolean dialog;
    final List<Thing> things = new ArrayList<>();
    /** The same for two screens that show the same. */
    String sign = "";
    int gen;

    private final Rect keyboard = new Rect();
    private int nodes;

    private VoiceScreen(int w, int h) {
        this.w = w;
        this.h = h;
    }

    static VoiceScreen read(CelesteAccessibilityService s) {
        DisplayMetrics m = new DisplayMetrics();
        s.getSystemService(android.hardware.display.DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
        VoiceScreen v = new VoiceScreen(m.widthPixels, m.heightPixels);
        AccessibilityNodeInfo root = s.front();
        v.pkg = root != null && root.getPackageName() != null ? root.getPackageName().toString() : "";
        v.shut = shut(s, v.pkg);
        if (v.shut == null && root != null) {
            v.app = nameOf(s, v.pkg);
            Rect all = new Rect();
            root.getBoundsInScreen(all);
            // A small window over the app: its OK is the yes to something.
            v.dialog = !all.isEmpty() && (all.width() < v.w * 0.96 && all.height() < v.h * 0.8);
            v.findKeyboard(s);
            v.walk(root, 0);
        }
        StringBuilder b = new StringBuilder(v.pkg).append('|').append(v.shut).append('|').append(v.dialog);
        for (Thing t : v.things) b.append('\n').append(t.role).append('|').append(t.name).append('|').append(still(t.more)).append('|').append(t.on).append('|').append(t.filled).append('|').append(t.at.toShortString());
        v.sign = b.toString();
        return v;
    }

    /** Why nothing of this app may be seen or touched, or null. */
    static String shut(Context ctx, String pkg) {
        if (ctx.getSystemService(KeyguardManager.class).isKeyguardLocked()) return "locked";
        if (ctx.getPackageName().equals(pkg)) return "celeste";
        return PhoneControl.never(ctx, pkg) ? "never" : null;
    }

    /** What the person calls it. */
    static String nameOf(Context ctx, String pkg) {
        PackageManager pm = ctx.getPackageManager();
        ResolveInfo home = pm.resolveActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY);
        if (home != null && home.activityInfo != null && home.activityInfo.packageName.equals(pkg)) return "Home screen";
        if ("com.android.systemui".equals(pkg)) return "Notifications and quick settings";
        try {
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    JSONObject json() throws JSONException {
        JSONArray all = new JSONArray();
        for (Thing t : things) {
            JSONObject o = new JSONObject().put("id", t.id).put("name", t.name).put("role", t.role)
                    .put("x", t.at.left).put("y", t.at.top).put("w", t.at.width()).put("h", t.at.height());
            if (!t.more.isEmpty()) o.put("more", t.more);
            if (t.on != null) o.put("on", t.on.booleanValue());
            if (t.filled) o.put("filled", true);
            all.put(o);
        }
        JSONObject o = new JSONObject().put("app", app).put("gen", gen).put("w", w).put("h", h).put("things", all);
        if (dialog) o.put("dialog", true);
        if (shut != null) o.put("shut", shut);
        return o;
    }

    Thing thing(int id) {
        return id >= 1 && id <= things.size() ? things.get(id - 1) : null;
    }

    /**
     * The one thing with this name, or of several the one nearest to where it was that says the same. Null when that is far away: then it is another
     * one. `more`: what else was in it, or null when that is not known any more.
     */
    Thing like(String name, String more, int x, int y) {
        Thing best = null;
        double least = 0;
        int count = 0;
        for (Thing t : things) if (t.name.equals(name)) count++;
        for (Thing t : things) {
            if (!t.name.equals(name) || (count > 1 && more != null && !still(more).equals(still(t.more)))) continue;
            double far = Math.hypot(t.at.centerX() - x, t.at.centerY() - y);
            if (best == null || far < least) {
                best = t;
                least = far;
            }
        }
        return count > 1 && least > h / 10.0 ? null : best;
    }

    /** Looks at one thing again. False: it is not there any more, or is called something else now. */
    static boolean again(Thing t) {
        if (!t.node.refresh() || !t.node.isVisibleToUser() || !t.node.isEnabled()) return false;
        Thing now = new Thing();
        if (!describe(t.node, now) || !now.name.equals(t.name) || !still(now.more).equals(still(t.more))) return false;
        t.node.getBoundsInScreen(t.at);
        t.filled = now.filled;
        t.on = now.on;
        return !t.at.isEmpty();
    }

    /** Without its numbers: a clock or a song that plays does not make it another thing. */
    private static String still(String s) {
        return s.replaceAll("\\d+", "0");
    }

    /**
     * Whether it has to be asked about first: by its name, or by a button's word somewhere in it, such as "Pay 30" in the row of a card. A mail that begins
     * with "Can you send me" is only read by a tap on it.
     */
    static boolean risky(Thing t) {
        if (PhoneControl.RISKY.matcher(t.name).find()) return true;
        for (String s : t.words) if (s.split(" ").length <= 4 && PhoneControl.RISKY.matcher(s).find()) return true;
        return false;
    }

    /** What a person has written in a field so far. The hint that a field shows while it is empty is not that. */
    static String written(AccessibilityNodeInfo n) {
        CharSequence t = n.getText();
        if (t == null || t.length() == 0) return "";
        if (Build.VERSION.SDK_INT >= 26 && (n.isShowingHintText() || (n.getHintText() != null && n.getHintText().toString().contentEquals(t)))) return "";
        return t.toString();
    }

    private void findKeyboard(CelesteAccessibilityService s) {
        for (AccessibilityWindowInfo win : s.getWindows()) {
            if (win.getType() != AccessibilityWindowInfo.TYPE_INPUT_METHOD) continue;
            Rect r = new Rect();
            win.getBoundsInScreen(r);
            // One that says it has the whole screen says nothing.
            if (r.height() < h * 0.7) keyboard.union(r);
        }
    }

    private static boolean acts(AccessibilityNodeInfo n) {
        return n.isClickable() || n.isEditable() || n.isLongClickable();
    }

    private void walk(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 60 || things.size() >= MOST || ++nodes > MOST_NODES || !n.isVisibleToUser()) return;
        if (acts(n) && n.isEnabled() && !n.isPassword()) add(n);
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), depth + 1);
    }

    private void add(AccessibilityNodeInfo n) {
        Thing t = new Thing();
        n.getBoundsInScreen(t.at);
        if (!t.at.intersect(0, 0, w, h) || t.at.width() < 4 || t.at.height() < 4) return;
        // Under the keyboard a tap would type a letter.
        if (keyboard.contains(t.at.centerX(), t.at.centerY())) return;
        if (!describe(n, t)) return;
        // What lies behind everything takes clicks too in many apps. Without words of its own it is nothing that anybody would ask for.
        if ((long) t.at.width() * t.at.height() > (long) w * h * 6 / 10 && own(n).isEmpty() && !n.isEditable()) return;
        t.node = n;
        t.id = things.size() + 1;
        things.add(t);
    }

    private static final class Inside {
        final List<String> words = new ArrayList<>();
        /** The first of them that is written there. A picture's description can come before it: "Profile picture". */
        int title = -1, length;
        AccessibilityNodeInfo check;
        int checks;
    }

    /** Its name, what it is, and how it is set. False: it has no name. */
    private static boolean describe(AccessibilityNodeInfo n, Thing t) {
        if (n.isEditable()) {
            t.role = "field";
            t.name = fieldName(n);
            t.filled = !written(n).isEmpty();
            return true;
        }
        Inside in = new Inside();
        String name = own(n);
        inside(n, in, 0);
        t.words = in.words;
        if (name.isEmpty() && !in.words.isEmpty()) {
            name = in.words.get(Math.max(0, in.title));
            StringBuilder more = new StringBuilder();
            for (int i = 0; i < in.words.size(); i++) if (i != Math.max(0, in.title)) more.append(more.length() > 0 ? ", " : "").append(in.words.get(i));
            t.more = more.length() > MORE ? more.substring(0, MORE) + "…" : more.toString();
        }
        if (name.isEmpty()) name = idWords(n);
        if (name.isEmpty()) return false;
        t.name = cut(name);
        // A row of the settings is one thing for a person: the row takes the tap, and the switch in it says how it is set.
        AccessibilityNodeInfo check = n.isCheckable() ? n : in.checks == 1 ? in.check : null;
        if (isTab(n)) {
            t.role = "tab";
            t.on = n.isSelected();
        } else if (check != null) {
            t.role = "switch";
            t.on = check.isChecked();
        } else t.role = n.getCollectionItemInfo() != null ? "list item" : "button";
        return true;
    }

    private static boolean isTab(AccessibilityNodeInfo n) {
        CharSequence role = n.getExtras().getCharSequence("AccessibilityNodeInfo.roleDescription"), cls = n.getClassName();
        return (role != null && "tab".equalsIgnoreCase(role.toString())) || (cls != null && (cls.toString().endsWith("$Tab") || cls.toString().endsWith(".Tab")));
    }

    private static String fieldName(AccessibilityNodeInfo n) {
        String name = Build.VERSION.SDK_INT >= 26 ? plain(n.getHintText()) : "";
        if (name.isEmpty()) name = plain(n.getContentDescription());
        if (name.isEmpty() && n.getLabeledBy() != null) name = own(n.getLabeledBy());
        if (name.isEmpty()) name = idWords(n);
        return cut(name.isEmpty() ? "text field" : name);
    }

    /** The words on it that belong to nothing else in it that can be tapped. */
    private static void inside(AccessibilityNodeInfo n, Inside in, int depth) {
        if (depth > 8 || in.length > NAME) return;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c == null || !c.isVisibleToUser() || c.isPassword() || acts(c)) continue;
            if (c.isCheckable()) {
                in.check = c;
                in.checks++;
            }
            String own = own(c);
            if (!own.isEmpty() && !in.words.contains(own)) {
                if (in.title < 0 && !plain(c.getText()).isEmpty()) in.title = in.words.size();
                in.words.add(own);
                in.length += own.length();
            }
            inside(c, in, depth + 1);
        }
    }

    private static String own(AccessibilityNodeInfo n) {
        String said = plain(n.getContentDescription());
        return said.isEmpty() ? plain(n.getText()) : said;
    }

    /** A picture without a word still has a name in the app's code: "com.app:id/btn_voice_search". */
    private static String idWords(AccessibilityNodeInfo n) {
        String id = n.getViewIdResourceName();
        if (id == null) return "";
        return plain(id.substring(id.lastIndexOf('/') + 1).replaceAll("([a-z])([A-Z])", "$1 $2").replaceAll("[_.\\-]+", " ").replaceAll("(?i)\\b(btn|iv|img|ib|tv|view|layout|container|id)\\b", " "));
    }

    private static String plain(CharSequence s) {
        return s == null ? "" : s.toString().replaceAll("\\s+", " ").trim();
    }

    private static String cut(String s) {
        return s.length() > NAME ? s.substring(0, NAME) : s;
    }
}
