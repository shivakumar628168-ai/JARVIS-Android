package com.jarvis.assistant;

import android.app.Service;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.Context;
import android.os.Build;
import android.os.IBinder;
import android.content.pm.ServiceInfo;
import android.speech.SpeechRecognizer;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import java.util.ArrayList;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import org.json.JSONObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.OutputStream;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class JarvisService extends Service {

    private static final String CHANNEL_ID = "jarvis_assistant_channel";
    private static final int NOTIFICATION_ID = 2201;

    public static final String ACTION_START_BACKGROUND_VOICE =
        "com.jarvis.assistant.START_BACKGROUND_VOICE";
    public static final String ACTION_STOP_BACKGROUND_VOICE =
        "com.jarvis.assistant.STOP_BACKGROUND_VOICE";
    public static final String ACTION_BACKGROUND_VOICE_STOPPED =
        "com.jarvis.assistant.BACKGROUND_VOICE_STOPPED";
    public static final String ACTION_PAUSE_BACKGROUND_VOICE =
        "com.jarvis.assistant.PAUSE_BACKGROUND_VOICE";
    public static final String ACTION_RESUME_BACKGROUND_VOICE =
        "com.jarvis.assistant.RESUME_BACKGROUND_VOICE";
    public static final String ACTION_BACKGROUND_VOICE_PAUSED =
        "com.jarvis.assistant.BACKGROUND_VOICE_PAUSED";
    public static final String ACTION_BACKGROUND_VOICE_RESUMED =
        "com.jarvis.assistant.BACKGROUND_VOICE_RESUMED";

    private SpeechRecognizer speechRecognizer;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean backgroundVoiceEnabled = false;
    private boolean temporarilyPausedForTap = false;
    private boolean listeningForCommand = false;
    private String partialTranscript = "";
    private boolean waitingForWakeWord = true;
    private int recognitionErrorCount = 0;
    private TextToSpeech textToSpeech;
    private boolean ttsReady = false;
private boolean isSpeaking = false;
    private boolean restartPending = false;
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private AssistantBridgeClient assistantBridgeClient;

    public static final String ACTION_STOP =
        "com.jarvis.assistant.STOP_SERVICE";

    @Override
    public void onCreate() {
        super.onCreate();
        assistantBridgeClient = new AssistantBridgeClient(
            this, "http://127.0.0.1:3000"
        );
        createNotificationChannel();
        textToSpeech = new TextToSpeech(this, status -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) textToSpeech.setLanguage(java.util.Locale.forLanguageTag("en-IN"));
        });
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "JARVIS Assistant",
                NotificationManager.IMPORTANCE_LOW
            );

            channel.setDescription(
                "Persistent notification for the active JARVIS session"
            );

            NotificationManager manager =
                getSystemService(NotificationManager.class);

            manager.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification() {

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(
            Intent.FLAG_ACTIVITY_CLEAR_TOP |
            Intent.FLAG_ACTIVITY_SINGLE_TOP
        );

        PendingIntent openPendingIntent =
            PendingIntent.getActivity(
                this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT |
                PendingIntent.FLAG_IMMUTABLE
            );

        Intent stopIntent = new Intent(this, JarvisService.class);
        stopIntent.setAction(ACTION_STOP);

        PendingIntent stopPendingIntent =
            PendingIntent.getService(
                this, 1, stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT |
                PendingIntent.FLAG_IMMUTABLE
            );

        Notification.Builder builder;

        if (Build.VERSION.SDK_INT >= 26) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this)
                .setPriority(Notification.PRIORITY_LOW);
        }

        builder.setSmallIcon(getApplicationInfo().icon)
            .setContentTitle("JARVIS is active")
            .setContentText(
                backgroundVoiceEnabled
                    ? "Microphone active — continuous listening"
                    : "Assistant session running. Termux server is required."
            )
            .setContentIntent(openPendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(
                new Notification.Action.Builder(
                    0, "Stop", stopPendingIntent
                ).build()
            );

        return builder.build();
    }

    private void pauseBackgroundVoiceForTap() {
        if (!backgroundVoiceEnabled || temporarilyPausedForTap) return;

        temporarilyPausedForTap = true;
        restartPending = false;

        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (RuntimeException ignored) {}
            speechRecognizer = null;
        }

        Intent pausedIntent = new Intent(ACTION_BACKGROUND_VOICE_PAUSED);
        pausedIntent.setPackage(getPackageName());
        sendBroadcast(pausedIntent);
    }

    private void resumeBackgroundVoiceAfterTap() {
        if (!backgroundVoiceEnabled || !temporarilyPausedForTap) return;

        temporarilyPausedForTap = false;
        recognitionErrorCount = 0;
        restartPending = false;
        listeningForCommand = false;
        waitingForWakeWord = true;
        partialTranscript = "";

        startWakeWordListening();

        Intent resumedIntent = new Intent(ACTION_BACKGROUND_VOICE_RESUMED);
        resumedIntent.setPackage(getPackageName());
        sendBroadcast(resumedIntent);
    }

    private void stopBackgroundVoice() {
        backgroundVoiceEnabled = false;
        temporarilyPausedForTap = false;
        listeningForCommand = false;
        restartPending = false;
        handler.removeCallbacksAndMessages(null);

        if (speechRecognizer != null) {
            speechRecognizer.cancel();
            speechRecognizer.destroy();
            speechRecognizer = null;
        }

        Intent stoppedIntent = new Intent(ACTION_BACKGROUND_VOICE_STOPPED);
        stoppedIntent.setPackage(getPackageName());
        sendBroadcast(stoppedIntent);
    }


    private void speakReply(String message) {
        if (message == null || message.trim().isEmpty()) return;

        if (textToSpeech == null || !ttsReady) {
            handler.postDelayed(() -> {
                if (backgroundVoiceEnabled && ttsReady) {
                    speakReply(message);
                } else if (backgroundVoiceEnabled) {
                    scheduleRecognitionRestart();
                }
            }, 1000L);
            return;
        }

        textToSpeech.setOnUtteranceProgressListener(
            new UtteranceProgressListener() {
                private void resumeListening() {
                    handler.post(() -> {
                        isSpeaking = false;
                        if (!backgroundVoiceEnabled || temporarilyPausedForTap || speechRecognizer == null) return;

                        if (!listeningForCommand) waitingForWakeWord = true;
                        partialTranscript = "";

                        handler.postDelayed(() -> {
                            if (backgroundVoiceEnabled && speechRecognizer != null && !isSpeaking) {
                                startRecognitionRequest();
                            }
                        }, 800L);
                    });
                }

                @Override
                public void onStart(String utteranceId) {
                    isSpeaking = true;
                }

                @Override
                public void onDone(String utteranceId) {
                    resumeListening();
                }

                @Override
                public void onError(String utteranceId) {
                    resumeListening();
                }
            }
        );

        isSpeaking = true;
        int result = textToSpeech.speak(
            message, TextToSpeech.QUEUE_FLUSH, null, "jarvis_reply"
        );

        if (result == TextToSpeech.ERROR) {
            isSpeaking = false;
            scheduleRecognitionRestart();
        }
    }

    private void startWakeWordListening() {
        if (!backgroundVoiceEnabled || temporarilyPausedForTap || speechRecognizer != null) return;

        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            backgroundVoiceEnabled = false;
            updateForegroundNotification();
            return;
        }

        try {
            if (Build.VERSION.SDK_INT >= 31 &&
                    SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) {
                speechRecognizer =
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(this);
            } else {
                speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this);
            }

            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int eventType, Bundle params) {}
                @Override
                public void onPartialResults(Bundle results) {
                    ArrayList<String> partials = results.getStringArrayList(
                        SpeechRecognizer.RESULTS_RECOGNITION
                    );
                    if (partials != null && !partials.isEmpty()) {
                        partialTranscript = partials.get(0).trim();
                    }
                }
                @Override public void onSegmentResults(Bundle segmentResults) {}
                @Override public void onEndOfSegmentedSession() {}
                @Override public void onLanguageDetection(Bundle results) {}

                @Override
                public void onResults(Bundle results) {
                    recognitionErrorCount = 0;
                    ArrayList<String> matches = results.getStringArrayList(
                        SpeechRecognizer.RESULTS_RECOGNITION
                    );

                    String heard = "";
                    if (matches != null && !matches.isEmpty()) {
                        heard = matches.get(0).trim();
                    }
                    if (heard.isEmpty()) {
                        heard = partialTranscript.trim();
                    }
                    partialTranscript = "";

                    
                    if (!heard.isEmpty()) {
                        if (waitingForWakeWord) {
                            java.util.regex.Pattern wakePattern =
                                java.util.regex.Pattern.compile(
                                    "(?i)^jarvis\\b[\\s,.:;!?-]*(.*)$"
                                );

                            java.util.regex.Matcher wakeMatcher =
                                wakePattern.matcher(heard);

                            if (!wakeMatcher.matches()) {
                                if (!isSpeaking) scheduleRecognitionRestart();
                                return;
                            }

                            String command = wakeMatcher.group(1).trim();

                            if (command.isEmpty()) {
                                waitingForWakeWord = false;
                                listeningForCommand = true;
                                if (!isSpeaking) scheduleRecognitionRestart();
                                return;
                            }

                            waitingForWakeWord = true;
                            listeningForCommand = false;
                            sendCommandToJarvis(command);
                            return;
                        }

                        if (listeningForCommand) {
                            listeningForCommand = false;
                            waitingForWakeWord = true;
                            sendCommandToJarvis(heard);
                        } else if (!isSpeaking) {
                            waitingForWakeWord = true;
                            scheduleRecognitionRestart();
                        }
                    } else if (!isSpeaking) {
                        scheduleRecognitionRestart();
                    }

                }
                @Override
                public void onError(int error) {
                    recognitionErrorCount++;

                    android.util.Log.e(
                        "JARVIS_VOICE",
                        "Speech recognition error: " +
                            error +
                            " (" +
                            getSpeechErrorName(error) +
                            "), count=" +
                            recognitionErrorCount
                    );

                    scheduleRecognitionRestart();
                }
            });

            startRecognitionRequest();

        } catch (SecurityException e) {
            stopBackgroundVoice();
            updateForegroundNotification();
        } catch (RuntimeException e) {
            stopBackgroundVoice();
            updateForegroundNotification();
        }
    }

    private void startRecognitionRequest() {
        if (!backgroundVoiceEnabled || temporarilyPausedForTap || speechRecognizer == null) return;

        Intent request = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        request.putExtra(
            RecognizerIntent.EXTRA_LANGUAGE_MODEL,
            RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
        );
        request.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN");
        request.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        request.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        request.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 10000L);
        request.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 6000L);
        request.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4500L);

        try {
            speechRecognizer.startListening(request);
        } catch (RuntimeException e) {
            scheduleRecognitionRestart();
        }
    }


    private boolean handleWhatsAppMessageCommand(String command) {
        java.util.regex.Pattern pattern = java.util.regex.Pattern.compile(
            "(?i)^(?:(?:hey|hi|hello|okay|ok)[,\\s]+)?(?:jarvis[,\\s]*)?(?:please\\s+)?(?:send\\s+)?(?:a\\s+)?whatsapp\\s+message\\s+to\\s+([+]?\\d[\\d\\s-]{6,}\\d)\\s+(?:saying|that)\\s+(.+)$"
        );

        java.util.regex.Matcher matcher = pattern.matcher(command.trim());
        if (!matcher.matches()) return false;

        String phone = matcher.group(1).replaceAll("[^0-9]", "");
        String message = matcher.group(2).trim();

        if (phone.length() < 8 || phone.length() > 15 || message.isEmpty()) {
            handler.post(() -> speakReply(
                "Please provide a valid international phone number and message."
            ));
            return true;
        }

        if (phone.length() == 10) {
            handler.post(() -> speakReply(
                "Please include the country code, for example plus 91 before an Indian mobile number."
            ));
            return true;
        }

        try {
            String encoded = java.net.URLEncoder.encode(message, "UTF-8");
            String url = "whatsapp://send?phone=" + phone + "&text=" + encoded;

            handler.post(() -> {
                try {
                    android.content.Intent intent = new android.content.Intent(
                        android.content.Intent.ACTION_VIEW,
                        android.net.Uri.parse(url)
                    );
                    intent.setPackage("com.whatsapp");
                    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);

                    speakReply(
                        "WhatsApp is open with your message ready. Please review it and tap Send."
                    );
                } catch (android.content.ActivityNotFoundException e) {
                    speakReply("WhatsApp is not installed or could not be opened.");
                } catch (Exception e) {
                    speakReply("I could not open that WhatsApp chat.");
                }
            });
        } catch (Exception e) {
            handler.post(() -> speakReply("I could not prepare that WhatsApp message."));
        }

        return true;
    }

    private String screenContextForCommand(String command) {
        if (command == null) return "";

        String lower = command.toLowerCase();
        boolean wantsScreen =
            lower.contains("what's on my screen") ||
            lower.contains("what is on my screen") ||
            lower.contains("read my screen") ||
            lower.contains("read the screen") ||
            lower.contains("describe my screen") ||
            lower.contains("what am i looking at");

        if (!wantsScreen) return "";

        DeviceAccessibilityService service =
            DeviceAccessibilityService.instance;

        if (service == null) return "";
        return service.getScreenTextSnapshot(1200);
    }

    private void sendCommandToJarvis(String command) {
        if (command == null || command.trim().isEmpty()) return;

        // Keep the existing WhatsApp draft flow unchanged.
        if (handleWhatsAppMessageCommand(command)) return;

        if (assistantBridgeClient == null) {
            sendCommandToLegacyChat(command);
            return;
        }

        assistantBridgeClient.sendUtterance(
            command,

            screenContextForCommand(command),
            new AssistantBridgeClient.BridgeCallback() {
                @Override
                public void onResult(String spokenResponse, boolean handledByAction) {
                    if (spokenResponse != null && !spokenResponse.trim().isEmpty()) {
                        speakReply(spokenResponse);
                    }
                }

                @Override
                public void onError(String errorMessage) {
                    // Preserve ordinary JARVIS chat if the assistant brain fails.
                    sendCommandToLegacyChat(command);
                }
            }
        );
    }

    private void sendCommandToLegacyChat(String command) {
        if (command == null || command.trim().isEmpty()) return;

        if (handleWhatsAppMessageCommand(command)) return;

        networkExecutor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL("http://127.0.0.1:3000/api/chat");
                connection = (HttpURLConnection) url.openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(60000);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                JSONObject payload = new JSONObject();
                payload.put("message", command);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(payload.toString().getBytes("UTF-8"));
                }
                int status = connection.getResponseCode();
                java.io.InputStream stream = status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream();
                StringBuilder body = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream))) {
                    String line;
                    while ((line = reader.readLine()) != null) body.append(line);
                }
                JSONObject response = new JSONObject(body.toString());
                String reply = response.optString("reply", "JARVIS server returned no reply.");
                handler.post(() -> speakReply(reply));
            } catch (Exception e) {
                handler.post(() -> speakReply("I cannot reach my local JARVIS server. Please check that it is running."));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private String getSpeechErrorName(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_AUDIO:
                return "ERROR_AUDIO";
            case SpeechRecognizer.ERROR_CLIENT:
                return "ERROR_CLIENT";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "ERROR_INSUFFICIENT_PERMISSIONS";
            case SpeechRecognizer.ERROR_NETWORK:
                return "ERROR_NETWORK";
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "ERROR_NETWORK_TIMEOUT";
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "ERROR_NO_MATCH";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "ERROR_RECOGNIZER_BUSY";
            case SpeechRecognizer.ERROR_SERVER:
                return "ERROR_SERVER";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "ERROR_SPEECH_TIMEOUT";
            default:
                return "UNKNOWN_ERROR";
        }
    }

    private void scheduleRecognitionRestart() {
        if (!backgroundVoiceEnabled ||
                temporarilyPausedForTap ||
                isSpeaking ||
                restartPending) {
            return;
        }

        restartPending = true;

        long delay = Math.max(
            1500L,
            Math.min(1500L * Math.max(1, recognitionErrorCount), 8000L)
        );

        handler.postDelayed(() -> {
            restartPending = false;

            if (!backgroundVoiceEnabled ||
                    temporarilyPausedForTap ||
                    isSpeaking) {
                return;
            }

            android.util.Log.i(
                "JARVIS_VOICE",
                "Recreating speech recognizer. Error count: " +
                    recognitionErrorCount
            );

            if (speechRecognizer != null) {
                try {
                    speechRecognizer.cancel();
                    speechRecognizer.destroy();
                } catch (Exception e) {
                    android.util.Log.w(
                        "JARVIS_VOICE",
                        "Recognizer cleanup failed",
                        e
                    );
                }

                speechRecognizer = null;
            }

            partialTranscript = "";
            startWakeWordListening();

        }, delay);
    }

    private void updateForegroundNotification() {
        Notification notification = buildNotification();

        if (Build.VERSION.SDK_INT >= 34) {
            int serviceType = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
            if (backgroundVoiceEnabled) {
                serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            startForeground(NOTIFICATION_ID, notification, serviceType);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {

        String action = intent == null ? null : intent.getAction();

        if (ACTION_STOP_BACKGROUND_VOICE.equals(action)) {
            stopBackgroundVoice();
            updateForegroundNotification();
            return START_NOT_STICKY;
        }

        if (ACTION_PAUSE_BACKGROUND_VOICE.equals(action)) {
            pauseBackgroundVoiceForTap();
            return START_NOT_STICKY;
        }

        if (ACTION_RESUME_BACKGROUND_VOICE.equals(action)) {
            resumeBackgroundVoiceAfterTap();
            return START_NOT_STICKY;
        }

        if (ACTION_START_BACKGROUND_VOICE.equals(action)) {
            backgroundVoiceEnabled = true;
            updateForegroundNotification();
            startWakeWordListening();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP.equals(action)) {
            stopBackgroundVoice();

            if (Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }

            stopSelf();
            return START_NOT_STICKY;
        }

        updateForegroundNotification();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        backgroundVoiceEnabled = false;
        handler.removeCallbacksAndMessages(null);

        if (speechRecognizer != null) {
            speechRecognizer.cancel();
            speechRecognizer.destroy();
            speechRecognizer = null;
        }

        if (textToSpeech != null) {
            textToSpeech.stop();
            textToSpeech.shutdown();
            textToSpeech = null;
        }

        if (assistantBridgeClient != null) {
            assistantBridgeClient.shutdown();
            assistantBridgeClient = null;
        }

        networkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
