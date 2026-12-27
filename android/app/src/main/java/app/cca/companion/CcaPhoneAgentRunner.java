package app.cca.companion;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.SSLException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class CcaPhoneAgentRunner {
    private static final String WECHAT_PKG = "com.tencent.mm";
    private static final String MEITUAN_WAIMAI_PKG = "com.sankuai.meituan.takeoutnew";
    private static final String MEITUAN_PKG = "com.sankuai.meituan";
    private static final String ELEME_PKG = "me.ele";
    private static final Map<String, String> BRAND_PACKAGES = new HashMap<>();

    static {
        BRAND_PACKAGES.put("瑞幸", "com.lucky.luckyclient");
        BRAND_PACKAGES.put("luckin", "com.lucky.luckyclient");
        BRAND_PACKAGES.put("美团外卖", "com.sankuai.meituan.takeoutnew");
        BRAND_PACKAGES.put("美团", "com.sankuai.meituan");
        BRAND_PACKAGES.put("meituan", "com.sankuai.meituan");
        BRAND_PACKAGES.put("饿了么", "me.ele");
        BRAND_PACKAGES.put("eleme", "me.ele");
        BRAND_PACKAGES.put("星巴克", "com.starbucks.cn");
        BRAND_PACKAGES.put("starbucks", "com.starbucks.cn");
        BRAND_PACKAGES.put("喜茶", "com.heytea.app");
        BRAND_PACKAGES.put("heytea", "com.heytea.app");
        BRAND_PACKAGES.put("麦当劳", "com.mcdonalds.gma.cn");
        BRAND_PACKAGES.put("mcdonald", "com.mcdonalds.gma.cn");
        BRAND_PACKAGES.put("肯德基", "com.yek.android.kfc.activitys");
        BRAND_PACKAGES.put("kfc", "com.yek.android.kfc.activitys");
        BRAND_PACKAGES.put("蜜雪冰城", "com.mxbc.mxsa");
        BRAND_PACKAGES.put("库迪", "com.cotticoffee.app");
        BRAND_PACKAGES.put("cotti", "com.cotticoffee.app");
        BRAND_PACKAGES.put("奈雪", "com.naixue.app");
        BRAND_PACKAGES.put("茶百道", "com.chabaidao.app");
        BRAND_PACKAGES.put("古茗", "com.guming.app");
        BRAND_PACKAGES.put("霸王茶姬", "com.chagee.app");
        BRAND_PACKAGES.put("chagee", "com.chagee.app");
        BRAND_PACKAGES.put("淘宝", "com.taobao.taobao");
        BRAND_PACKAGES.put("淘宝闪购", "com.taobao.taobao");
        BRAND_PACKAGES.put("京东", "com.jingdong.app.mall");
        BRAND_PACKAGES.put("京东秒送", "com.jingdong.app.mall");
        BRAND_PACKAGES.put("拼多多", "com.xunmeng.pinduoduo");
        BRAND_PACKAGES.put("沪上阿姨", "com.hsay.app");
        BRAND_PACKAGES.put("一点点", "com.alittle.tea");
        BRAND_PACKAGES.put("必胜客", "com.yumc.pizzahut");
        BRAND_PACKAGES.put("汉堡王", "com.bk.china");
        BRAND_PACKAGES.put("塔斯汀", "com.tastien.app");
    }

    private final CcaAccessibilityService service;
    private final CcaAgentOverlay overlay;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ExecutorService reportExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean active = new AtomicBoolean(false);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);

    private volatile JSONObject lastState = new JSONObject();
    private volatile String activeHubUrl = "";
    private volatile String activeToken = "";

    public CcaPhoneAgentRunner(CcaAccessibilityService service, CcaAgentOverlay overlay) {
        this.service = service;
        this.overlay = overlay;
    }

    public JSONObject getStateJson() {
        try {
            JSONObject copy = new JSONObject(lastState.toString());
            copy.put("active", active.get());
            return copy;
        } catch (Exception e) {
            JSONObject fallback = new JSONObject();
            try { fallback.put("active", active.get()); } catch (Exception ignored) {}
            return fallback;
        }
    }

    public boolean isRunning() {
        return active.get();
    }

    public synchronized JSONObject start(JSONObject params) {
        JSONObject res = new JSONObject();
        try {
            String hubUrl = params.optString("hubUrl", "").trim().replaceAll("/+$", "");
            String token = params.optString("token", "").trim();
            if (hubUrl.isEmpty()) hubUrl = CcaHubPoller.getHubBaseUrl(service).trim().replaceAll("/+$", "");
            if (token.isEmpty()) token = CcaHubPoller.getHubToken(service).trim();

            if (hubUrl.isEmpty()) {
                res.put("ok", false);
                res.put("message", "尚未配置 CCA Hub 地址，请先在「网关连接」中设置");
                return res;
            }

            if (active.get()) {
                stop("开始新的代点单任务");
            }

            String sessionId = params.optString("sessionId", "").trim();
            if (sessionId.isEmpty()) sessionId = "pa-" + System.currentTimeMillis();

            cancelled.set(false);
            active.set(true);
            activeHubUrl = hubUrl;
            activeToken = token;

            final String finalHubUrl = hubUrl;
            final String finalToken = token;
            final String finalSessionId = sessionId;
            final JSONObject safeParams = new JSONObject(params.toString());

            executor.execute(() -> runLoop(finalHubUrl, finalToken, finalSessionId, safeParams));

            res.put("ok", true);
            res.put("sessionId", sessionId);
        } catch (Exception e) {
            active.set(false);
            try {
                res.put("ok", false);
                res.put("message", e.getMessage() != null ? e.getMessage() : "启动代点单失败");
            } catch (Exception ignored) {}
        }
        return res;
    }

    public void stop(String reason) {
        cancelled.set(true);
        if (active.getAndSet(false)) {
            overlay.dismiss();
            String msg = reason != null && !reason.isEmpty() ? reason : "已停止接管";
            String sessionId = lastState.optString("sessionId", "");
            String brand = lastState.optString("brand", "");
            emitState(sessionId, "stopped", msg, msg, brand, lastState.optInt("step", 0), lastState.optInt("maxSteps", 18), false, true);
        }
    }

    private String resolveBrandPackage(String brand, String explicitPkg) {
        if (explicitPkg != null && !explicitPkg.trim().isEmpty()) {
            return explicitPkg.trim();
        }
        if (brand == null) return "";
        String lower = brand.toLowerCase();
        for (Map.Entry<String, String> entry : BRAND_PACKAGES.entrySet()) {
            if (lower.contains(entry.getKey().toLowerCase())) {
                return entry.getValue();
            }
        }
        return "";
    }

    private boolean launchPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        try {
            PackageManager pm = service.getPackageManager();
            Intent intent = pm.getLaunchIntentForPackage(pkg);
            if (intent == null) return false;
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            service.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean launchDeepLink(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            service.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isPackageInstalled(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        try {
            return service.getPackageManager().getLaunchIntentForPackage(pkg) != null;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean launchDeepLinkInPackage(String url, String pkg) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (pkg != null && !pkg.isEmpty()) {
                intent.setPackage(pkg);
            }
            if (service.getPackageManager().resolveActivity(intent, 0) == null) {
                return false;
            }
            service.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private String launchDeliveryApp(String keyword) {
        String enc = keyword != null ? Uri.encode(keyword.trim()) : "";
        boolean hasKw = !enc.isEmpty();

        if (isPackageInstalled(MEITUAN_WAIMAI_PKG)) {
            if ((hasKw && launchDeepLinkInPackage("meituanwaimai://waimai.meituan.com/search?query=" + enc, MEITUAN_WAIMAI_PKG))
                || launchPackage(MEITUAN_WAIMAI_PKG)) {
                return MEITUAN_WAIMAI_PKG;
            }
        }
        if (isPackageInstalled(MEITUAN_PKG)) {
            if ((hasKw && launchDeepLinkInPackage("imeituan://www.meituan.com/search?q=" + enc, MEITUAN_PKG))
                || launchPackage(MEITUAN_PKG)) {
                return MEITUAN_PKG;
            }
        }
        if (isPackageInstalled(ELEME_PKG)) {
            if ((hasKw && launchDeepLinkInPackage("eleme://search?keyword=" + enc, ELEME_PKG))
                || launchPackage(ELEME_PKG)) {
                return ELEME_PKG;
            }
        }
        return "";
    }

    private void runLoop(String hubUrl, String token, String sessionId, JSONObject params) {
        String brand = params.optString("brand", "").trim();
        String store = params.optString("store", "").trim();
        String item = params.optString("item", "").trim();
        String specs = params.optString("specs", "").trim();
        String channel = params.optString("channel", "auto").trim();
        String miniProgramName = params.optString("miniProgramName", brand).trim();
        String explicitPkg = params.optString("appPackage", "").trim();
        String deepLinkUrl = params.optString("deepLinkUrl", "").trim();
        String modelOverride = params.optString("modelOverride", "").trim();
        int maxSteps = Math.max(5, Math.min(25, params.optInt("maxSteps", 18)));

        String effectiveChannel = channel;
        String targetPkg = resolveBrandPackage(brand, explicitPkg);
        String launchedPkg = "";

        overlay.showRunning("正在打开" + (brand.isEmpty() ? "点单应用" : brand) + "…", () -> stop("已手动停止接管"));
        emitState(sessionId, "starting", "正在打开" + (brand.isEmpty() ? "点单应用" : brand) + "…", "", brand, 0, maxSteps, false, true);

        boolean launched = false;
        String searchKeyword = !brand.isEmpty() ? brand : item;
        if ("wechat_miniprogram".equalsIgnoreCase(channel)) {
            launched = launchPackage(WECHAT_PKG);
            if (launched) launchedPkg = WECHAT_PKG;
            effectiveChannel = "wechat_miniprogram";
        } else if ("delivery".equalsIgnoreCase(channel)) {
            String delPkg = launchDeliveryApp(searchKeyword);
            if (!delPkg.isEmpty()) {
                launched = true;
                launchedPkg = delPkg;
                effectiveChannel = "delivery";
            } else {
                launched = launchPackage(WECHAT_PKG);
                if (launched) launchedPkg = WECHAT_PKG;
                effectiveChannel = "wechat_miniprogram";
            }
        } else {
            if (!targetPkg.isEmpty()) {
                launched = launchPackage(targetPkg);
                if (launched) {
                    launchedPkg = targetPkg;
                    effectiveChannel = "app";
                }
            }
            if (!launched && !deepLinkUrl.isEmpty() && !deepLinkUrl.toLowerCase().startsWith("weixin://")) {
                launched = launchDeepLink(deepLinkUrl);
                if (launched && !targetPkg.isEmpty()) launchedPkg = targetPkg;
            }
            if (!launched) {
                String delPkg = launchDeliveryApp(searchKeyword);
                if (!delPkg.isEmpty()) {
                    launched = true;
                    launchedPkg = delPkg;
                    effectiveChannel = "delivery";
                }
            }
            if (!launched) {
                launched = launchPackage(WECHAT_PKG);
                if (launched) launchedPkg = WECHAT_PKG;
                effectiveChannel = "wechat_miniprogram";
            }
        }

        if (!launched) {
            active.set(false);
            String msg = "未找到对应的品牌 App 或微信，请先安装";
            overlay.showHandoff(msg, false);
            emitState(sessionId, "error", msg, msg, brand, 0, maxSteps, false, true);
            return;
        }

        Set<String> allowedPackages = new HashSet<>(Arrays.asList(
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "android",
            service.getPackageName()
        ));
        if (!launchedPkg.isEmpty()) allowedPackages.add(launchedPkg);
        if (!targetPkg.isEmpty()) allowedPackages.add(targetPkg);
        if (MEITUAN_PKG.equals(launchedPkg) || MEITUAN_WAIMAI_PKG.equals(launchedPkg)
            || MEITUAN_PKG.equals(targetPkg) || MEITUAN_WAIMAI_PKG.equals(targetPkg)) {
            allowedPackages.add(MEITUAN_PKG);
            allowedPackages.add(MEITUAN_WAIMAI_PKG);
        }
        if ("wechat_miniprogram".equalsIgnoreCase(effectiveChannel)) {
            allowedPackages.add(WECHAT_PKG);
        }

        if (!sleepQuiet(1400)) return;
        // Once launched app has settled, remove our own package from allowedPackages so switching back to CCA yields control
        allowedPackages.remove(service.getPackageName());

        JSONArray history = new JSONArray();
        int[] screenSize = service.getScreenSize();
        int screenW = screenSize[0];
        int screenH = screenSize[1];

        for (int step = 1; step <= maxSteps; step++) {
            if (cancelled.get() || !active.get()) return;

            String curPkg = service.getActiveAppPackage();
            if (step >= 2 && curPkg != null && !curPkg.isEmpty()
                && !service.isImeOrTransientPackage(curPkg)
                && !allowedPackages.contains(curPkg)) {
                if (!sleepQuiet(200)) return;
                curPkg = service.getActiveAppPackage();
                if (curPkg != null && !curPkg.isEmpty()
                    && !service.isImeOrTransientPackage(curPkg)
                    && !allowedPackages.contains(curPkg)) {
                    active.set(false);
                    String msg = "检测到你切走了页面，已交还控制权";
                    overlay.dismiss();
                    emitState(sessionId, "stopped", msg, "foreground_changed:" + curPkg, brand, step, maxSteps, false, true);
                    return;
                }
            }

            // Native Stage-1 payment guardrail
            String screenBlock = service.detectPaymentScreen(brand);
            if (screenBlock != null) {
                finishHandoff(sessionId, "handoff_payment", "已到付款页，请核对后亲自付款", screenBlock, brand, step, maxSteps, true, true);
                return;
            }

            // Hide floating pill briefly so it never obscures top search/nav bars
            overlay.setVisible(false);
            if (!sleepQuiet(50)) {
                overlay.setVisible(true);
                return;
            }
            String screenshotB64 = service.captureScreenshotBase64(432, 55);
            JSONArray uiNodes = service.dumpUiNodes(screenW, screenH, 45);
            overlay.setVisible(true);

            if (cancelled.get() || !active.get()) return;

            JSONObject reqBody = new JSONObject();
            try {
                reqBody.put("sessionId", sessionId);
                reqBody.put("brand", brand);
                reqBody.put("store", store);
                reqBody.put("item", item);
                reqBody.put("specs", specs);
                reqBody.put("channel", effectiveChannel);
                reqBody.put("miniProgramName", miniProgramName);
                reqBody.put("packageName", curPkg != null ? curPkg : "");
                reqBody.put("activityName", service.getCurrentClassName());
                reqBody.put("step", step);
                reqBody.put("maxSteps", maxSteps);
                reqBody.put("history", history);
                reqBody.put("uiNodes", uiNodes);
                if (screenshotB64 != null && !screenshotB64.isEmpty()) {
                    reqBody.put("screenshotBase64", screenshotB64);
                }
            } catch (Exception ignored) {}

            JSONObject stepResp;
            try {
                stepResp = postJson(hubUrl + "/api/phone-agent/step", token, modelOverride, reqBody, 50_000);
            } catch (Exception e) {
                if (cancelled.get()) return;
                active.set(false);
                String errMsg = formatStepErrorMessage(e);
                String detail = e.getMessage() != null && !e.getMessage().isEmpty()
                    ? e.getClass().getSimpleName() + ": " + e.getMessage()
                    : e.getClass().getSimpleName();
                overlay.showHandoff(errMsg, false);
                emitState(sessionId, "error", errMsg, detail, brand, step, maxSteps, false, true);
                return;
            }

            if (cancelled.get() || !active.get()) return;

            JSONObject decision = stepResp.optJSONObject("decision");
            if (decision == null) {
                if (!sleepQuiet(1200)) return;
                continue;
            }

            boolean guardrail = stepResp.optBoolean("guardrailTriggered", false);
            String action = decision.optString("action", "wait");
            String statusText = decision.optString("statusText", "正在操作…");
            String reason = decision.optString("reason", "");

            overlay.updateStatus(statusText);
            emitState(sessionId, "running", statusText, reason, brand, step, maxSteps, guardrail, false);

            if ("handoff_payment".equals(action)) {
                finishHandoff(sessionId, "handoff_payment", statusText.isEmpty() ? "已到结算页，请亲自付款" : statusText, reason, brand, step, maxSteps, guardrail, true);
                return;
            }
            if ("done".equals(action)) {
                finishHandoff(sessionId, "done", statusText.isEmpty() ? "已完成操作" : statusText, reason, brand, step, maxSteps, false, true);
                return;
            }
            if ("need_user".equals(action)) {
                finishHandoff(sessionId, "need_user", statusText.isEmpty() ? "需要你协助确认" : statusText, reason, brand, step, maxSteps, false, false);
                return;
            }

            if ("tap".equals(action)) {
                int nx = decision.optInt("x", 500);
                int ny = decision.optInt("y", 500);
                int px = Math.round((nx / 1000f) * screenW);
                int py = Math.round((ny / 1000f) * screenH);

                // Native Stage-2 payment guardrail right before gesture injection
                String conflict = service.findPaymentConflictAtPoint(px, py);
                if (conflict != null) {
                    finishHandoff(
                        sessionId,
                        "handoff_payment",
                        "已拦截支付点击，请核对后亲自付款",
                        "native_tap_guardrail:" + conflict,
                        brand,
                        step,
                        maxSteps,
                        true,
                        true
                    );
                    return;
                }

                service.performTapPx(px, py);
                appendHistory(history, action, nx, ny, decision.optString("targetText", ""), statusText);
                if (!sleepQuiet(650)) return;
            } else if ("swipe".equals(action)) {
                int nx1 = decision.optInt("x", 500);
                int ny1 = decision.optInt("y", 720);
                int nx2 = decision.optInt("x2", 500);
                int ny2 = decision.optInt("y2", 260);
                long dur = decision.optLong("durationMs", 420);
                service.performSwipePx(
                    (nx1 / 1000f) * screenW,
                    (ny1 / 1000f) * screenH,
                    (nx2 / 1000f) * screenW,
                    (ny2 / 1000f) * screenH,
                    dur
                );
                appendHistory(history, action, nx1, ny1, "", statusText);
                if (!sleepQuiet(550)) return;
            } else if ("input".equals(action)) {
                String text = decision.optString("text", "");
                boolean submit = decision.optBoolean("submit", false);
                float px = decision.has("x") ? (decision.optInt("x", 500) / 1000f) * screenW : -1f;
                float py = decision.has("y") ? (decision.optInt("y", 120) / 1000f) * screenH : -1f;
                service.performInputText(px, py, text, submit);
                appendHistory(history, action, decision.optInt("x", -1), decision.optInt("y", -1), text, statusText);
                if (!sleepQuiet(650)) return;
            } else if ("back".equals(action)) {
                service.performBackAction();
                appendHistory(history, action, -1, -1, "", statusText);
                if (!sleepQuiet(550)) return;
            } else {
                long waitMs = Math.max(500L, Math.min(3000L, decision.optLong("waitMs", 1200L)));
                appendHistory(history, "wait", -1, -1, "", statusText);
                if (!sleepQuiet(waitMs)) return;
            }
        }

        if (!cancelled.get() && active.get()) {
            finishHandoff(
                sessionId,
                "need_user",
                "步数已达上限，请继续确认并付款",
                "max_steps_reached",
                brand,
                maxSteps,
                maxSteps,
                false,
                false
            );
        }
    }

    private void finishHandoff(
        String sessionId,
        String state,
        String statusText,
        String reason,
        String brand,
        int step,
        int maxSteps,
        boolean guardrail,
        boolean isSuccess
    ) {
        active.set(false);
        service.vibrateNotice();
        overlay.showHandoff(statusText, isSuccess);
        emitState(sessionId, state, statusText, reason, brand, step, maxSteps, guardrail, true);
    }

    private void emitState(
        String sessionId,
        String state,
        String statusText,
        String reason,
        String brand,
        int step,
        int maxSteps,
        boolean guardrail,
        boolean reportHub
    ) {
        JSONObject ev = new JSONObject();
        try {
            ev.put("sessionId", sessionId);
            ev.put("state", state);
            ev.put("statusText", statusText);
            ev.put("reason", reason);
            ev.put("brand", brand);
            ev.put("step", step);
            ev.put("maxSteps", maxSteps);
            ev.put("guardrailTriggered", guardrail);
            ev.put("timestamp", System.currentTimeMillis());
        } catch (Exception ignored) {}

        lastState = ev;
        CcaBridgePlugin.emitPhoneAgentStatus(ev);

        if (reportHub) {
            String hubUrl = activeHubUrl;
            String token = activeToken;
            if (hubUrl == null || hubUrl.isEmpty()) {
                hubUrl = CcaHubPoller.getHubBaseUrl(service).trim().replaceAll("/+$", "");
            }
            if (token == null || token.isEmpty()) {
                token = CcaHubPoller.getHubToken(service).trim();
            }
            if (!hubUrl.isEmpty()) {
                final String fHubUrl = hubUrl;
                final String fToken = token;
                reportExecutor.execute(() -> {
                    try {
                        postJson(fHubUrl + "/api/phone-agent/event", fToken, "", ev, 8000);
                    } catch (Exception ignored) {}
                });
            }
        }
    }

    private void appendHistory(JSONArray history, String action, int x, int y, String targetText, String statusText) {
        try {
            JSONObject h = new JSONObject();
            h.put("action", action);
            if (x >= 0 && y >= 0) {
                h.put("x", x);
                h.put("y", y);
            }
            if (targetText != null && !targetText.isEmpty()) h.put("targetText", targetText);
            if (statusText != null && !statusText.isEmpty()) h.put("statusText", statusText);
            history.put(h);
        } catch (Exception ignored) {}
    }

    private boolean sleepQuiet(long ms) {
        try {
            Thread.sleep(ms);
            return !cancelled.get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private static final class HttpStatusException extends Exception {
        final int code;

        HttpStatusException(int code, String body) {
            super("HTTP " + code + (body != null && !body.isEmpty() ? " " + body : ""));
            this.code = code;
        }
    }

    private static String formatStepErrorMessage(Exception e) {
        if (e instanceof SocketTimeoutException) {
            return "助手响应超时，已交还控制权";
        }
        if (e instanceof UnknownHostException || e instanceof ConnectException || e instanceof SSLException) {
            return "无法连接 Hub 服务，已交还控制权";
        }
        if (e instanceof HttpStatusException) {
            int code = ((HttpStatusException) e).code;
            if (code == 404) {
                return "Hub 缺少代点单接口(404)，请重启/升级 Hub";
            }
            if (code == 401 || code == 403) {
                return "Hub 鉴权失败(" + code + ")，请检查 Token";
            }
            if (code == 504) {
                return "云端模型响应超时(504)，已交还控制权";
            }
            if (code == 502 || code == 500 || code == 503) {
                return "云端助手调用失败(" + code + ")，已交还控制权";
            }
            return "Hub 返回异常(HTTP " + code + ")，已交还控制权";
        }
        return "网络异常，已交还控制权";
    }

    private JSONObject postJson(String urlStr, String token, String modelOverride, JSONObject body, int readTimeoutMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(readTimeoutMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            if (token != null && !token.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            if (modelOverride != null && !modelOverride.isEmpty()) {
                conn.setRequestProperty("x-openclaw-model", modelOverride);
            }

            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }

            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String respText = readAll(is);
            if (code < 200 || code >= 300) {
                throw new HttpStatusException(code, respText.length() > 120 ? respText.substring(0, 120) : respText);
            }
            return respText.isEmpty() ? new JSONObject() : new JSONObject(respText);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readAll(InputStream is) {
        if (is == null) return "";
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
            }
            return sb.toString().trim();
        } catch (Exception e) {
            return "";
        }
    }
}
