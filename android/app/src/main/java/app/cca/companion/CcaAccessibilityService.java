package app.cca.companion;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.lang.ref.WeakReference;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

public class CcaAccessibilityService extends AccessibilityService {
    private static WeakReference<CcaAccessibilityService> INSTANCE = new WeakReference<>(null);

    private static final Pattern PAYMENT_PACKAGE_PATTERN = Pattern.compile(
        "com\\.eg\\.android\\.AlipayGphone|com\\.unionpay|com\\.mipay\\.wallet|com\\.huawei\\.wallet|com\\.nearme\\.wallet|com\\.vivo\\.wallet",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYMENT_ACTIVITY_PATTERN = Pattern.compile(
        "WalletPay|PayUI|PayPwd|Remittance|LuckMoney|WalletOfflineCoinPurse|MspWebActivity|FlyBird|Cashier|PaymentActivity|BiometricPrompt",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYMENT_ACTION_PATTERN = Pattern.compile(
        "确认支付|立即支付|去支付|去付款|立即付款|确认付款|免密支付|极速支付|指纹支付|刷脸支付|面容支付|微信支付|支付宝支付|确认并支付|提交订单|支付\\s*[¥￥]\\s*\\d|付款\\s*[¥￥]\\s*\\d|立即买单",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern CHECKOUT_CONTEXT_PATTERN = Pattern.compile(
        "请输入支付密码|验证指纹支付|面容支付|确认付款金额|支付密码",
        Pattern.CASE_INSENSITIVE
    );

    private final ExecutorService screenshotExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private CcaAgentOverlay overlay;
    private CcaPhoneAgentRunner runner;

    private volatile String currentPackage = "";
    private volatile String currentClassName = "";
    private volatile Set<String> imePackages = Collections.emptySet();
    private volatile long imePackagesRefreshedAt = 0L;

    public static CcaAccessibilityService getInstance() {
        return INSTANCE.get();
    }

    public static boolean isRunning() {
        return INSTANCE.get() != null;
    }

    public static boolean isEnabledInSettings(Context ctx) {
        if (ctx == null) return false;
        try {
            String enabled = Settings.Secure.getString(
                ctx.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            );
            if (TextUtils.isEmpty(enabled)) return false;
            String pkg = ctx.getPackageName();
            String cls = CcaAccessibilityService.class.getName();
            String shortCls = "." + CcaAccessibilityService.class.getSimpleName();
            for (String entry : enabled.split(":")) {
                if (entry == null) continue;
                String trimmed = entry.trim();
                if (trimmed.equalsIgnoreCase(pkg + "/" + cls)
                    || trimmed.equalsIgnoreCase(pkg + "/" + shortCls)) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        INSTANCE = new WeakReference<>(this);
        overlay = new CcaAgentOverlay(this);
        runner = new CcaPhoneAgentRunner(this, overlay);
        refreshImePackages(true);
    }

    private void refreshImePackages(boolean force) {
        long now = System.currentTimeMillis();
        if (!force && !imePackages.isEmpty() && now - imePackagesRefreshedAt < 60_000L) {
            return;
        }
        Set<String> next = new HashSet<>();
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> list = imm.getEnabledInputMethodList();
                if (list != null) {
                    for (InputMethodInfo info : list) {
                        if (info != null && info.getPackageName() != null) {
                            next.add(info.getPackageName());
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        try {
            String defIme = Settings.Secure.getString(getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
            if (!TextUtils.isEmpty(defIme)) {
                int slash = defIme.indexOf('/');
                String defPkg = slash > 0 ? defIme.substring(0, slash) : defIme;
                if (!defPkg.isEmpty()) next.add(defPkg);
            }
        } catch (Exception ignored) {}
        imePackages = next;
        imePackagesRefreshedAt = now;
    }

    private boolean isImePackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        refreshImePackages(false);
        if (imePackages.contains(pkg)) return true;
        String lower = pkg.toLowerCase();
        return lower.contains("inputmethod")
            || lower.contains(".ime")
            || lower.contains("wetype")
            || lower.contains("keyboard")
            || lower.contains("gboard")
            || lower.contains("baidu.input")
            || lower.contains("sogou")
            || lower.contains("iflytek");
    }

    public boolean isImeOrTransientPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return true;
        return "com.android.systemui".equals(pkg) || isImePackage(pkg);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        if (event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;

        CharSequence pkgCs = event.getPackageName();
        CharSequence clsCs = event.getClassName();
        if (pkgCs == null) return;
        String pkg = pkgCs.toString();
        // Ignore system UI transient overlays (status bar shade / input method) and our own overlay pill
        if (pkg.isEmpty() || "com.android.systemui".equals(pkg) || isImePackage(pkg)) return;

        if (clsCs != null) {
            String cls = clsCs.toString();
            if (cls.contains("Toast")
                || cls.contains("PopupWindow")
                || cls.contains("SoftInputWindow")
                || cls.contains("InputMethod")
                || cls.contains("Autofill")) {
                return;
            }
            if (getPackageName().equals(pkg)
                && (cls.contains("LinearLayout") || cls.contains("TextView") || cls.contains("FrameLayout"))) {
                return;
            }
        }

        AccessibilityNodeInfo src = null;
        try {
            src = event.getSource();
            if (src != null) {
                AccessibilityWindowInfo win = src.getWindow();
                if (win != null && win.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) {
                    return;
                }
            }
        } catch (Exception ignored) {
        } finally {
            recycleNodeCompat(src);
        }

        currentPackage = pkg;
        currentClassName = clsCs != null ? clsCs.toString() : "";
    }

    @Override
    public void onInterrupt() {
        if (runner != null) {
            runner.stop("无障碍服务被系统中断");
        }
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        cleanup();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        cleanup();
        screenshotExecutor.shutdownNow();
        super.onDestroy();
    }

    private void cleanup() {
        if (runner != null) {
            runner.stop("无障碍服务已关闭");
        }
        if (overlay != null) {
            overlay.dismiss();
        }
        CcaAccessibilityService cur = INSTANCE.get();
        if (cur == this) {
            INSTANCE = new WeakReference<>(null);
        }
    }

    public CcaPhoneAgentRunner getRunner() {
        return runner;
    }

    public String getCurrentPackage() {
        return currentPackage;
    }

    public String getActiveAppPackage() {
        refreshImePackages(false);
        String ownPkg = getPackageName();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root != null) {
            try {
                CharSequence pkgCs = root.getPackageName();
                if (pkgCs != null) {
                    String p = pkgCs.toString();
                    if (!p.isEmpty() && !"com.android.systemui".equals(p) && !isImePackage(p) && !ownPkg.equals(p)) {
                        return p;
                    }
                }
            } catch (Exception ignored) {
            } finally {
                recycleNodeCompat(root);
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityWindowInfo> windows = getWindows();
                if (windows != null) {
                    String candidate = "";
                    for (AccessibilityWindowInfo win : windows) {
                        if (win == null || win.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                        AccessibilityNodeInfo wRoot = win.getRoot();
                        if (wRoot == null) continue;
                        try {
                            CharSequence pkgCs = wRoot.getPackageName();
                            if (pkgCs == null) continue;
                            String p = pkgCs.toString();
                            if (p.isEmpty() || "com.android.systemui".equals(p) || isImePackage(p) || ownPkg.equals(p)) {
                                continue;
                            }
                            if (win.isFocused() || win.isActive()) {
                                return p;
                            }
                            if (candidate.isEmpty()) candidate = p;
                        } finally {
                            recycleNodeCompat(wRoot);
                        }
                    }
                    if (!candidate.isEmpty()) return candidate;
                }
            } catch (Exception ignored) {}
        }

        return currentPackage;
    }

    public String getCurrentClassName() {
        return currentClassName;
    }

    public int[] getScreenSize() {
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Rect bounds = wm.getCurrentWindowMetrics().getBounds();
                return new int[]{Math.max(1, bounds.width()), Math.max(1, bounds.height())};
            }
            DisplayMetrics dm = new DisplayMetrics();
            @SuppressWarnings("deprecation")
            Display display = wm.getDefaultDisplay();
            if (display != null) {
                display.getRealMetrics(dm);
                return new int[]{Math.max(1, dm.widthPixels), Math.max(1, dm.heightPixels)};
            }
        }
        DisplayMetrics fallback = getResources().getDisplayMetrics();
        return new int[]{Math.max(1, fallback.widthPixels), Math.max(1, fallback.heightPixels)};
    }

    public void vibrateNotice() {
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createWaveform(new long[]{0, 120, 80, 160}, -1));
            } else {
                @SuppressWarnings("deprecation")
                long[] pattern = new long[]{0, 120, 80, 160};
                v.vibrate(pattern, -1);
            }
        } catch (Exception ignored) {}
    }

    @SuppressWarnings("deprecation")
    private static void recycleNodeCompat(AccessibilityNodeInfo node) {
        if (node == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            try {
                node.recycle();
            } catch (Exception ignored) {}
        }
    }

    private static boolean isTargetAlipay(String brand) {
        return brand != null && Pattern.compile("支付宝|alipay", Pattern.CASE_INSENSITIVE).matcher(brand).find();
    }

    /**
     * Native Stage-1 payment guardrail: blocks cashier/password/payment activities and screens.
     */
    public String detectPaymentScreen(String targetBrand) {
        String pkg = currentPackage != null ? currentPackage : "";
        String act = currentClassName != null ? currentClassName : "";

        if (!act.isEmpty() && PAYMENT_ACTIVITY_PATTERN.matcher(act).find()) {
            return "检测到支付收银台界面";
        }

        if (!pkg.isEmpty() && PAYMENT_PACKAGE_PATTERN.matcher(pkg).find() && !isTargetAlipay(targetBrand)) {
            return "检测到已进入支付应用";
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return null;
        try {
            return findCheckoutContextText(root, 0);
        } finally {
            recycleNodeCompat(root);
        }
    }

    private String findCheckoutContextText(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 14) return null;
        if (node.isVisibleToUser()) {
            String combined = nodeLabel(node);
            if (!combined.isEmpty() && CHECKOUT_CONTEXT_PATTERN.matcher(combined).find()) {
                return "检测到支付验证提示";
            }
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            try {
                String hit = findCheckoutContextText(child, depth + 1);
                if (hit != null) return hit;
            } finally {
                recycleNodeCompat(child);
            }
        }
        return null;
    }

    /**
     * Native Stage-2 payment guardrail: before dispatching a tap gesture at (px, py),
     * inspect all visible UI nodes at that point and their clickable ancestor containers.
     */
    public String findPaymentConflictAtPoint(int px, int py) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return null;
        try {
            return scanPaymentConflict(root, px, py, 12, 0);
        } finally {
            recycleNodeCompat(root);
        }
    }

    private String scanPaymentConflict(AccessibilityNodeInfo node, int px, int py, int tol, int depth) {
        if (node == null || depth > 18) return null;
        Rect rect = new Rect();
        node.getBoundsInScreen(rect);

        if (node.isVisibleToUser()
            && px >= rect.left - tol && px <= rect.right + tol
            && py >= rect.top - tol && py <= rect.bottom + tol) {
            String label = nodeLabel(node);
            if (!label.isEmpty() && PAYMENT_ACTION_PATTERN.matcher(label).find()) {
                return label.length() > 24 ? label.substring(0, 24) : label;
            }
            if (node.isClickable()) {
                String childHit = collectMatchingPaymentLabel(node, 0);
                if (childHit != null) return childHit;
            }
        }

        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            try {
                String hit = scanPaymentConflict(child, px, py, tol, depth + 1);
                if (hit != null) return hit;
            } finally {
                recycleNodeCompat(child);
            }
        }
        return null;
    }

    private String collectMatchingPaymentLabel(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 4) return null;
        String label = nodeLabel(node);
        if (!label.isEmpty() && PAYMENT_ACTION_PATTERN.matcher(label).find()) {
            return label.length() > 24 ? label.substring(0, 24) : label;
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            try {
                String hit = collectMatchingPaymentLabel(child, depth + 1);
                if (hit != null) return hit;
            } finally {
                recycleNodeCompat(child);
            }
        }
        return null;
    }

    private static String nodeLabel(AccessibilityNodeInfo node) {
        CharSequence t = node.getText();
        CharSequence d = node.getContentDescription();
        String ts = t != null ? t.toString().trim() : "";
        String ds = d != null ? d.toString().trim() : "";
        if (!ts.isEmpty() && !ds.isEmpty() && !ts.equals(ds)) {
            return ts + " " + ds;
        }
        return !ts.isEmpty() ? ts : ds;
    }

    public JSONArray dumpUiNodes(int screenW, int screenH, int maxNodes) {
        JSONArray out = new JSONArray();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return out;
        try {
            collectUiNodes(root, screenW, screenH, maxNodes, out, 0);
        } finally {
            recycleNodeCompat(root);
        }
        return out;
    }

    private void collectUiNodes(
        AccessibilityNodeInfo node,
        int screenW,
        int screenH,
        int maxNodes,
        JSONArray out,
        int depth
    ) {
        if (node == null || depth > 16 || out.length() >= maxNodes) return;

        if (node.isVisibleToUser()) {
            String text = node.getText() != null ? node.getText().toString().trim() : "";
            String desc = node.getContentDescription() != null ? node.getContentDescription().toString().trim() : "";
            boolean clickable = node.isClickable();
            boolean editable = node.isEditable();

            if (!text.isEmpty() || !desc.isEmpty() || editable) {
                Rect r = new Rect();
                node.getBoundsInScreen(r);
                if (r.width() > 6 && r.height() > 6
                    && r.right > 0 && r.bottom > 0
                    && r.left < screenW && r.top < screenH) {
                    int x1 = clampNorm(r.left, screenW);
                    int y1 = clampNorm(r.top, screenH);
                    int x2 = clampNorm(r.right, screenW);
                    int y2 = clampNorm(r.bottom, screenH);
                    try {
                        JSONObject obj = new JSONObject();
                        if (!text.isEmpty()) obj.put("text", text.length() > 40 ? text.substring(0, 40) : text);
                        if (!desc.isEmpty() && !desc.equals(text)) {
                            obj.put("desc", desc.length() > 40 ? desc.substring(0, 40) : desc);
                        }
                        JSONArray bounds = new JSONArray();
                        bounds.put(x1).put(y1).put(x2).put(y2);
                        obj.put("bounds", bounds);
                        if (clickable) obj.put("clickable", true);
                        if (editable) obj.put("editable", true);
                        out.put(obj);
                    } catch (Exception ignored) {}
                }
            }
        }

        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            if (out.length() >= maxNodes) break;
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            try {
                collectUiNodes(child, screenW, screenH, maxNodes, out, depth + 1);
            } finally {
                recycleNodeCompat(child);
            }
        }
    }

    private static int clampNorm(int px, int dim) {
        if (dim <= 0) return 0;
        return Math.max(0, Math.min(1000, Math.round((px * 1000f) / dim)));
    }

    public String captureScreenshotBase64(int maxWidth, int jpegQuality) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return "";
        }
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> resultRef = new AtomicReference<>("");

        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, screenshotExecutor, new TakeScreenshotCallback() {
                @Override
                public void onSuccess(ScreenshotResult screenshot) {
                    HardwareBuffer buffer = null;
                    Bitmap hwBitmap = null;
                    Bitmap softBitmap = null;
                    Bitmap scaledBitmap = null;
                    try {
                        buffer = screenshot.getHardwareBuffer();
                        hwBitmap = Bitmap.wrapHardwareBuffer(buffer, screenshot.getColorSpace());
                        if (hwBitmap != null) {
                            softBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false);
                        }
                        if (softBitmap != null) {
                            int srcW = softBitmap.getWidth();
                            int srcH = softBitmap.getHeight();
                            Bitmap target = softBitmap;
                            if (maxWidth > 0 && srcW > maxWidth) {
                                int dstH = Math.max(1, Math.round((srcH * (float) maxWidth) / srcW));
                                scaledBitmap = Bitmap.createScaledBitmap(softBitmap, maxWidth, dstH, true);
                                target = scaledBitmap;
                            }
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            int q = Math.max(30, Math.min(92, jpegQuality));
                            target.compress(Bitmap.CompressFormat.JPEG, q, baos);
                            resultRef.set(Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                        }
                    } catch (Throwable ignored) {
                        resultRef.set("");
                    } finally {
                        if (scaledBitmap != null && scaledBitmap != softBitmap) scaledBitmap.recycle();
                        if (softBitmap != null) softBitmap.recycle();
                        if (hwBitmap != null) hwBitmap.recycle();
                        if (buffer != null) {
                            try { buffer.close(); } catch (Exception ignored) {}
                        }
                        latch.countDown();
                    }
                }

                @Override
                public void onFailure(int errorCode) {
                    latch.countDown();
                }
            });
            latch.await(4000, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
            return "";
        }
        return resultRef.get();
    }

    public boolean performTapPx(float px, float py) {
        Path path = new Path();
        path.moveTo(Math.max(1f, px), Math.max(1f, py));
        GestureDescription.StrokeDescription stroke =
            new GestureDescription.StrokeDescription(path, 0, 60);
        GestureDescription gesture = new GestureDescription.Builder()
            .addStroke(stroke)
            .build();
        return dispatchGestureBlocking(gesture, 1500);
    }

    public boolean performSwipePx(float x1, float y1, float x2, float y2, long durationMs) {
        Path path = new Path();
        path.moveTo(Math.max(1f, x1), Math.max(1f, y1));
        path.lineTo(Math.max(1f, x2), Math.max(1f, y2));
        long dur = Math.max(180L, Math.min(1200L, durationMs));
        GestureDescription.StrokeDescription stroke =
            new GestureDescription.StrokeDescription(path, 0, dur);
        GestureDescription gesture = new GestureDescription.Builder()
            .addStroke(stroke)
            .build();
        return dispatchGestureBlocking(gesture, dur + 1500);
    }

    private boolean dispatchGestureBlocking(GestureDescription gesture, long timeoutMs) {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicBoolean ok = new AtomicBoolean(false);
        boolean dispatched = dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription gestureDescription) {
                ok.set(true);
                latch.countDown();
            }

            @Override
            public void onCancelled(GestureDescription gestureDescription) {
                ok.set(false);
                latch.countDown();
            }
        }, mainHandler);

        if (!dispatched) return false;
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        return ok.get();
    }

    public boolean performInputText(float px, float py, String text, boolean submit) {
        if (text == null || text.isEmpty()) return false;
        if (px >= 0f && py >= 0f) {
            performTapPx(px, py);
            try { Thread.sleep(220); } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;
        AccessibilityNodeInfo target = null;
        try {
            target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (target == null && px >= 0f && py >= 0f) {
                target = findEditableAtPoint(root, Math.round(px), Math.round(py), 0);
            }
            if (target == null) return false;

            boolean setOk = false;
            try {
                Bundle args = new Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
                setOk = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            } catch (Exception ignored) {
                setOk = false;
            }

            if (!setOk) {
                if (setClipboardTextBlocking(text)) {
                    setOk = target.performAction(AccessibilityNodeInfo.ACTION_PASTE);
                }
            }

            if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    List<AccessibilityNodeInfo.AccessibilityAction> actions = target.getActionList();
                    if (actions != null && actions.contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER)) {
                        target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
                    }
                } catch (Exception ignored) {}
            }
            return setOk;
        } finally {
            if (target != null && target != root) recycleNodeCompat(target);
            recycleNodeCompat(root);
        }
    }

    private boolean setClipboardTextBlocking(String text) {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicBoolean ok = new AtomicBoolean(false);
        mainHandler.post(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("cca-input", text));
                    ok.set(true);
                }
            } catch (Exception ignored) {
                ok.set(false);
            } finally {
                latch.countDown();
            }
        });
        try {
            latch.await(1000, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        return ok.get();
    }

    private AccessibilityNodeInfo findEditableAtPoint(AccessibilityNodeInfo node, int px, int py, int depth) {
        if (node == null || depth > 16) return null;
        if (node.isVisibleToUser() && node.isEditable()) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            if (px >= r.left - 24 && px <= r.right + 24 && py >= r.top - 24 && py <= r.bottom + 24) {
                return node;
            }
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            AccessibilityNodeInfo hit = findEditableAtPoint(child, px, py, depth + 1);
            if (hit != null) {
                if (hit != child) recycleNodeCompat(child);
                return hit;
            }
            recycleNodeCompat(child);
        }
        return null;
    }

    public boolean performBackAction() {
        return performGlobalAction(GLOBAL_ACTION_BACK);
    }
}
