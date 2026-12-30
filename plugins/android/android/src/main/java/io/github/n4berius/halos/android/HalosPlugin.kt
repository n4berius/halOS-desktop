package io.github.n4berius.halos.android

import android.app.Activity
import android.content.Intent
import android.os.Build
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

@InvokeArg
class PageArgs {
    lateinit var address: String
    lateinit var title: String
}

@InvokeArg
class WatchArgs {
    lateinit var file: String
    var on: Boolean = false
}

@InvokeArg
class TextArgs {
    lateinit var text: String
}

private const val LOCAL_NETWORK = "localNetwork"
private const val NOTIFICATIONS = "notifications"
/** Android 17, the first that asks before an app reaches the local network. */
private const val ASKS_FOR_LOCAL_NETWORK = 37

@TauriPlugin(
    permissions = [
        Permission(strings = ["android.permission.ACCESS_LOCAL_NETWORK"], alias = LOCAL_NETWORK),
        Permission(strings = ["android.permission.POST_NOTIFICATIONS"], alias = NOTIFICATIONS),
    ]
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

    private fun text(value: String?) = JSObject().apply { if (value != null) put("text", value) }

    @Command
    fun seal(invoke: Invoke) {
        try {
            invoke.resolve(text(Keys.seal(invoke.parseArgs(TextArgs::class.java).text)))
        } catch (e: Exception) {
            invoke.reject(e.message ?: e.toString())
        }
    }

    @Command
    fun open(invoke: Invoke) {
        try {
            invoke.resolve(text(Keys.open(invoke.parseArgs(TextArgs::class.java).text)))
        } catch (e: Exception) {
            invoke.reject(e.message ?: e.toString())
        }
    }

    /** Looks at halOS's alerts from now on, or no more. */
    @Command
    fun watchAlerts(invoke: Invoke) {
        val watch = invoke.parseArgs(WatchArgs::class.java)
        if (!watch.on) {
            AlertsWorker.stop(activity)
            return invoke.resolve()
        }
        // Android 13 and newer ask the person before an app may show notifications.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState(NOTIFICATIONS) != PermissionState.GRANTED) {
            requestPermissionForAlias(NOTIFICATIONS, invoke, "notificationsAnswered")
        } else {
            AlertsWorker.watch(activity, watch.file)
            invoke.resolve()
        }
    }

    @PermissionCallback
    fun notificationsAnswered(invoke: Invoke) {
        // Also after a no: the person can allow it later in the phone's settings.
        AlertsWorker.watch(activity, invoke.parseArgs(WatchArgs::class.java).file)
        invoke.resolve()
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
