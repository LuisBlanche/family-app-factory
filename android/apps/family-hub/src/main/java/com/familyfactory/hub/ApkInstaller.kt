package com.familyfactory.hub

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest

object ApkInstaller {
    private val client = OkHttpClient()

    fun getInstalledVersionCode(context: Context, packageName: String): Long? {
        if (packageName.isBlank()) return null
        return runCatching {
            val info = context.packageManager.getPackageInfo(packageName, 0)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
        }.getOrNull()
    }

    fun openApp(context: Context, packageName: String): Boolean {
        val intent = context.packageManager.getLaunchIntentForPackage(packageName) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        return true
    }

    suspend fun downloadAndVerifyApk(
        context: Context,
        slug: String,
        downloadUrl: String,
        expectedSha256: String,
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        if (downloadUrl.isBlank() || !downloadUrl.startsWith("https://")) {
            throw IOException("Cette application n’a pas encore de lien HTTPS de téléchargement.")
        }
        val dir = File(context.cacheDir, "apks").apply { mkdirs() }
        val outFile = File(dir, "$slug.apk")
        val req = Request.Builder().url(downloadUrl).build()

        client.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                throw IOException("Échec du téléchargement (HTTP ${res.code}).")
            }
            val body = res.body ?: throw IOException("Fichier APK vide.")
            val total = body.contentLength()
            val digest = MessageDigest.getInstance("SHA-256")
            var copied = 0L

            body.byteStream().use { input ->
                outFile.outputStream().use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        digest.update(buf, 0, read)
                        copied += read
                        if (total > 0) {
                            onProgress((copied.toFloat() / total.toFloat()).coerceIn(0f, 1f))
                        }
                    }
                }
            }

            if (expectedSha256.isNotBlank()) {
                val actualHex = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualHex.equals(expectedSha256.trim(), ignoreCase = true)) {
                    outFile.delete()
                    throw IOException("Empreinte APK invalide. Téléchargement annulé par sécurité.")
                }
            }
        }
        onProgress(1f)
        outFile
    }

    fun launchInstall(context: Context, apkFile: File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            val settingsIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(settingsIntent)
            return
        }

        val apkUri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(installIntent)
    }
}
