package com.jarvis.assistant;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.AlarmClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.KeyEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AssistantBridgeClient {

    public interface BridgeCallback {
        void onResult(String spokenResponse, boolean handledByAction);
        void onError(String errorMessage);
    }

    private final Context appContext;
    private final String baseUrl;
    private final ExecutorService ioPool = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    public AssistantBridgeClient(Context context, String baseUrl) {
        this.appContext = context.getApplicationContext();
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    public void sendUtterance(String utterance, String screenContext, BridgeCallback callback) {
        ioPool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(baseUrl + "/api/assistant/brain");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(45000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

                JSONObject reqBody = new JSONObject();
                reqBody.put("utterance", utterance);
                reqBody.put("screenContext", screenContext != null ? screenContext : "");

                byte[] raw = reqBody.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(raw);
                    os.flush();
                }

                int code = conn.getResponseCode();
                InputStream stream = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (stream != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            sb.append(line);
                        }
                    }
                }

                JSONObject json = new JSONObject(sb.toString());
                if (!json.optBoolean("success", false)) {
                    String err = json.optString("error", "Bridge returned unsuccessful status.");
                    postError(callback, err);
                    return;
                }

                String spoken = json.optString("spokenResponse", "");
                JSONArray actions = json.optJSONArray("actions");
                boolean hasActions = actions != null && actions.length() > 0;

                if (hasActions) {
                    mainHandler.post(() -> {
                        String actionFeedback = executeActions(actions);
                        String finalSpoken = actionFeedback != null
                            ? actionFeedback
                            : spoken;

                        if (callback != null) {
                            callback.onResult(finalSpoken, actionFeedback != null);
                        }
                    });
                } else {
                    postResult(callback, spoken, false);
                }
            } catch (Exception e) {
                postError(callback, e.getMessage() != null ? e.getMessage() : "Bridge request failed.");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    public String executeActions(JSONArray actions) {
        if (actions == null) return null;
        StringBuilder feedback = new StringBuilder();
        for (int i = 0; i < actions.length(); i++) {
            JSONObject act = actions.optJSONObject(i);
            if (act == null) continue;
            String type = act.optString("type", "");
            String actionFeedback = null;
            switch (type) {
                case "OPEN_APP": {
                    String target = act.optString("target", "").trim();
                    boolean opened = launchAppByName(target);
                    actionFeedback = opened
                        ? "Opening " + target + "."
                        : "I couldn't find or open " + target + ".";
                    break;
                }
                case "YOUTUBE_SEARCH": {
                    String q = Uri.encode(act.optString("query", ""));
                    boolean opened = openUri(
                        "https://www.youtube.com/results?search_query=" + q
                    );
                    actionFeedback = opened
                        ? "Opening YouTube search."
                        : "I couldn't open YouTube search.";
                    break;
                }
                case "WEB_SEARCH": {
                    String q = Uri.encode(act.optString("query", ""));
                    boolean opened = openUri(
                        "https://www.google.com/search?q=" + q
                    );
                    actionFeedback = opened
                        ? "Opening web search."
                        : "I couldn't open web search.";
                    break;
                }
                case "TYPE_TEXT": {
                    DeviceAccessibilityService service =
                        DeviceAccessibilityService.instance;

                    String text = act.optString("text", "");
                    String target = act.optString("target", "").trim();
                    boolean entered = false;

                    if (service != null) {
                        if (target.isEmpty()) {
                            entered = service.setTextInFocusedField(text);
                        } else {
                            entered = service.setTextByHint(target, text);
                        }
                    }

                    actionFeedback = entered
                        ? "Text entered."
                        : "I couldn't enter the text. Please focus the intended field and try again.";
                    break;
                }
                case "UI_TAP": {
                    DeviceAccessibilityService service =
                        DeviceAccessibilityService.instance;
                    boolean clicked = service != null &&
                        service.clickNodeByText(act.optString("target", ""));
                    actionFeedback = clicked
                        ? "Tapped the requested item."
                        : "I couldn't tap that item. Check that the accessibility service is enabled and the item is visible.";
                    break;
                }
                case "UI_SCROLL": {
                    DeviceAccessibilityService service =
                        DeviceAccessibilityService.instance;
                    String direction = act.optString("direction", "");
                    boolean scrolled = false;

                    if (service != null) {
                        if ("down".equalsIgnoreCase(direction)) {
                            scrolled = service.scrollDown();
                        } else if ("up".equalsIgnoreCase(direction)) {
                            scrolled = service.scrollUp();
                        }
                    }

                    actionFeedback = scrolled
                        ? "Scroll action requested."
                        : "I couldn't scroll. Check that the screen is scrollable and accessibility is enabled.";
                    break;
                }
                case "UI_GLOBAL": {
                    String globalAct = act.optString("action", "");
                    boolean performed = false;

                    if ("HOME".equalsIgnoreCase(globalAct)) {
                        Intent home = new Intent(Intent.ACTION_MAIN);
                        home.addCategory(Intent.CATEGORY_HOME);
                        home.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        performed = safeStartActivity(home);
                    } else if ("BACK".equalsIgnoreCase(globalAct)) {
                        DeviceAccessibilityService service =
                            DeviceAccessibilityService.instance;
                        performed = service != null &&
                            service.performGlobalAction(
                                android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK
                            );
                    }

                    actionFeedback = performed
                        ? "System navigation action requested."
                        : "I couldn't perform that navigation action. Check accessibility settings.";
                    break;
                }
                case "VOLUME": {
                    AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
                    String dir = act.optString("direction", "");
                    boolean performed = false;

                    try {
                        if (am != null) {
                            int flag = AudioManager.ADJUST_SAME;

                            if ("up".equals(dir)) {
                                flag = AudioManager.ADJUST_RAISE;
                            } else if ("down".equals(dir)) {
                                flag = AudioManager.ADJUST_LOWER;
                            } else if ("mute".equals(dir)) {
                                flag = AudioManager.ADJUST_MUTE;
                            } else {
                                actionFeedback = "I didn't recognize that volume command.";
                                break;
                            }

                            am.adjustStreamVolume(
                                AudioManager.STREAM_MUSIC,
                                flag,
                                AudioManager.FLAG_SHOW_UI
                            );
                            performed = true;
                        }
                    } catch (Exception ignored) {
                        performed = false;
                    }

                    if (actionFeedback == null) {
                        actionFeedback = performed
                            ? "Volume adjustment requested."
                            : "I couldn't adjust the volume.";
                    }
                    break;
                }
                case "RINGER_MODE": {
                    AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
                    String mode = act.optString("mode", "");
                    int requestedMode = -1;

                    if ("silent".equals(mode)) {
                        requestedMode = AudioManager.RINGER_MODE_SILENT;
                    } else if ("vibrate".equals(mode)) {
                        requestedMode = AudioManager.RINGER_MODE_VIBRATE;
                    } else if ("normal".equals(mode)) {
                        requestedMode = AudioManager.RINGER_MODE_NORMAL;
                    }

                    boolean changed = false;
                    try {
                        if (am != null && requestedMode != -1) {
                            am.setRingerMode(requestedMode);
                            changed = am.getRingerMode() == requestedMode;
                        }
                    } catch (Exception ignored) {
                        changed = false;
                    }

                    actionFeedback = changed
                        ? "Ringer mode set to " + mode + "."
                        : "I couldn't change the ringer mode. Check your device permissions and settings.";
                    break;
                }
                case "TORCH": {
                    boolean enabled = act.optBoolean("enabled", false);
                    boolean changed = setTorchEnabled(enabled);
                    actionFeedback = changed
                        ? (enabled ? "Torch turned on." : "Torch turned off.")
                        : "I couldn't change the torch. Check camera permission and flash availability.";
                    break;
                }
                case "TAKE_PHOTO": {
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cam.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(cam);

                    actionFeedback = opened
                        ? "Opening the camera."
                        : "I couldn't open the camera.";
                    break;
                }
                case "BRIGHTNESS": {
                    boolean changed = setScreenBrightness(
                        act.optInt("percent", -1),
                        act.optString("direction", "")
                    );
                    actionFeedback = changed
                        ? "Brightness setting updated."
                        : "I couldn't update brightness. JARVIS may need permission to modify system settings.";
                    break;
                }
                case "MEDIA": {
                    AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
                    String mediaAction = act.optString("action", "");
                    int keyCode = -1;

                    if ("next".equals(mediaAction)) {
                        keyCode = KeyEvent.KEYCODE_MEDIA_NEXT;
                    } else if ("previous".equals(mediaAction)) {
                        keyCode = KeyEvent.KEYCODE_MEDIA_PREVIOUS;
                    } else if ("pause".equals(mediaAction)) {
                        keyCode = KeyEvent.KEYCODE_MEDIA_PAUSE;
                    } else if ("play".equals(mediaAction)) {
                        keyCode = KeyEvent.KEYCODE_MEDIA_PLAY;
                    } else if ("play_pause".equals(mediaAction) || "toggle".equals(mediaAction)) {
                        keyCode = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
                    }

                    boolean performed = false;
                    try {
                        if (am != null && keyCode != -1) {
                            am.dispatchMediaKeyEvent(
                                new KeyEvent(KeyEvent.ACTION_DOWN, keyCode)
                            );
                            am.dispatchMediaKeyEvent(
                                new KeyEvent(KeyEvent.ACTION_UP, keyCode)
                            );
                            performed = true;
                        }
                    } catch (Exception ignored) {
                        performed = false;
                    }

                    actionFeedback = performed
                        ? "Media control request sent."
                        : "I couldn't perform that media control.";
                    break;
                }
                case "SETTINGS_PANEL": {
                    String panel = act.optString("panel", "");
                    Intent intent;

                    if ("wifi".equals(panel)) {
                        intent = new Intent(Settings.Panel.ACTION_WIFI);
                    } else if ("bluetooth".equals(panel)) {
                        intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
                    } else if ("volume".equals(panel)) {
                        intent = new Intent(Settings.Panel.ACTION_VOLUME);
                    } else if ("display".equals(panel)) {
                        intent = new Intent(Settings.ACTION_DISPLAY_SETTINGS);
                    } else {
                        intent = new Intent(Settings.ACTION_SETTINGS);
                    }

                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(intent);

                    actionFeedback = opened
                        ? "Opening settings."
                        : "I couldn't open that settings screen.";
                    break;
                }
                case "CALL_DIAL": {
                    String target = act.optString("target", "").trim();

                    if (target.isEmpty()) {
                        actionFeedback = "I need a phone number to open the dialer.";
                        break;
                    }

                    Intent dial = new Intent(
                        Intent.ACTION_DIAL,
                        Uri.parse("tel:" + Uri.encode(target))
                    );
                    dial.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(dial);

                    actionFeedback = opened
                        ? "Opening the dialer. Please review the number before calling."
                        : "I couldn't open the dialer.";
                    break;
                }
                case "COMPOSE_SMS": {
                    String target = act.optString("target", "").trim();
                    String body = act.optString("message", "").trim();

                    if (target.isEmpty()) {
                        actionFeedback = "I need a phone number to open the message composer.";
                        break;
                    }

                    Intent sms = new Intent(
                        Intent.ACTION_SENDTO,
                        Uri.parse("smsto:" + Uri.encode(target))
                    );
                    sms.putExtra("sms_body", body);
                    sms.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(sms);

                    actionFeedback = opened
                        ? "Opening your message composer. Review the message before sending."
                        : "I couldn't open the message composer.";
                    break;
                }
                case "SET_ALARM": {
                    int hour = act.optInt("hour", 7);
                    int minute = act.optInt("minute", 30);

                    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
                        actionFeedback = "That alarm time is invalid.";
                        break;
                    }

                    Intent alarm = new Intent(AlarmClock.ACTION_SET_ALARM);
                    alarm.putExtra(AlarmClock.EXTRA_HOUR, hour);
                    alarm.putExtra(AlarmClock.EXTRA_MINUTES, minute);
                    alarm.putExtra(AlarmClock.EXTRA_SKIP_UI, false);
                    alarm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(alarm);

                    actionFeedback = opened
                        ? "Opening the alarm confirmation screen."
                        : "I couldn't open the alarm screen.";
                    break;
                }
                case "SET_TIMER": {
                    int seconds = act.optInt("seconds", 60);
                    String label = act.optString("label", "JARVIS Timer");

                    if (seconds <= 0) {
                        actionFeedback = "Please provide a timer duration greater than zero.";
                        break;
                    }

                    Intent timer = new Intent(AlarmClock.ACTION_SET_TIMER);
                    timer.putExtra(AlarmClock.EXTRA_LENGTH, seconds);
                    timer.putExtra(AlarmClock.EXTRA_MESSAGE, label);
                    timer.putExtra(AlarmClock.EXTRA_SKIP_UI, false);
                    timer.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    boolean opened = safeStartActivity(timer);

                    actionFeedback = opened
                        ? "Opening the timer confirmation screen."
                        : "I couldn't open the timer screen.";
                    break;
                }
                default:
                    break;
            }

            if (actionFeedback != null && !actionFeedback.isEmpty()) {
                if (feedback.length() > 0) feedback.append(" ");
                feedback.append(actionFeedback);
            }
        }
        return feedback.length() == 0 ? null : feedback.toString();
    }

    private boolean setTorchEnabled(boolean enabled) {
        try {
            CameraManager cm = (CameraManager) appContext.getSystemService(Context.CAMERA_SERVICE);
            if (cm == null) return false;

            for (String id : cm.getCameraIdList()) {
                CameraCharacteristics chars = cm.getCameraCharacteristics(id);
                Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                Boolean hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);

                if (facing != null &&
                        facing == CameraCharacteristics.LENS_FACING_BACK &&
                        Boolean.TRUE.equals(hasFlash)) {
                    cm.setTorchMode(id, enabled);
                    return true;
                }
            }
        } catch (Exception ignored) {
            return false;
        }
        return false;
    }

    private boolean setScreenBrightness(int percent, String direction) {
        boolean validPercent = percent >= 0 && percent <= 100;
        boolean validDirection =
            "up".equals(direction) ||
            "brighter".equals(direction) ||
            "down".equals(direction) ||
            "dimmer".equals(direction);

        if (!validPercent && !(percent == -1 && validDirection)) {
            return false;
        }

        if (!Settings.System.canWrite(appContext)) {
            Intent intent = new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS);
            intent.setData(Uri.parse("package:" + appContext.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            safeStartActivity(intent);
            return false;
        }

        try {
            ContentResolver resolver = appContext.getContentResolver();

            boolean modeSet = Settings.System.putInt(
                resolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            );

            int current = Settings.System.getInt(
                resolver,
                Settings.System.SCREEN_BRIGHTNESS,
                128
            );

            int target;
            if (percent >= 0) {
                target = (Math.min(100, Math.max(0, percent)) * 255) / 100;
            } else if ("up".equals(direction) || "brighter".equals(direction)) {
                target = Math.min(255, current + 45);
            } else if ("down".equals(direction) || "dimmer".equals(direction)) {
                target = Math.max(10, current - 45);
            } else {
                target = current;
            }

            boolean brightnessSet = Settings.System.putInt(
                resolver,
                Settings.System.SCREEN_BRIGHTNESS,
                target
            );

            return modeSet && brightnessSet;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean launchAppByName(String name) {
        if (name == null || name.trim().isEmpty()) return false;

        String lower = name.trim().toLowerCase();
        String packageName = null;

        if (lower.contains("youtube")) {
            packageName = "com.google.android.youtube";
        } else if (lower.contains("chrome") || lower.contains("browser")) {
            packageName = "com.android.chrome";
        } else if (lower.contains("spotify")) {
            packageName = "com.spotify.music";
        }

        if (packageName != null) {
            Intent launch = appContext.getPackageManager()
                .getLaunchIntentForPackage(packageName);

            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (safeStartActivity(launch)) return true;
            }
        }

        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);

        for (android.content.pm.ResolveInfo info :
                appContext.getPackageManager().queryIntentActivities(mainIntent, 0)) {
            CharSequence label = info.loadLabel(appContext.getPackageManager());

            if (label != null &&
                    label.toString().toLowerCase().contains(lower)) {
                Intent pkgIntent = appContext.getPackageManager()
                    .getLaunchIntentForPackage(info.activityInfo.packageName);

                if (pkgIntent != null) {
                    pkgIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    return safeStartActivity(pkgIntent);
                }
            }
        }

        return false;
    }

    private boolean openUri(String uriString) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uriString));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            return safeStartActivity(intent);
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean safeStartActivity(Intent intent) {
        try {
            appContext.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void postResult(BridgeCallback cb, String spoken, boolean handledByAction) {
        if (cb == null) return;
        mainHandler.post(() -> cb.onResult(spoken, handledByAction));
    }

    private void postError(BridgeCallback cb, String err) {
        if (cb == null) return;
        mainHandler.post(() -> cb.onError(err));
    }

    public void shutdown() {
        ioPool.shutdownNow();
    }
}
