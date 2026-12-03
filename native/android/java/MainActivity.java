package app.hacer;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TriageNativePlugin.class); // local plugin: must be registered before super.onCreate
        super.onCreate(savedInstanceState);
        showOverLockScreen(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        showOverLockScreen(intent);
    }

    /** "Must not miss" alarms (nag mode) open the task over the lock screen. */
    private void showOverLockScreen(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("nag", false)) return;
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
    }
}
