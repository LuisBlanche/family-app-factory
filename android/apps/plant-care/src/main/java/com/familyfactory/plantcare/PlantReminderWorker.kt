package com.familyfactory.plantcare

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
import com.familyfactory.aiclient.HouseholdApiClient
import com.familyfactory.auth.FamilyAuthClient
import java.util.concurrent.TimeUnit

class PlantReminderWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val creds = FamilyAuthClient(applicationContext).resolveCredentials() ?: return Result.success()
        val api = HouseholdApiClient()
        val items = api.listItems(creds, "plant-care").getOrElse { return Result.retry() }

        val cutoff = System.currentTimeMillis() + 6 * 3_600_000L
        val duePlants = items.filter { it.nextDueAtMs > 0L && it.nextDueAtMs <= cutoff }
        if (duePlants.isEmpty()) return Result.success()

        val manager = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Rappels d’arrosage",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "Vérification quotidienne des plantes qui ont besoin d’eau."
            }
            manager.createNotificationChannel(channel)
        }

        val names = duePlants.take(4).joinToString(", ") { it.title }
        val extra = if (duePlants.size > 4) " +${duePlants.size - 4} autres" else ""
        val title = if (duePlants.size == 1) {
            "1 plante a besoin d’eau aujourd’hui"
        } else {
            "${duePlants.size} plantes ont besoin d’eau aujourd’hui"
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
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle(title)
            .setContentText("$names$extra")
            .setContentIntent(pending)
            .setAutoCancel(true)
            .build()

        runCatching { manager.notify(NOTIFICATION_ID, notification) }
        return Result.success()
    }

    companion object {
        private const val CHANNEL_ID = "plant_watering"
        private const val NOTIFICATION_ID = 4201
    }
}

object PlantReminderScheduler {
    private const val WORK_NAME = "daily_plant_watering_check"

    fun scheduleDaily(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<PlantReminderWorker>(24, TimeUnit.HOURS)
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
        val oneTime = OneTimeWorkRequestBuilder<PlantReminderWorker>()
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueue(oneTime)
    }
}
