package org.openremote.launcher

import android.content.ActivityNotFoundException
import android.content.Intent
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MoonlightLauncherModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MoonlightLauncher")
    AsyncFunction("open") { name: String, app: String ->
      launch("com.limelight", name, app)
    }
    AsyncFunction("openPlayer") { app: String, profile: String, session: Map<String, String> ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      ConnectActivity.open(activity, app, profile, session)
    }.runOnQueue(Queues.MAIN)
  }

  private fun launch(target: String, name: String, app: String): Boolean {
    val activity = appContext.currentActivity ?: return false
    val intent = if (name.isBlank()) {
      Intent(Intent.ACTION_MAIN).setClassName(target, "com.limelight.PcView")
    } else {
      Intent(Intent.ACTION_VIEW).setClassName(target, "com.limelight.ShortcutTrampoline")
        .putExtra("Name", name).putExtra("AppName", app)
    }
    return try {
      activity.startActivity(intent)
      true
    } catch (_: ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }
}
