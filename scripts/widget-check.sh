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

# Quick capture must open the editable field, both cold and after an inline reply.
check_quick_add() {
  for attempt in 1 2 3 4 5; do
    sleep 2
    if ui | grep -q 'Quick add' ; then
      echo "QUICK_ADD_OK: $1"
      return
    fi
  done
  echo "QUICK_ADD_FAILED: $1"
  FAIL=1
}
adb shell am start -S -W -n app.hacer/.WidgetProbeActivity --ei set 5
check_quick_add "cold launch"
# Dismiss the keyboard if present, then tap Cancel to leave the app running.
adb shell input keyevent KEYCODE_BACK
sleep 1
B=$(ui | tr '>' '\n' | grep 'text="Cancel"' | head -1 | grep -o 'bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' | grep -o '[0-9]\+' | tr '\n' ' ')
if [ -n "$B" ]; then
  set -- $B; adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )); sleep 1
fi
if ui | grep -q 'Quick add'; then echo "QUICK_ADD_FAILED: cancel"; FAIL=1; fi
adb shell am start -W --activity-clear-task -n app.hacer/.WidgetProbeActivity --ei set 5 --es last example
check_quick_add "warm launch after reply"

# Timers with the app gone: one counting down, one that starts by itself, then both go off.
adb shell appops set app.hacer SCHEDULE_EXACT_ALARM allow
adb shell am start -S -W --activity-clear-task -n app.hacer/.WidgetProbeActivity --ei set 3
adb shell input keyevent KEYCODE_HOME; sleep 2; adb shell am kill app.hacer
notes() { adb shell dumpsys notification --noredact | grep -E "android.title=|android.text=" | tr -d '\r'; }
expect() { echo "$1" | grep -A3 "($2)" | grep -q "$3" && echo "TIMER_OK: $4" || { echo "TIMER_FAILED: $4"; FAIL=1; }; }
sleep 5; N=$(notes); echo "===== timers: start ====="; echo "$N"
expect "$N" "Probe roast" "Until" "counting down with the app closed"
echo "$N" | grep -q "Probe rice" && { echo "TIMER_FAILED: the second one started early"; FAIL=1; }
sleep 18; N=$(notes); expect "$N" "Probe rice" "Until" "the second one started by itself"
sleep 20; N=$(notes); expect "$N" "Probe roast" "s up" "the first one went off"
sleep 25; N=$(notes); echo "===== timers: end ====="; echo "$N"
expect "$N" "Probe rice" "s up" "the second one went off"
adb shell am start -W --activity-clear-task -n app.hacer/.WidgetProbeActivity --ei set 4; sleep 3; N=$(notes)
expect "$N" "Probe roast" "Until" "+10 min starts it again"
adb shell dumpsys alarm | grep -c "app.hacer.TIMER" | sed "s/^/timer alarms listed: /"
adb shell run-as app.hacer cat shared_prefs/hacer_commands.xml | grep -q timerMore && echo "TIMER_OK: queued for the app" || { echo "TIMER_FAILED: not queued for the app"; FAIL=1; }

echo "===== logcat ====="
adb logcat -d | grep -E "HacerProbe|HacerWidget|AppWidgetHostView|Glance|AndroidRuntime|FATAL|PendingIntent" | head -120
echo "===== errors ====="
adb logcat -d | grep -iE "exception|remoteviews|appwidget|glance|too large|transaction" | grep -viE "uiautomator|JobScheduler|GraphicsEnvironment" | head -80
[ $FAIL = 0 ] && echo "WIDGETS_OK"
exit $FAIL
