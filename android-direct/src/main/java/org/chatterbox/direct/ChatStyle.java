package org.chatterbox.direct;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.*;

final class ChatStyle {
    final Activity activity;
    final int bg, panel, surface, ink, muted, accent, border, online, danger;
    private static final int BLUE = 0xff5a78f2, VIOLET = 0xff7c5cf0;
    ChatStyle(Activity activity) {
        this.activity = activity;
        bg = activity.getColor(R.color.background);
        panel = activity.getColor(R.color.panel);
        surface = activity.getColor(R.color.surface);
        ink = activity.getColor(R.color.ink);
        muted = activity.getColor(R.color.muted);
        accent = activity.getColor(R.color.accent);
        border = activity.getColor(R.color.border);
        online = activity.getColor(R.color.online);
        danger = activity.getColor(R.color.danger);
    }
    int dp(int value) { return Math.round(activity.getResources().getDisplayMetrics().density * value); }
    void pad(View view, int x, int y) { view.setPadding(dp(x), dp(y), dp(x), dp(y)); }
    GradientDrawable shape(int color, int radius, boolean outlined) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        if (outlined) shape.setStroke(dp(1), border);
        return shape;
    }
    GradientDrawable gradient(int radius) {
        GradientDrawable shape = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{BLUE, VIOLET});
        shape.setCornerRadius(dp(radius));
        return shape;
    }
    LinearLayout stack(boolean horizontal) {
        LinearLayout view = new LinearLayout(activity);
        view.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        if (horizontal) view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }
    void add(LinearLayout box, View child, int top) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(top);
        box.addView(child, lp);
    }
    void flex(LinearLayout row, View child) { row.addView(child, new LinearLayout.LayoutParams(0, -2, 1)); }
    TextView text(String label, int sp, int color, boolean bold) {
        TextView v = new TextView(activity);
        v.setText(label);
        v.setTextSize(sp);
        v.setTextColor(color);
        if (bold) v.setTypeface(Typeface.create("sans-serif-medium", 0));
        return v;
    }
    private ColorStateList enabledColor(int normal, int disabled) {
        return new ColorStateList(new int[][]{{-android.R.attr.state_enabled}, {}}, new int[]{disabled, normal});
    }
    private Drawable touch(Drawable background) {
        return new RippleDrawable(ColorStateList.valueOf(0x447b9bff), background, null);
    }
    Button button(String label, int icon, boolean primary, View.OnClickListener action) {
        Button b = new Button(activity);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setLetterSpacing(0);
        b.setMinimumWidth(0);
        b.setMinWidth(0);
        b.setMinHeight(dp(48));
        b.setStateListAnimator(null);
        b.setTextColor(enabledColor(primary ? Color.WHITE : ink, muted));
        android.graphics.drawable.StateListDrawable states = new android.graphics.drawable.StateListDrawable();
        states.addState(new int[]{-android.R.attr.state_enabled}, shape(surface, 14, false));
        states.addState(new int[]{}, primary ? gradient(14) : shape(panel, 14, true));
        b.setBackground(touch(states));
        pad(b, 14, 9);
        if (icon != 0) {
            Drawable glyph = activity.getDrawable(icon).mutate();
            glyph.setTintList(enabledColor(primary ? Color.WHITE : accent, muted));
            b.setCompoundDrawablesRelativeWithIntrinsicBounds(glyph, null, null, null);
            b.setCompoundDrawablePadding(dp(8));
        }
        b.setOnClickListener(action);
        return b;
    }
    ImageButton icon(String label, int res, boolean primary, View.OnClickListener action) {
        ImageButton b = new ImageButton(activity);
        b.setImageResource(res);
        b.setImageTintList(enabledColor(primary ? Color.WHITE : ink, muted));
        b.setContentDescription(label);
        b.setBackground(touch(primary ? gradient(15) : shape(surface, 15, false)));
        b.setMinimumHeight(dp(48));
        b.setMinimumWidth(dp(48));
        b.setOnClickListener(action);
        return b;
    }
    EditText field(String hint) {
        EditText edit = new EditText(activity);
        edit.setHint(hint);
        edit.setTextSize(16);
        edit.setTextColor(ink);
        edit.setHintTextColor(muted);
        edit.setSingleLine(true);
        android.graphics.drawable.StateListDrawable states = new android.graphics.drawable.StateListDrawable();
        GradientDrawable focus = shape(panel, 14, false);
        focus.setStroke(dp(2), accent);
        states.addState(new int[]{android.R.attr.state_focused}, focus);
        states.addState(new int[]{}, shape(bg, 14, true));
        edit.setBackground(states);
        pad(edit, 14, 10);
        edit.setMinHeight(dp(48));
        return edit;
    }
}
