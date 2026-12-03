package app.smarttriage;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.RecognitionListener;
import org.vosk.android.SpeechService;
import org.vosk.android.StorageService;

/**
 * Background catchphrase listener (on-device, offline, Vosk).
 *
 * 1. A recogniser limited to the phrase listens continuously.
 * 2. When it hears the phrase, the phone vibrates and a full recogniser transcribes until you pause.
 * 3. The text is queued in SharedPreferences and a notification confirms it. The app drains the
 *    queue (WakeWordPlugin.drain) and runs it through triage as soon as it is open.
 *
 * Android requires a visible notification while a background service uses the microphone.
 */
public class WakeWordService extends Service implements RecognitionListener {
    static final String PREFS = "smarttriage_wake";
    static final String KEY_PHRASE = "phrase";
    static final String EXTRA_PHRASE = "phrase";
    private static final String CHANNEL = "wake";
    private static final int ONGOING_ID = 41;
    private static final int SAMPLE_RATE = 16000;

    private Model model;
    private SpeechService speech;
    private String phrase = "hey notebook";
    private boolean capturing = false;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.hasExtra(EXTRA_PHRASE)) phrase = intent.getStringExtra(EXTRA_PHRASE);
        else phrase = prefs(this).getString(KEY_PHRASE, phrase);
        phrase = phrase.toLowerCase().trim();
        prefs(this).edit().putString(KEY_PHRASE, phrase).apply();

        Notification n = ongoing("Listening for “" + phrase + "”");
        if (Build.VERSION.SDK_INT >= 29) startForeground(ONGOING_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        else startForeground(ONGOING_ID, n);

        if (model == null) {
            // Copies assets/model-en-us to app storage once, then loads it.
            StorageService.unpack(this, "model-en-us", "model", m -> {
                model = m;
                listenForPhrase();
            }, e -> stopSelf());
        } else {
            listenForPhrase();
        }
        return START_STICKY;
    }

    private void restart(Recognizer rec, int timeoutMs) {
        if (speech != null) {
            speech.stop();
            speech.shutdown();
        }
        try {
            speech = new SpeechService(rec, SAMPLE_RATE);
            if (timeoutMs > 0) speech.startListening(this, timeoutMs);
            else speech.startListening(this);
        } catch (Exception e) {
            stopSelf();
        }
    }

    private void listenForPhrase() {
        capturing = false;
        try {
            JSONArray grammar = new JSONArray().put(phrase).put("[unk]");
            restart(new Recognizer(model, SAMPLE_RATE, grammar.toString()), 0);
        } catch (Exception e) {
            stopSelf();
        }
    }

    private void listenForTask() {
        capturing = true;
        vibrate();
        try {
            restart(new Recognizer(model, SAMPLE_RATE), 30000);
        } catch (Exception e) {
            listenForPhrase();
        }
    }

    private static String text(String hypothesis, String key) {
        try {
            return new JSONObject(hypothesis).optString(key, "");
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public void onPartialResult(String hypothesis) {
        if (!capturing && text(hypothesis, "partial").contains(phrase)) listenForTask();
    }

    @Override
    public void onResult(String hypothesis) {
        String t = text(hypothesis, "text").trim();
        if (!capturing) {
            if (t.contains(phrase)) listenForTask();
            return;
        }
        if (t.startsWith(phrase)) t = t.substring(phrase.length()).trim();
        if (!t.isEmpty()) enqueue(t);
        listenForPhrase();
    }

    @Override
    public void onFinalResult(String hypothesis) {
        onResult(hypothesis);
    }

    @Override
    public void onError(Exception e) {
        listenForPhrase();
    }

    @Override
    public void onTimeout() {
        listenForPhrase();
    }

    private void enqueue(String t) {
        CaptureQueue.add(this, t, "voice");
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.notify((int) (System.currentTimeMillis() % 100000), new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_tile_mic)
                .setContentTitle("Task captured")
                .setContentText(t)
                .setContentIntent(openApp())
                .setAutoCancel(true)
                .build());
    }

    private PendingIntent openApp() {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("smarttriage://open")).setPackage(getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification ongoing(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Catchphrase", NotificationManager.IMPORTANCE_LOW));
        }
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_tile_mic)
                .setContentTitle("Triage")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(openApp())
                .build();
    }

    @SuppressWarnings("deprecation")
    private void vibrate() {
        Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        if (v == null) return;
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE));
        else v.vibrate(40);
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @Override
    public void onDestroy() {
        if (speech != null) {
            speech.stop();
            speech.shutdown();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
