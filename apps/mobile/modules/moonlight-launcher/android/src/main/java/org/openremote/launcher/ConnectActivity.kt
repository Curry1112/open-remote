package org.openremote.launcher

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.SurfaceHolder
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.limelight.Game
import com.limelight.binding.PlatformBinding
import com.limelight.computers.IdentityManager
import com.limelight.nvstream.http.ComputerDetails
import com.limelight.nvstream.http.NvHTTP
import com.limelight.nvstream.http.PairingManager
import com.limelight.preferences.PreferenceConfiguration
import java.io.File
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

// Keep the management credential out of intents, saved state and Moonlight.
private var current: Playback? = null
private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
  .callTimeout(5, TimeUnit.SECONDS).build()

private class Playback(context: Context, val app: String, val profile: String, val session: Map<String, String>) {
  val address = session.getValue("address")
  val device = session.getValue("deviceId")
  val id = session.getValue("sessionId")
  private val origin = session.getValue("serverUrl").toHttpUrl()
  private val endpoint = origin.newBuilder().addPathSegments("v1/sessions").addPathSegment(id).build()
  private val scope = "$origin/${session.getValue("userId")}/$device"
  val directory = File(context.noBackupFilesDir, UUID.nameUUIDFromBytes(scope.toByteArray()).toString())
  private val timer = Executors.newSingleThreadScheduledExecutor()
  var screen: Activity? = null

  init {
    require(origin.isHttps || origin.host == "127.0.0.1" || origin.host == "localhost")
    require(origin.encodedPath == "/" && origin.query == null && origin.fragment == null)
    require(PreferenceConfiguration().applyOpenRemoteProfile(profile))
  }

  private fun request(action: String) = Request.Builder()
    .url(endpoint.newBuilder().addPathSegment(action).build())
    .header("Authorization", "Bearer ${session.getValue("token")}")
    .header("Cache-Control", "no-store")

  fun authorized(): Boolean = try {
    client.newCall(request("media").build()).execute().use { response ->
      if (response.code != 200) return false
      val target = JSONObject(response.body.string())
      target.getString("deviceId") == device && target.getString("address") == address &&
        target.getString("network") == session.getValue("network")
    }
  } catch (_: Exception) { false }

  fun watch(activity: Activity) {
    screen = activity
    timer.scheduleWithFixedDelay({
      if (!authorized()) activity.runOnUiThread {
        if (current === this) {
          screen?.let {
            Toast.makeText(it, "连接授权已失效或管理服务不可达", Toast.LENGTH_LONG).show()
            it.finish()
          }
          stop()
        }
      }
    }, 3, 3, TimeUnit.SECONDS)
  }

  fun stop() {
    if (current !== this) return
    current = null
    screen = null
    timer.shutdownNow()
    Thread {
      try {
        client.newCall(request("end").post("{}".toRequestBody("application/json".toMediaType())).build())
          .execute().close()
      } catch (_: Exception) { /* The local player must stop even when the server is offline. */ }
    }.start()
  }
}

class ConnectActivity : Activity() {
  companion object {
    fun open(activity: Activity, app: String, profile: String, session: Map<String, String>): Boolean {
      if (current != null) return false
      return try {
        current = Playback(activity, app, profile, session)
        activity.startActivity(Intent(activity, ConnectActivity::class.java))
        true
      } catch (_: Exception) { current = null; false }
    }
  }

  private lateinit var message: TextView
  private var playback: Playback? = null

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val p = current ?: return finish()
    playback = p
    message = TextView(this).apply { textSize = 19f; gravity = Gravity.CENTER; text = "正在核对连接授权…" }
    setContentView(LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      addView(message)
      addView(Button(context).apply { text = "停止连接"; setOnClickListener { finish() } })
    })
    p.watch(this)
    Thread {
      try {
        if (!p.authorized()) return@Thread fail("连接授权已失效或管理服务不可达")
        status("正在连接 ${p.address}\n${p.app}")
        val intent = prepare(p)
        if (!p.authorized()) return@Thread fail("连接授权已失效")
        runOnUiThread {
          if (!isFinishing && current === p) {
            startActivity(intent)
            playback = null
            finish()
          }
        }
      } catch (_: Exception) { fail("无法启动串流，请检查主机地址、配对和应用名称。") }
    }.start()
  }

  private fun status(value: String) = runOnUiThread { if (!isFinishing) message.text = value }
  private fun fail(value: String) = runOnUiThread {
    if (!isFinishing) {
      message.text = value
      playback?.stop()
    }
  }

  private fun prepare(p: Playback): Intent {
    check(p.directory.isDirectory || p.directory.mkdirs())
    val context = object : ContextWrapper(this) { override fun getFilesDir() = p.directory }
    val file = File(p.directory, "host.cer")
    var cert = if (file.exists()) file.inputStream().use {
      CertificateFactory.getInstance("X.509").generateCertificate(it) as X509Certificate
    } else null
    val uid = IdentityManager(this).uniqueId
    val target = ComputerDetails.AddressTuple(p.address, NvHTTP.DEFAULT_HTTP_PORT)
    val http = NvHTTP(target, 0, uid, cert, PlatformBinding.getCryptoProvider(context))
    val host = http.getComputerDetails(true)
    if (host.pairState != PairingManager.PairState.PAIRED) {
      check(p.authorized() && !isFinishing)
      val pin = PairingManager.generatePinString()
      status("请在被控端的 Apollo 中输入配对码\n$pin")
      val pairing = http.pairingManager
      check(pairing.pair(http.getServerInfo(true), pin) == PairingManager.PairState.PAIRED)
      cert = checkNotNull(pairing.pairedCert)
      check(p.authorized() && !isFinishing)
      file.writeBytes(cert.encoded)
      http.setServerCert(cert)
    }
    val selected = http.appList.single { it.appName == p.app }
    return Intent(this, StreamActivity::class.java)
      .putExtra("session", p.id).putExtra(Game.EXTRA_PROFILE, p.profile)
      .putExtra(Game.EXTRA_HOST, p.address).putExtra(Game.EXTRA_PORT, target.port)
      .putExtra(Game.EXTRA_HTTPS_PORT, host.httpsPort).putExtra(Game.EXTRA_UNIQUEID, uid)
      .putExtra(Game.EXTRA_PC_UUID, p.device).putExtra(Game.EXTRA_PC_NAME, host.name)
      .putExtra(Game.EXTRA_SERVER_CERT, checkNotNull(cert).encoded)
      .putExtra(Game.EXTRA_APP_NAME, selected.appName).putExtra(Game.EXTRA_APP_ID, selected.appId)
      .putExtra(Game.EXTRA_APP_HDR, selected.isHdrSupported)
  }

  override fun onStop() {
    playback?.stop()
    super.onStop()
    finish()
  }
}

class StreamActivity : Game() {
  private val playback = current
  override fun getFilesDir(): File = playback?.directory ?: super.getFilesDir()

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val p = playback
    if (p == null || p.id != intent.getStringExtra("session")) finish() else p.screen = this
  }

  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
    // Game starts native streaming in this callback. Restored activities have no live approval.
    if (playback == null || playback !== current || isFinishing) return
    super.surfaceChanged(holder, format, width, height)
  }

  override fun onStop() {
    playback?.stop()
    super.onStop()
  }
}
