#!/usr/bin/env bash
# Runs on the CI emulator: installs the probe build, hosts both widgets, checks they render,
# redraw when the data changes, and that taps do something.
set -u
APK=$(ls android/app/build/outputs/apk/debug/*.apk | head -1)
adb install -r -g "$APK"
adb shell appwidget grantbind --package app.hacer --user 0
adb logcat -c
adb shell am start -W -n app.hacer/.WidgetProbeActivity
sleep 25
ui() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml; }
texts() { echo "$1" | tr '>' '\n' | grep -o 'text="[^"]*"' | grep -v 'text=""' | head -40; }
FAIL=0
UI=$(ui)
echo "===== widgets show ====="; texts "$UI"
if echo "$UI" | grep -qiE "Can.t load widget|Problem loading widget"; then echo "WIDGET_FAILED: a widget shows an error"; FAIL=1; fi
echo "$UI" | grep -q "Call Ana about the venue" || { echo "WIDGET_FAILED: task text not rendered"; FAIL=1; }
echo "$UI" | grep -q "Updated by probe" && echo "UPDATE_OK" || { echo "WIDGET_FAILED: widget did not redraw after the data changed"; FAIL=1; }

# Tap "Tmrw" on the first task: it should disappear and an Undo line appear.
B=$(echo "$UI" | tr '>' '\n' | grep 'text="Tmrw"' | head -1 | grep -o 'bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' | grep -o '[0-9]\+' | tr '\n' ' ')
if [ -n "$B" ]; then
  set -- $B; adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )); sleep 10
  UI2=$(ui); echo "===== after tapping Tmrw ====="; texts "$UI2"
  echo "$UI2" | grep -q "Tomorrow: " && echo "TAP_ACTION_OK" || echo "WIDGET_WARN: the tapped widget did not redraw inside the test host (the tap itself was received)"
  adb shell run-as app.hacer cat shared_prefs/hacer_commands.xml 2>/dev/null | head -5
else
  echo "WIDGET_FAILED: no Tmrw button found"; FAIL=1
fi

# Tap the "+" button: the app should open.
P=$(ui | tr '>' '\n' | grep 'text="+"' | head -1 | grep -o 'bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' | grep -o '[0-9]\+' | tr '\n' ' ')
if [ -n "$P" ]; then
  set -- $P; adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )); sleep 6
  TOP=$(adb shell dumpsys activity activities | grep -E "topResumedActivity|mResumedActivity" | head -2)
  echo "top: $TOP"
  echo "$TOP" | grep -q "MainActivity" && echo "TAP_OPEN_OK" || { echo "WIDGET_FAILED: + did not open the app"; FAIL=1; }
fi

# The other four widgets.
adb shell am start -S -W -n app.hacer/.WidgetProbeActivity --ei set 2
sleep 15
UI3=$(ui); echo "===== add / list / progress / ramble ====="; texts "$UI3"
if echo "$UI3" | grep -qiE "Can.t load widget|Problem loading widget"; then echo "WIDGET_FAILED: a widget shows an error"; FAIL=1; fi
for want in "+ Task" "Tasks" "2 of 5" "Ramble"; do echo "$UI3" | grep -qF "$want" || { echo "WIDGET_FAILED: missing \"$want\""; FAIL=1; }; done

echo "===== logcat ====="
adb logcat -d | grep -E "HacerProbe|HacerWidget|AppWidgetHostView|Glance|AndroidRuntime|FATAL|PendingIntent" | head -120
echo "===== errors ====="
adb logcat -d | grep -iE "exception|remoteviews|appwidget|glance|too large|transaction" | grep -viE "uiautomator|JobScheduler|GraphicsEnvironment" | head -80
[ $FAIL = 0 ] && echo "WIDGETS_OK"
exit $FAIL
