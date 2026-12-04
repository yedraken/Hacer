#!/usr/bin/env bash
# Runs on the CI emulator: installs the probe build, hosts both widgets, prints what they show.
set -u
APK=$(ls android/app/build/outputs/apk/debug/*.apk | head -1)
adb install -r -g "$APK"
adb shell appwidget grantbind --package app.hacer --user 0
adb logcat -c
adb shell am start -W -n app.hacer/.WidgetProbeActivity
sleep 25
echo "===== what the widgets show ====="
adb shell uiautomator dump /sdcard/ui.xml >/dev/null
adb shell cat /sdcard/ui.xml | tr '>' '\n' | grep -o 'text="[^"]*"' | grep -v 'text=""' | head -60
echo "===== logcat ====="
adb logcat -d | grep -E "HacerProbe|AppWidgetHostView|GlanceAppWidget|Glance|AndroidRuntime|FATAL|app.hacer" | grep -v "^--------- beginning" | head -150
echo "===== verdict ====="
UI=$(adb shell cat /sdcard/ui.xml)
if echo "$UI" | grep -qiE "Can.t load widget|Problem loading widget|Couldn.t add widget"; then echo "WIDGET_FAILED: a widget shows an error"; exit 1; fi
if ! echo "$UI" | grep -q "Call Ana about the venue"; then echo "WIDGET_FAILED: task text not rendered"; exit 1; fi
echo "WIDGETS_OK"
