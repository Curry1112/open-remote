package org.openremote.launcher

import android.content.ActivityNotFoundException
import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MoonlightLauncherModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MoonlightLauncher")
    AsyncFunction("open") { name: String, app: String ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val intent = if (name.isBlank()) {
        Intent(Intent.ACTION_MAIN).setClassName("com.limelight", "com.limelight.PcView")
      } else {
        Intent(Intent.ACTION_VIEW).setClassName("com.limelight", "com.limelight.ShortcutTrampoline")
          .putExtra("Name", name).putExtra("AppName", app)
      }
      try {
        activity.startActivity(intent)
        true
      } catch (_: ActivityNotFoundException) {
        false
      } catch (_: SecurityException) {
        false
      }
    }
  }
}
