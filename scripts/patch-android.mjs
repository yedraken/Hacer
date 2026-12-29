// Applies the native Android pieces after `npx cap add android` / `cap sync`.
// Idempotent: safe to run after every sync.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'android', 'app', 'src', 'main');
if (!existsSync(app)) {
  console.error('android/ not found. Run `npx cap add android` first.');
  process.exit(1);
}

// Read the web origin for the Dropbox App Link.
const env = existsSync(join(root, '.env')) ? readFileSync(join(root, '.env'), 'utf8') : '';
const origin = (env.match(/^VITE_WEB_ORIGIN=(.+)$/m)?.[1] ?? '').trim();
const host = origin ? new URL(origin).host : null;

// 1. Java sources (tile, catchphrase service + plugin, MainActivity that registers it) and resources.
const javaDir = join(app, 'java', 'app', 'hacer');
mkdirSync(javaDir, { recursive: true });
cpSync(join(root, 'native/android/java'), javaDir, { recursive: true });
cpSync(join(root, 'native/android/kotlin'), javaDir, { recursive: true }); // Kotlin + Java share a source set
cpSync(join(root, 'native/android/res'), join(app, 'res'), { recursive: true });

// 1b. Vosk (offline speech for the catchphrase) in app/build.gradle.
const gradlePath = join(root, 'android', 'app', 'build.gradle');
let gradle = readFileSync(gradlePath, 'utf8');
if (!gradle.includes('vosk-android')) {
  gradle = gradle.replace(
    /dependencies\s*\{/,
    [
      'dependencies {',
      "    implementation 'com.alphacephei:vosk-android:0.3.47@aar'",
      "    implementation 'net.java.dev.jna:jna:5.13.0@aar'",
      "    implementation 'androidx.glance:glance-appwidget:1.1.1'",
      "    implementation 'androidx.datastore:datastore-preferences:1.1.1'",
      "    implementation 'org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1'",
      "    implementation 'com.google.android.gms:play-services-auth:21.2.0'",
      "    implementation 'com.google.android.gms:play-services-location:21.3.0'",
      "    implementation 'androidx.biometric:biometric:1.1.0'",
    ].join('\n'),
  );
}
// WorkManager for periodic background sync and widget refresh.
if (!gradle.includes('work-runtime-ktx')) {
  gradle = gradle.replace(/dependencies\s*\{/, "dependencies {\n    implementation 'androidx.work:work-runtime-ktx:2.9.1'");
}
// Kotlin + Compose (for the Glance widget and the Kotlin plugin/services).
if (!gradle.includes("kotlin-android")) {
  gradle = gradle.replace("apply plugin: 'com.android.application'", "apply plugin: 'com.android.application'\napply plugin: 'kotlin-android'\napply plugin: 'org.jetbrains.kotlin.plugin.compose'");
  gradle = gradle.replace(/android\s*\{/, "android {\n    buildFeatures { compose true }\n    kotlinOptions { jvmTarget = '21' } // match Capacitor's Java target (17 for Capacitor 6)");
}
writeFileSync(gradlePath, gradle);

const rootGradlePath = join(root, 'android', 'build.gradle');
if (existsSync(rootGradlePath)) {
  let rg = readFileSync(rootGradlePath, 'utf8');
  if (!rg.includes('kotlin-gradle-plugin')) {
    rg = rg.replace(
      /(buildscript[\s\S]*?dependencies\s*\{)/,
      "$1\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.1.0'\n        classpath 'org.jetbrains.kotlin:compose-compiler-gradle-plugin:2.1.0'",
    );
    writeFileSync(rootGradlePath, rg);
  }
  // Some plugins (send-intent) compile against an older SDK than their dependencies need.
  if (!rg.includes('forceCompileSdk')) {
    rg += `
// forceCompileSdk: every Android library module compiles against the app's SDK.
subprojects { sub ->
    sub.afterEvaluate {
        if (sub.plugins.hasPlugin('com.android.library')) {
            sub.android.compileSdk = rootProject.ext.has('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 36
        }
    }
}
`;
    writeFileSync(rootGradlePath, rg);
  }
}
if (!existsSync(join(app, 'assets', 'model-en-us'))) {
  console.warn('Note: put the unzipped Vosk model in android/app/src/main/assets/model-en-us (see README) for the catchphrase.');
}

// 2. Strings used by the launcher shortcut.
const stringsPath = join(app, 'res', 'values', 'strings.xml');
let strings = readFileSync(stringsPath, 'utf8');
if (!strings.includes('shortcut_voice_short')) {
  strings = strings.replace(
    '</resources>',
    '    <string name="shortcut_voice_short">Voice task</string>\n    <string name="shortcut_voice_long">Add a task by voice</string>\n</resources>',
  );
  writeFileSync(stringsPath, strings);
}
if (!strings.includes('one_thing_description')) {
  strings = strings.replace('</resources>', '    <string name="one_thing_description">Your one next task, with a Done button</string>\n</resources>');
  writeFileSync(stringsPath, strings);
}
for (const [k, v] of [
  ['quick_add_widget_info_description', 'Add a task: type it or say it'],
  ['task_list_widget_info_description', 'All your open tasks, scrollable, with ticks'],
  ['progress_widget_info_description', 'Done today, hours, streak and habits'],
  ['ramble_widget_info_description', 'Ramble and let AI sort it, or jot a private thought'],
]) {
  if (!strings.includes(k)) {
    strings = strings.replace('</resources>', `    <string name="${k}">${v}</string>\n</resources>`);
    writeFileSync(stringsPath, strings);
  }
}
if (!strings.includes('widget_description')) {
  strings = strings.replace('</resources>', '    <string name="widget_description">Your next tasks, and a + to add one</string>\n</resources>');
  writeFileSync(stringsPath, strings);
}

// 3. Manifest: permissions, intent filters, tile service, shortcuts.
const manifestPath = join(app, 'AndroidManifest.xml');
let m = readFileSync(manifestPath, 'utf8');
const addOnce = (marker, insertBefore, text) => {
  if (!m.includes(marker)) m = m.replace(insertBefore, text + insertBefore);
};

addOnce('android.permission.RECORD_AUDIO', '<application', '<uses-permission android:name="android.permission.RECORD_AUDIO" />\n    <uses-permission android:name="android.permission.VIBRATE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />\n    <queries>\n        <intent><action android:name="android.speech.RecognitionService" /></intent>\n    </queries>\n\n    ');

// Reminders, digests, calendar writes, Wi-Fi contexts (A11, A12.1, A20, §4.1).
addOnce('android.permission.WRITE_CALENDAR', '<application', '<uses-permission android:name="android.permission.READ_CALENDAR" />\n    <uses-permission android:name="android.permission.WRITE_CALENDAR" />\n    <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />\n    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />\n    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />\n    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />\n    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />\n    <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />\n    <uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />\n    <queries>\n        <intent><action android:name="android.intent.action.SENDTO" /><data android:scheme="mailto" /></intent>\n    </queries>\n\n    ');

// Android 11+ package visibility: let "Add to calendar" find the calendar app.
addOnce('android.intent.action.INSERT', '<application', '<queries>\n        <intent>\n            <action android:name="android.intent.action.INSERT" />\n            <data android:mimeType="vnd.android.cursor.dir/event" />\n        </intent>\n    </queries>\n\n    ');

// MainActivity: single task so deep links reuse it.
if (!m.includes('android:launchMode="singleTask"')) {
  m = m.replace(/(<activity[^>]*android:name="\.MainActivity")/, '$1\n            android:launchMode="singleTask"');
}

const filters = [
  `        <!-- Share target: ACTION_SEND text/plain (spec 7.2) -->
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>`,
  `        <!-- Tile + launcher shortcut deep link -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="hacer" android:host="capture" />
                <data android:scheme="hacer" android:host="focus" />
                <data android:scheme="hacer" android:host="task" />
                <data android:scheme="smarttriage" android:host="capture" />
                <data android:scheme="hacer" android:host="open" />
            </intent-filter>`,
  host
    ? `        <!-- Dropbox sign-in return (App Link; needs assetlinks.json on ${host}) -->
            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="${host}" android:pathPrefix="/auth/dropbox" />
            </intent-filter>`
    : null,
  `        <meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />`,
].filter(Boolean);

if (!m.includes('android.intent.action.SEND')) {
  // Insert before the end of the MainActivity element.
  m = m.replace(/(<activity[^>]*\.MainActivity[\s\S]*?)(\n\s*<\/activity>)/, (_, body, end) => `${body}\n    ${filters.join('\n    ')}${end}`);
}

addOnce(
  'QuickCaptureService',
  '</application>',
  `    <service
            android:name=".QuickCaptureService"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Persistent quick-capture notification with an inline text field" />
        </service>
        <receiver android:name=".QuickCaptureReceiver" android:exported="false" />
        <receiver android:name=".TriageWidgetReceiver" android:exported="true" android:label="Hacer: Today">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/triage_widget_info" />
        </receiver>
    `,
);

addOnce(
  'ReminderReceiver',
  '</application>',
  `    <receiver android:name=".ReminderReceiver" android:exported="false" />
        <receiver android:name=".ActionReceiver" android:exported="false" />
        <receiver android:name=".DigestReceiver" android:exported="false" />
        <receiver android:name=".GeofenceReceiver" android:exported="false" />
        <receiver android:name=".BootReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.TIME_SET" />
                <action android:name="android.intent.action.TIMEZONE_CHANGED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
        <receiver android:name=".OneThingWidgetReceiver" android:exported="true" android:label="Hacer: The One Thing">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/one_thing_widget_info" />
        </receiver>
    `,
);

addOnce('TimerReceiver', '</application>', `    <receiver android:name=".TimerReceiver" android:exported="false" />\n    `);

const widgetReceiver = (cls, label, info) => `    <receiver android:name=".${cls}" android:exported="true" android:label="${label}">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/${info}" />
        </receiver>
    `;
addOnce('WidgetRefreshReceiver', '</application>', `    <receiver android:name=".WidgetRefreshReceiver" android:exported="false" />\n        <receiver android:name=".WidgetTapReceiver" android:exported="false" />\n    `);
addOnce('QuickAddWidgetReceiver', '</application>', widgetReceiver('QuickAddWidgetReceiver', 'Hacer: Add task', 'quick_add_widget_info'));
addOnce('TaskListWidgetReceiver', '</application>', widgetReceiver('TaskListWidgetReceiver', 'Hacer: Task list', 'task_list_widget_info'));
addOnce('ProgressWidgetReceiver', '</application>', widgetReceiver('ProgressWidgetReceiver', 'Hacer: Progress', 'progress_widget_info'));
addOnce('RambleWidgetReceiver', '</application>', widgetReceiver('RambleWidgetReceiver', 'Hacer: Ramble', 'ramble_widget_info'));

addOnce(
  'WakeWordService',
  '</application>',
  `    <service
            android:name=".WakeWordService"
            android:exported="false"
            android:foregroundServiceType="microphone" />
    `,
);

addOnce(
  'QuickTaskTileService',
  '</application>',
  `    <service
            android:name=".QuickTaskTileService"
            android:exported="true"
            android:label="Add task"
            android:icon="@drawable/ic_tile_mic"
            android:permission="android.permission.BIND_QUICK_SETTINGS_TILE">
            <intent-filter>
                <action android:name="android.service.quicksettings.action.QS_TILE" />
            </intent-filter>
        </service>
    `,
);

// CI only: a probe that hosts the widgets on an emulator to prove they render (never shipped).
if (process.env.HACER_WIDGET_PROBE) {
  cpSync(join(root, 'native/android/probe'), javaDir, { recursive: true });
  addOnce('WidgetProbeActivity', '</application>', `    <activity android:name=".WidgetProbeActivity" android:exported="true" android:taskAffinity="app.hacer.probe" android:excludeFromRecents="true" />\n    `);
}

writeFileSync(manifestPath, m);
console.log(`Android patched.${host ? '' : ' (No VITE_WEB_ORIGIN in .env, so the Dropbox App Link was skipped.)'}`);
