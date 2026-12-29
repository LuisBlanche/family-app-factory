package com.familyfactory.familyalbum

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException

data class PreparedPhoto(
    val hdBase64: String,
    val thumbBase64: String,
    val width: Int,
    val height: Int,
    val takenDate: String,
)

object AlbumMediaHelper {
    fun extractExifDateIso(context: Context, uri: Uri): String {
        return runCatching {
            context.contentResolver.openInputStream(uri)?.use { stream ->
                val raw = ExifInterface(stream).getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                    ?: ExifInterface(stream).getAttribute(ExifInterface.TAG_DATETIME)
                    ?: return@use null
                // EXIF format: "YYYY:MM:DD HH:MM:SS"
                if (raw.length >= 10) {
                    val candidate = raw.substring(0, 10).replace(':', '-')
                    if (Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(candidate)) candidate else null
                } else null
            }
        }.getOrNull() ?: todayIsoDate()
    }

    fun preparePhotoForUpload(context: Context, uri: Uri): PreparedPhoto {
        val resolver = context.contentResolver
        val takenDate = extractExifDateIso(context, uri)
        val hdBitmap = decodeOrientedBitmap(resolver, uri, 2400)
            ?: throw IOException("Impossible de lire la photo sélectionnée.")
        val width = hdBitmap.width
        val height = hdBitmap.height
        val hdBase64 = bitmapToBase64(hdBitmap, 90)

        val thumbBitmap = scaleDown(hdBitmap, 480)
        val thumbBase64 = bitmapToBase64(thumbBitmap, 78)
        if (thumbBitmap !== hdBitmap) thumbBitmap.recycle()
        hdBitmap.recycle()

        return PreparedPhoto(
            hdBase64 = hdBase64,
            thumbBase64 = thumbBase64,
            width = width,
            height = height,
            takenDate = takenDate,
        )
    }

    fun compressAvatarBase64(context: Context, uri: Uri): String {
        val bmp = decodeOrientedBitmap(context.contentResolver, uri, 240)
            ?: throw IOException("Impossible de lire l’avatar.")
        val b64 = bitmapToBase64(bmp, 75)
        bmp.recycle()
        return b64
    }

    private fun decodeOrientedBitmap(
        resolver: android.content.ContentResolver,
        uri: Uri,
        maxEdgePx: Int,
    ): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val longest = maxOf(bounds.outWidth, bounds.outHeight).coerceAtLeast(1)
        var sample = 1
        while (longest / sample > maxEdgePx * 2) sample *= 2

        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        } ?: return null

        val rotation = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                    else -> 0f
                }
            } ?: 0f
        }.getOrDefault(0f)

        val scale = if (maxOf(decoded.width, decoded.height) > maxEdgePx) {
            maxEdgePx.toFloat() / maxOf(decoded.width, decoded.height).toFloat()
        } else 1f

        val matrix = Matrix().apply {
            if (scale < 1f) postScale(scale, scale)
            if (rotation != 0f) postRotate(rotation)
        }
        val transformed = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (transformed !== decoded) decoded.recycle()
        return transformed
    }

    private fun scaleDown(src: Bitmap, maxEdgePx: Int): Bitmap {
        val longest = maxOf(src.width, src.height)
        if (longest <= maxEdgePx) return src
        val scale = maxEdgePx.toFloat() / longest.toFloat()
        return Bitmap.createScaledBitmap(
            src,
            (src.width * scale).toInt().coerceAtLeast(1),
            (src.height * scale).toInt().coerceAtLeast(1),
            true,
        )
    }

    private fun bitmapToBase64(bitmap: Bitmap, quality: Int): String {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    fun saveJpegToGallery(
        context: Context,
        bytes: ByteArray,
        fileName: String,
        subFolder: String = "AlbumFamilial",
    ): Uri? {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/$subFolder")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return null
        resolver.openOutputStream(uri)?.use { it.write(bytes) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        }
        return uri
    }

    fun saveTempExportForShare(context: Context, bytes: ByteArray, fileName: String): Uri {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        val file = File(dir, fileName)
        file.writeBytes(bytes)
        return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    }

    fun shareImagesToCheerzOrChooser(context: Context, uris: List<Uri>, title: String) {
        if (uris.isEmpty()) return
        val baseIntent = if (uris.size == 1) {
            Intent(Intent.ACTION_SEND).apply {
                type = "image/jpeg"
                putExtra(Intent.EXTRA_STREAM, uris.first())
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = "image/jpeg"
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }

        val pm = context.packageManager
        val cheerzPkg = listOf("com.cheerz.android", "com.polabox.android").firstOrNull { pkg ->
            runCatching { pm.getPackageInfo(pkg, 0) }.isSuccess
        }
        if (cheerzPkg != null) {
            val direct = Intent(baseIntent).apply { setPackage(cheerzPkg) }
            if (direct.resolveActivity(pm) != null) {
                context.startActivity(direct)
                return
            }
        }

        val chooser = Intent.createChooser(baseIntent, "Envoyer vers Cheerz — $title")
        context.startActivity(chooser)
    }

    fun openCheerzWeb(context: Context) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://www.cheerz.com/fr"))
        context.startActivity(intent)
    }

    fun shareInviteText(context: Context, inviteUrl: String, guestName: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "Invitation à l’Album Familial")
            putExtra(
                Intent.EXTRA_TEXT,
                "Bonjour $guestName,\nVoici votre lien privé pour voir, commenter et télécharger nos photos de famille :\n$inviteUrl",
            )
        }
        context.startActivity(Intent.createChooser(intent, "Partager le lien d’invitation"))
    }
}
