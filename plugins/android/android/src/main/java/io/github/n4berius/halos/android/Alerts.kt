package io.github.n4berius.halos.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequest
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import org.json.JSONArray
import org.json.JSONObject

private const val PERIODIC = "halos-alerts"
private const val NOW = "halos-alerts-now"
private const val FILE = "file"
/** An alert that goes and comes again in this time isn't shown again. */
private const val QUIET_S = 86400L
/** More new ones than this at once are told as a number. */
private const val MOST = 3

/** One accepted certificate: the one pairing saw, as in server.rs. */
private class Pin(private val fingerprint: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, type: String) {
        val shown = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded)
        if (shown.joinToString("") { "%02x".format(it) } != fingerprint) {
            throw CertificateException("another machine answered")
        }
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>, type: String) =
        throw CertificateException("not a server")

    override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
}

/**
 * Looks at halOS's alerts about every 15 minutes, the least Android allows, also while the app is
 * closed. Nothing goes through anyone else's service, so halOS has to be within reach.
 */
class AlertsWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        try {
            synchronized(AlertsWorker::class.java) { look() }
        } catch (e: Exception) {
            // Not at home, halOS is off, or it is older: the next look will do.
            Log.i("halOS", "No look at the alerts: ${e.message}")
        }
        return Result.success()
    }

    private fun look() {
        val kept = File(inputData.getString(FILE) ?: return)
        if (!kept.exists()) return
        val server = JSONObject(Keys.open(kept.readText()) ?: return)
        val fingerprint = server.getString("fingerprint")
        val tls = SSLContext.getInstance("TLS")
        tls.init(null, arrayOf(Pin(fingerprint)), null)
        val get = URL("https://${server.getString("address")}/app/alerts").openConnection() as HttpsURLConnection
        get.sslSocketFactory = tls.socketFactory
        // The certificate itself says which machine it is, not the name in it.
        get.setHostnameVerifier { _, _ -> true }
        get.instanceFollowRedirects = false
        get.connectTimeout = 10_000
        get.readTimeout = 20_000
        get.setRequestProperty("Authorization", "Bearer " + server.getString("token"))
        if (get.responseCode != 200) return
        val answer = get.inputStream.bufferedReader().use { it.readText() }
        val alerts = JSONObject(answer).getJSONArray("alerts")
        val new = fresh(fingerprint, alerts)
        Log.i("halOS", "${alerts.length()} alerts, ${new.size} to show")
        show(new)
    }

    /**
     * The alerts to show now, as title and text. Those of the first look at a server count as
     * seen: they were on its page before. The same rule as notify.rs on a computer.
     */
    private fun fresh(server: String, alerts: JSONArray): List<Pair<String, String>> {
        val store = applicationContext.getSharedPreferences("halos-alerts", Context.MODE_PRIVATE)
        val first = store.getString("server", null) != server
        val seen = if (first) JSONObject() else JSONObject(store.getString("seen", null) ?: "{}")
        val now = System.currentTimeMillis() / 1000
        val new = mutableListOf<Pair<String, String>>()
        for (i in 0 until alerts.length()) {
            val alert = alerts.getJSONObject(i)
            val id = alert.optString("once").ifEmpty { alert.optString("id") }
            if (id.isEmpty()) continue
            if (!seen.has(id) && !first) new.add(alert.optString("title") to alert.optString("text"))
            seen.put(id, now)
        }
        for (id in seen.keys().asSequence().toList()) {
            if (seen.getLong(id) + QUIET_S <= now) seen.remove(id)
        }
        store.edit().putString("server", server).putString("seen", seen.toString()).apply()
        return if (new.size > MOST) listOf("${new.size} new alerts" to "Open halOS to see them.") else new
    }

    private fun show(alerts: List<Pair<String, String>>) {
        val context = applicationContext
        val notices = NotificationManagerCompat.from(context)
        if (alerts.isEmpty() || !notices.areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel("alerts", "halOS alerts", NotificationManager.IMPORTANCE_DEFAULT)
            )
        }
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val tap = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE)
        for ((title, text) in alerts) {
            val notice = NotificationCompat.Builder(context, "alerts")
                .setSmallIcon(R.drawable.halos_alert)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build()
            try {
                notices.notify(title.hashCode(), notice)
            } catch (e: SecurityException) {
                return
            }
        }
    }

    companion object {
        /** Starts looking, and looks once now. `file` holds the sealed sign-in. */
        fun watch(context: Context, file: String) {
            val input = Data.Builder().putString(FILE, file).build()
            val work = WorkManager.getInstance(context)
            work.enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequest.Builder(AlertsWorker::class.java, 15, TimeUnit.MINUTES)
                    .setInputData(input)
                    .build()
            )
            work.enqueueUniqueWork(
                NOW,
                ExistingWorkPolicy.KEEP,
                OneTimeWorkRequest.Builder(AlertsWorker::class.java).setInputData(input).build()
            )
        }

        fun stop(context: Context) {
            val work = WorkManager.getInstance(context)
            work.cancelUniqueWork(PERIODIC)
            work.cancelUniqueWork(NOW)
        }
    }
}
