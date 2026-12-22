const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const PROGUARD_MARKER = '# PlaybackKeepAliveModule';
const PROGUARD_RULES = `
${PROGUARD_MARKER}
-keep class com.rogersau.sleepsounds.PlaybackKeepAliveModule { *; }
-keep class com.rogersau.sleepsounds.PlaybackKeepAlivePackage { *; }
`;

function renderKeepAliveModule(packageName) {
  return `package ${packageName}

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.swmansion.audioapi.system.ForegroundServiceManager

class PlaybackKeepAliveModule(
  reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  companion object {
    const val NAME = "PlaybackKeepAlive"
    private const val WAKE_LOCK_TAG = "${packageName}:AudioPlayback"
    private const val WAKE_LOCK_TIMEOUT_MS = 24L * 60L * 60L * 1000L
  }

  private val wakeLockGuard = Any()
  private var wakeLock: PowerManager.WakeLock? = null

  init {
    QuickControlsBridge.attachReactContext(reactContext)
  }

  override fun getName(): String = NAME

  @ReactMethod
  fun setKeepAlive(active: Boolean, promise: Promise) {
    try {
      val held = synchronized(wakeLockGuard) {
        if (active) {
          val powerManager =
            reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
          if (powerManager == null) {
            false
          } else {
            val lock = wakeLock ?: powerManager.newWakeLock(
              PowerManager.PARTIAL_WAKE_LOCK,
              WAKE_LOCK_TAG,
            ).apply {
              setReferenceCounted(false)
              wakeLock = this
            }
            lock.acquire(WAKE_LOCK_TIMEOUT_MS)
            lock.isHeld
          }
        } else {
          releaseWakeLockLocked()
          false
        }
      }
      promise.resolve(held)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun getDiagnostics(promise: Promise) {
    try {
      val context = reactApplicationContext
      val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val batteryUnrestricted =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && powerManager != null) {
          powerManager.isIgnoringBatteryOptimizations(context.packageName)
        } else {
          true
        }
      val notificationManager =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      val notificationsEnabled =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && notificationManager != null) {
          notificationManager.areNotificationsEnabled()
        } else {
          true
        }
      val wakeLockHeld = synchronized(wakeLockGuard) { wakeLock?.isHeld == true }
      val fgsRunning = try {
        ForegroundServiceManager.isServiceRunning()
      } catch (_: Throwable) {
        false
      }
      val fgsSubscribers = try {
        ForegroundServiceManager.getSubscriberCount()
      } catch (_: Throwable) {
        0
      }

      val result = Arguments.createMap().apply {
        putBoolean("wakeLockHeld", wakeLockHeld)
        putBoolean("fgsRunning", fgsRunning)
        putInt("fgsSubscribers", fgsSubscribers)
        putBoolean("batteryUnrestricted", batteryUnrestricted)
        putBoolean("notificationsEnabled", notificationsEnabled)
        putBoolean("powerSaveMode", powerManager?.isPowerSaveMode == true)
        putInt("androidSdk", Build.VERSION.SDK_INT)
        putString("manufacturer", Build.MANUFACTURER ?: "unknown")
      }
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("E_DIAGNOSTICS", e.message, e)
    }
  }

  @ReactMethod
  fun openBatterySettings(promise: Promise) {
    val context = reactApplicationContext
    try {
      val appDetailsIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", context.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(appDetailsIntent)
      promise.resolve(true)
      return
    } catch (_: Exception) {
      // Fall back to the general battery optimization settings screen.
    }
    try {
      val batteryIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(batteryIntent)
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun syncQuickMixState(mixName: String, playing: Boolean, promise: Promise) {
    try {
      QuickControlsBridge.updateState(reactApplicationContext, mixName, playing)
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun consumePendingQuickAction(promise: Promise) {
    try {
      val action = QuickControlsBridge.consumePendingAction()
      if (action == null) {
        promise.resolve(null)
      } else {
        val map = Arguments.createMap().apply {
          putString("type", action.first)
          if (action.second != null) {
            putInt("fadeMinutes", action.second!!)
          }
        }
        promise.resolve(map)
      }
    } catch (_: Exception) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun scheduleSunriseAlarm(triggerAtMs: Double, wakeAt: String, fadeMinutes: Int, promise: Promise) {
    try {
      val scheduled = QuickControlsBridge.scheduleSunriseAlarm(
        reactApplicationContext,
        triggerAtMs.toLong(),
        wakeAt,
        fadeMinutes,
      )
      promise.resolve(scheduled)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun cancelSunriseAlarm(promise: Promise) {
    try {
      promise.resolve(QuickControlsBridge.cancelSunriseAlarm(reactApplicationContext))
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  override fun invalidate() {
    QuickControlsBridge.detachReactContext(reactApplicationContext)
    synchronized(wakeLockGuard) {
      releaseWakeLockLocked()
    }
    super.invalidate()
  }

  private fun releaseWakeLockLocked() {
    val lock = wakeLock ?: return
    try {
      if (lock.isHeld) {
        lock.release()
      }
    } catch (_: Exception) {
      // Ignore already-released wake locks.
    } finally {
      wakeLock = null
    }
  }
}
`;
}

function renderKeepAlivePackage(packageName) {
  return `package ${packageName}

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class PlaybackKeepAlivePackage : BaseReactPackage() {
  override fun getModule(
    name: String,
    reactContext: ReactApplicationContext,
  ): NativeModule? =
    if (name == PlaybackKeepAliveModule.NAME) {
      PlaybackKeepAliveModule(reactContext)
    } else {
      null
    }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
    ReactModuleInfoProvider {
      mapOf(
        PlaybackKeepAliveModule.NAME to ReactModuleInfo(
          PlaybackKeepAliveModule.NAME,
          PlaybackKeepAliveModule::class.java.name,
          false,
          false,
          false,
          false,
        ),
      )
    }
}
`;
}

function patchMainApplication(contents) {
  if (contents.includes('PlaybackKeepAlivePackage')) return contents;
  const pattern = /(PackageList\(this\)\.packages\.apply\s*\{)/;
  if (!pattern.test(contents)) {
    throw new Error('Could not find PackageList(this).packages.apply block in MainApplication.kt');
  }
  return contents.replace(pattern, '$1\n          add(PlaybackKeepAlivePackage())');
}

function patchProguardRules(contents, packageName) {
  if (contents.includes(PROGUARD_MARKER)) return contents;
  const rules = PROGUARD_RULES.replaceAll('com.rogersau.sleepsounds', packageName);
  return `${contents.trimEnd()}\n${rules}`;
}

function withAndroidPlayback(config) {
  const packageName = config.android?.package || 'com.rogersau.sleepsounds';

  config = AndroidConfig.Permissions.withPermissions(config, [
    'android.permission.WAKE_LOCK',
  ]);

  config = withMainApplication(config, mod => {
    mod.modResults.contents = patchMainApplication(mod.modResults.contents);
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    mod => {
      const androidRoot = mod.modRequest.platformProjectRoot;
      const packageDir = path.join(androidRoot, 'app', 'src', 'main', 'java', ...packageName.split('.'));
      fs.mkdirSync(packageDir, { recursive: true });
      fs.writeFileSync(path.join(packageDir, 'PlaybackKeepAliveModule.kt'), renderKeepAliveModule(packageName));
      fs.writeFileSync(path.join(packageDir, 'PlaybackKeepAlivePackage.kt'), renderKeepAlivePackage(packageName));

      const proguardPath = path.join(androidRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(proguardPath)) {
        const existing = fs.readFileSync(proguardPath, 'utf8');
        const updated = patchProguardRules(existing, packageName);
        if (updated !== existing) {
          fs.writeFileSync(proguardPath, updated);
        }
      }
      return mod;
    },
  ]);

  return config;
}

module.exports = withAndroidPlayback;
module.exports.patchMainApplication = patchMainApplication;
module.exports.patchProguardRules = patchProguardRules;
module.exports.renderKeepAliveModule = renderKeepAliveModule;
module.exports.renderKeepAlivePackage = renderKeepAlivePackage;
