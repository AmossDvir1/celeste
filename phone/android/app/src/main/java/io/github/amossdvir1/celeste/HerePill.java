package io.github.amossdvir1.celeste;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.SystemClock;
import android.text.InputFilter;
import android.text.InputType;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.style.RelativeSizeSpan;
import android.view.ContextThemeWrapper;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * Celeste's bar over any app, while the person controls this phone from the phone itself (Here.java): its star, Talk, Write and Stop, and under them what
 * it does or asks. The buttons never move: what is said grows downwards. It has the keyboard only while something is written in it, so the app behind it
 * is used as always. The star, and the words, are where a finger can pull it up or down.
 */
@SuppressLint({"ViewConstructor", "ClickableViewAccessibility"})
final class HerePill extends LinearLayout {
    private static final int PINK = 0xFFF5487F, FAINT = 0xFFA9ADC4, RED = 0xFFC62828;
    /** So far up or down the finger slides to take back what was said, and so near it has to come again to go on (src/shared/phone-talk.ts, SLIDE). */
    private static final int AWAY = 56, BACK = 40;
    private final float dp;
    private final WindowManager wm;
    /** Their finger is on it now. */
    volatile boolean held;
    private final Star star;
    private final LinearLayout talk, asks, writes;
    private final TextView talkText, line;
    private final ImageView write, mic;
    private final EditText field;
    /** Which question the Yes and the No belong to, and since when they are there: a press this soon was meant for something else. */
    private String question = "";
    private long askedAt;
    private boolean on;
    private String mood = "";
    /** Where the finger went down on Talk, and whether it is off it now: letting go there takes it back. */
    private float talkFrom;
    private boolean away;
    /** They can talk for so many seconds more. 0: that is not near. */
    private int left;
    private final Runnable hides = () -> say("");

    HerePill(Context service, WindowManager wm) {
        super(new ContextThemeWrapper(service, android.R.style.Theme_DeviceDefault));
        this.wm = wm;
        dp = getResources().getDisplayMetrics().density;
        setOrientation(VERTICAL);
        int pad = px(8);
        setPadding(pad, pad, pad, pad);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xF7101322);
        bg.setCornerRadius(px(30));
        bg.setStroke(Math.max(1, px(1)), 0x66F5487F);
        setBackground(bg);
        setElevation(px(10));

        LinearLayout row = new LinearLayout(getContext());
        row.setGravity(Gravity.CENTER_VERTICAL);
        // Talk moves a little with the finger.
        row.setClipChildren(false);
        setClipChildren(false);
        setClipToPadding(false);
        star = new Star(getContext());
        row.addView(star, new LayoutParams(px(42), px(44)));

        talk = new LinearLayout(getContext());
        talk.setGravity(Gravity.CENTER);
        mic = new ImageView(getContext());
        mic.setImageResource(R.drawable.ic_here_mic);
        talk.addView(mic, new LayoutParams(px(20), px(20)));
        talkText = text(15, Color.WHITE);
        talkText.setText("Hold to talk");
        talkText.setPaddingRelative(px(8), 0, 0, 0);
        talkText.setMaxLines(2);
        talkText.setEllipsize(TextUtils.TruncateAt.END);
        talkText.setLineSpacing(0, 0.95f);
        talk.addView(talkText);
        talk.setContentDescription("Hold to talk");
        talk.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    talkFrom = e.getRawY();
                    Here.tell("hold", null);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    slides(e.getRawY() - talkFrom);
                    return true;
                case MotionEvent.ACTION_UP:
                    Here.tell(away ? "cancel" : "letGo", null);
                    slides(0);
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    Here.tell("drop", null);
                    slides(0);
                    return true;
                default:
                    return true;
            }
        });
        LayoutParams wide = new LayoutParams(0, px(44), 1);
        wide.setMargins(px(4), 0, px(6), 0);
        row.addView(talk, wide);

        write = button(R.drawable.ic_here_keys, "Write", 0x24FFFFFF);
        write.setOnClickListener(v -> writes(!writing()));
        row.addView(write, new LayoutParams(px(44), px(44)));
        ImageView stop = button(R.drawable.ic_here_stop, "Stop Celeste", 0x40F5487F);
        stop.setOnClickListener(v -> PhoneControl.end(service, "You stopped it on the phone."));
        LayoutParams last = new LayoutParams(px(44), px(44));
        last.setMarginStart(px(6));
        row.addView(stop, last);
        addView(row);

        line = text(14, 0xFFE8E9F4);
        line.setMaxLines(4);
        line.setEllipsize(TextUtils.TruncateAt.END);
        line.setPadding(px(10), px(8), px(10), px(4));
        line.setTextDirection(TEXT_DIRECTION_FIRST_STRONG);
        line.setVisibility(GONE);
        addView(line);

        asks = new LinearLayout(getContext());
        asks.setPadding(px(4), px(6), px(4), px(2));
        asks.setVisibility(GONE);
        TextView no = choice("No", 0x24FFFFFF), yes = choice("Yes", PINK);
        no.setOnClickListener(v -> answer("no"));
        yes.setOnClickListener(v -> answer("yes"));
        LayoutParams half = new LayoutParams(0, px(42), 1), other = new LayoutParams(0, px(42), 1);
        other.setMarginStart(px(8));
        asks.addView(no, half);
        asks.addView(yes, other);
        addView(asks);

        writes = new LinearLayout(getContext());
        writes.setGravity(Gravity.CENTER_VERTICAL);
        writes.setPadding(px(4), px(8), px(2), px(2));
        writes.setVisibility(GONE);
        field = new EditText(getContext());
        field.setTextColor(Color.WHITE);
        field.setHintTextColor(FAINT);
        field.setHint("What should it do?");
        field.setTextSize(16);
        field.setPadding(px(14), px(8), px(14), px(8));
        GradientDrawable fieldBg = new GradientDrawable();
        fieldBg.setColor(0x1FFFFFFF);
        fieldBg.setCornerRadius(px(20));
        field.setBackground(fieldBg);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_AUTO_CORRECT);
        field.setImeOptions(EditorInfo.IME_ACTION_SEND | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        field.setTextDirection(TEXT_DIRECTION_FIRST_STRONG);
        field.setOnEditorActionListener((v, action, e) -> {
            if (e != null && e.getAction() != KeyEvent.ACTION_DOWN) return true;
            send();
            return true;
        });
        writes.addView(field, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1));
        ImageView send = button(R.drawable.ic_here_send, "Send", PINK);
        send.setOnClickListener(v -> send());
        LayoutParams sendAt = new LayoutParams(px(42), px(42));
        sendAt.setMarginStart(px(6));
        writes.addView(send, sendAt);
        addView(writes);
        listens(false);
    }

    /** As wide as it always is, whatever it says. */
    int width() {
        return Math.min(getResources().getDisplayMetrics().widthPixels - px(24), px(340));
    }

    // ---- What the page says ----

    /** `text`: what stands under the buttons, for `ms` milliseconds or, with 0, until something else does. `question`: Yes and No belong to that one. */
    void show(JSONObject o) {
        mood = o.optString("mood");
        boolean listens = "listens".equals(mood);
        left = o.optInt("left");
        label();
        if (listens != on) {
            listens(listens);
            // They need not look.
            performHapticFeedback(listens ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.CLOCK_TICK);
        }
        star.is(mood);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(Math.max(1, o.optInt("most", 1_000)))});
        String q = o.optString("question");
        if (!q.equals(question)) {
            question = q;
            askedAt = SystemClock.uptimeMillis();
        }
        asks.setVisibility(q.isEmpty() || !o.optBoolean("yesNo") ? GONE : VISIBLE);
        say(o.optString("text"));
        int ms = o.optInt("ms");
        if (ms > 0) postDelayed(hides, ms);
    }

    /** The finger is so far from where it went down on Talk. The button follows it a little, and the bar stays where it is. */
    private void slides(float way) {
        talk.setTranslationY(Math.max(-px(6), Math.min(px(6), way / 6)));
        boolean is = Math.abs(way) > px(away ? BACK : AWAY);
        if (is == away) return;
        away = is;
        performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        mic.setImageResource(is ? R.drawable.ic_here_bin : R.drawable.ic_here_mic);
        listens(on);
        label();
    }

    private void label() {
        if (away) talkText.setText("Let go to cancel");
        else if (!"listens".equals(mood)) talkText.setText("opens".equals(mood) ? "One moment…" : "Hold to talk");
        else {
            SpannableString s = new SpannableString("Listening…\n" + (left > 0 ? left + (left == 1 ? " second" : " seconds") + " left" : "Slide up or down to cancel"));
            s.setSpan(new RelativeSizeSpan(0.68f), 11, s.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            talkText.setText(s);
        }
    }

    void loud(float level) {
        star.loud(level);
    }

    private void say(String s) {
        removeCallbacks(hides);
        line.setText(s);
        line.setVisibility(s.isEmpty() ? GONE : VISIBLE);
    }

    private void listens(boolean is) {
        on = is;
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, away ? new int[]{RED, RED} : is ? new int[]{PINK, 0xFFA04BD8} : new int[]{0x33FFFFFF, 0x26FFFFFF});
        g.setCornerRadius(px(22));
        talk.setBackground(g);
    }

    private void answer(String how) {
        if (question.isEmpty() || SystemClock.uptimeMillis() - askedAt < 500) return;
        Here.tell(how, question);
    }

    // ---- Writing ----

    boolean writing() {
        return writes.getVisibility() == VISIBLE;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent e) {
        int what = e.getActionMasked();
        CelesteAccessibilityService s = CelesteAccessibilityService.live;
        if (what != MotionEvent.ACTION_OUTSIDE && s != null && s.strikes(e)) return true;
        if (what == MotionEvent.ACTION_DOWN) held = true;
        else if (what == MotionEvent.ACTION_UP || what == MotionEvent.ACTION_CANCEL) held = false;
        return super.dispatchTouchEvent(e);
    }

    /** Only while this is open has the bar the keyboard. */
    private void writes(boolean open) {
        writes.setVisibility(open ? VISIBLE : GONE);
        write.setSelected(open);
        CelesteAccessibilityService s = CelesteAccessibilityService.live;
        if (s != null) s.quiet(700);
        InputMethodManager keys = getContext().getSystemService(InputMethodManager.class);
        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) getLayoutParams();
        if (open) {
            lp.flags = (lp.flags & ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
            lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
        } else {
            keys.hideSoftInputFromWindow(getWindowToken(), 0);
            field.clearFocus();
            lp.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        }
        wm.updateViewLayout(this, lp);
        if (open) field.requestFocus();
    }

    @Override
    public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has && writing()) {
            field.requestFocus();
            getContext().getSystemService(InputMethodManager.class).showSoftInput(field, 0);
        }
    }

    private void send() {
        String words = field.getText().toString().trim();
        if (words.isEmpty()) return;
        field.setText("");
        // The app behind has the keyboard again before anything is done in it.
        writes(false);
        Here.tell("say", words);
    }

    /** It could not be sent: the words come back. */
    void back(String words) {
        if (field.getText().length() == 0) field.setText(words);
        if (!writing()) writes(true);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK && writing()) {
            if (e.getAction() == KeyEvent.ACTION_UP) writes(false);
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    // ---- Pulling it up and down ----

    private float from;
    private int began;

    /** A touch that none of the buttons took. */
    boolean pull(MotionEvent e, Runnable moved) {
        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) getLayoutParams();
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                from = e.getRawY();
                began = lp.y;
                return true;
            case MotionEvent.ACTION_MOVE:
                int most = getResources().getDisplayMetrics().heightPixels - getHeight() - px(24);
                // It stands at the bottom, and counts from there, when it made room for a tap.
                int way = (lp.gravity & Gravity.VERTICAL_GRAVITY_MASK) == Gravity.BOTTOM ? -1 : 1;
                lp.y = Math.max(px(24), Math.min(most, began + way * Math.round(e.getRawY() - from)));
                wm.updateViewLayout(this, lp);
                return true;
            case MotionEvent.ACTION_UP:
                moved.run();
                return true;
            default:
                return false;
        }
    }

    // ---- How it looks ----

    private int px(float v) {
        return Math.round(v * dp);
    }

    private TextView text(int sp, int color) {
        TextView t = new TextView(getContext());
        t.setTextSize(sp);
        t.setTextColor(color);
        return t;
    }

    private TextView choice(String words, int color) {
        TextView t = text(15, Color.WHITE);
        t.setText(words);
        t.setGravity(Gravity.CENTER);
        t.setBackground(round(color, 21));
        t.setClickable(true);
        return t;
    }

    private ImageView button(int icon, String name, int color) {
        ImageView b = new ImageView(getContext());
        b.setImageResource(icon);
        b.setScaleType(ImageView.ScaleType.CENTER);
        b.setContentDescription(name);
        b.setBackground(round(color, 22));
        b.setClickable(true);
        return b;
    }

    private RippleDrawable round(int color, int radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(px(radius));
        return new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), g, null);
    }

    /** Celeste as it looks in the app (src/shared/star.ts), small: it breathes while it works, and swells with the voice. */
    private final class Star extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG), glow = new Paint(Paint.ANTI_ALIAS_FLAG), eye = new Paint(Paint.ANTI_ALIAS_FLAG);
        private String mood = "";
        private float level;

        Star(Context ctx) {
            super(ctx);
            eye.setColor(Color.WHITE);
        }

        void is(String now) {
            mood = now;
            if (!now.equals("listens")) level = 0;
            invalidate();
        }

        void loud(float now) {
            level = now;
            postInvalidate();
        }

        @Override
        protected void onSizeChanged(int w, int h, int ow, int oh) {
            float cx = w / 2f, cy = h / 2f, r = px(13);
            paint.setShader(new RadialGradient(cx + r * 0.1f, cy - r * 0.15f, r * 1.12f, new int[]{0xFFFF9FBE, PINK, 0xFF9A3FC4, 0xFF4B2F86}, new float[]{0, 0.35f, 0.78f, 1}, Shader.TileMode.CLAMP));
            glow.setShader(new RadialGradient(cx, cy, r * 1.5f, new int[]{0x88D65BD0, 0x44B45BE0, 0x00B45BE0}, new float[]{0.6f, 0.78f, 0.97f}, Shader.TileMode.CLAMP));
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, t = SystemClock.uptimeMillis() / 1000f;
            boolean works = mood.equals("works");
            float big = 1 + 0.2f * level + (works ? 0.06f * (float) Math.sin(t * 5) : 0);
            c.save();
            c.scale(big, big, cx, cy);
            c.drawCircle(cx, cy, px(13) * 1.45f, glow);
            c.drawCircle(cx, cy, px(13), paint);
            // It blinks now and then while it works, and looks up while it asks.
            float tall = works && t % 2.4f < 0.12f ? 0.4f : 2.8f, up = mood.equals("asks") ? 2 * dp : 0;
            for (int side = -1; side <= 1; side += 2) c.drawOval(cx + side * 4 * dp - 1.7f * dp, cy - tall * dp - up, cx + side * 4 * dp + 1.7f * dp, cy + tall * dp - up, eye);
            c.restore();
            if (works) postInvalidateDelayed(33);
        }
    }
}
