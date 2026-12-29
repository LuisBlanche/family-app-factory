package com.familyfactory.designsystem

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.familyfactory.aiclient.StructuredAiResponse
import kotlinx.coroutines.launch
import java.io.File

@Composable
fun SnapAndAskScreen(
    appTitle: String,
    subtitle: String = "Prenez une photo ou posez votre question à voix haute",
    quickPrompts: List<String> = emptyList(),
    initialImageUri: Uri? = null,
    onSubmit: suspend (prompt: String, imageUri: Uri?) -> Result<StructuredAiResponse>,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val tts = rememberTtsController()

    var selectedUri by remember(initialImageUri) { mutableStateOf(initialImageUri) }
    var pendingPhotoUri by remember { mutableStateOf<Uri?>(null) }
    var promptText by remember { mutableStateOf("") }
    var isLoading by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var reply by remember { mutableStateOf<StructuredAiResponse?>(null) }

    val previewBitmap = remember(selectedUri) {
        selectedUri?.let { uri ->
            runCatching {
                context.contentResolver.openInputStream(uri)?.use { stream ->
                    val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
                    BitmapFactory.decodeStream(stream, null, opts)?.asImageBitmap()
                }
            }.getOrNull()
        }
    }

    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok) selectedUri = pendingPhotoUri
    }

    fun launchCamera() {
        val dir = File(context.cacheDir, "captured").apply { mkdirs() }
        val file = File(dir, "snap_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        pendingPhotoUri = uri
        takePicture.launch(uri)
    }

    val cameraPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else errorMsg = "L’autorisation appareil photo est nécessaire."
    }

    val pickGallery = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) selectedUri = uri
    }

    fun submit(overridePrompt: String? = null) {
        val finalPrompt = (overridePrompt ?: promptText).trim()
        if (finalPrompt.isEmpty() && selectedUri == null) {
            errorMsg = "Prenez une photo, choisissez une image ou posez une question d’abord."
            return
        }
        errorMsg = null
        isLoading = true
        scope.launch {
            val res = onSubmit(finalPrompt, selectedUri)
            isLoading = false
            res.onSuccess {
                reply = it
            }.onFailure { err ->
                errorMsg = err.message ?: "Une erreur est survenue. Veuillez réessayer."
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text = appTitle, style = MaterialTheme.typography.headlineSmall)
        Text(text = subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            Button(
                onClick = {
                    val hasPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (hasPerm) launchCamera() else cameraPerm.launch(Manifest.permission.CAMERA)
                },
                modifier = Modifier.weight(1f).height(52.dp),
            ) {
                Text("Prendre une photo")
            }
            OutlinedButton(
                onClick = {
                    pickGallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                },
                modifier = Modifier.weight(1f).height(52.dp),
            ) {
                Text("Galerie")
            }
        }

        if (previewBitmap != null) {
            Surface(shape = MaterialTheme.shapes.medium, tonalElevation = 1.dp) {
                Column(modifier = Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Image(
                        bitmap = previewBitmap,
                        contentDescription = "Photo sélectionnée",
                        modifier = Modifier.fillMaxWidth().height(190.dp),
                        contentScale = ContentScale.Crop,
                    )
                    OutlinedButton(onClick = { selectedUri = null }, modifier = Modifier.align(Alignment.End)) {
                        Text("Retirer la photo")
                    }
                }
            }
        }

        if (quickPrompts.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                quickPrompts.forEach { chip ->
                    FilterChip(
                        selected = promptText == chip,
                        onClick = {
                            promptText = chip
                            if (selectedUri != null) submit(chip)
                        },
                        label = { Text(chip) },
                    )
                }
            }
        }

        PushToTalkButton(
            onTranscript = { spoken ->
                promptText = spoken
                submit(spoken)
            },
            onUnavailable = { msg -> errorMsg = msg },
        )

        OutlinedTextField(
            value = promptText,
            onValueChange = { promptText = it },
            label = { Text("Ou écrivez votre question") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
            maxLines = 4,
        )

        Button(
            onClick = { submit() },
            enabled = !isLoading,
            modifier = Modifier.fillMaxWidth().height(54.dp),
        ) {
            if (isLoading) {
                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp))
                Text("Réflexion…")
            } else {
                Text("Demander à l’assistant")
            }
        }

        errorMsg?.let { msg ->
            Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
            }
        }

        reply?.let { res ->
            StructuredResultCard(
                response = res,
                onReadAloud = { tts.speak(res.spokenText.ifBlank { res.summary }) },
            )
            TtsReadbackBar(
                spokenText = res.spokenText.ifBlank { res.summary },
                controller = tts,
            )
        }

        Spacer(Modifier.height(16.dp))
    }
}
