package io.github.n4berius.halos.android

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.View
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.journeyapps.barcodescanner.ScanIntentResult
import com.journeyapps.barcodescanner.ScanOptions
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class PageArgs {
    lateinit var address: String
    lateinit var title: String
}

@InvokeArg
class TextArgs {
    lateinit var text: String
}

private const val KEY = "halos-server"
private const val CIPHER = "AES/GCM/NoPadding"
private const val IV = 12
private const val LOCAL_NETWORK = "localNetwork"
/** Android 17, the first that asks before an app reaches the local network. */
private const val ASKS_FOR_LOCAL_NETWORK = 37

@TauriPlugin(
    permissions = [Permission(strings = ["android.permission.ACCESS_LOCAL_NETWORK"], alias = LOCAL_NETWORK)]
)
class HalosPlugin(private val activity: Activity) : Plugin(activity) {
    /** Keeps the page clear of the status bar, the gesture bar and the keyboard. */
    override fun load(webView: WebView) {
        val content = activity.findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val room = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(room.left, room.top, room.right, room.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(): SecretKey {
        (keyStore().getKey(KEY, null) as SecretKey?)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun text(value: String?) = JSObject().apply { if (value != null) put("text", value) }

    @Command
    fun seal(invoke: Invoke) {
        try {
            val plain = invoke.parseArgs(TextArgs::class.java).text
            val cipher = Cipher.getInstance(CIPHER)
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val sealed = cipher.iv + cipher.doFinal(plain.toByteArray())
            invoke.resolve(text(Base64.encodeToString(sealed, Base64.NO_WRAP)))
        } catch (e: Exception) {
            invoke.reject(e.message ?: e.toString())
        }
    }

    @Command
    fun open(invoke: Invoke) {
        try {
            val sealed = Base64.decode(invoke.parseArgs(TextArgs::class.java).text, Base64.NO_WRAP)
            // Without its key, or with another one, there is nothing to read: pair again.
            if (!keyStore().containsAlias(KEY)) return invoke.resolve(text(null))
            val cipher = Cipher.getInstance(CIPHER)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV))
            invoke.resolve(text(String(cipher.doFinal(sealed, IV, sealed.size - IV))))
        } catch (e: AEADBadTagException) {
            invoke.resolve(text(null))
        } catch (e: Exception) {
            invoke.reject(e.message ?: e.toString())
        }
    }

    @Command
    fun localNetwork(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < ASKS_FOR_LOCAL_NETWORK ||
            getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED
        ) {
            invoke.resolve(JSObject().apply { put("granted", true) })
        } else {
            requestPermissionForAlias(LOCAL_NETWORK, invoke, "localNetworkAnswered")
        }
    }

    @PermissionCallback
    fun localNetworkAnswered(invoke: Invoke) {
        val granted = getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED
        invoke.resolve(JSObject().apply { put("granted", granted) })
    }

    @Command
    fun openPage(invoke: Invoke) {
        val page = invoke.parseArgs(PageArgs::class.java)
        activity.startActivity(
            Intent(activity, ManageActivity::class.java)
                .putExtra("address", page.address)
                .putExtra("title", page.title)
        )
        invoke.resolve()
    }

    @Command
    fun scan(invoke: Invoke) {
        val intent = ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("Point the camera at the code on halOS's web page")
            .setBeepEnabled(false)
            .setOrientationLocked(false)
            .setCaptureActivity(ScanActivity::class.java)
            .createScanIntent(activity)
        startActivityForResult(invoke, intent, "scanned")
    }

    /** Resolves with the code's text, or with nothing if the person went back. */
    @ActivityCallback
    fun scanned(invoke: Invoke, result: ActivityResult) {
        val scan = ScanIntentResult.parseActivityResult(result.resultCode, result.data)
        if (scan.contents == null && scan.originalIntent?.hasExtra("MISSING_CAMERA_PERMISSION") == true) {
            invoke.reject("The app may not use the camera. Allow it in your phone's settings, or type the code.")
        } else {
            invoke.resolve(text(scan.contents))
        }
    }
}
