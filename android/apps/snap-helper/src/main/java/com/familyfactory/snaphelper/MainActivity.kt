package com.familyfactory.snaphelper

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.familyfactory.aiclient.FamilyGatewayClient
import com.familyfactory.aiclient.ImageCompressor
import com.familyfactory.auth.FamilyAuthClient
import com.familyfactory.designsystem.FamilyTheme
import com.familyfactory.designsystem.SnapAndAskScreen
import com.familyfactory.designsystem.parseHexColor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val sharedImageUri = extractSharedImage(intent)

        setContent {
            val authClient = remember { FamilyAuthClient(this) }
            val gateway = remember { FamilyGatewayClient() }
            val credentials = remember { authClient.resolveCredentials() }

            FamilyTheme(accentColor = parseHexColor("#0F766E")) {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    if (credentials == null) {
                        Column(
                            modifier = Modifier.fillMaxSize().padding(24.dp),
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.padding(20.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text("Associer via Family Hub", style = MaterialTheme.typography.headlineSmall)
                                    Text(
                                        "Ouvrez Family Hub et scannez votre QR code familial une seule fois. Aide Photo se connectera automatiquement.",
                                        style = MaterialTheme.typography.bodyLarge,
                                    )
                                    Button(
                                        onClick = {
                                            packageManager.getLaunchIntentForPackage("com.familyfactory.hub")
                                                ?.let { startActivity(it) }
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Text("Ouvrir Family Hub")
                                    }
                                }
                            }
                        }
                    } else {
                        SnapAndAskScreen(
                            appTitle = "📷 Aide Photo",
                            subtitle = "Prenez une étiquette, un courrier, une plante ou un appareil en photo — ou parlez",
                            quickPrompts = listOf(
                                "Expliquer simplement",
                                "Traduire & résumer",
                                "Qu’est-ce que c’est ?",
                                "Aide étape par étape",
                            ),
                            initialImageUri = sharedImageUri,
                            onSubmit = { prompt, uri ->
                                val imgBase64 = if (uri != null) {
                                    withContext(Dispatchers.IO) {
                                        runCatching { ImageCompressor.compressUriToBase64Jpeg(this@MainActivity, uri) }.getOrNull()
                                    }
                                } else null

                                if (!imgBase64.isNullOrBlank()) {
                                    gateway.askVision(credentials, "snap-helper", prompt, imgBase64, language = "French")
                                } else {
                                    gateway.askVoice(credentials, "snap-helper", prompt, language = "French")
                                }
                            },
                        )
                    }
                }
            }
        }
    }

    private fun extractSharedImage(intent: Intent?): Uri? {
        if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("image/") != true) return null
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
    }
}
