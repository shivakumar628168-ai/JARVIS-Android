package com.jarvis.assistant;

import android.app.Activity;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothProfile;
import android.app.role.RoleManager;
import android.hardware.ConsumerIrManager;
import android.media.AudioManager;
import android.media.AudioDeviceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import java.util.Locale;
import android.Manifest;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.Intent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.webkit.*;
import android.net.Uri;
import android.provider.Telephony;
import android.database.Cursor;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.LinkedHashMap;
import java.util.HashSet;

public class MainActivity extends Activity {

    private BroadcastReceiver backgroundVoiceReceiver;
    private boolean backgroundVoiceReceiverRegistered = false;

    private static final int PERMISSION_REQUEST_CODE = 101;
    private static final int NOTIFICATION_PERMISSION_REQUEST_CODE = 103;
    private static final int BACKGROUND_VOICE_PERMISSION_REQUEST_CODE = 104;
    private static final int DIRECT_CALL_PERMISSION_REQUEST_CODE = 105;
    private static final int BLUETOOTH_PERMISSION_REQUEST_CODE = 107;
    private String pendingCallNumber = null;
    private static final int FILE_CHOOSER_REQUEST_CODE = 102;
    private ValueCallback<Uri[]> filePathCallback;

    private WebView webView;

    // Connected Bluetooth devices discovered through supported Android profiles.
    private BluetoothAdapter bluetoothAdapter;

    private final Map<Integer, BluetoothProfile> bluetoothProfileProxies =
        new LinkedHashMap<>();

    private final Map<String, String> bluetoothConnectedDevices =
        new LinkedHashMap<>();

    private final Set<Integer> bluetoothProfilesWaiting = new HashSet<>();

    private boolean bluetoothRequestActive = false;
    private int bluetoothRequestGeneration = 0;

    private final Handler bluetoothHandler =
        new Handler(Looper.getMainLooper());

    private Runnable bluetoothScanTimeout = null;

    private BluetoothProfile.ServiceListener bluetoothProfileListener;

    private void beginBluetoothConnectedDeviceRequest(
            BluetoothManager manager, BluetoothAdapter adapter) {

        if (bluetoothRequestActive) return;

        bluetoothRequestActive = true;
        bluetoothAdapter = adapter;
        bluetoothConnectedDevices.clear();
        bluetoothProfilesWaiting.clear();

        final int requestGeneration = ++bluetoothRequestGeneration;

        // Each scan gets its own listener. Late callbacks from an older
        // scan are ignored and their profile proxies are closed.
        bluetoothProfileListener = new BluetoothProfile.ServiceListener() {
            @Override
            public void onServiceConnected(
                    int profile, BluetoothProfile proxy) {

                if (!bluetoothRequestActive ||
                        requestGeneration != bluetoothRequestGeneration) {
                    try {
                        adapter.closeProfileProxy(profile, proxy);
                    } catch (RuntimeException e) {
                        android.util.Log.w(
                            "JARVIS", "Late Bluetooth proxy cleanup failed", e
                        );
                    }
                    return;
                }

                bluetoothProfileProxies.put(profile, proxy);
                collectBluetoothProfileDevices(proxy);
                bluetoothProfilesWaiting.remove(profile);

                if (bluetoothProfilesWaiting.isEmpty()) {
                    publishBluetoothConnectedDevices();
                }
            }

            @Override
            public void onServiceDisconnected(int profile) {
                if (requestGeneration != bluetoothRequestGeneration) return;

                bluetoothProfileProxies.remove(profile);
                bluetoothProfilesWaiting.remove(profile);

                if (bluetoothRequestActive &&
                        bluetoothProfilesWaiting.isEmpty()) {
                    publishBluetoothConnectedDevices();
                }
            }
        };

        try {
            // Read connected Bluetooth LE devices.
            for (BluetoothDevice device :
                    manager.getConnectedDevices(BluetoothProfile.GATT)) {
                addBluetoothConnectedDevice(device);
            }

            // Classic audio profiles.
            requestBluetoothProfile(adapter, BluetoothProfile.A2DP);
            requestBluetoothProfile(adapter, BluetoothProfile.HEADSET);

            // Hearing Aid profile.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                requestBluetoothProfile(adapter, BluetoothProfile.HEARING_AID);
            }

            // Newer LE Audio and hearing-access profiles.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                requestBluetoothProfile(adapter, BluetoothProfile.LE_AUDIO);
                requestBluetoothProfile(adapter, BluetoothProfile.HAP_CLIENT);
            }

        } catch (SecurityException e) {
            android.util.Log.e(
                "JARVIS", "Bluetooth connection access denied", e
            );
        }

        // Never leave the UI waiting indefinitely for Android callbacks.
        bluetoothScanTimeout = () -> {
            if (bluetoothRequestActive &&
                    requestGeneration == bluetoothRequestGeneration) {
                android.util.Log.w(
                    "JARVIS",
                    "Bluetooth profile scan timed out; publishing discovered devices"
                );
                publishBluetoothConnectedDevices();
            }
        };

        bluetoothHandler.postDelayed(bluetoothScanTimeout, 4000);

        if (bluetoothProfilesWaiting.isEmpty()) {
            publishBluetoothConnectedDevices();
        }
    }

    private void requestBluetoothProfile(
            BluetoothAdapter adapter, int profile) {

        bluetoothProfilesWaiting.add(profile);

        try {
            boolean requested = adapter.getProfileProxy(
                this, bluetoothProfileListener, profile
            );

            if (!requested) {
                bluetoothProfilesWaiting.remove(profile);
                android.util.Log.d(
                    "JARVIS", "Bluetooth profile not supported: " + profile
                );
            }
        } catch (RuntimeException e) {
            bluetoothProfilesWaiting.remove(profile);
            android.util.Log.w(
                "JARVIS", "Bluetooth profile unavailable: " + profile, e
            );
        }
    }

    private void collectBluetoothProfileDevices(BluetoothProfile profile) {
        if (profile == null) return;

        try {
            for (BluetoothDevice device : profile.getConnectedDevices()) {
                addBluetoothConnectedDevice(device);
            }
        } catch (SecurityException e) {
            android.util.Log.w(
                "JARVIS", "Cannot read connected Bluetooth profile", e
            );
        }
    }

    private void addBluetoothConnectedDevice(BluetoothDevice device) {
        if (device == null) return;

        try {
            String address = device.getAddress();
            String name = device.getName();

            if (address != null) {
                bluetoothConnectedDevices.put(
                    address,
                    name == null || name.trim().isEmpty()
                        ? "Bluetooth device" : name
                );
            }
        } catch (SecurityException e) {
            android.util.Log.w(
                "JARVIS", "Cannot read Bluetooth device name", e
            );
        }
    }

    private void publishBluetoothConnectedDevices() {
        bluetoothRequestActive = false;

        if (bluetoothScanTimeout != null) {
            bluetoothHandler.removeCallbacks(bluetoothScanTimeout);
            bluetoothScanTimeout = null;
        }

        try {
            JSONArray devices = new JSONArray();

            for (String name : bluetoothConnectedDevices.values()) {
                JSONObject item = new JSONObject();
                item.put("name", name);
                item.put("status", "CONNECTED");
                devices.put(item);
            }

            JSONObject result = new JSONObject();
            result.put("available", true);
            result.put("enabled", true);
            result.put("devices", devices);

            runOnUiThread(() -> {
                if (webView != null) {
                    webView.evaluateJavascript(
                        "window.jarvisBluetoothConnectedDevicesUpdated && " +
                        "window.jarvisBluetoothConnectedDevicesUpdated(" +
                        result.toString() + ");",
                        null
                    );
                }
            });
        } catch (Exception e) {
            android.util.Log.e(
                "JARVIS", "Could not publish Bluetooth connections", e
            );
        }
    }

    private void closeBluetoothProfileProxies() {
        if (bluetoothAdapter == null) return;

        for (Map.Entry<Integer, BluetoothProfile> entry :
                new LinkedHashMap<>(bluetoothProfileProxies).entrySet()) {
            try {
                bluetoothAdapter.closeProfileProxy(
                    entry.getKey(), entry.getValue()
                );
            } catch (RuntimeException e) {
                android.util.Log.w(
                    "JARVIS", "Bluetooth profile cleanup failed", e
                );
            }
        }

        bluetoothProfileProxies.clear();
    }

    private TextToSpeech textToSpeech;
    private boolean ttsReady = false;
    private String pendingSpeech = null;
    private PermissionRequest pendingWebPermissionRequest;
    private String[] pendingWebResources;
    private String[] pendingAndroidPermissions;

    public class AppBridge {
        @JavascriptInterface
        public void speak(String message) {
            if (message == null || message.trim().isEmpty()) return;
            runOnUiThread(() -> {
                if (ttsReady && textToSpeech != null) {
                    textToSpeech.speak(message, TextToSpeech.QUEUE_FLUSH, null, "JARVIS_UTTERANCE");
                } else {
                    pendingSpeech = message;
                }
            });
        }
        @JavascriptInterface
        public boolean requestDirectCall(String number) {
            if (number == null) return false;

            String cleaned = number.replaceAll("[^0-9+]", "");
            if (cleaned.isEmpty() || cleaned.length() > 20) return false;

            runOnUiThread(() -> {
                pendingCallNumber = cleaned;

                if (checkSelfPermission(Manifest.permission.CALL_PHONE)
                        == PackageManager.PERMISSION_GRANTED) {
                    placeDirectCall(cleaned);
                } else {
                    requestPermissions(
                        new String[]{Manifest.permission.CALL_PHONE},
                        DIRECT_CALL_PERMISSION_REQUEST_CODE
                    );
                }
            });
            return true;
        }

        @JavascriptInterface
        public void setBackgroundVoice(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) {
                    requestBackgroundVoicePermission();
                } else {
                    Intent serviceIntent = new Intent(MainActivity.this, JarvisService.class);
                    serviceIntent.setAction(JarvisService.ACTION_STOP_BACKGROUND_VOICE);
                    if (Build.VERSION.SDK_INT >= 26) {
                        startForegroundService(serviceIntent);
                    } else {
                        startService(serviceIntent);
                    }
                }
            });
        }

        @JavascriptInterface
        public void pauseBackgroundVoiceForTap() {
            Intent intent = new Intent(MainActivity.this, JarvisService.class);
            intent.setAction(JarvisService.ACTION_PAUSE_BACKGROUND_VOICE);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
            else startService(intent);
        }

        @JavascriptInterface
        public void resumeBackgroundVoiceAfterTap() {
            Intent intent = new Intent(MainActivity.this, JarvisService.class);
            intent.setAction(JarvisService.ACTION_RESUME_BACKGROUND_VOICE);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
            else startService(intent);
        }

        @JavascriptInterface
        public boolean openApp(String name) {
            String requested = name == null ? "" : name.trim();
            if (requested.isEmpty()) return false;

            String systemTarget = requested.toLowerCase(Locale.ROOT);

            if (systemTarget.equals("bluetooth") ||
                systemTarget.equals("bluetooth settings")) {
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent("android.settings.BLUETOOTH_SETTINGS"));
                    } catch (RuntimeException e) {
                        android.util.Log.e("JARVIS", "Bluetooth settings failed", e);
                    }
                });
                return true;
            }

            if (systemTarget.equals("hotspot") ||
                systemTarget.equals("mobile hotspot") ||
                systemTarget.equals("hotspot settings") ||
                systemTarget.equals("tethering")) {
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent("android.settings.TETHER_SETTINGS"));
                    } catch (RuntimeException e) {
                        try {
                            startActivity(new Intent(android.provider.Settings.ACTION_WIRELESS_SETTINGS));
                        } catch (RuntimeException fallback) {
                            android.util.Log.e("JARVIS", "Hotspot settings failed", fallback);
                        }
                    }
                });
                return true;
            }

            if (requested.equalsIgnoreCase("settings")) {
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent(
                            android.provider.Settings.ACTION_SETTINGS
                        ));
                    } catch (RuntimeException e) {
                        android.util.Log.e("JARVIS", "Settings launch failed", e);
                    }
                });
                return true;
            }

            String target = requested;

            switch (requested.toLowerCase(Locale.ROOT)) {
                case "maps":
                case "google maps":
                    target = "Maps";
                    break;
                case "watsapp":
                    target = "WhatsApp";
                    break;
                case "browser":
                    target = "Chrome";
                    break;
                case "phone":
                case "dialer":
                    target = "Phone";
                    break;
                case "camera":
                    target = "Camera";
                    break;
            }

            Intent query = new Intent(Intent.ACTION_MAIN);
            query.addCategory(Intent.CATEGORY_LAUNCHER);

            List<ResolveInfo> apps =
                getPackageManager().queryIntentActivities(query, 0);

            ResolveInfo selected = null;
            String wanted = target.toLowerCase(Locale.ROOT).trim();

            for (ResolveInfo info : apps) {
                if (info.activityInfo == null) continue;

                CharSequence label = info.loadLabel(getPackageManager());
                if (label == null) continue;

                String installedName =
                    label.toString().toLowerCase(Locale.ROOT).trim();

                if (installedName.equals(wanted) ||
                    installedName.contains(wanted) ||
                    wanted.contains(installedName)) {
                    selected = info;
                    if (installedName.equals(wanted)) break;
                }
            }

            if (selected == null) return false;

            Intent launch = new Intent(Intent.ACTION_MAIN);
            launch.addCategory(Intent.CATEGORY_LAUNCHER);
            launch.setClassName(
                selected.activityInfo.packageName,
                selected.activityInfo.name
            );

            runOnUiThread(() -> {
                try {
                    startActivity(launch);
                } catch (RuntimeException e) {
                    android.util.Log.e("JARVIS", "App launch failed", e);
                }
            });

            return true;
        }

        @JavascriptInterface
        public boolean setAlarm(int hour, int minute, String label) {
            if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
                return false;
            }

            try {
                Intent intent = new Intent(
                    android.provider.AlarmClock.ACTION_SET_ALARM
                );

                intent.putExtra(android.provider.AlarmClock.EXTRA_HOUR, hour);
                intent.putExtra(android.provider.AlarmClock.EXTRA_MINUTES, minute);
                intent.putExtra(
                    android.provider.AlarmClock.EXTRA_MESSAGE,
                    label == null || label.trim().isEmpty()
                        ? "JARVIS Alarm"
                        : label.trim()
                );
                intent.putExtra(
                    android.provider.AlarmClock.EXTRA_SKIP_UI,
                    false
                );

                runOnUiThread(() -> {
                    try {
                        startActivity(intent);

                        android.util.Log.i(
                            "JARVIS",
                            "Native alarm creation screen opened for " + hour + ":" + minute
                        );
                    } catch (RuntimeException e) {
                        android.util.Log.e(
                            "JARVIS",
                            "Unable to open alarm creation screen",
                            e
                        );
                    }
                });

                return true;
            } catch (RuntimeException e) {
                android.util.Log.e("JARVIS", "Unable to open alarm creation screen", e);
                return false;
            }
        }

        @JavascriptInterface
        public boolean openWhatsAppDraft(String phone, String message) {
            if (phone == null || message == null) return false;

            String cleanPhone = phone.replaceAll("[^0-9]", "");
            String cleanMessage = message.trim();

            if (cleanPhone.length() < 7 || cleanPhone.length() > 15) return false;
            if (cleanMessage.isEmpty() || cleanMessage.length() > 2000) return false;

            try {
                String encoded = java.net.URLEncoder.encode(cleanMessage, "UTF-8");
                String url = "whatsapp://send?phone=" + cleanPhone + "&text=" + encoded;

                Intent intent = new Intent(Intent.ACTION_VIEW,
                    android.net.Uri.parse(url));
                intent.setPackage("com.whatsapp");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

                runOnUiThread(() -> {
                    try {
                        startActivity(intent);
                    } catch (RuntimeException e) {
                        android.util.Log.e("JARVIS", "WhatsApp draft launch failed", e);
                    }
                });

                return true;
            } catch (Exception e) {
                android.util.Log.e("JARVIS", "WhatsApp draft preparation failed", e);
                return false;
            }
        }

        @JavascriptInterface
        public void requestDefaultSmsRole() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    android.util.Log.w("JARVIS", "SMS role request requires Android 10 or newer.");
                    return;
                }

                RoleManager roleManager = getSystemService(RoleManager.class);

                if (roleManager == null ||
                    !roleManager.isRoleAvailable(RoleManager.ROLE_SMS)) {
                    android.util.Log.e("JARVIS", "SMS role is unavailable.");
                    return;
                }

                if (roleManager.isRoleHeld(RoleManager.ROLE_SMS)) {
                    android.util.Log.i("JARVIS", "JARVIS is already the default SMS app.");
                    return;
                }

                try {
                    startActivityForResult(
                        roleManager.createRequestRoleIntent(RoleManager.ROLE_SMS),
                        106
                    );
                } catch (RuntimeException e) {
                    android.util.Log.e("JARVIS", "Could not request SMS role.", e);
                }
            });
        }

        @JavascriptInterface
        public boolean isDefaultSmsApp() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                return false;
            }

            RoleManager roleManager = getSystemService(RoleManager.class);
            return roleManager != null
                && roleManager.isRoleHeld(RoleManager.ROLE_SMS);
        }

        @JavascriptInterface
        public String getSmsInbox(int requestedLimit) {
            if (!isDefaultSmsApp()) {
                return "{\"error\":\"JARVIS is not the default SMS app.\"}";
            }

            if (checkSelfPermission(Manifest.permission.READ_SMS)
                    != PackageManager.PERMISSION_GRANTED) {
                return "{\"error\":\"SMS read permission is not available.\"}";
            }

            int limit = Math.max(1, Math.min(requestedLimit, 100));
            JSONArray messages = new JSONArray();

            String[] projection = {
                "_id", "address", "body", "date"
            };

            try (Cursor cursor = getContentResolver().query(
                    Telephony.Sms.Inbox.CONTENT_URI,
                    projection,
                    null,
                    null,
                    "date DESC")) {

                if (cursor == null) return messages.toString();

                while (cursor.moveToNext() && messages.length() < limit) {
                    JSONObject item = new JSONObject();
                    item.put("id", cursor.getLong(0));
                    item.put("address", cursor.getString(1));
                    item.put("body", cursor.getString(2));
                    item.put("date", cursor.getLong(3));
                    messages.put(item);
                }

                return messages.toString();

            } catch (Exception e) {
                android.util.Log.e("JARVIS", "SMS inbox read failed.", e);
                return "{\"error\":\"Could not read the SMS inbox.\"}";
            }
        }


        @JavascriptInterface
        public String getBluetoothPairedDevices() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
                    != PackageManager.PERMISSION_GRANTED) {

                runOnUiThread(() -> requestPermissions(
                    new String[]{Manifest.permission.BLUETOOTH_CONNECT},
                    BLUETOOTH_PERMISSION_REQUEST_CODE
                ));

                return "{\"permissionRequired\":true,\"devices\":[]}";
            }

            try {
                BluetoothManager manager = (BluetoothManager)
                    getSystemService(BLUETOOTH_SERVICE);

                if (manager == null || manager.getAdapter() == null) {
                    return "{\"available\":false,\"devices\":[]}";
                }

                BluetoothAdapter adapter = manager.getAdapter();

                if (!adapter.isEnabled()) {
                    return "{\"enabled\":false,\"devices\":[]}";
                }

                JSONArray devices = new JSONArray();

                for (BluetoothDevice device : adapter.getBondedDevices()) {
                    JSONObject item = new JSONObject();
                    String name = device.getName();

                    item.put(
                        "name",
                        name == null || name.trim().isEmpty()
                            ? "Unknown Bluetooth device" : name
                    );
                    item.put("bondState", device.getBondState());
                    item.put("type", device.getType());
                    devices.put(item);
                }

                JSONObject result = new JSONObject();
                result.put("available", true);
                result.put("enabled", true);
                result.put("devices", devices);
                return result.toString();

            } catch (SecurityException e) {
                return "{\"permissionRequired\":true,\"devices\":[]}";
            } catch (Exception e) {
                android.util.Log.e("JARVIS", "Bluetooth device listing failed", e);
                return "{\"error\":\"Could not read paired Bluetooth devices.\",\"devices\":[]}";
            }
        }

        @JavascriptInterface
        public String getBluetoothConnectedDevices() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                    new String[]{android.Manifest.permission.BLUETOOTH_CONNECT},
                    BLUETOOTH_PERMISSION_REQUEST_CODE
                );
                return "{\"permissionRequired\":true,\"devices\":[]}";
            }

            try {
                BluetoothManager manager =
                    (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
                BluetoothAdapter adapter =
                    manager != null ? manager.getAdapter() : null;

                if (adapter == null) {
                    return "{\"available\":false,\"devices\":[]}";
                }

                if (!adapter.isEnabled()) {
                    return "{\"enabled\":false,\"devices\":[]}";
                }

                runOnUiThread(() ->
                    beginBluetoothConnectedDeviceRequest(manager, adapter)
                );

                return "{\"available\":true,\"enabled\":true," +
                       "\"checking\":true,\"devices\":[]}";
            } catch (SecurityException e) {
                return "{\"permissionRequired\":true,\"devices\":[]}";
            } catch (Exception e) {
                return "{\"error\":\"Could not read connected devices.\"," +
                       "\"devices\":[]}";
            }
        }

        @JavascriptInterface
        public String getAvailableAudioOutputs() {
            try {
                AudioManager audioManager =
                    (AudioManager) getSystemService(AUDIO_SERVICE);

                if (audioManager == null) {
                    return "{\"error\":\"Audio service unavailable.\",\"outputs\":[]}";
                }

                AudioDeviceInfo[] devices =
                    audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS);

                JSONArray outputs = new JSONArray();

                for (AudioDeviceInfo device : devices) {
                    if (!device.isSink()) continue;

                    int type = device.getType();

                    boolean bluetooth =
                        type == 8  ||  // Bluetooth A2DP
                        type == 23 ||  // Hearing aid
                        type == 26 ||  // BLE headset
                        type == 27 ||  // BLE speaker
                        type == 30;    // BLE broadcast

                    String name = "Audio output";

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        CharSequence productName = device.getProductName();
                        if (productName != null && productName.length() > 0) {
                            name = productName.toString();
                        }
                    }

                    JSONObject item = new JSONObject();
                    item.put("id", device.getId());
                    item.put("name", name);
                    item.put("type", type);
                    item.put("bluetooth", bluetooth);
                    item.put("typeName", bluetooth
                        ? "BLUETOOTH"
                        : "OTHER AUDIO OUTPUT");

                    outputs.put(item);
                }

                JSONObject response = new JSONObject();
                response.put("outputs", outputs);

                // Android's public output-device enumeration does not
                // establish simultaneous Bluetooth media playback.
                response.put("simultaneousPlaybackSupported", false);
                response.put("simultaneousPlaybackNote",
                    "Simultaneous playback is not confirmed by the public Android API.");

                return response.toString();

            } catch (Exception e) {
                return "{\"error\":\"Could not inspect audio outputs.\",\"outputs\":[]}";
            }
        }

        @JavascriptInterface
        public boolean hasIrBlaster() {
            ConsumerIrManager ir = (ConsumerIrManager)
                getSystemService(CONSUMER_IR_SERVICE);
            return ir != null && ir.hasIrEmitter();
        }

        @JavascriptInterface
        public String getIrStatus() {
            ConsumerIrManager ir = (ConsumerIrManager)
                getSystemService(CONSUMER_IR_SERVICE);

            if (ir == null) {
                return "IR service is unavailable on this device.";
            }

            if (!ir.hasIrEmitter()) {
                return "No built-in IR blaster detected on this phone.";
            }

            return "IR blaster detected. Remote profiles are needed.";
        }

        @JavascriptInterface
        public String getAccessibilityStatus() {
            android.view.accessibility.AccessibilityManager manager =
                (android.view.accessibility.AccessibilityManager)
                    getSystemService(Context.ACCESSIBILITY_SERVICE);

            if (manager == null) return "UNAVAILABLE";

            java.util.List<android.accessibilityservice.AccessibilityServiceInfo>
                services = manager.getEnabledAccessibilityServiceList(
                    android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK
                );

            String targetClass = DeviceAccessibilityService.class.getName();

            for (android.accessibilityservice.AccessibilityServiceInfo info : services) {
                android.content.pm.ResolveInfo resolved = info.getResolveInfo();

                if (resolved != null && resolved.serviceInfo != null
                    && getPackageName().equals(resolved.serviceInfo.packageName)
                    && targetClass.equals(resolved.serviceInfo.name)) {

                    return DeviceAccessibilityService.instance != null
                        ? "CONNECTED" : "ENABLED";
                }
            }

            return "NOT_ENABLED";
        }

        @JavascriptInterface
        public void openAccessibilitySettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(
                        android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
                    ));
                } catch (Exception e) {
                    android.util.Log.e(
                        "JARVIS",
                        "Could not open Accessibility Settings",
                        e
                    );
                }
            });
        }

    }

    private void placeDirectCall(String number) {
        if (checkSelfPermission(Manifest.permission.CALL_PHONE)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        try {
            Intent intent = new Intent(
                Intent.ACTION_CALL,
                Uri.parse("tel:" + Uri.encode(number))
            );
            startActivity(intent);
        } catch (RuntimeException e) {
            android.util.Log.e("JARVIS", "Direct call failed", e);
            android.widget.Toast.makeText(
                this,
                "Unable to start the call.",
                android.widget.Toast.LENGTH_LONG
            ).show();
        }
    }

    private boolean isTrustedOrigin(Uri uri) {
        return uri != null
            && "http".equalsIgnoreCase(uri.getScheme())
            && "127.0.0.1".equalsIgnoreCase(uri.getHost())
            && uri.getPort() == 3000;
    }

    private WebResourceResponse serveBundledAsset(
            android.webkit.WebResourceRequest request) {

        Uri uri = request.getUrl();

        if (!isTrustedOrigin(uri)) return null;

        String path = Uri.decode(uri.getPath());

        if (path == null || path.equals("/") || path.equals("/index.html")) {
            path = "index.html";
        } else {
            while (path.startsWith("/")) {
                path = path.substring(1);
            }
            if (path.startsWith("assets/")) {
                path = path.substring(7);
            }
        }

        if (path.isEmpty() || path.contains("..") || path.contains("\\")
                || path.startsWith("/")) {
            return assetError(400, "Bad Request");
        }

        String mime = "application/octet-stream";

        if (path.endsWith(".html")) mime = "text/html";
        else if (path.endsWith(".css")) mime = "text/css";
        else if (path.endsWith(".js") || path.endsWith(".mjs"))
            mime = "application/javascript";
        else if (path.endsWith(".json")) mime = "application/json";
        else if (path.endsWith(".webmanifest"))
            mime = "application/manifest+json";
        else if (path.endsWith(".svg")) mime = "image/svg+xml";
        else if (path.endsWith(".wasm")) mime = "application/wasm";
        else if (path.endsWith(".png")) mime = "image/png";
        else if (path.endsWith(".jpg") || path.endsWith(".jpeg"))
            mime = "image/jpeg";
        else if (path.endsWith(".webp")) mime = "image/webp";
        else if (path.endsWith(".ico")) mime = "image/x-icon";

        try {
            InputStream stream = getAssets().open(path);
            java.util.Map<String, String> headers =
                new java.util.HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Cache-Control", "no-cache");

            return new WebResourceResponse(
                mime, "UTF-8", 200, "OK", headers, stream
            );
        } catch (java.io.IOException e) {
            android.util.Log.e("JARVIS", "Asset not found: " + path, e);
            return assetError(404, "Not Found");
        }
    }

    private WebResourceResponse assetError(int status, String reason) {
        java.util.Map<String, String> headers =
            new java.util.HashMap<>();
        headers.put("Cache-Control", "no-store");

        return new WebResourceResponse(
            "text/plain", "UTF-8", status, reason, headers,
            new java.io.ByteArrayInputStream(
                reason.getBytes(java.nio.charset.StandardCharsets.UTF_8)
            )
        );
    }

    private void handlePermissionRequest(PermissionRequest request) {
        if (!isTrustedOrigin(request.getOrigin())) {
            request.deny();
            return;
        }

        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            clearPendingPermission();
        }

        ArrayList<String> androidPermissions = new ArrayList<>();
        String[] resources = request.getResources();

        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                if (!androidPermissions.contains(Manifest.permission.RECORD_AUDIO)) {
                    androidPermissions.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                if (!androidPermissions.contains(Manifest.permission.CAMERA)) {
                    androidPermissions.add(Manifest.permission.CAMERA);
                }
            } else {
                request.deny();
                return;
            }
        }

        if (androidPermissions.isEmpty()) {
            request.deny();
            return;
        }

        ArrayList<String> missingPermissions = new ArrayList<>();

        for (String permission : androidPermissions) {
            if (checkSelfPermission(permission)
                    != PackageManager.PERMISSION_GRANTED) {
                missingPermissions.add(permission);
            }
        }

        if (missingPermissions.isEmpty()) {
            request.grant(resources);
            return;
        }

        pendingWebPermissionRequest = request;
        pendingWebResources = resources;
        pendingAndroidPermissions =
            missingPermissions.toArray(new String[0]);

        requestPermissions(
            pendingAndroidPermissions,
            PERMISSION_REQUEST_CODE
        );
    }

    private void clearPendingPermission() {
        pendingWebPermissionRequest = null;
        pendingWebResources = null;
        pendingAndroidPermissions = null;
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            String[] permissions,
            int[] grantResults) {

        super.onRequestPermissionsResult(
            requestCode, permissions, grantResults
        );

        if (requestCode == DIRECT_CALL_PERMISSION_REQUEST_CODE) {
            String number = pendingCallNumber;
            pendingCallNumber = null;

            if (grantResults.length > 0 &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED &&
                number != null) {
                placeDirectCall(number);
            } else {
                android.widget.Toast.makeText(
                    this,
                    "Phone permission denied. No call was made.",
                    android.widget.Toast.LENGTH_LONG
                ).show();
            }
            return;
        }

        if (requestCode == BACKGROUND_VOICE_PERMISSION_REQUEST_CODE) {
            if (grantResults.length > 0 &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startBackgroundVoiceService();
            } else {
                android.widget.Toast.makeText(
                    this,
                    "Microphone permission is required for background voice.",
                    android.widget.Toast.LENGTH_LONG
                ).show();

                if (webView != null) {
                    webView.evaluateJavascript(
                        "window.jarvisOnBackgroundVoicePermissionDenied && window.jarvisOnBackgroundVoicePermissionDenied()",
                        null
                    );
                }
            }
            return;
        }

        if (requestCode == BLUETOOTH_PERMISSION_REQUEST_CODE) {
            return;
        }

        if (requestCode != PERMISSION_REQUEST_CODE) return;

        PermissionRequest request = pendingWebPermissionRequest;
        String[] resources = pendingWebResources;

        if (request == null || resources == null) {
            clearPendingPermission();
            return;
        }

        boolean allGranted = true;

        for (String permission : pendingAndroidPermissions) {
            if (checkSelfPermission(permission)
                    != PackageManager.PERMISSION_GRANTED) {
                allGranted = false;
                break;
            }
        }

        if (allGranted && isTrustedOrigin(request.getOrigin())) {
            request.grant(resources);
        } else {
            request.deny();
        }

        clearPendingPermission();
    }

    public void requestBackgroundVoicePermission() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
            startBackgroundVoiceService();
            return;
        }

        requestPermissions(
            new String[]{Manifest.permission.RECORD_AUDIO},
            BACKGROUND_VOICE_PERMISSION_REQUEST_CODE
        );
    }

    private void startBackgroundVoiceService() {
        Intent serviceIntent = new Intent(this, JarvisService.class);
        serviceIntent.setAction(
            JarvisService.ACTION_START_BACKGROUND_VOICE
        );

        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(serviceIntent);
        } else {
            startService(serviceIntent);
        }
    }

    private void registerBackgroundVoiceReceiver() {
        backgroundVoiceReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;

                String action = intent.getAction();
                String javascript = null;

                if (JarvisService.ACTION_BACKGROUND_VOICE_STOPPED.equals(action)) {
                    javascript = "window.jarvisOnBackgroundVoiceStopped && window.jarvisOnBackgroundVoiceStopped()";
                } else if (JarvisService.ACTION_BACKGROUND_VOICE_PAUSED.equals(action)) {
                    javascript = "window.jarvisOnBackgroundVoicePaused && window.jarvisOnBackgroundVoicePaused()";
                } else if (JarvisService.ACTION_BACKGROUND_VOICE_RESUMED.equals(action)) {
                    javascript = "window.jarvisOnBackgroundVoiceResumed && window.jarvisOnBackgroundVoiceResumed()";
                }

                if (javascript == null) return;
                final String script = javascript;

                runOnUiThread(() -> {
                    if (webView != null) webView.evaluateJavascript(script, null);
                });
            }
        };

        IntentFilter filter =
            new IntentFilter(JarvisService.ACTION_BACKGROUND_VOICE_STOPPED);
        filter.addAction(JarvisService.ACTION_BACKGROUND_VOICE_PAUSED);
        filter.addAction(JarvisService.ACTION_BACKGROUND_VOICE_RESUMED);

        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(
                backgroundVoiceReceiver,
                filter,
                Context.RECEIVER_NOT_EXPORTED
            );
        } else {
            registerReceiver(backgroundVoiceReceiver, filter);
        }

        backgroundVoiceReceiverRegistered = true;
    }

    private void startJarvisBackgroundService() {
        Intent serviceIntent = new Intent(this, JarvisService.class);

        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(serviceIntent);
        } else {
            startService(serviceIntent);
        }

        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {

            requestPermissions(
                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                NOTIFICATION_PERMISSION_REQUEST_CODE
            );
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        startJarvisBackgroundService();

        getWindow().setStatusBarColor(0xFF07111F);
        textToSpeech = new TextToSpeech(this, status -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) {
                textToSpeech.setLanguage(Locale.forLanguageTag("en-IN"));
                if (pendingSpeech != null) {
                    textToSpeech.speak(pendingSpeech, TextToSpeech.QUEUE_FLUSH, null, "JARVIS_UTTERANCE");
                    pendingSpeech = null;
                }
            }
        });

        webView = new WebView(this);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setGeolocationEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);

        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        webView.addJavascriptInterface(new AppBridge(), "AndroidApps");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view,
                    android.webkit.WebResourceRequest request) {
                // Allow the local Termux server to handle website and API requests.
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(
                    WebView view,
                    android.webkit.WebResourceRequest request) {

                Uri uri = request.getUrl();
                String scheme = uri.getScheme();

                if (scheme == null ||
                    scheme.equalsIgnoreCase("http") ||
                    scheme.equalsIgnoreCase("https")) {
                    return false;
                }

                Intent intent;

                if (scheme.equalsIgnoreCase("tel")) {
                    intent = new Intent(Intent.ACTION_DIAL, uri);
                } else if (scheme.equalsIgnoreCase("geo")) {
                    intent = new Intent(Intent.ACTION_VIEW, uri);
                } else if (scheme.equalsIgnoreCase("mailto")) {
                    intent = new Intent(Intent.ACTION_SENDTO, uri);
                } else if (scheme.equalsIgnoreCase("sms")) {
                    intent = new Intent(Intent.ACTION_SENDTO, uri);
                } else {
                    intent = new Intent(Intent.ACTION_VIEW, uri);
                }

                try {
                    startActivity(intent);
                } catch (android.content.ActivityNotFoundException e) {
                    android.util.Log.e("JARVIS", "No app found for: " + scheme, e);
                } catch (RuntimeException e) {
                    android.util.Log.e("JARVIS", "Link handling failed", e);
                }

                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> uploadCallback,
                    WebChromeClient.FileChooserParams params) {

                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }

                filePathCallback = uploadCallback;

                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("image/*");

                    startActivityForResult(
                        Intent.createChooser(intent, "Choose an image"),
                        FILE_CHOOSER_REQUEST_CODE
                    );
                    return true;
                } catch (RuntimeException e) {
                    filePathCallback = null;
                    uploadCallback.onReceiveValue(null);
                    android.util.Log.e("JARVIS", "Gallery picker failed", e);
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> handlePermissionRequest(request));
            }

            @Override
            public void onPermissionRequestCanceled(
                    PermissionRequest request) {

                if (pendingWebPermissionRequest == request) {
                    clearPendingPermission();
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin,
                    GeolocationPermissions.Callback callback) {

                Uri uri = Uri.parse(origin);

                boolean allowed =
                    isTrustedOrigin(uri)
                    && (
                        checkSelfPermission(
                            Manifest.permission.ACCESS_FINE_LOCATION
                        ) == PackageManager.PERMISSION_GRANTED
                        || checkSelfPermission(
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        ) == PackageManager.PERMISSION_GRANTED
                    );

                callback.invoke(origin, allowed, false);
            }
        });

        setContentView(webView);
        registerBackgroundVoiceReceiver();
        webView.loadUrl("http://127.0.0.1:3000/");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            Uri[] results = null;

            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[] { data.getData() };
            }

            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }

        if (requestCode == 106) {
            boolean isDefault = false;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                RoleManager roleManager = getSystemService(RoleManager.class);
                isDefault = roleManager != null
                    && roleManager.isRoleHeld(RoleManager.ROLE_SMS);
            }

            android.util.Log.i(
                "JARVIS",
                isDefault
                    ? "JARVIS became the default SMS app."
                    : "Default SMS app selection was not accepted."
            );

            if (webView != null) {
                webView.evaluateJavascript(
                    "window.onJarvisSmsRoleResult && window.onJarvisSmsRoleResult("
                        + isDefault + ")",
                    null
                );
            }
            return;
        }

        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        closeBluetoothProfileProxies();

        if (backgroundVoiceReceiverRegistered &&
            backgroundVoiceReceiver != null) {
            unregisterReceiver(backgroundVoiceReceiver);
            backgroundVoiceReceiverRegistered = false;
        }

        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            clearPendingPermission();
        }

        if (webView != null) {
            webView.destroy();
        }

        if (textToSpeech != null) {
            textToSpeech.stop();
            textToSpeech.shutdown();
            textToSpeech = null;
        }

        super.onDestroy();
    }
}
