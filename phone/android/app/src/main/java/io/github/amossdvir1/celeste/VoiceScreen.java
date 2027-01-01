package io.github.amossdvir1.celeste;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * What can be tapped or written in on the screen now, by name, for a person who controls this phone with their voice
 * (docs/plans/VOICE_CONTROL_PLAN.md, 7.2; the shape is PhoneScreen in src/shared/phone-hands.ts). Names only: what is written in a
 * field is not told, only that something is, and a password field is left out altogether. Only when something has to be looked up in an app, all of its
 * text is read (Text, section 24), and never that of a password field either.
 */
final class VoiceScreen {
    private static final int MOST = 200, MOST_NODES = 4000, NAME = 160, MORE = 80, HAS = 60;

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
        /** The beginning of what is in a field, and whether it is one to search with, as the app calls it for itself in whatever language it is shown. */
        String has = "";
        boolean looks;
        AccessibilityNodeInfo node;
    }

    final int w, h;
    String pkg = "", app = "", kind = "", shut;
    /** An app is in front, and Android hides what is on its page. */
    boolean hidden;
    boolean dialog;
    final List<Thing> things = new ArrayList<>();
    /** The same for two screens that show the same. */
    String sign = "";
    /** The same for all that is written on it, also what cannot be tapped. */
    int words;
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
            v.kind = kindOf(s, v.pkg);
            Rect all = new Rect();
            root.getBoundsInScreen(all);
            // A small window over the app: its OK is the yes to something.
            v.dialog = !all.isEmpty() && (all.width() < v.w * 0.96 && all.height() < v.h * 0.8);
            v.findKeyboard(s);
            v.walk(root, 0);
        }
        v.hidden = v.shut == null && root == null && s.hidden();
        StringBuilder b = new StringBuilder(v.pkg).append('|').append(v.hidden ? s.frontWindow() : v.shut).append('|').append(v.dialog);
        for (Thing t : v.things) b.append('\n').append(t.role).append('|').append(t.name).append('|').append(still(t.more)).append('|').append(t.on).append('|').append(t.filled).append('|').append(t.looks ? t.has : "").append('|').append(t.at.toShortString());
        v.sign = b.toString();
        return v;
    }

    /** Why nothing of this app may be seen or touched, or null. */
    static String shut(Context ctx, String pkg) {
        if (ctx.getSystemService(KeyguardManager.class).isKeyguardLocked()) return "locked";
        if (ctx.getPackageName().equals(pkg)) return "celeste";
        return PhoneControl.never(ctx, pkg) ? "never" : null;
    }

    private static final Map<String, String> KINDS = new ConcurrentHashMap<>();

    /** Which kind of app it is, for what helps there (src/shared/voice-skills.ts), or "". Android knows it: whoever shows its settings or writes a mail. */
    static String kindOf(Context ctx, String pkg) {
        return KINDS.computeIfAbsent(pkg, (p) -> {
            PackageManager pm = ctx.getPackageManager();
            ResolveInfo settings = pm.resolveActivity(new Intent(android.provider.Settings.ACTION_SETTINGS), PackageManager.MATCH_DEFAULT_ONLY);
            if (settings != null && settings.activityInfo != null && p.equals(settings.activityInfo.packageName)) return "settings";
            for (Intent mail : new Intent[]{new Intent(Intent.ACTION_SENDTO, android.net.Uri.parse("mailto:")), new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_EMAIL)}) {
                if (!pm.queryIntentActivities(mail.setPackage(p), 0).isEmpty()) return "mail";
            }
            try {
                if (Build.VERSION.SDK_INT >= 26 && pm.getApplicationInfo(p, 0).category == android.content.pm.ApplicationInfo.CATEGORY_AUDIO) return "music";
            } catch (PackageManager.NameNotFoundException e) {
                return "";
            }
            return pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_MUSIC).setPackage(p), 0).isEmpty() ? "" : "music";
        });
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
            if (t.filled) o.put("filled", true).put("has", t.has);
            if (t.looks) o.put("looks", true);
            all.put(o);
        }
        JSONObject o = new JSONObject().put("app", app).put("gen", gen).put("w", w).put("h", h).put("things", all);
        if (dialog) o.put("dialog", true);
        if (!kind.isEmpty()) o.put("kind", kind);
        if (hidden) o.put("hidden", true);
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
        t.has = now.has;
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
        if (!n.isPassword()) words = words * 31 + own(n).hashCode();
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
            String has = written(n);
            t.filled = !has.isEmpty();
            t.has = has.length() > HAS ? has.substring(0, HAS) : has;
            String id = idWords(n).toLowerCase(java.util.Locale.ROOT);
            t.looks = id.matches("(?s).*\\b(search|query|filter)\\b.*") && !id.matches("(?s).*\\b(url|address|omnibox|location)\\b.*");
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

    /**
     * Everything that is written in the app in front, row by row from top to bottom (PhoneLine in src/shared/phone-hands.ts): on the screen, and in a page
     * that scrolls also what lies above and below. Android has much of that ready, and nothing has to move for it.
     */
    static final class Text {
        private static final int MOST_LINES = 900, MOST_LETTERS = 1000, MOST_ALL = 40_000;
        private static final long MOST_MS = 2_500;

        static final class Row {
            final StringBuilder t = new StringBuilder();
            final Rect at = new Rect();
            /** What it all belongs to, or 0: then what stands at the same height is one row. */
            int of;
            /** Where it can be scrolled, or null. */
            Rect list;
            /** The first thing in it that says something. */
            AccessibilityNodeInfo node;

            /** Below what can be seen of its list, or above it. */
            boolean under() {
                return list != null && at.top >= list.bottom;
            }

            boolean over() {
                return list != null && at.bottom <= list.top;
            }

            /** How much there is in all that it is a part of: when the page gets longer at this end, one of those has more. */
            int[] around() {
                int[] all = new int[40];
                AccessibilityNodeInfo p = node.getParent();
                for (int i = 0; i < all.length && p != null; i++, p = p.getParent()) all[i] = p.refresh() ? p.getChildCount() : -1;
                return all;
            }
        }

        private final List<Row> rows = new ArrayList<>();
        private final int h;
        private int nodes, groups, letters;
        private boolean light;
        private final long until = android.os.SystemClock.uptimeMillis() + MOST_MS;
        /** Something turns there: what is written comes in a moment. */
        boolean loads;

        private Text(int h) {
            this.h = h;
        }

        static Text read(CelesteAccessibilityService s) {
            return read(s, false);
        }

        /** `light`: only what is on the screen now. */
        static Text read(CelesteAccessibilityService s, boolean light) {
            DisplayMetrics m = new DisplayMetrics();
            s.getSystemService(android.hardware.display.DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
            Text t = new Text(m.heightPixels);
            t.light = light;
            Rect all = new Rect(0, 0, m.widthPixels, m.heightPixels);
            AccessibilityNodeInfo front = s.front();
            t.walk(front, 0, 0, "", null, new Rect(all));
            // The window that counts as the one in front can be an empty one. Then it is in another window of that same app, and never in one of another app.
            if (t.rows.isEmpty() && !light && front != null) for (AccessibilityNodeInfo r : s.behind()) {
                if (r.equals(front) || !String.valueOf(r.getPackageName()).contentEquals(String.valueOf(front.getPackageName()))) continue;
                t.walk(r, 0, 0, "", null, new Rect(all));
                if (!t.rows.isEmpty()) break;
            }
            // A title stands before the list and a bar with tabs after it, however long the list is.
            Rect list = null;
            for (Row r : t.rows) if (r.list != null && (list == null || r.list.height() > list.height())) list = r.list;
            Rect main = list;
            Collections.sort(t.rows, (a, b) -> {
                int p = part(a, main), q = part(b, main);
                return p != q ? p - q : a.at.top != b.at.top ? Integer.compare(a.at.top, b.at.top) : Integer.compare(a.at.left, b.at.left);
            });
            return t;
        }

        private static int part(Row r, Rect list) {
            return list == null || list.equals(r.list) ? 1 : r.at.centerY() < list.centerY() ? 0 : 2;
        }

        int size() {
            return rows.size();
        }

        /** For the log: numbers only. */
        String numbers() {
            return rows.size() + " rows of " + nodes;
        }

        /** The last row that is out of sight that way, or null. */
        Row end(boolean down) {
            Row far = null;
            for (Row r : rows) if (down ? r.under() && (far == null || r.at.top >= far.at.top) : r.over() && (far == null || r.at.top < far.at.top)) far = r;
            return far;
        }

        /** A row out of sight that is called that, or null. */
        Row named(String name) {
            String want = squeezed(name);
            Row begins = null;
            for (Row r : rows) {
                if (want.isEmpty() || (!r.under() && !r.over())) continue;
                String all = squeezed(r.t.toString());
                if (all.equals(want)) return r;
                for (String part : r.t.toString().split(" · ")) if (squeezed(part).equals(want)) return r;
                if (begins == null && all.startsWith(want + " ")) begins = r;
            }
            return begins;
        }

        private static String squeezed(String s) {
            return s.toLowerCase(java.util.Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]+", " ").trim();
        }

        /** What is written, wherever it stands. */
        String words() {
            StringBuilder b = new StringBuilder();
            for (Row r : rows) b.append(r.t).append('\n');
            return b.toString();
        }

        JSONArray json() throws JSONException {
            JSONArray all = new JSONArray();
            for (Row r : rows) all.put(new JSONObject().put("t", r.t.toString()).put("y", r.at.top));
            return all;
        }

        /** Two screens that say the same at the same places. */
        String sign() {
            StringBuilder b = new StringBuilder();
            for (Row r : rows) b.append(r.at.top).append('|').append(r.t).append('\n');
            return b.toString();
        }

        /** `of`: the row that it is in. `told`: what was said of all of it already, by something around it. `list`: what can be seen of the page it is in. `part`: the part of the screen that is left for it. */
        private void walk(AccessibilityNodeInfo n, int depth, int of, String told, Rect list, Rect part) {
            if (n == null || depth > 60 || rows.size() >= MOST_LINES || letters > MOST_ALL || ++nodes > MOST_NODES || n.isPassword()) return;
            if ((nodes & 63) == 0 && android.os.SystemClock.uptimeMillis() > until) return;
            boolean seen = n.isVisibleToUser(), scrolls = seen && n.isScrollable() && updown(n);
            Rect at = seen || (list != null && !light) ? place(n, list) : null;
            // What is not to be seen for another reason than that the page is long, such as the next picture of a row of them.
            if (at == null || (!seen && at.top < list.bottom && at.bottom > list.top)) return;
            // What can be tapped as one, and an entry of a list, is one row. A card that fills half the screen holds many.
            if ((acts(n) || n.getCollectionItemInfo() != null) && at.height() > 0 && at.height() < h / 4) of = ++groups;
            CharSequence kind = n.getClassName();
            if (seen && kind != null && kind.toString().endsWith("ProgressBar") && n.getRangeInfo() == null) loads = true;
            String words;
            if (n.isEditable()) {
                String has = written(n), name = fieldName(n);
                words = has.isEmpty() ? name : name + ": " + plain(has);
            } else words = own(n);
            if (n.isCheckable()) words = (words + (n.isChecked() ? " (on)" : " (off)")).trim();
            // A web page is called what its tab is called, and that is no part of it.
            if (!words.isEmpty() && !scrolls && at.height() > 0 && at.width() > 0 && !told.contains(words)) {
                add(words, at, of, list, n);
                told = told.isEmpty() ? words : told + "\n" + words;
            }
            // It can say how large all of it is, and what counts is what the screen has of it.
            Rect rest = new Rect(part);
            if (seen && !rest.intersect(at)) rest = part;
            if (scrolls) list = rest;
            int before = rows.size();
            for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), depth + 1, of, told, list, rest);
            // A site that has not come yet, and does not say so.
            if (seen && rows.size() == before && kind != null && kind.toString().endsWith("WebView")) loads = true;
        }

        /** Whether it scrolls up and down: a row of pictures goes sideways, and what is not to be seen of it stays out. */
        private static boolean updown(AccessibilityNodeInfo n) {
            return VoiceHands.goes(n, true) != 0 || VoiceHands.goes(n, false) != 0;
        }

        /** Where all of it is, also when only a part or nothing of it can be seen. Null: beside the screen. */
        private static Rect place(AccessibilityNodeInfo n, Rect list) {
            Rect at = new Rect();
            n.getBoundsInScreen(at);
            if (list == null) return at;
            // A web page says it by itself.
            Bundle more = n.getExtras();
            if (more.containsKey("AccessibilityNodeInfo.unclippedTop") && more.containsKey("AccessibilityNodeInfo.unclippedBottom")) {
                at.top = more.getInt("AccessibilityNodeInfo.unclippedTop");
                at.bottom = more.getInt("AccessibilityNodeInfo.unclippedBottom");
                return at.width() > 0 ? at : null;
            }
            if (at.left >= at.right) return null;
            // Android cuts it off where the list ends, so one of its two edges is the true one.
            Rect all = new Rect();
            n.getBoundsInParent(all);
            if (at.top >= list.bottom || (at.bottom >= list.bottom && at.top > list.top)) at.bottom = at.top + Math.max(all.height(), 1);
            else if (at.bottom <= list.top || at.top <= list.top) at.top = at.bottom - Math.max(all.height(), 1);
            return at;
        }

        private void add(String words, Rect at, int of, Rect list, AccessibilityNodeInfo n) {
            Row row = null;
            for (int i = rows.size() - 1; i >= 0 && row == null; i--) {
                Row r = rows.get(i);
                if (of != 0 ? r.of == of : r.of == 0 && Math.abs(r.at.centerY() - at.centerY()) * 2 < Math.min(r.at.height(), at.height())) row = r;
            }
            if (row == null) {
                rows.add(row = new Row());
                row.of = of;
                row.at.set(at);
                row.list = list;
                row.node = n;
            } else if (row.t.length() + words.length() > MOST_LETTERS) return;
            letters += Math.min(words.length(), MOST_LETTERS);
            // A page in columns can be read from the right to the left.
            if (row.t.length() > 0 && of == 0 && at.right <= row.at.left) row.t.insert(0, words + " · ");
            else row.t.append(row.t.length() > 0 ? " · " : "").append(words.length() > MOST_LETTERS ? words.substring(0, MOST_LETTERS) : words);
            row.at.union(at);
        }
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
