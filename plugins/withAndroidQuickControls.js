const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainActivity,
  withStringsXml,
} = require('@expo/config-plugins');

const PROGUARD_MARKER = '# SleepSoundsQuickControls';
const PROGUARD_RULES = `
${PROGUARD_MARKER}
-keep class com.rogersau.sleepsounds.QuickControlsBridge { *; }
-keep class com.rogersau.sleepsounds.SleepSoundsTileService { *; }
-keep class com.rogersau.sleepsounds.SleepSoundsWidgetProvider { *; }
-keep class com.rogersau.sleepsounds.SunriseAlarmReceiver { *; }
`;

function renderQuickControlsBridge(packageName) {
  return `package ${packageName}

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.quicksettings.TileService
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule

object QuickControlsBridge {
  const val ACTION_TOGGLE_FAVORITE_MIX = "${packageName}.ACTION_TOGGLE_FAVORITE_MIX"
  const val ACTION_SUNRISE_WAKE = "${packageName}.ACTION_SUNRISE_WAKE"
  const val EXTRA_FADE_MINUTES = "fade_minutes"
  const val EXTRA_WAKE_AT = "wake_at"
  const val EVENT_QUICK_ACTION = "SleepSoundsQuickAction"

  private const val PREFS_NAME = "sleep_sounds_quick_controls"
  private const val KEY_MIX_NAME = "mix_name"
  private const val KEY_PLAYING = "playing"
  private const val SUNRISE_REQUEST_CODE = 4207

  private val lock = Any()
  @Volatile private var reactContext: ReactApplicationContext? = null
  private var pendingActionType: String? = null
  private var pendingFadeMinutes: Int? = null

  fun attachReactContext(context: ReactApplicationContext) {
    reactContext = context
  }

  fun detachReactContext(context: ReactApplicationContext) {
    if (reactContext === context) {
      reactContext = null
    }
  }

  fun readState(context: Context): Pair<String, Boolean> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val mixName = prefs.getString(KEY_MIX_NAME, "Sleep Sounds") ?: "Sleep Sounds"
    val playing = prefs.getBoolean(KEY_PLAYING, false)
    return Pair(mixName, playing)
  }

  fun updateState(context: Context, mixName: String, playing: Boolean) {
    val cleanName = mixName.trim().ifEmpty { "Sleep Sounds" }
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_MIX_NAME, cleanName)
      .putBoolean(KEY_PLAYING, playing)
      .apply()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      try {
        TileService.requestListeningState(
          context,
          ComponentName(context, SleepSoundsTileService::class.java),
        )
      } catch (_: Throwable) {
        // Ignore if Quick Settings Tile is not currently added.
      }
    }

    try {
      SleepSoundsWidgetProvider.updateAllWidgets(context)
    } catch (_: Throwable) {
      // Ignore if no Home Screen widgets are placed.
    }
  }

  fun dispatchOrQueueAction(type: String, fadeMinutes: Int? = null): Boolean {
    val ctx = reactContext
    if (ctx != null && ctx.hasActiveReactInstance()) {
      try {
        val payload = Arguments.createMap().apply {
          putString("type", type)
          if (fadeMinutes != null) {
            putInt("fadeMinutes", fadeMinutes)
          }
        }
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_QUICK_ACTION, payload)
        return true
      } catch (_: Throwable) {
        // Fall through and queue the action.
      }
    }
    synchronized(lock) {
      pendingActionType = type
      pendingFadeMinutes = fadeMinutes
    }
    return false
  }

  fun handleIntent(intent: Intent?) {
    if (intent == null) return
    when (intent.action) {
      ACTION_TOGGLE_FAVORITE_MIX -> {
        dispatchOrQueueAction("toggle_favorite_mix")
      }
      ACTION_SUNRISE_WAKE -> {
        val fadeMinutes = intent.getIntExtra(EXTRA_FADE_MINUTES, 15)
        dispatchOrQueueAction("sunrise_wake", fadeMinutes)
      }
    }
  }

  fun consumePendingAction(): Pair<String, Int?>? {
    synchronized(lock) {
      val type = pendingActionType ?: return null
      val fade = pendingFadeMinutes
      pendingActionType = null
      pendingFadeMinutes = null
      return Pair(type, fade)
    }
  }

  fun scheduleSunriseAlarm(
    context: Context,
    triggerAtMs: Long,
    wakeAt: String,
    fadeMinutes: Int,
  ): Boolean {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
    val intent = Intent(context, SunriseAlarmReceiver::class.java).apply {
      action = ACTION_SUNRISE_WAKE
      putExtra(EXTRA_WAKE_AT, wakeAt)
      putExtra(EXTRA_FADE_MINUTES, fadeMinutes)
    }
    val pendingIntent = PendingIntent.getBroadcast(
      context,
      SUNRISE_REQUEST_CODE,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return try {
      when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && alarmManager.canScheduleExactAlarms() -> {
          alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
        }
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.M -> {
          alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
        }
        else -> {
          alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
        }
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun cancelSunriseAlarm(context: Context): Boolean {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
    val intent = Intent(context, SunriseAlarmReceiver::class.java).apply {
      action = ACTION_SUNRISE_WAKE
    }
    val pendingIntent = PendingIntent.getBroadcast(
      context,
      SUNRISE_REQUEST_CODE,
      intent,
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
    ) ?: return true
    alarmManager.cancel(pendingIntent)
    pendingIntent.cancel()
    return true
  }
}
`;
}

function renderTileService(packageName) {
  return `package ${packageName}

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi

@RequiresApi(Build.VERSION_CODES.N)
class SleepSoundsTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    refreshTile()
  }

  override fun onClick() {
    super.onClick()
    val (_, wasPlaying) = QuickControlsBridge.readState(this)
    val handledLive = QuickControlsBridge.dispatchOrQueueAction("toggle_favorite_mix")
    if (handledLive) {
      qsTile?.let { tile ->
        tile.state = if (wasPlaying) Tile.STATE_INACTIVE else Tile.STATE_ACTIVE
        tile.updateTile()
      }
      return
    }

    val launchIntent = Intent(this, MainActivity::class.java).apply {
      action = QuickControlsBridge.ACTION_TOGGLE_FAVORITE_MIX
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pendingIntent = PendingIntent.getActivity(
        this,
        1001,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      startActivityAndCollapse(pendingIntent)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(launchIntent)
    }
  }

  private fun refreshTile() {
    val tile = qsTile ?: return
    val (mixName, playing) = QuickControlsBridge.readState(this)
    tile.state = if (playing) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      tile.label = getString(R.string.qs_tile_label)
      tile.subtitle = mixName
    } else {
      tile.label = mixName.ifBlank { getString(R.string.qs_tile_label) }
    }
    tile.updateTile()
  }
}
`;
}

function renderWidgetProvider(packageName) {
  return `package ${packageName}

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

class SleepSoundsWidgetProvider : AppWidgetProvider() {
  companion object {
    const val ACTION_WIDGET_TOGGLE = "${packageName}.ACTION_WIDGET_TOGGLE"

    fun updateAllWidgets(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val component = ComponentName(context, SleepSoundsWidgetProvider::class.java)
      val ids = manager.getAppWidgetIds(component)
      if (ids.isNotEmpty()) {
        for (id in ids) {
          updateWidget(context, manager, id)
        }
      }
    }

    private fun updateWidget(
      context: Context,
      appWidgetManager: AppWidgetManager,
      appWidgetId: Int,
    ) {
      val (mixName, playing) = QuickControlsBridge.readState(context)
      val views = RemoteViews(context.packageName, R.layout.widget_sleep_sounds)
      views.setTextViewText(R.id.widget_mix_name, mixName)
      views.setTextViewText(
        R.id.widget_status,
        if (playing) "Playing · Tap to pause" else "Tap to play favourite",
      )
      views.setTextViewText(R.id.widget_action_badge, if (playing) "Pause" else "Play")

      val toggleIntent = Intent(context, SleepSoundsWidgetProvider::class.java).apply {
        action = ACTION_WIDGET_TOGGLE
      }
      val pendingIntent = PendingIntent.getBroadcast(
        context,
        appWidgetId,
        toggleIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      views.setOnClickPendingIntent(R.id.widget_root, pendingIntent)
      appWidgetManager.updateAppWidget(appWidgetId, views)
    }
  }

  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    for (appWidgetId in appWidgetIds) {
      updateWidget(context, appWidgetManager, appWidgetId)
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    if (intent.action == ACTION_WIDGET_TOGGLE) {
      val handledLive = QuickControlsBridge.dispatchOrQueueAction("toggle_favorite_mix")
      if (!handledLive) {
        val launchIntent = Intent(context, MainActivity::class.java).apply {
          action = QuickControlsBridge.ACTION_TOGGLE_FAVORITE_MIX
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        try {
          context.startActivity(launchIntent)
        } catch (_: Throwable) {
          // Ignore if launch is blocked.
        }
      }
      updateAllWidgets(context)
    }
  }
}
`;
}

function renderSunriseAlarmReceiver(packageName) {
  return `package ${packageName}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class SunriseAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val fadeMinutes = intent.getIntExtra(QuickControlsBridge.EXTRA_FADE_MINUTES, 15)
    val handledLive = QuickControlsBridge.dispatchOrQueueAction("sunrise_wake", fadeMinutes)
    if (!handledLive) {
      val launchIntent = Intent(context, MainActivity::class.java).apply {
        action = QuickControlsBridge.ACTION_SUNRISE_WAKE
        putExtra(QuickControlsBridge.EXTRA_FADE_MINUTES, fadeMinutes)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      }
      try {
        context.startActivity(launchIntent)
      } catch (_: Throwable) {
        // Pending action remains queued for next resume if background launch is restricted.
      }
    }
  }
}
`;
}

function renderQsTileDrawable() {
  return `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M11.6,3.2C7.1,3.5 3.5,7.2 3.5,11.8C3.5,16.6 7.4,20.5 12.2,20.5C15.9,20.5 19.1,18.2 20.3,14.9C19.2,15.3 18.0,15.5 16.8,15.4C12.5,15.0 9.2,11.4 9.5,7.1C9.6,5.6 10.4,4.3 11.6,3.2Z"/>
    <path
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="1.6"
        android:strokeLineCap="round"
        android:pathData="M16.2,6.5C17.4,7.4 18.2,8.8 18.2,10.4"/>
    <path
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="1.6"
        android:strokeLineCap="round"
        android:pathData="M18.6,4.5C20.4,5.9 21.5,8.0 21.5,10.4"/>
</vector>
`;
}

function renderWidgetBgDrawable() {
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#EE101620" />
    <stroke android:width="1dp" android:color="#26FFFFFF" />
    <corners android:radius="20dp" />
</shape>
`;
}

function renderWidgetBadgeBgDrawable() {
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#268CC4FF" />
    <stroke android:width="1dp" android:color="#668CC4FF" />
    <corners android:radius="999dp" />
</shape>
`;
}

function renderWidgetLayout() {
  return `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_sleep_sounds_bg"
    android:gravity="center_vertical"
    android:orientation="horizontal"
    android:paddingLeft="14dp"
    android:paddingTop="10dp"
    android:paddingRight="14dp"
    android:paddingBottom="10dp">

    <ImageView
        android:layout_width="28dp"
        android:layout_height="28dp"
        android:contentDescription="@string/app_name"
        android:src="@drawable/ic_qs_tile"
        android:tint="#8CC4FF" />

    <LinearLayout
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_marginLeft="12dp"
        android:layout_marginRight="10dp"
        android:layout_weight="1"
        android:orientation="vertical">

        <TextView
            android:id="@+id/widget_mix_name"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="@string/app_name"
            android:textColor="#EEF2F8"
            android:textSize="14sp"
            android:textStyle="bold" />

        <TextView
            android:id="@+id/widget_status"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="Tap to play favourite"
            android:textColor="#8492A6"
            android:textSize="11sp" />
    </LinearLayout>

    <TextView
        android:id="@+id/widget_action_badge"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:background="@drawable/widget_badge_bg"
        android:paddingLeft="12dp"
        android:paddingTop="5dp"
        android:paddingRight="12dp"
        android:paddingBottom="5dp"
        android:text="Play"
        android:textColor="#DCE7F7"
        android:textSize="12sp"
        android:textStyle="bold" />
</LinearLayout>
`;
}

function renderWidgetInfoXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/widget_label"
    android:initialLayout="@layout/widget_sleep_sounds"
    android:minWidth="180dp"
    android:minHeight="48dp"
    android:resizeMode="horizontal"
    android:targetCellWidth="3"
    android:targetCellHeight="1"
    android:updatePeriodMillis="0"
    android:widgetCategory="home_screen" />
`;
}

function patchMainActivity(contents) {
  let out = contents;
  if (!out.includes('import android.content.Intent')) {
    out = out.replace(
      /(import android\.os\.Bundle)/,
      'import android.content.Intent\n$1',
    );
  }
  if (!out.includes('QuickControlsBridge.handleIntent(intent)')) {
    out = out.replace(
      /(super\.onCreate\(null\))/,
      '$1\n    QuickControlsBridge.handleIntent(intent)',
    );
  }
  if (!out.includes('override fun onNewIntent(')) {
    out = out.replace(
      /(override fun getMainComponentName\(\): String = "main")/,
      `override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n    setIntent(intent)\n    QuickControlsBridge.handleIntent(intent)\n  }\n\n  $1`,
    );
  }
  return out;
}

function patchQuickProguardRules(contents, packageName) {
  if (contents.includes(PROGUARD_MARKER)) return contents;
  const rules = PROGUARD_RULES.replaceAll('com.rogersau.sleepsounds', packageName);
  return `${contents.trimEnd()}\n${rules}`;
}

function patchAndroidManifest(manifest, packageName) {
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  application.service = application.service || [];
  application.receiver = application.receiver || [];

  if (!application.service.some(s => s.$?.['android:name'] === '.SleepSoundsTileService')) {
    application.service.push({
      $: {
        'android:name': '.SleepSoundsTileService',
        'android:exported': 'true',
        'android:icon': '@drawable/ic_qs_tile',
        'android:label': '@string/qs_tile_label',
        'android:permission': 'android.permission.BIND_QUICK_SETTINGS_TILE',
      },
      'intent-filter': [
        {
          action: [{ $: { 'android:name': 'android.service.quicksettings.action.QS_TILE' } }],
        },
      ],
      'meta-data': [
        {
          $: {
            'android:name': 'android.service.quicksettings.TOGGLEABLE_TILE',
            'android:value': 'true',
          },
        },
      ],
    });
  }

  if (!application.receiver.some(r => r.$?.['android:name'] === '.SleepSoundsWidgetProvider')) {
    application.receiver.push({
      $: {
        'android:name': '.SleepSoundsWidgetProvider',
        'android:exported': 'true',
        'android:label': '@string/widget_label',
      },
      'intent-filter': [
        {
          action: [
            { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
            { $: { 'android:name': `${packageName}.ACTION_WIDGET_TOGGLE` } },
          ],
        },
      ],
      'meta-data': [
        {
          $: {
            'android:name': 'android.appwidget.provider',
            'android:resource': '@xml/sleep_sounds_widget_info',
          },
        },
      ],
    });
  }

  if (!application.receiver.some(r => r.$?.['android:name'] === '.SunriseAlarmReceiver')) {
    application.receiver.push({
      $: {
        'android:name': '.SunriseAlarmReceiver',
        'android:exported': 'false',
      },
    });
  }

  return manifest;
}

function withAndroidQuickControls(config) {
  const packageName = config.android?.package || 'com.rogersau.sleepsounds';

  config = withStringsXml(config, mod => {
    mod.modResults = AndroidConfig.Strings.setStringItem(
      [
        { $: { name: 'qs_tile_label', translatable: 'false' }, _: 'Sleep Sounds' },
        { $: { name: 'widget_label', translatable: 'false' }, _: 'Sleep Sounds Favourite' },
      ],
      mod.modResults,
    );
    return mod;
  });

  config = withAndroidManifest(config, mod => {
    mod.modResults = patchAndroidManifest(mod.modResults, packageName);
    return mod;
  });

  config = withMainActivity(config, mod => {
    mod.modResults.contents = patchMainActivity(mod.modResults.contents);
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    mod => {
      const androidRoot = mod.modRequest.platformProjectRoot;
      const packageDir = path.join(androidRoot, 'app', 'src', 'main', 'java', ...packageName.split('.'));
      const resDir = path.join(androidRoot, 'app', 'src', 'main', 'res');

      fs.mkdirSync(packageDir, { recursive: true });
      fs.writeFileSync(path.join(packageDir, 'QuickControlsBridge.kt'), renderQuickControlsBridge(packageName));
      fs.writeFileSync(path.join(packageDir, 'SleepSoundsTileService.kt'), renderTileService(packageName));
      fs.writeFileSync(path.join(packageDir, 'SleepSoundsWidgetProvider.kt'), renderWidgetProvider(packageName));
      fs.writeFileSync(path.join(packageDir, 'SunriseAlarmReceiver.kt'), renderSunriseAlarmReceiver(packageName));

      const drawableDir = path.join(resDir, 'drawable');
      const layoutDir = path.join(resDir, 'layout');
      const xmlDir = path.join(resDir, 'xml');
      fs.mkdirSync(drawableDir, { recursive: true });
      fs.mkdirSync(layoutDir, { recursive: true });
      fs.mkdirSync(xmlDir, { recursive: true });

      fs.writeFileSync(path.join(drawableDir, 'ic_qs_tile.xml'), renderQsTileDrawable());
      fs.writeFileSync(path.join(drawableDir, 'widget_sleep_sounds_bg.xml'), renderWidgetBgDrawable());
      fs.writeFileSync(path.join(drawableDir, 'widget_badge_bg.xml'), renderWidgetBadgeBgDrawable());
      fs.writeFileSync(path.join(layoutDir, 'widget_sleep_sounds.xml'), renderWidgetLayout());
      fs.writeFileSync(path.join(xmlDir, 'sleep_sounds_widget_info.xml'), renderWidgetInfoXml());

      const proguardPath = path.join(androidRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(proguardPath)) {
        const existing = fs.readFileSync(proguardPath, 'utf8');
        const updated = patchQuickProguardRules(existing, packageName);
        if (updated !== existing) {
          fs.writeFileSync(proguardPath, updated);
        }
      }
      return mod;
    },
  ]);

  return config;
}

module.exports = withAndroidQuickControls;
module.exports.patchMainActivity = patchMainActivity;
module.exports.patchQuickProguardRules = patchQuickProguardRules;
module.exports.patchAndroidManifest = patchAndroidManifest;
module.exports.renderQuickControlsBridge = renderQuickControlsBridge;
module.exports.renderTileService = renderTileService;
module.exports.renderWidgetProvider = renderWidgetProvider;
module.exports.renderSunriseAlarmReceiver = renderSunriseAlarmReceiver;
