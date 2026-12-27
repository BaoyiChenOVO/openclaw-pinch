package app.cca.companion;

import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Lightweight floating status pill drawn via TYPE_ACCESSIBILITY_OVERLAY
 * (no SYSTEM_ALERT_WINDOW permission required when the AccessibilityService is active).
 */
public class CcaAgentOverlay {
    private final Context ctx;
    private final WindowManager windowManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private LinearLayout rootView;
    private View dotView;
    private TextView statusView;
    private TextView actionButton;
    private Runnable autoDismissRunnable;
    private boolean attached = false;

    public CcaAgentOverlay(Context ctx) {
        this.ctx = ctx;
        this.windowManager = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            ctx.getResources().getDisplayMetrics()
        ));
    }

    private void cancelAutoDismiss() {
        if (autoDismissRunnable != null) {
            mainHandler.removeCallbacks(autoDismissRunnable);
            autoDismissRunnable = null;
        }
    }

    private void ensureViewsLocked() {
        if (rootView != null) return;

        LinearLayout container = new LinearLayout(ctx);
        container.setOrientation(LinearLayout.HORIZONTAL);
        container.setGravity(Gravity.CENTER_VERTICAL);
        container.setPadding(dp(14), dp(8), dp(10), dp(8));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            container.setElevation(dp(8));
        }

        View dot = new View(ctx);
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(8), dp(8));
        dotLp.setMarginEnd(dp(8));
        container.addView(dot, dotLp);

        TextView tv = new TextView(ctx);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        tv.setSingleLine(true);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        tv.setMaxWidth(dp(190));
        LinearLayout.LayoutParams tvLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        tvLp.setMarginEnd(dp(10));
        container.addView(tv, tvLp);

        TextView btn = new TextView(ctx);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        btn.setPadding(dp(10), dp(4), dp(10), dp(4));
        btn.setSingleLine(true);
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setCornerRadius(dp(999));
        btnBg.setColor(Color.parseColor("#33FFFFFF"));
        btn.setBackground(btnBg);
        container.addView(btn);

        rootView = container;
        dotView = dot;
        statusView = tv;
        actionButton = btn;
    }

    private void applyStyleLocked(int bgColor, int dotColor) {
        if (rootView == null) return;
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(999));
        bg.setColor(bgColor);
        rootView.setBackground(bg);

        GradientDrawable dotBg = new GradientDrawable();
        dotBg.setShape(GradientDrawable.OVAL);
        dotBg.setColor(dotColor);
        dotView.setBackground(dotBg);
    }

    private void attachIfNeededLocked() {
        if (attached || windowManager == null || rootView == null) return;
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1
            ? WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
            : WindowManager.LayoutParams.TYPE_SYSTEM_ALERT;

        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            type,
            flags,
            PixelFormat.TRANSLUCENT
        );
        lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        lp.y = dp(44);

        try {
            windowManager.addView(rootView, lp);
            attached = true;
        } catch (Exception ignored) {
            attached = false;
        }
    }

    public void showRunning(String text, Runnable onStopClick) {
        mainHandler.post(() -> {
            cancelAutoDismiss();
            ensureViewsLocked();
            applyStyleLocked(Color.parseColor("#E6161B22"), Color.parseColor("#4DA3FF"));
            statusView.setText(text != null && !text.isEmpty() ? text : "CCA 代点单中…");
            actionButton.setText("停止接管");
            actionButton.setOnClickListener(v -> {
                if (onStopClick != null) onStopClick.run();
            });
            rootView.setVisibility(View.VISIBLE);
            attachIfNeededLocked();
        });
    }

    public void updateStatus(String text) {
        mainHandler.post(() -> {
            if (statusView == null || !attached) return;
            statusView.setText(text != null && !text.isEmpty() ? text : "正在操作…");
        });
    }

    public void showHandoff(String text, boolean isSuccess) {
        mainHandler.post(() -> {
            cancelAutoDismiss();
            ensureViewsLocked();
            int bgColor = isSuccess ? Color.parseColor("#F0166534") : Color.parseColor("#F092400E");
            int dotColor = isSuccess ? Color.parseColor("#86EFAC") : Color.parseColor("#FDE68A");
            applyStyleLocked(bgColor, dotColor);
            statusView.setText(text != null && !text.isEmpty()
                ? text
                : (isSuccess ? "已到付款页，请亲自付款" : "需要你确认一下"));
            actionButton.setText("知道了");
            actionButton.setOnClickListener(v -> dismissNow());
            rootView.setVisibility(View.VISIBLE);
            attachIfNeededLocked();

            autoDismissRunnable = this::dismissNow;
            mainHandler.postDelayed(autoDismissRunnable, 12_000L);
        });
    }

    public void setVisible(boolean visible) {
        mainHandler.post(() -> {
            if (rootView != null && attached) {
                rootView.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
            }
        });
    }

    private void dismissNow() {
        cancelAutoDismiss();
        if (attached && windowManager != null && rootView != null) {
            try {
                windowManager.removeView(rootView);
            } catch (Exception ignored) {}
        }
        attached = false;
    }

    public void dismiss() {
        mainHandler.post(this::dismissNow);
    }
}
