package com.familyfactory.familyalbum

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.familyfactory.auth.FamilyAuthClient
import java.util.concurrent.TimeUnit

class AlbumReminderWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val creds = FamilyAuthClient(applicationContext).resolveCredentials() ?: return Result.success()
        val data = AlbumApiClient().bootstrap(creds).getOrElse { return Result.retry() }

        val soonBdays = data.birthdayAlerts.filter { (it.daysUntilBirthday ?: 999) <= 14 }
        val duePeriodic = data.periodicAlbumAlerts
        if (soonBdays.isEmpty() && duePeriodic.isEmpty()) return Result.success()

        val manager = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Anniversaires & Albums",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "Rappels pour préparer les albums photo d’anniversaire et périodiques."
            }
            manager.createNotificationChannel(channel)
        }

        val message = buildString {
            if (soonBdays.isNotEmpty()) {
                val m = soonBdays.first()
                val whenText = when (m.daysUntilBirthday) {
                    0 -> "aujourd’hui"
                    1 -> "demain"
                    else -> "dans ${m.daysUntilBirthday} jours"
                }
                append("🎂 Anniversaire de ${m.name} $whenText")
            }
            if (duePeriodic.isNotEmpty()) {
                if (isNotEmpty()) append(" · ")
                append("📘 Album à préparer pour ${duePeriodic.joinToString(", ") { it.name }}")
            }
        }

        val openIntent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            applicationContext,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_gallery)
            .setContentTitle("Album Familial")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .build()

        runCatching { manager.notify(NOTIFICATION_ID, notification) }
        return Result.success()
    }

    companion object {
        private const val CHANNEL_ID = "album_reminders"
        private const val NOTIFICATION_ID = 4301
    }
}

object AlbumReminderScheduler {
    private const val WORK_NAME = "daily_album_birthday_check"

    fun scheduleDaily(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<AlbumReminderWorker>(24, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request,
        )
    }

    fun checkNow(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        WorkManager.getInstance(context).enqueue(
            OneTimeWorkRequestBuilder<AlbumReminderWorker>()
                .setConstraints(constraints)
                .build()
        )
    }
}
