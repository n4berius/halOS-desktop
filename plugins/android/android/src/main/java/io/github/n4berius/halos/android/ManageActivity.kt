package io.github.n4berius.halos.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/**
 * halOS's own web page, in a web view of its own with no way into the app. It reaches halOS through
 * the app on this phone (manage.rs), and stays there: links to the web open in the browser.
 */
class ManageActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private var chosen: ValueCallback<Array<Uri>>? = null
    private var save: ((OutputStream) -> Unit)? = null

    private val pick = registerForActivityResult(StartActivityForResult()) {
        chosen?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(it.resultCode, it.data))
        chosen = null
    }

    private val create = registerForActivityResult(StartActivityForResult()) {
        val write = save
        save = null
        val to = it.data?.data
        if (it.resultCode != Activity.RESULT_OK || to == null || write == null) return@registerForActivityResult
        Thread {
            val words = try {
                contentResolver.openOutputStream(to)!!.use(write)
                "Saved"
            } catch (e: Exception) {
                "The file couldn’t be saved."
            }
            runOnUiThread { Toast.makeText(this, words, Toast.LENGTH_SHORT).show() }
        }.start()
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val address = intent.getStringExtra("address")
        // Only the app's own way to halOS, on this phone.
        if (address == null || !address.startsWith("http://127.0.0.1:")) return finish()
        val own = Uri.parse(address).authority

        // As the page itself does, follow the phone's light or dark look.
        val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val dark = night == Configuration.UI_MODE_NIGHT_YES
        val paper = Color.parseColor(if (dark) "#161615" else "#fcfcfa")
        val ink = Color.parseColor(if (dark) "#ecebe6" else "#1c1c1a")
        val link = Color.parseColor(if (dark) "#8fa8ff" else "#1f4bd8")

        val density = resources.displayMetrics.density
        fun dp(n: Int) = (n * density).toInt()
        val bar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), 0, dp(14), 0)
        }
        bar.addView(TextView(this).apply {
            text = "‹ Chat"
            textSize = 16f
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), 0, dp(12), 0)
            setTextColor(link)
            isClickable = true
            isFocusable = true
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(WRAP_CONTENT, dp(48)))
        bar.addView(TextView(this).apply {
            text = intent.getStringExtra("title")
            gravity = Gravity.END
            setTextColor(ink)
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))

        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.allowFileAccess = false
        web.settings.allowContentAccess = false
        web.settings.setSupportMultipleWindows(false)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "http" && url.authority == own) return false
                if (url.scheme == "https" || url.scheme == "http") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    } catch (e: ActivityNotFoundException) {
                    }
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                chosen?.onReceiveValue(null)
                chosen = callback
                return try {
                    pick.launch(params.createIntent())
                    true
                } catch (e: ActivityNotFoundException) {
                    chosen = null
                    false
                }
            }
        }
        web.setDownloadListener { url, _, disposition, type, _ -> download(url, disposition, type, own) }

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(paper)
            addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(web, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        setContentView(page)
        // The clock and battery, dark on light and light on dark.
        WindowCompat.getInsetsController(window, page).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val room = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(room.left, room.top, room.right, room.bottom)
            WindowInsetsCompat.CONSUMED
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })
        web.loadUrl(address)
    }

    /** Saves a file of the page where the person says. */
    private fun download(url: String, disposition: String?, type: String?, own: String?) {
        val name = URLUtil.guessFileName(url, disposition, type)
        fun ask(named: String, write: (OutputStream) -> Unit) {
            save = write
            create.launch(
                Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type?.takeIf { it.isNotEmpty() } ?: "application/octet-stream")
                    .putExtra(Intent.EXTRA_TITLE, named)
            )
        }
        val uri = Uri.parse(url)
        when {
            uri.scheme == "http" && uri.authority == own -> {
                val cookie = CookieManager.getInstance().getCookie(url)
                ask(name) { out ->
                    val get = URL(url).openConnection() as HttpURLConnection
                    get.instanceFollowRedirects = false
                    get.setRequestProperty("Cookie", cookie)
                    check(get.responseCode == 200)
                    get.inputStream.use { it.copyTo(out) }
                }
            }
            // Made by the page itself: only the page can read it, and not for long.
            uri.scheme == "blob" || uri.scheme == "data" -> {
                val script = "(() => { const u = ${JSONObject.quote(url)}; const x = new XMLHttpRequest(); " +
                    "x.open('GET', u, false); x.overrideMimeType('text/plain; charset=x-user-defined'); x.send(); " +
                    "const t = x.responseText; let b = ''; for (let i = 0; i < t.length; i++) b += String.fromCharCode(t.charCodeAt(i) & 255); " +
                    "const a = [...document.querySelectorAll('a[download]')].find((a) => a.href === u); " +
                    "return [a ? a.download : '', btoa(b)] })()"
                val data = if (uri.scheme == "data") dataOf(url) else null
                web.evaluateJavascript(script) { answer ->
                    try {
                        val both = JSONArray(answer)
                        val bytes = data ?: Base64.decode(both.getString(1), Base64.DEFAULT)
                        ask(both.getString(0).ifEmpty { name }) { it.write(bytes) }
                    } catch (e: Exception) {
                        if (data != null) ask(name) { it.write(data) }
                        else Toast.makeText(this, "The file couldn’t be saved.", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }

    private fun dataOf(url: String): ByteArray {
        val (kind, body) = url.removePrefix("data:").split(",", limit = 2)
        return if (kind.endsWith(";base64")) Base64.decode(body, Base64.DEFAULT) else Uri.decode(body).toByteArray()
    }

    override fun onDestroy() {
        if (::web.isInitialized) web.destroy()
        super.onDestroy()
    }
}
