package com.familyfactory.designsystem

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.familyfactory.aiclient.HouseholdEvent
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class StatusTone { HEALTHY, ATTENTION, CRITICAL, INFO }

fun statusToneFromKey(key: String): StatusTone = when (key.lowercase(Locale.ROOT)) {
    "healthy", "good", "ok" -> StatusTone.HEALTHY
    "needs_attention", "attention", "warning" -> StatusTone.ATTENTION
    "critical", "urgent", "sick" -> StatusTone.CRITICAL
    else -> StatusTone.INFO
}

fun statusLabelFromKey(key: String): String = when (key.lowercase(Locale.ROOT)) {
    "healthy" -> "En bonne santé"
    "needs_attention" -> "À surveiller"
    "critical" -> "Soins urgents"
    else -> key.replace('_', ' ').replaceFirstChar { it.uppercase() }.ifBlank { "Mise à jour" }
}

@Composable
fun FamilyStatusBadge(
    label: String,
    tone: StatusTone,
    modifier: Modifier = Modifier,
) {
    val (bg, fg) = when (tone) {
        StatusTone.HEALTHY -> Color(0xFFDCFCE7) to Color(0xFF166534)
        StatusTone.ATTENTION -> Color(0xFFFEF3C7) to Color(0xFF92400E)
        StatusTone.CRITICAL -> Color(0xFFFEE2E2) to Color(0xFF991B1B)
        StatusTone.INFO -> Color(0xFFE0F2FE) to Color(0xFF075985)
    }
    Surface(
        color = bg,
        shape = RoundedCornerShape(999.dp),
        modifier = modifier,
    ) {
        Text(
            text = label,
            color = fg,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
fun Base64PhotoImage(
    base64: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    fallbackEmoji: String = "🌿",
) {
    val bitmap = remember(base64) {
        if (base64.isBlank()) {
            null
        } else {
            runCatching {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }.getOrNull()
        }
    }

    if (bitmap != null) {
        Image(
            bitmap = bitmap,
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = modifier.clip(RoundedCornerShape(12.dp)),
        )
    } else {
        Box(
            contentAlignment = Alignment.Center,
            modifier = modifier
                .clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
        ) {
            Text(text = fallbackEmoji, style = MaterialTheme.typography.headlineSmall)
        }
    }
}

@Composable
fun FamilyFilterChips(
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        options.forEach { option ->
            FilterChip(
                selected = option == selected,
                onClick = { onSelect(option) },
                label = { Text(option) },
            )
        }
    }
}

@Composable
fun CapturePhotoRow(
    onPhotoPicked: (Uri) -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
    takeLabel: String = "Prendre une photo",
    pickLabel: String = "Galerie",
) {
    val context = LocalContext.current
    var pendingPhotoUri by remember { mutableStateOf<Uri?>(null) }

    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok) pendingPhotoUri?.let(onPhotoPicked)
    }

    fun launchCamera() {
        val dir = File(context.cacheDir, "captured").apply { mkdirs() }
        val file = File(dir, "photo_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        pendingPhotoUri = uri
        takePicture.launch(uri)
    }

    val cameraPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else onError("L’autorisation appareil photo est nécessaire.")
    }

    val pickGallery = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) onPhotoPicked(uri)
    }

    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = modifier.fillMaxWidth()) {
        Button(
            onClick = {
                val hasPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                    PackageManager.PERMISSION_GRANTED
                if (hasPerm) launchCamera() else cameraPerm.launch(Manifest.permission.CAMERA)
            },
            modifier = Modifier.weight(1f).height(50.dp),
        ) {
            Text(takeLabel)
        }
        OutlinedButton(
            onClick = {
                pickGallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            },
            modifier = Modifier.weight(1f).height(50.dp),
        ) {
            Text(pickLabel)
        }
    }
}

fun formatEventTimestamp(epochMs: Long): String {
    if (epochMs <= 0L) return "À l’instant"
    val fmt = SimpleDateFormat("d MMM, HH:mm", Locale.FRENCH)
    return fmt.format(Date(epochMs))
}

@Composable
fun FamilyEventCard(
    event: HouseholdEvent,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                    Text(event.title, style = MaterialTheme.typography.titleMedium)
                    val meta = buildString {
                        append(formatEventTimestamp(event.createdAtMs))
                        if (event.actorName.isNotBlank()) append(" · par ${event.actorName}")
                    }
                    Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (event.healthStatus.isNotBlank()) {
                    FamilyStatusBadge(
                        label = statusLabelFromKey(event.healthStatus),
                        tone = statusToneFromKey(event.healthStatus),
                    )
                }
            }

            if (event.thumbnailBase64.isNotBlank()) {
                Base64PhotoImage(
                    base64 = event.thumbnailBase64,
                    contentDescription = event.title,
                    modifier = Modifier.fillMaxWidth().height(150.dp),
                )
            }

            if (event.summary.isNotBlank()) {
                Text(event.summary, style = MaterialTheme.typography.bodyMedium)
            }

            if (event.bullets.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    event.bullets.forEach { bullet ->
                        Text("• $bullet", style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }

            if (event.warning.isNotBlank()) {
                Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Text(event.warning, color = CautionFg, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(10.dp))
                }
            }
        }
    }
}
