import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';
import { initializeApp as initAdminApp, getApps as getAdminApps, applicationDefault } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { registerAlbumRoutes } from './album.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ADMIN_EMAIL = 'loulouserr@gmail.com';
const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const FALLBACK_GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite'];
const RETIRED_GEMINI_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
]);
const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));
const DATABASE_ID = firebaseConfig.firestoreDatabaseId || 'family-factory-db';
const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId || 'family-app-factory-2026';

let adminAuth = null;
let db = null;

function ensureFirebaseAdmin() {
  if (db && adminAuth) return { db, adminAuth };
  try {
    const app = getAdminApps().length > 0
      ? getAdminApps()[0]
      : initAdminApp({
          projectId: PROJECT_ID,
          credential: applicationDefault(),
        });
    adminAuth = getAdminAuth(app);
    db = getAdminFirestore(app, DATABASE_ID);
  } catch (err) {
    console.warn('Firebase Admin initialization deferred:', err.message);
  }
  return { db, adminAuth };
}

ensureFirebaseAdmin();

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function getPublicBaseUrl(req) {
  if (process.env.PUBLIC_GATEWAY_URL) {
    return process.env.PUBLIC_GATEWAY_URL.replace(/\/+$/, '');
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host');
  return `${proto}://${host}`;
}

function normalizeStructuredResponse(rawText, meta) {
  let parsed = null;
  if (typeof rawText === 'string') {
    const trimmed = rawText.trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
  }

  if (parsed && typeof parsed === 'object' && typeof parsed.headline === 'string') {
    return {
      headline: String(parsed.headline).slice(0, 160),
      badge: typeof parsed.badge === 'string' ? parsed.badge.slice(0, 40) : 'Answer',
      summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 1200) : '',
      bullets: Array.isArray(parsed.bullets)
        ? parsed.bullets.map((b) => String(b).slice(0, 280)).slice(0, 8)
        : [],
      warning: typeof parsed.warning === 'string' ? parsed.warning.slice(0, 400) : '',
      spokenText: typeof parsed.spokenText === 'string' && parsed.spokenText.trim()
        ? parsed.spokenText.slice(0, 800)
        : String(parsed.summary || parsed.headline).slice(0, 800),
      meta,
    };
  }

  const fallbackText = String(rawText || 'Je ne peux pas générer de réponse pour le moment.').trim();
  return {
    headline: fallbackText.split(/[.!?\n]/)[0].slice(0, 120) || 'Réponse',
    badge: 'Réponse',
    summary: fallbackText.slice(0, 1200),
    bullets: [],
    warning: '',
    spokenText: fallbackText.slice(0, 800),
    meta,
  };
}

function buildJsonInstruction(systemPrompt, language) {
  const normalizedLang = String(language || '').trim().toLowerCase();
  const langLine = !normalizedLang || normalizedLang === 'fr' || normalizedLang === 'french' || normalizedLang === 'français'
    ? 'Réponds toujours en français naturel, clair et bienveillant.'
    : `Réponds en ${language}.`;
  return [
    systemPrompt || 'Tu es un assistant familial chaleureux, clair et pratique.',
    langLine,
    'Renvoie UNIQUEMENT un objet JSON valide (sans balises markdown) avec ces clés exactes :',
    '{ "headline": "titre court et clair", "badge": "badge court de 1 à 2 mots", "summary": "2 à 3 phrases simples", "bullets": ["étape ou fait concis"], "warning": "note de prudence optionnelle ou chaîne vide", "spokenText": "version naturelle de 1 à 3 phrases pour la lecture à voix haute" }',
  ].join('\n');
}

function demoFallbackResponse({ appSlug, prompt, hasImage, route, latencyMs, reason }) {
  const topic = prompt && prompt.trim() ? prompt.trim().slice(0, 80) : (hasImage ? 'votre photo' : 'votre question');
  return {
    headline: hasImage ? 'Photo reçue (Mode démo)' : 'Prêt à aider (Mode démo)',
    badge: 'Démo',
    summary: `Votre passerelle familiale a reçu ${hasImage ? 'une image et ' : ''}une demande pour « ${appSlug} » concernant ${topic}. ${reason}`,
    bullets: [
      `Route sélectionnée : ${route.alias} (${route.provider} / ${route.modelId})`,
      'Ajoutez une clé GEMINI_API_KEY, OPENAI_API_KEY ou ANTHROPIC_API_KEY dans Secret Manager pour activer les réponses en direct.',
      'L’association du téléphone, le quota quotidien, les cartes structurées et la lecture vocale fonctionnent.',
    ],
    warning: '',
    spokenText: `Votre application familiale est connectée en mode démo. J’ai bien reçu votre demande concernant ${topic}.`,
    meta: {
      provider: 'demo',
      modelId: route.modelId || 'demo-local',
      modelAlias: route.alias,
      latencyMs,
      demo: true,
    },
  };
}

async function callAiProvider({ route, systemPrompt, userPrompt, imageBase64, mimeType, language, appSlug }) {
  const startedAt = Date.now();
  const instruction = buildJsonInstruction(systemPrompt, language);
  const promptText = (userPrompt && userPrompt.trim()) || (imageBase64 ? 'Analyse cette photo et explique-la simplement en français.' : 'Bonjour, comment peux-tu aider ?');

  const provider = route.provider || 'demo';
  const modelId = String(route.modelId || DEFAULT_GEMINI_MODEL).replace(/^models\//, '').trim() || DEFAULT_GEMINI_MODEL;
  const maxTokens = Number(route.maxTokens || 800);
  const temperature = typeof route.temperature === 'number' ? route.temperature : 0.4;

  try {
    if (provider === 'gemini') {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return {
          response: demoFallbackResponse({
            appSlug,
            prompt: promptText,
            hasImage: Boolean(imageBase64),
            route,
            latencyMs: Date.now() - startedAt,
            reason: 'GEMINI_API_KEY is not mounted yet on this server.',
          }),
          status: 'fallback',
          providerUsed: 'demo',
        };
      }

      const parts = [{ text: promptText }];
      if (imageBase64) {
        parts.push({
          inlineData: {
            mimeType: mimeType || 'image/jpeg',
            data: imageBase64,
          },
        });
      }

      const candidates = [...new Set([modelId, ...FALLBACK_GEMINI_MODELS])];
      let lastErr = null;
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        const hasNext = i < candidates.length - 1;
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: instruction }] },
                contents: [{ role: 'user', parts }],
                generationConfig: {
                  temperature,
                  maxOutputTokens: maxTokens,
                  responseMimeType: 'application/json',
                },
              }),
              signal: AbortSignal.timeout(20000),
            }
          );

          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            const retryable = res.status === 404 || res.status === 429 || res.status === 500 || res.status === 503;
            lastErr = new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 240)}`);
            if (retryable && hasNext) {
              console.warn(`Gemini model ${candidate} returned HTTP ${res.status}; falling back to ${candidates[i + 1]}`);
              continue;
            }
            throw lastErr;
          }

          const data = await res.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
          const meta = { provider: 'gemini', modelId: candidate, modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: false };
          return { response: normalizeStructuredResponse(rawText, meta), status: 'ok', providerUsed: 'gemini' };
        } catch (err) {
          lastErr = err;
          if (hasNext && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
            console.warn(`Gemini model ${candidate} timed out; falling back to ${candidates[i + 1]}`);
            continue;
          }
          if (!hasNext) throw err;
          throw err;
        }
      }
      throw lastErr || new Error('Gemini request failed.');
    }

    if (provider === 'openai') {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) {
        return {
          response: demoFallbackResponse({
            appSlug,
            prompt: promptText,
            hasImage: Boolean(imageBase64),
            route,
            latencyMs: Date.now() - startedAt,
            reason: 'OPENAI_API_KEY is not mounted yet on this server.',
          }),
          status: 'fallback',
          providerUsed: 'demo',
        };
      }

      const content = [{ type: 'text', text: promptText }];
      if (imageBase64) {
        content.push({
          type: 'image_url',
          image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${imageBase64}` },
        });
      }

      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: maxTokens,
          temperature,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: instruction },
            { role: 'user', content },
          ],
        }),
        signal: AbortSignal.timeout(40000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`OpenAI HTTP ${res.status}: ${errBody.slice(0, 240)}`);
      }
      const data = await res.json();
      const rawText = data?.choices?.[0]?.message?.content || '';
      const meta = { provider: 'openai', modelId, modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: false };
      return { response: normalizeStructuredResponse(rawText, meta), status: 'ok', providerUsed: 'openai' };
    }

    if (provider === 'anthropic') {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        return {
          response: demoFallbackResponse({
            appSlug,
            prompt: promptText,
            hasImage: Boolean(imageBase64),
            route,
            latencyMs: Date.now() - startedAt,
            reason: 'ANTHROPIC_API_KEY is not mounted yet on this server.',
          }),
          status: 'fallback',
          providerUsed: 'demo',
        };
      }

      const content = [];
      if (imageBase64) {
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: mimeType || 'image/jpeg',
            data: imageBase64,
          },
        });
      }
      content.push({ type: 'text', text: promptText });

      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: maxTokens,
          temperature,
          system: instruction,
          messages: [{ role: 'user', content }],
        }),
        signal: AbortSignal.timeout(40000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Anthropic HTTP ${res.status}: ${errBody.slice(0, 240)}`);
      }
      const data = await res.json();
      const rawText = data?.content?.map((c) => c.text || '').join('') || '';
      const meta = { provider: 'anthropic', modelId, modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: false };
      return { response: normalizeStructuredResponse(rawText, meta), status: 'ok', providerUsed: 'anthropic' };
    }

    return {
      response: demoFallbackResponse({
        appSlug,
        prompt: promptText,
        hasImage: Boolean(imageBase64),
        route,
        latencyMs: Date.now() - startedAt,
        reason: 'This model route is currently set to Demo mode.',
      }),
      status: 'fallback',
      providerUsed: 'demo',
    };
  } catch (err) {
    console.error('AI provider error:', err.message);
    return {
      response: {
        headline: 'Impossible de joindre le service IA',
        badge: 'Erreur',
        summary: 'Réessayez dans un instant. La passerelle familiale n’a pas pu obtenir de réponse du modèle configuré.',
        bullets: [],
        warning: err.message.slice(0, 200),
        spokenText: 'Désolé, je n’arrive pas à joindre l’assistant pour le moment. Réessayez dans un instant.',
        meta: {
          provider,
          modelId,
          modelAlias: route.alias,
          latencyMs: Date.now() - startedAt,
          demo: false,
        },
      },
      status: 'error',
      providerUsed: provider,
    };
  }
}

async function requireAdmin(req, res, next) {
  const { adminAuth: authClient, db: firestore } = ensureFirebaseAdmin();
  if (!authClient || !firestore) {
    return res.status(503).json({ error: 'Cloud services are not configured yet.' });
  }
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization bearer token.' });
  }
  try {
    const decoded = await authClient.verifyIdToken(header.slice(7));
    if (decoded.email !== ADMIN_EMAIL || decoded.email_verified !== true) {
      return res.status(403).json({ error: 'Admin access required.' });
    }
    req.adminUser = decoded;
    req.db = firestore;
    next();
  } catch (err) {
    console.warn('Admin token verification failed:', err.message);
    return res.status(401).json({ error: 'Invalid or expired sign-in token.' });
  }
}

async function requireDevice(req, res, next) {
  const { db: firestore } = ensureFirebaseAdmin();
  if (!firestore) {
    return res.status(503).json({ error: 'Gateway database is not configured yet.' });
  }
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing family device pairing token.' });
  }
  const rawToken = header.slice(7).trim();
  if (rawToken.length < 16 || rawToken.length > 256) {
    return res.status(401).json({ error: 'Invalid pairing token format.' });
  }
  const tokenHash = sha256Hex(rawToken);
  try {
    const snap = await firestore
      .collection('devices')
      .where('tokenHash', '==', tokenHash)
      .limit(1)
      .get();

    if (snap.empty) {
      return res.status(401).json({ error: 'This phone is not paired. Scan a new pairing QR code in Family Hub.' });
    }
    const docRef = snap.docs[0].ref;
    const today = todayUtc();

    const quotaState = await firestore.runTransaction(async (tx) => {
      const fresh = await tx.get(docRef);
      if (!fresh.exists) {
        return { errorStatus: 401, errorMessage: 'Device no longer exists.' };
      }
      const d = fresh.data();
      if (d.revoked === true) {
        return { errorStatus: 403, errorMessage: 'This phone has been revoked. Ask your family admin to pair it again.' };
      }
      const dailyLimit = Number(d.dailyLimit || 100);
      const count = d.lastQuotaDate === today ? Number(d.requestsToday || 0) : 0;
      const shouldConsume = req.method === 'POST' && (
        req.path.startsWith('/v1/vision') ||
        req.path.startsWith('/v1/voice') ||
        req.path.startsWith('/v1/chat') ||
        req.path.startsWith('/v1/ai/')
      );

      if (shouldConsume && count >= dailyLimit) {
        return { errorStatus: 429, errorMessage: `Daily limit of ${dailyLimit} requests reached. Resets at midnight UTC.` };
      }

      const nextCount = shouldConsume ? count + 1 : count;
      tx.update(docRef, {
        requestsToday: nextCount,
        lastQuotaDate: today,
        lastSeenAt: FieldValue.serverTimestamp(),
      });
      return {
        deviceId: fresh.id,
        label: d.label,
        memberName: d.memberName,
        ownerId: d.ownerId,
        dailyLimit,
        requestsToday: nextCount,
        remainingToday: Math.max(0, dailyLimit - nextCount),
      };
    });

    if (quotaState.errorStatus) {
      return res.status(quotaState.errorStatus).json({ error: quotaState.errorMessage });
    }
    req.device = quotaState;
    req.db = firestore;
    next();
  } catch (err) {
    console.error('Device auth error:', err.message);
    return res.status(500).json({ error: 'Unable to verify device right now.' });
  }
}

async function resolveAppAndRoute(firestore, ownerId, appSlug, fallbackAlias) {
  let appDoc = null;
  if (appSlug && /^[a-z0-9][a-z0-9-]*$/.test(appSlug)) {
    const snap = await firestore.collection('apps').doc(appSlug).get();
    if (snap.exists && snap.data().ownerId === ownerId) {
      appDoc = snap.data();
    }
  }

  const alias = appDoc?.modelAlias || fallbackAlias;
  let route = {
    alias,
    provider: process.env.GEMINI_API_KEY ? 'gemini' : 'demo',
    modelId: DEFAULT_GEMINI_MODEL,
    maxTokens: 800,
    temperature: 0.4,
  };

  const routeSnap = await firestore.collection('model_routes').doc(alias).get();
  if (routeSnap.exists && routeSnap.data().ownerId === ownerId) {
    route = { ...route, ...routeSnap.data() };
    const normalized = String(route.modelId || '').replace(/^models\//, '').trim();
    if (route.provider === 'gemini' && RETIRED_GEMINI_MODELS.has(normalized)) {
      route.modelId = DEFAULT_GEMINI_MODEL;
      routeSnap.ref
        .update({
          modelId: DEFAULT_GEMINI_MODEL,
          updatedAt: FieldValue.serverTimestamp(),
        })
        .catch((e) => console.warn('Auto-heal route warning:', e.message));
    }
  }

  return { appDoc, route };
}

async function logUsage(firestore, { deviceId, deviceLabel, ownerId, appSlug, endpoint, route, providerUsed, latencyMs, status }) {
  try {
    await firestore.collection('usage_logs').add({
      deviceId: String(deviceId).slice(0, 128),
      deviceLabel: String(deviceLabel).slice(0, 80),
      appSlug: String(appSlug || 'default').slice(0, 60),
      endpoint: String(endpoint).slice(0, 40),
      modelAlias: String(route.alias || 'vision-default').slice(0, 60),
      provider: String(providerUsed || 'demo').slice(0, 40),
      latencyMs: Math.max(0, Math.round(Number(latencyMs || 0))),
      status: String(status || 'ok').slice(0, 32),
      ownerId: String(ownerId).slice(0, 128),
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    console.warn('Failed to write usage log:', err.message);
  }
}

// --- Public routes ---
app.get('/v1/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'family-ai-gateway',
    timestamp: new Date().toISOString(),
  });
});

app.get('/.well-known/assetlinks.json', (_req, res) => {
  const cert = (process.env.ANDROID_CERT_SHA256 || '').trim();
  const packages = (process.env.ANDROID_PACKAGES || 'com.familyfactory.hub,com.familyfactory.snaphelper,com.familyfactory.plantcare,com.familyfactory.familyalbum')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (!cert) {
    return res.json([]);
  }
  const links = packages.map((pkg) => ({
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: pkg,
      sha256_cert_fingerprints: [cert],
    },
  }));
  res.json(links);
});

async function resolveHubInfo() {
  const { db: firestore } = ensureFirebaseAdmin();
  const fallback = {
    name: 'Family Hub',
    versionName: '1.2.0',
    apkDownloadUrl: process.env.FAMILY_HUB_APK_URL || 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.2.0/family-hub-release.apk',
    description: 'Installez une seule fois pour accéder à toutes vos apps familiales, à l’association sans connexion et aux applets instantanés.',
  };
  if (!firestore) {
    return fallback;
  }
  try {
    const snap = await firestore.collection('apps').doc('family-hub').get();
    if (!snap.exists) {
      return fallback;
    }
    const d = snap.data();
    return {
      name: d.name || fallback.name,
      versionName: d.latestVersionName || fallback.versionName,
      apkDownloadUrl: d.apkDownloadUrl || fallback.apkDownloadUrl,
      description: d.description || fallback.description,
    };
  } catch {
    return fallback;
  }
}

function isAllowedApkSource(url) {
  return typeof url === 'string' && (
    url.startsWith('https://github.com/') ||
    url.startsWith('https://release-assets.githubusercontent.com/')
  );
}

app.get('/v1/public/hub-info', async (_req, res) => {
  res.json(await resolveHubInfo());
});

app.get('/download/family-hub.apk', async (req, res) => {
  try {
    const info = await resolveHubInfo();
    if (!isAllowedApkSource(info.apkDownloadUrl)) {
      return res.status(400).json({ error: 'Configured APK URL is not an allowed GitHub HTTPS source.' });
    }
    const upstream = await fetch(info.apkDownloadUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream APK download failed (HTTP ${upstream.status}).` });
    }

    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="family-hub-release.apk"');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    if (req.method === 'HEAD' || !upstream.body) {
      return res.end();
    }
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (err) {
    console.error('APK proxy download error:', err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Unable to stream Family Hub APK right now.' });
    } else {
      res.end();
    }
  }
});

app.get('/install', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'install.html'));
});

app.get('/album', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'album.html'));
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- Admin routes ---
app.post('/api/admin/seed-defaults', requireAdmin, async (req, res) => {
  const ownerId = req.adminUser.uid;
  const firestore = req.db;
  const defaultRoutes = [
    {
      alias: 'vision-default',
      provider: 'gemini',
      modelId: DEFAULT_GEMINI_MODEL,
      maxTokens: 900,
      temperature: 0.3,
    },
    {
      alias: 'voice-default',
      provider: 'gemini',
      modelId: DEFAULT_GEMINI_MODEL,
      maxTokens: 600,
      temperature: 0.5,
    },
    {
      alias: 'text-default',
      provider: 'gemini',
      modelId: DEFAULT_GEMINI_MODEL,
      maxTokens: 800,
      temperature: 0.4,
    },
  ];

  const defaultApps = [
    {
      slug: 'family-hub',
      name: 'Family Hub',
      description: 'Votre boutique d’applications familiales privée. Associez une fois par QR code pour les installations, mises à jour et applets.',
      iconEmoji: '🏠',
      accentHex: '#2563EB',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.hub',
      latestVersionCode: 2,
      latestVersionName: '1.2.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.2.0/family-hub-release.apk',
      apkSha256: '',
      modelAlias: 'voice-default',
      systemPrompt: 'Tu es l’assistant utile de Family Hub. Réponds toujours en français clair et simple.',
      inputModes: ['camera', 'voice', 'text'],
      quickPrompts: ['Expliquer simplement', 'Astuce rapide'],
    },
    {
      slug: 'snap-helper',
      name: 'Aide Photo',
      description: 'Prenez en photo une étiquette, un courrier, une plante ou un appareil et posez votre question à voix haute.',
      iconEmoji: '📷',
      accentHex: '#0F766E',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.snaphelper',
      latestVersionCode: 2,
      latestVersionName: '1.2.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.2.0/snap-helper-release.apk',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'Tu es Aide Photo, un assistant familial chaleureux pour le quotidien. Explique clairement ce qui est sur la photo en français, signale les précautions utiles et garde des étapes simples.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Expliquer simplement', 'Traduire & résumer', 'Qu’est-ce que c’est ?', 'Aide étape par étape'],
    },
    {
      slug: 'fridge-chef',
      name: 'Chef Frigo',
      description: 'Applet instantané : photographiez le contenu du frigo pour obtenir 2 idées de repas familiales rapides.',
      iconEmoji: '🍳',
      accentHex: '#C2410C',
      deliveryMode: 'applet',
      packageName: '',
      latestVersionCode: 1,
      latestVersionName: '1.2.0',
      apkDownloadUrl: '',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'Tu es un cuisinier pratique du quotidien. Regarde les ingrédients visibles sur la photo et propose en français 2 idées de repas rapides et savoureux avec des étapes simples.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Dîner en 15 min', 'Idée enfants', 'Que manque-t-il ?'],
    },
    {
      slug: 'letter-explainer',
      name: 'Décodeur Courrier',
      description: 'Applet instantané : photographiez un courrier officiel, une facture ou un document médical pour un résumé clair.',
      iconEmoji: '✉️',
      accentHex: '#4338CA',
      deliveryMode: 'applet',
      packageName: '',
      latestVersionCode: 1,
      latestVersionName: '1.2.0',
      apkDownloadUrl: '',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'Tu aides la famille à comprendre les courriers officiels, factures et notices. Résume l’essentiel en français, liste clairement les dates limites et montants, et indique l’action à faire.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Résumer & dates limites', 'Dois-je payer ?', 'Expliquer simplement'],
    },
    {
      slug: 'plant-care',
      name: 'Mes Plantes',
      description: 'Enregistrez les plantes de la maison, identifiez-les en photo, suivez les arrosages en famille et diagnostiquez les feuilles abîmées.',
      iconEmoji: '🌿',
      accentHex: '#15803D',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.plantcare',
      latestVersionCode: 3,
      latestVersionName: '1.3.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.3.0/plant-care-release.apk',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'Tu es un botaniste bienveillant spécialiste des plantes d’intérieur. Réponds toujours en français clair et pratique.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Identifier la plante', 'Feuilles jaunes', 'Tiges tombantes', 'Conseils d’arrosage'],
    },
    {
      slug: 'family-album',
      name: 'Album Familial',
      description: 'Stockez, partagez par groupes (famille proche, éloignée, parents), commentez, téléchargez et imprimez vos albums photo via Prodigi ou Cheerz.',
      iconEmoji: '📸',
      accentHex: '#BE185D',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.familyalbum',
      latestVersionCode: 4,
      latestVersionName: '1.4.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.4.0/family-album-release.apk',
      apkSha256: '',
      modelAlias: 'text-default',
      systemPrompt: 'Tu es l’assistant de l’Album Familial. Réponds toujours en français chaleureux et concis.',
      inputModes: ['camera', 'gallery', 'text'],
      quickPrompts: ['Préparer un album anniversaire', 'Trier mes souvenirs'],
    },
  ];

  const batch = firestore.batch();
  let createdRoutes = 0;
  let createdApps = 0;

  for (const r of defaultRoutes) {
    const ref = firestore.collection('model_routes').doc(r.alias);
    const snap = await ref.get();
    if (!snap.exists) {
      batch.set(ref, {
        ...r,
        ownerId,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      createdRoutes += 1;
    } else if (
      snap.data().ownerId === ownerId &&
      snap.data().provider === 'gemini' &&
      RETIRED_GEMINI_MODELS.has(String(snap.data().modelId || '').replace(/^models\//, '').trim())
    ) {
      batch.update(ref, {
        modelId: DEFAULT_GEMINI_MODEL,
        updatedAt: FieldValue.serverTimestamp(),
      });
      createdRoutes += 1;
    }
  }

  for (const a of defaultApps) {
    const ref = firestore.collection('apps').doc(a.slug);
    const snap = await ref.get();
    if (!snap.exists) {
      batch.set(ref, {
        ...a,
        ownerId,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      createdApps += 1;
    } else if (snap.data().ownerId === ownerId) {
      batch.update(ref, {
        name: a.name,
        description: a.description,
        latestVersionCode: a.latestVersionCode,
        latestVersionName: a.latestVersionName,
        apkDownloadUrl: a.apkDownloadUrl,
        apkSha256: a.apkSha256,
        systemPrompt: a.systemPrompt,
        quickPrompts: a.quickPrompts,
        updatedAt: FieldValue.serverTimestamp(),
      });
      createdApps += 1;
    }
  }

  if (createdRoutes > 0 || createdApps > 0) {
    await batch.commit();
  }
  res.json({ ok: true, createdRoutes, createdApps });
});

app.post('/api/admin/devices', requireAdmin, async (req, res) => {
  const ownerId = req.adminUser.uid;
  const label = String(req.body?.label || '').trim().slice(0, 80);
  const memberName = String(req.body?.memberName || label || 'Family Member').trim().slice(0, 80);
  const dailyLimit = Math.max(1, Math.min(5000, Number(req.body?.dailyLimit || 100)));
  const albumRole = ['parent', 'contributor', 'viewer'].includes(req.body?.albumRole) ? req.body.albumRole : 'parent';
  const albumGroups = Array.isArray(req.body?.albumGroups)
    ? req.body.albumGroups.map((g) => String(g).trim().slice(0, 128)).filter(Boolean).slice(0, 30)
    : [];

  if (!label) {
    return res.status(400).json({ error: 'Phone label is required.' });
  }

  const deviceToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = sha256Hex(deviceToken);
  const today = todayUtc();

  const ref = await req.db.collection('devices').add({
    label,
    memberName,
    tokenHash,
    dailyLimit,
    albumRole,
    albumGroups,
    requestsToday: 0,
    lastQuotaDate: today,
    revoked: false,
    ownerId,
    createdAt: FieldValue.serverTimestamp(),
    lastSeenAt: FieldValue.serverTimestamp(),
  });

  const baseUrl = getPublicBaseUrl(req);
  const pairUri = `familyhub://pair?url=${encodeURIComponent(baseUrl)}&token=${encodeURIComponent(deviceToken)}&member=${encodeURIComponent(memberName)}`;
  const qrDataUrl = await QRCode.toDataURL(pairUri, { width: 280, margin: 2 });

  res.status(201).json({
    deviceId: ref.id,
    label,
    memberName,
    dailyLimit,
    deviceToken,
    pairUri,
    qrDataUrl,
  });
});

app.post('/api/admin/devices/:id/revoke', requireAdmin, async (req, res) => {
  const deviceId = String(req.params.id || '').trim();
  if (!deviceId) return res.status(400).json({ error: 'Missing device id.' });

  const ref = req.db.collection('devices').doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().ownerId !== req.adminUser.uid) {
    return res.status(404).json({ error: 'Device not found.' });
  }
  await ref.update({ revoked: true });
  res.json({ ok: true, deviceId });
});

app.post('/api/admin/test-ai', requireAdmin, async (req, res) => {
  const prompt = String(req.body?.prompt || 'Give a quick test greeting for my family.').slice(0, 2000);
  const modelAlias = String(req.body?.modelAlias || 'vision-default').slice(0, 60);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';

  const { route } = await resolveAppAndRoute(req.db, req.adminUser.uid, null, modelAlias);
  const startedAt = Date.now();
  const result = await callAiProvider({
    route,
    systemPrompt: 'You are a friendly family assistant running a quick connectivity test.',
    userPrompt: prompt,
    imageBase64: imageBase64 || null,
    mimeType,
    appSlug: 'admin-test',
  });

  await logUsage(req.db, {
    deviceId: 'admin-test',
    deviceLabel: 'Factory Console',
    ownerId: req.adminUser.uid,
    appSlug: 'admin-test',
    endpoint: 'admin-test',
    route,
    providerUsed: result.providerUsed,
    latencyMs: Date.now() - startedAt,
    status: result.status,
  });

  res.json(result.response);
});

// --- Family phone gateway routes ---
app.get('/v1/catalog', requireDevice, async (req, res) => {
  const snap = await req.db
    .collection('apps')
    .where('ownerId', '==', req.device.ownerId)
    .get();

  const apps = snap.docs
    .map((doc) => {
      const d = doc.data();
      return {
        slug: d.slug,
        name: d.name,
        description: d.description,
        iconEmoji: d.iconEmoji,
        accentHex: d.accentHex,
        deliveryMode: d.deliveryMode,
        packageName: d.packageName || '',
        latestVersionCode: Number(d.latestVersionCode || 1),
        latestVersionName: d.latestVersionName || '1.0.0',
        apkDownloadUrl: d.apkDownloadUrl || '',
        apkSha256: d.apkSha256 || '',
        modelAlias: d.modelAlias || 'vision-default',
        inputModes: Array.isArray(d.inputModes) ? d.inputModes : ['camera', 'voice', 'text'],
        quickPrompts: Array.isArray(d.quickPrompts) ? d.quickPrompts : [],
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({
    device: {
      memberName: req.device.memberName,
      label: req.device.label,
      dailyLimit: req.device.dailyLimit,
      remainingToday: req.device.remainingToday,
    },
    apps,
  });
});

app.post('/v1/vision', requireDevice, async (req, res) => {
  const appSlug = String(req.body?.appSlug || 'snap-helper').slice(0, 60);
  const prompt = String(req.body?.prompt || '').slice(0, 2000);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';
  const language = typeof req.body?.language === 'string' ? req.body.language.slice(0, 32) : '';

  const { appDoc, route } = await resolveAppAndRoute(req.db, req.device.ownerId, appSlug, 'vision-default');
  const startedAt = Date.now();
  const result = await callAiProvider({
    route,
    systemPrompt: appDoc?.systemPrompt || 'You explain photos clearly and simply for family members.',
    userPrompt: prompt,
    imageBase64: imageBase64 || null,
    mimeType,
    language,
    appSlug,
  });

  await logUsage(req.db, {
    deviceId: req.device.deviceId,
    deviceLabel: req.device.label,
    ownerId: req.device.ownerId,
    appSlug,
    endpoint: 'vision',
    route,
    providerUsed: result.providerUsed,
    latencyMs: Date.now() - startedAt,
    status: result.status,
  });

  res.json(result.response);
});

async function handleVoiceOrChat(req, res, endpoint) {
  const appSlug = String(req.body?.appSlug || 'snap-helper').slice(0, 60);
  const prompt = String(req.body?.transcript || req.body?.message || req.body?.prompt || '').slice(0, 2000);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';
  const language = typeof req.body?.language === 'string' ? req.body.language.slice(0, 32) : '';

  if (!prompt && !imageBase64) {
    return res.status(400).json({ error: 'Please ask a question or attach a photo.' });
  }

  const fallbackAlias = endpoint === 'voice' ? 'voice-default' : 'text-default';
  const { appDoc, route } = await resolveAppAndRoute(req.db, req.device.ownerId, appSlug, imageBase64 ? 'vision-default' : fallbackAlias);
  const startedAt = Date.now();
  const result = await callAiProvider({
    route,
    systemPrompt: appDoc?.systemPrompt || 'You are a warm, concise family voice assistant.',
    userPrompt: prompt,
    imageBase64: imageBase64 || null,
    mimeType,
    language,
    appSlug,
  });

  await logUsage(req.db, {
    deviceId: req.device.deviceId,
    deviceLabel: req.device.label,
    ownerId: req.device.ownerId,
    appSlug,
    endpoint,
    route,
    providerUsed: result.providerUsed,
    latencyMs: Date.now() - startedAt,
    status: result.status,
  });

  res.json(result.response);
}

app.post('/v1/voice', requireDevice, (req, res) => handleVoiceOrChat(req, res, 'voice'));
app.post('/v1/chat', requireDevice, (req, res) => handleVoiceOrChat(req, res, 'chat'));

// --- v2 Stateful Household App Platform API ---

function isValidAppSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(slug);
}

function toEpochMs(val) {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

function sanitizeStringMap(raw, maxEntries = 20, maxValueLen = 1000) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const entries = Object.entries(raw).slice(0, maxEntries);
  for (const [k, v] of entries) {
    const key = String(k).trim().slice(0, 60);
    if (!key) continue;
    out[key] = String(v ?? '').slice(0, maxValueLen);
  }
  return out;
}

function serializeItem(id, d) {
  return {
    id,
    appSlug: d.appSlug || '',
    kind: d.kind || 'item',
    title: d.title || '',
    subtitle: d.subtitle || '',
    groupName: d.groupName || '',
    status: d.status || 'healthy',
    thumbnailBase64: d.thumbnailBase64 || '',
    scheduleIntervalDays: Number(d.scheduleIntervalDays || 0),
    lastActionAtMs: toEpochMs(d.lastActionAt),
    nextDueAtMs: toEpochMs(d.nextDueAt),
    lastActionBy: d.lastActionBy || '',
    data: d.data && typeof d.data === 'object' ? d.data : {},
    createdBy: d.createdBy || '',
    createdAtMs: toEpochMs(d.createdAt),
    updatedAtMs: toEpochMs(d.updatedAt),
  };
}

function serializeEvent(id, d) {
  return {
    id,
    itemId: d.itemId || '',
    eventType: d.eventType || 'note',
    title: d.title || '',
    summary: d.summary || '',
    healthStatus: d.healthStatus || '',
    bullets: Array.isArray(d.bullets) ? d.bullets.map((b) => String(b)) : [],
    warning: d.warning || '',
    thumbnailBase64: d.thumbnailBase64 || '',
    actorName: d.actorName || '',
    createdAtMs: toEpochMs(d.createdAt),
  };
}

function mapLanguageToPlantNetCode(language) {
  const normalized = String(language || '').trim().toLowerCase();
  if (!normalized || normalized === 'fr' || normalized === 'french' || normalized === 'français' || normalized === 'francais') return 'fr';
  if (normalized === 'en' || normalized === 'english' || normalized === 'anglais') return 'en';
  if (normalized === 'es' || normalized === 'spanish' || normalized === 'espagnol') return 'es';
  return 'fr';
}

async function callPlantNetIdentify({ imageBase64, mimeType, language }) {
  const apiKey = process.env.PLANTNET_API_KEY;
  if (!apiKey || !imageBase64) {
    return { found: false, topMatch: null, candidates: [], reason: 'unconfigured' };
  }
  try {
    const langCode = mapLanguageToPlantNetCode(language);
    const safeMime = typeof mimeType === 'string' && mimeType.toLowerCase().includes('png') ? 'image/png' : 'image/jpeg';
    const filename = safeMime === 'image/png' ? 'plant.png' : 'plant.jpg';
    const buf = Buffer.from(imageBase64, 'base64');
    const form = new FormData();
    form.append('images', new Blob([buf], { type: safeMime }), filename);

    const url = `https://my-api.plantnet.org/v2/identify/all?api-key=${encodeURIComponent(apiKey)}&lang=${encodeURIComponent(langCode)}&nb-results=5`;
    const res = await fetch(url, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(15000),
    });

    if (res.status === 404) {
      return { found: false, topMatch: null, candidates: [], reason: 'not_found' };
    }
    if (!res.ok) {
      console.error(`Pl@ntNet identify HTTP ${res.status}`);
      return { found: false, topMatch: null, candidates: [], reason: 'http_error' };
    }

    const body = await res.json();
    const rawResults = Array.isArray(body?.results) ? body.results.slice(0, 5) : [];
    const candidates = rawResults.map((r) => {
      const sp = r?.species || {};
      const sci = String(sp.scientificNameWithoutAuthor || sp.scientificName || '').trim();
      const commonNames = Array.isArray(sp.commonNames) ? sp.commonNames.map((n) => String(n).trim()).filter(Boolean) : [];
      const score = Number(r?.score || 0);
      return {
        commonName: commonNames[0] || sci,
        scientificName: sci,
        commonNames,
        family: String(sp.family?.scientificNameWithoutAuthor || sp.family?.scientificName || '').trim(),
        score,
        scorePercent: Math.round(score * 100),
      };
    }).filter((c) => c.scientificName);

    return {
      found: candidates.length > 0,
      topMatch: candidates[0] || null,
      candidates,
      predictedOrgan: String(body?.predictedOrgans?.[0]?.organ || ''),
      remainingRequests: body?.remainingIdentificationRequests ?? null,
    };
  } catch (err) {
    console.error('Pl@ntNet identify error:', err?.name || 'Error');
    return { found: false, topMatch: null, candidates: [], reason: 'exception' };
  }
}

async function callPlantNetDiseases({ imageBase64, mimeType, language }) {
  const apiKey = process.env.PLANTNET_API_KEY;
  if (!apiKey || !imageBase64) {
    return { found: false, hints: [] };
  }
  try {
    const langCode = mapLanguageToPlantNetCode(language);
    const safeMime = typeof mimeType === 'string' && mimeType.toLowerCase().includes('png') ? 'image/png' : 'image/jpeg';
    const filename = safeMime === 'image/png' ? 'plant.png' : 'plant.jpg';
    const buf = Buffer.from(imageBase64, 'base64');
    const form = new FormData();
    form.append('images', new Blob([buf], { type: safeMime }), filename);

    const url = `https://my-api.plantnet.org/v2/diseases/identify?api-key=${encodeURIComponent(apiKey)}&lang=${encodeURIComponent(langCode)}&nb-results=3`;
    const res = await fetch(url, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(12000),
    });

    if (res.status === 404) {
      return { found: false, hints: [] };
    }
    if (!res.ok) {
      console.error(`Pl@ntNet diseases HTTP ${res.status}`);
      return { found: false, hints: [] };
    }

    const body = await res.json();
    const rawResults = Array.isArray(body?.results) ? body.results : [];
    const hints = rawResults
      .filter((r) => Number(r?.score || 0) >= 0.08)
      .slice(0, 3)
      .map((r) => {
        const score = Number(r?.score || 0);
        return {
          code: String(r?.name || '').trim(),
          description: String(r?.description || r?.name || '').trim(),
          score,
          scorePercent: Math.round(score * 100),
        };
      })
      .filter((h) => h.description);

    return { found: hints.length > 0, hints };
  } catch (err) {
    console.error('Pl@ntNet diseases error:', err?.name || 'Error');
    return { found: false, hints: [] };
  }
}

function buildStructuredTaskInstruction(task, context, schemaHint, language, extras = {}) {
  const normalizedLang = String(language || '').trim().toLowerCase();
  const langLine = !normalizedLang || normalizedLang === 'fr' || normalizedLang === 'french' || normalizedLang === 'français'
    ? 'Réponds toujours en français naturel, clair et bienveillant.'
    : `Réponds en ${language}.`;
  const contextLine = context && Object.keys(context).length > 0
    ? `Contexte existant de la maison : ${JSON.stringify(context)}`
    : '';

  if (task === 'identify-plant') {
    const plantNet = extras.plantNet;
    let plantNetBlock = '';
    if (plantNet?.found && plantNet.topMatch) {
      const list = plantNet.candidates
        .map((c, idx) => `${idx + 1}. ${c.scientificName} (${c.commonName || 'sans nom commun'}${c.family ? `, famille ${c.family}` : ''}) — confiance Pl@ntNet : ${c.scorePercent} %`)
        .join('\n');
      const guidance = plantNet.topMatch.score >= 0.15
        ? `La confiance Pl@ntNet est bonne. Utilise impérativement "${plantNet.topMatch.scientificName}" comme "scientificName", utilise son nom commun français (ou le nom courant français le plus naturel pour cette espèce exacte si absent) comme "commonName", et rédige des conseils d’entretien précis pour cette espèce.`
        : 'La confiance Pl@ntNet est faible : traite ces candidats comme des indices à vérifier visuellement sur la photo et corrige si nécessaire.';
      plantNetBlock = `Résultats botaniques Pl@ntNet :\n${list}\n${guidance}`;
    }

    return [
      'Tu es un botaniste expérimenté spécialiste des plantes d’intérieur qui aide une famille à enregistrer une plante chez elle.',
      plantNetBlock,
      langLine,
      'Regarde la photo et renvoie UNIQUEMENT un objet JSON valide (sans balises markdown) avec ces clés exactes :',
      '{',
      '  "commonName": "nom courant court en français (ex: Monstera Deliciosa)",',
      '  "scientificName": "nom scientifique latin",',
      '  "suggestedRoom": "une valeur parmi : Salon, Cuisine, Chambre, Salle de bain, Balcon, Jardin",',
      '  "lightLevel": "besoin en lumière concis en français (ex: Lumière vive indirecte)",',
      '  "wateringIntervalDays": 7,',
      '  "humidityTip": "conseil court sur l’humidité en français",',
      '  "petSafety": "Sans danger pour les animaux ou Toxique pour les chats/chiens (précise)",',
      '  "careSummary": "2 à 3 phrases pratiques en français sur l’arrosage, le terreau et l’emplacement",',
      '  "spokenText": "courte phrase chaleureuse de 1 à 2 phrases en français pour la lecture à voix haute"',
      '}',
      'wateringIntervalDays doit être un entier entre 1 et 60.',
    ].filter(Boolean).join('\n');
  }

  if (task === 'plant-care-guide') {
    const species = context?.species || '';
    const room = context?.room || '';
    return [
      'Tu es un botaniste expérimenté spécialiste des plantes d’intérieur.',
      species ? `Espèce demandée par la famille : ${species}.` : '',
      room ? `Pièce actuelle : ${room}.` : '',
      contextLine,
      langLine,
      'Génère une fiche d’entretien complète et exacte spécifiquement adaptée à cette espèce de plante.',
      'Renvoie UNIQUEMENT un objet JSON valide (sans balises markdown) avec ces clés exactes :',
      '{',
      '  "commonName": "nom courant français le plus naturel pour cette espèce",',
      '  "scientificName": "nom scientifique latin normalisé de l’espèce",',
      '  "suggestedRoom": "une valeur parmi : Salon, Cuisine, Chambre, Salle de bain, Balcon, Jardin",',
      '  "lightLevel": "besoin en lumière concis en français (ex: Lumière vive indirecte)",',
      '  "wateringIntervalDays": 7,',
      '  "humidityTip": "conseil court sur l’humidité en français",',
      '  "petSafety": "Sans danger pour les animaux ou Toxique pour les chats/chiens (précise)",',
      '  "careSummary": "2 à 3 phrases pratiques en français sur l’arrosage, le terreau et l’emplacement",',
      '  "spokenText": "courte phrase chaleureuse de 1 à 2 phrases en français pour la lecture à voix haute"',
      '}',
      'wateringIntervalDays doit être un entier entre 1 et 60.',
    ].filter(Boolean).join('\n');
  }

  if (task === 'diagnose-plant') {
    const diseaseHints = Array.isArray(extras.diseaseHints) ? extras.diseaseHints : [];
    const diseaseBlock = diseaseHints.length > 0
      ? `Indices pathologiques Pl@ntNet (bêta) : ${diseaseHints.map((h) => `${h.description} [${h.code}] (${h.scorePercent} %)`).join(', ')}. Tiens-en compte si les symptômes visibles sur la photo correspondent ; sinon privilégie les causes d'entretien courantes (arrosage, lumière, humidité, substrat).`
      : '';
    return [
      'Tu es un docteur des plantes attentif qui analyse la photo d’une plante d’intérieur pour une famille.',
      contextLine,
      diseaseBlock,
      langLine,
      'Compare ce que tu vois sur la photo avec l’espèce, la pièce, la fréquence d’arrosage et l’historique récent ci-dessus.',
      'Renvoie UNIQUEMENT un objet JSON valide (sans balises markdown) avec ces clés exactes :',
      '{',
      '  "healthStatus": "healthy" | "needs_attention" | "critical",',
      '  "headline": "titre court et clair du diagnostic en français",',
      '  "likelyCause": "explication simple en français de la cause probable",',
      '  "confidence": "Élevée" | "Moyenne" | "Faible",',
      '  "immediateActions": ["action concrète 1 en français", "action concrète 2 en français"],',
      '  "whatToAvoid": ["erreur fréquente à éviter en français"],',
      '  "followUpDays": 3,',
      '  "warning": "alerte optionnelle parasite/moisissure/animaux en français ou chaîne vide",',
      '  "spokenText": "résumé naturel de 1 à 3 phrases en français pour la lecture à voix haute"',
      '}',
    ].filter(Boolean).join('\n');
  }

  return [
    'Tu es un assistant familial utile répondant en JSON structuré.',
    contextLine,
    langLine,
    schemaHint ? `Renvoie UNIQUEMENT un objet JSON valide respectant ce schéma : ${schemaHint}` : 'Renvoie UNIQUEMENT un objet JSON valide avec les clés : headline, summary, bullets (liste), warning, spokenText.',
  ].filter(Boolean).join('\n');
}

function parseJsonObjectLoose(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const obj = JSON.parse(cleaned);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

async function callStructuredJsonModel({ route, instruction, userPrompt, imageBase64, mimeType, task }) {
  const startedAt = Date.now();
  const provider = route.provider || 'demo';
  const requestedModel = String(route.modelId || DEFAULT_GEMINI_MODEL).replace(/^models\//, '').trim() || DEFAULT_GEMINI_MODEL;
  const maxTokens = Math.max(400, Number(route.maxTokens || 1000));
  const temperature = typeof route.temperature === 'number' ? route.temperature : 0.3;
  const promptText = (userPrompt && userPrompt.trim()) || (imageBase64 ? 'Analyse cette photo en français.' : 'Réponds en français.');

  const demoData = () => {
    if (task === 'identify-plant') {
      return {
        commonName: 'Plante exemple',
        scientificName: 'Epipremnum aureum',
        suggestedRoom: 'Salon',
        lightLevel: 'Lumière vive indirecte',
        wateringIntervalDays: 7,
        humidityTip: 'Une humidité ambiante normale convient.',
        petSafety: 'Vérifiez la toxicité une fois l’IA en direct activée.',
        careSummary: 'Mode démo : ajoutez une clé API pour identifier vos vraies plantes automatiquement.',
        spokenText: 'Le mode démo est actif. Vous pouvez modifier les détails et enregistrer votre plante.',
      };
    }
    if (task === 'plant-care-guide') {
      return {
        commonName: 'Plante personnalisée',
        scientificName: promptText.slice(0, 80),
        suggestedRoom: 'Salon',
        lightLevel: 'Lumière vive indirecte',
        wateringIntervalDays: 7,
        humidityTip: 'Vaporisez légèrement si l’air est sec.',
        petSafety: 'Vérifiez la toxicité une fois l’IA en direct activée.',
        careSummary: 'Mode démo : fiche d’entretien générée sans clé IA en direct.',
        spokenText: 'Fiche d’entretien de démonstration mise à jour.',
      };
    }
    if (task === 'diagnose-plant') {
      return {
        healthStatus: 'needs_attention',
        headline: 'Bilan de démonstration',
        likelyCause: 'Aucune clé IA en direct n’est configurée sur la passerelle.',
        confidence: 'Faible',
        immediateActions: ['Vérifiez les 2 premiers cm de terreau avant d’arroser', 'Éloignez du soleil direct'],
        whatToAvoid: ['Évitez l’excès d’eau dans un terreau détrempé'],
        followUpDays: 3,
        warning: '',
        spokenText: 'Bilan de démonstration enregistré dans l’historique de votre plante.',
      };
    }
    return { headline: 'Réponse démo', summary: promptText, bullets: [], warning: '', spokenText: 'Mode démo actif.' };
  };

  try {
    if (provider === 'gemini') {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        const d = demoData();
        return { data: d, spokenText: d.spokenText || '', meta: { provider: 'demo', modelId: 'demo', modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: true }, status: 'fallback', providerUsed: 'demo' };
      }
      const parts = [{ text: promptText }];
      if (imageBase64) {
        parts.push({ inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } });
      }
      const candidates = [...new Set([requestedModel, ...FALLBACK_GEMINI_MODELS])];
      let lastErr = null;
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        const hasNext = i < candidates.length - 1;
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: instruction }] },
                contents: [{ role: 'user', parts }],
                generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
              }),
              signal: AbortSignal.timeout(25000),
            }
          );
          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            lastErr = new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 200)}`);
            if ((res.status === 404 || res.status === 429 || res.status === 500 || res.status === 503) && hasNext) {
              continue;
            }
            throw lastErr;
          }
          const jsonBody = await res.json();
          const rawText = jsonBody?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
          const parsed = parseJsonObjectLoose(rawText) || { headline: 'Response', summary: rawText.slice(0, 800), spokenText: rawText.slice(0, 400) };
          return {
            data: parsed,
            spokenText: String(parsed.spokenText || parsed.careSummary || parsed.likelyCause || parsed.summary || '').slice(0, 800),
            meta: { provider: 'gemini', modelId: candidate, modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: false },
            status: 'ok',
            providerUsed: 'gemini',
          };
        } catch (err) {
          lastErr = err;
          if (hasNext && (err.name === 'TimeoutError' || err.name === 'AbortError')) continue;
          if (!hasNext) throw err;
          throw err;
        }
      }
      throw lastErr || new Error('Gemini structured call failed.');
    }

    const fallback = demoData();
    return {
      data: fallback,
      spokenText: fallback.spokenText || '',
      meta: { provider: 'demo', modelId: requestedModel, modelAlias: route.alias, latencyMs: Date.now() - startedAt, demo: true },
      status: 'fallback',
      providerUsed: 'demo',
    };
  } catch (err) {
    console.error('Structured AI error:', err.message);
    return {
      error: err.message,
      status: 'error',
      providerUsed: provider,
    };
  }
}

app.post('/v1/ai/structured', requireDevice, async (req, res) => {
  const appSlug = String(req.body?.appSlug || 'plant-care').slice(0, 60);
  const task = String(req.body?.task || '').slice(0, 60);
  const prompt = String(req.body?.prompt || '').slice(0, 2000);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';
  const context = sanitizeStringMap(req.body?.context, 20, 600);
  const schemaHint = String(req.body?.schemaHint || '').slice(0, 1200);
  const language = String(req.body?.language || '').slice(0, 32);

  if (!prompt && !imageBase64) {
    return res.status(400).json({ error: 'Attach a photo or enter a question first.' });
  }

  const { route } = await resolveAppAndRoute(
    req.db,
    req.device.ownerId,
    appSlug,
    imageBase64 ? 'vision-default' : 'text-default'
  );
  const startedAt = Date.now();

  let plantNet = null;
  let plantNetDiseases = null;
  if (task === 'identify-plant' && imageBase64) {
    plantNet = await callPlantNetIdentify({ imageBase64, mimeType, language });
  } else if (task === 'diagnose-plant' && imageBase64) {
    plantNetDiseases = await callPlantNetDiseases({ imageBase64, mimeType, language });
  }

  const instruction = buildStructuredTaskInstruction(task, context, schemaHint, language, {
    plantNet,
    diseaseHints: plantNetDiseases?.hints || [],
  });
  const result = await callStructuredJsonModel({
    route,
    instruction,
    userPrompt: prompt,
    imageBase64: imageBase64 || null,
    mimeType,
    task,
  });

  if (!result.error && result.data) {
    if (task === 'identify-plant' && plantNet) {
      result.data.identificationSource = plantNet.found ? 'plantnet' : 'gemini';
      result.data.identificationConfidence = plantNet.topMatch ? plantNet.topMatch.scorePercent : 0;
      result.data.speciesCandidates = plantNet.candidates.map(({ commonName, scientificName, scorePercent, family }) => ({
        commonName,
        scientificName,
        scorePercent,
        family,
      }));
      if (plantNet.found && plantNet.topMatch && plantNet.topMatch.score >= 0.15 && !result.data.scientificName) {
        result.data.scientificName = plantNet.topMatch.scientificName;
      }
      if (plantNet.found) {
        result.providerUsed = 'plantnet+gemini';
        if (result.meta) result.meta.provider = 'plantnet+gemini';
      }
    } else if (task === 'diagnose-plant' && plantNetDiseases) {
      result.data.diseaseHints = plantNetDiseases.hints.map(({ code, description, scorePercent }) => ({
        code,
        description,
        scorePercent,
      }));
      if (plantNetDiseases.hints.length > 0) {
        result.providerUsed = 'plantnet+gemini';
        if (result.meta) result.meta.provider = 'plantnet+gemini';
      }
    }
  }

  await logUsage(req.db, {
    deviceId: req.device.deviceId,
    deviceLabel: req.device.label,
    ownerId: req.device.ownerId,
    appSlug,
    endpoint: `structured:${task || 'custom'}`.slice(0, 40),
    route,
    providerUsed: result.providerUsed,
    latencyMs: Date.now() - startedAt,
    status: result.status,
  });

  if (result.error) {
    return res.status(502).json({ error: `AI error: ${result.error}` });
  }
  res.json({ data: result.data, spokenText: result.spokenText, meta: result.meta });
});

app.get('/v1/apps/:slug/items', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  if (!isValidAppSlug(slug)) return res.status(400).json({ error: 'Invalid app slug.' });
  try {
    const snap = await req.db
      .collection('app_items')
      .where('ownerId', '==', req.device.ownerId)
      .get();

    const items = snap.docs
      .filter((doc) => doc.data().appSlug === slug)
      .map((doc) => serializeItem(doc.id, doc.data()))
      .sort((a, b) => {
        if (a.nextDueAtMs && b.nextDueAtMs) return a.nextDueAtMs - b.nextDueAtMs;
        if (a.nextDueAtMs) return -1;
        if (b.nextDueAtMs) return 1;
        return a.title.localeCompare(b.title);
      });

    res.json({ items });
  } catch (err) {
    console.error('List items error:', err.message);
    res.status(500).json({ error: 'Could not load household items.' });
  }
});

app.post('/v1/apps/:slug/items', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  if (!isValidAppSlug(slug)) return res.status(400).json({ error: 'Invalid app slug.' });

  const title = String(req.body?.title || '').trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: 'Title is required.' });

  const kind = String(req.body?.kind || 'item').trim().slice(0, 40);
  const subtitle = String(req.body?.subtitle || '').trim().slice(0, 160);
  const groupName = String(req.body?.groupName || '').trim().slice(0, 80);
  const status = String(req.body?.status || 'healthy').trim().slice(0, 32);
  const thumbnailBase64 = typeof req.body?.thumbnailBase64 === 'string'
    ? req.body.thumbnailBase64.slice(0, 65000)
    : '';
  const scheduleIntervalDays = Math.max(0, Math.min(365, Math.round(Number(req.body?.scheduleIntervalDays || 0))));
  const data = sanitizeStringMap(req.body?.data, 20, 1200);
  const nowMs = Date.now();
  const nextDue = scheduleIntervalDays > 0
    ? Timestamp.fromMillis(nowMs + scheduleIntervalDays * 86400000)
    : null;

  try {
    const itemRef = req.db.collection('app_items').doc();
    const itemPayload = {
      ownerId: req.device.ownerId,
      appSlug: slug,
      kind,
      title,
      subtitle,
      groupName,
      status,
      thumbnailBase64,
      scheduleIntervalDays,
      lastActionAt: Timestamp.fromMillis(nowMs),
      nextDueAt: nextDue,
      lastActionBy: req.device.memberName,
      data,
      createdBy: req.device.memberName,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    const eventRef = req.db.collection('app_events').doc();
    const eventPayload = {
      ownerId: req.device.ownerId,
      appSlug: slug,
      itemId: itemRef.id,
      eventType: 'registered',
      title: 'Ajoutée à la maison',
      summary: subtitle ? `Enregistrée : ${title} (${subtitle}).` : `Enregistrée : ${title}.`,
      healthStatus: status,
      bullets: [],
      warning: '',
      thumbnailBase64,
      actorName: req.device.memberName,
      createdAt: FieldValue.serverTimestamp(),
    };

    const batch = req.db.batch();
    batch.set(itemRef, itemPayload);
    batch.set(eventRef, eventPayload);
    await batch.commit();

    const saved = await itemRef.get();
    res.status(201).json({ item: serializeItem(saved.id, saved.data()) });
  } catch (err) {
    console.error('Create item error:', err.message);
    res.status(500).json({ error: 'Could not save household item.' });
  }
});

app.patch('/v1/apps/:slug/items/:id', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  const itemId = String(req.params.id || '').trim();
  if (!isValidAppSlug(slug) || !itemId) return res.status(400).json({ error: 'Invalid request.' });

  try {
    const ref = req.db.collection('app_items').doc(itemId);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.device.ownerId || snap.data().appSlug !== slug) {
      return res.status(404).json({ error: 'Item not found.' });
    }

    const current = snap.data();
    const updates = { updatedAt: FieldValue.serverTimestamp() };
    if (typeof req.body?.title === 'string' && req.body.title.trim()) {
      updates.title = req.body.title.trim().slice(0, 120);
    }
    if (typeof req.body?.subtitle === 'string') {
      updates.subtitle = req.body.subtitle.trim().slice(0, 160);
    }
    if (typeof req.body?.groupName === 'string') {
      updates.groupName = req.body.groupName.trim().slice(0, 80);
    }
    if (typeof req.body?.status === 'string' && req.body.status.trim()) {
      updates.status = req.body.status.trim().slice(0, 32);
    }
    if (typeof req.body?.thumbnailBase64 === 'string') {
      updates.thumbnailBase64 = req.body.thumbnailBase64.slice(0, 65000);
    }
    if (req.body?.data && typeof req.body.data === 'object') {
      updates.data = sanitizeStringMap(req.body.data, 20, 1200);
    }
    if (typeof req.body?.scheduleIntervalDays === 'number' && Number.isFinite(req.body.scheduleIntervalDays)) {
      const days = Math.max(0, Math.min(365, Math.round(req.body.scheduleIntervalDays)));
      updates.scheduleIntervalDays = days;
      if (days > 0) {
        const baseMs = toEpochMs(current.lastActionAt) || Date.now();
        updates.nextDueAt = Timestamp.fromMillis(baseMs + days * 86400000);
      } else {
        updates.nextDueAt = null;
      }
    }

    const batch = req.db.batch();
    if (req.body?.action === 'water') {
      const nowMs = Date.now();
      const intervalDays = updates.scheduleIntervalDays !== undefined
        ? updates.scheduleIntervalDays
        : Number(current.scheduleIntervalDays || 7);
      updates.lastActionAt = Timestamp.fromMillis(nowMs);
      updates.lastActionBy = req.device.memberName;
      updates.nextDueAt = intervalDays > 0
        ? Timestamp.fromMillis(nowMs + intervalDays * 86400000)
        : null;

      const eventRef = req.db.collection('app_events').doc();
      batch.set(eventRef, {
        ownerId: req.device.ownerId,
        appSlug: slug,
        itemId,
        eventType: 'watered',
        title: 'Arrosée',
        summary: `Arrosée par ${req.device.memberName}. Prochain arrosage dans ${intervalDays} jour${intervalDays > 1 ? 's' : ''}.`,
        healthStatus: '',
        bullets: [],
        warning: '',
        thumbnailBase64: '',
        actorName: req.device.memberName,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    batch.update(ref, updates);
    await batch.commit();

    const fresh = await ref.get();
    res.json({ item: serializeItem(fresh.id, fresh.data()) });
  } catch (err) {
    console.error('Update item error:', err.message);
    res.status(500).json({ error: 'Could not update household item.' });
  }
});

app.delete('/v1/apps/:slug/items/:id', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  const itemId = String(req.params.id || '').trim();
  if (!isValidAppSlug(slug) || !itemId) return res.status(400).json({ error: 'Invalid request.' });

  try {
    const ref = req.db.collection('app_items').doc(itemId);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.device.ownerId || snap.data().appSlug !== slug) {
      return res.status(404).json({ error: 'Item not found.' });
    }

    const eventsSnap = await req.db
      .collection('app_events')
      .where('ownerId', '==', req.device.ownerId)
      .get();

    const batch = req.db.batch();
    batch.delete(ref);
    for (const doc of eventsSnap.docs) {
      if (doc.data().appSlug === slug && doc.data().itemId === itemId) {
        batch.delete(doc.ref);
      }
    }
    await batch.commit();
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete item error:', err.message);
    res.status(500).json({ error: 'Could not delete household item.' });
  }
});

app.get('/v1/apps/:slug/items/:id/events', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  const itemId = String(req.params.id || '').trim();
  if (!isValidAppSlug(slug) || !itemId) return res.status(400).json({ error: 'Invalid request.' });

  try {
    const itemSnap = await req.db.collection('app_items').doc(itemId).get();
    if (!itemSnap.exists || itemSnap.data().ownerId !== req.device.ownerId || itemSnap.data().appSlug !== slug) {
      return res.status(404).json({ error: 'Item not found.' });
    }

    const snap = await req.db
      .collection('app_events')
      .where('ownerId', '==', req.device.ownerId)
      .get();

    const events = snap.docs
      .filter((doc) => doc.data().appSlug === slug && doc.data().itemId === itemId)
      .map((doc) => serializeEvent(doc.id, doc.data()))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);

    res.json({ events });
  } catch (err) {
    console.error('List events error:', err.message);
    res.status(500).json({ error: 'Could not load timeline events.' });
  }
});

app.post('/v1/apps/:slug/items/:id/events', requireDevice, async (req, res) => {
  const slug = req.params.slug;
  const itemId = String(req.params.id || '').trim();
  if (!isValidAppSlug(slug) || !itemId) return res.status(400).json({ error: 'Invalid request.' });

  try {
    const itemRef = req.db.collection('app_items').doc(itemId);
    const itemSnap = await itemRef.get();
    if (!itemSnap.exists || itemSnap.data().ownerId !== req.device.ownerId || itemSnap.data().appSlug !== slug) {
      return res.status(404).json({ error: 'Item not found.' });
    }

    const eventType = String(req.body?.eventType || 'checkup').trim().slice(0, 40);
    const title = String(req.body?.title || 'Update').trim().slice(0, 160);
    const summary = String(req.body?.summary || '').trim().slice(0, 1500);
    const healthStatus = String(req.body?.healthStatus || '').trim().slice(0, 32);
    const bullets = Array.isArray(req.body?.bullets)
      ? req.body.bullets.map((b) => String(b).slice(0, 280)).slice(0, 10)
      : [];
    const warning = String(req.body?.warning || '').trim().slice(0, 500);
    const thumbnailBase64 = typeof req.body?.thumbnailBase64 === 'string'
      ? req.body.thumbnailBase64.slice(0, 65000)
      : '';
    const updateThumbnail = req.body?.updateThumbnail === true && thumbnailBase64.length > 0;

    const eventRef = req.db.collection('app_events').doc();
    const batch = req.db.batch();
    batch.set(eventRef, {
      ownerId: req.device.ownerId,
      appSlug: slug,
      itemId,
      eventType,
      title,
      summary,
      healthStatus,
      bullets,
      warning,
      thumbnailBase64,
      actorName: req.device.memberName,
      createdAt: FieldValue.serverTimestamp(),
    });

    const itemUpdates = { updatedAt: FieldValue.serverTimestamp() };
    let shouldUpdateItem = false;
    if (healthStatus === 'healthy' || healthStatus === 'needs_attention' || healthStatus === 'critical') {
      itemUpdates.status = healthStatus;
      shouldUpdateItem = true;
    }
    if (updateThumbnail) {
      itemUpdates.thumbnailBase64 = thumbnailBase64;
      shouldUpdateItem = true;
    }
    if (shouldUpdateItem) {
      batch.update(itemRef, itemUpdates);
    }
    await batch.commit();

    const saved = await eventRef.get();
    res.status(201).json({ event: serializeEvent(saved.id, saved.data()) });
  } catch (err) {
    console.error('Create event error:', err.message);
    res.status(500).json({ error: 'Could not save timeline event.' });
  }
});

registerAlbumRoutes(app, {
  ensureFirebaseAdmin,
  requireAdmin,
  getPublicBaseUrl,
  sha256Hex,
  ADMIN_EMAIL,
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Family AI Gateway running at http://localhost:${port}`);
});
