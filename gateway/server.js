import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';
import { initializeApp as initAdminApp, getApps as getAdminApps, applicationDefault } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';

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
app.use(express.json({ limit: '12mb' }));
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

  const fallbackText = String(rawText || 'I could not generate an answer right now.').trim();
  return {
    headline: fallbackText.split(/[.!?\n]/)[0].slice(0, 120) || 'Helpful Answer',
    badge: 'Answer',
    summary: fallbackText.slice(0, 1200),
    bullets: [],
    warning: '',
    spokenText: fallbackText.slice(0, 800),
    meta,
  };
}

function buildJsonInstruction(systemPrompt, language) {
  const langLine = language ? `Respond in ${language}.` : 'Respond in the same language as the user question.';
  return [
    systemPrompt || 'You are a warm, clear, practical family assistant.',
    langLine,
    'Return ONLY a valid JSON object (no markdown fences) with these exact keys:',
    '{ "headline": "short clear title", "badge": "1-2 word status badge", "summary": "2-3 plain-language sentences", "bullets": ["concise step or fact"], "warning": "optional safety or caution note or empty string", "spokenText": "natural 1-3 sentence read-aloud version for text-to-speech" }',
  ].join('\n');
}

function demoFallbackResponse({ appSlug, prompt, hasImage, route, latencyMs, reason }) {
  const topic = prompt && prompt.trim() ? prompt.trim().slice(0, 80) : (hasImage ? 'your photo' : 'your question');
  return {
    headline: hasImage ? 'Photo received (Demo Mode)' : 'Ready to help (Demo Mode)',
    badge: 'Demo Mode',
    summary: `Your Family AI Gateway received ${hasImage ? 'an image and ' : ''}a request for "${appSlug}" about ${topic}. ${reason}`,
    bullets: [
      `Selected route: ${route.alias} (${route.provider} / ${route.modelId})`,
      'Add GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY in Secret Manager to enable live AI answers.',
      'Your device auth, daily quota, structured cards, and voice readback are all working end-to-end.',
    ],
    warning: '',
    spokenText: `Your family app is connected and working in demo mode. I received your request about ${topic}.`,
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
  const promptText = (userPrompt && userPrompt.trim()) || (imageBase64 ? 'Please analyze this photo and explain it simply.' : 'Hello, how can you help?');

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
        headline: 'Could not reach the AI service',
        badge: 'Error',
        summary: 'Please try again in a moment. The family gateway had trouble getting a response from the configured model.',
        bullets: [],
        warning: err.message.slice(0, 200),
        spokenText: 'Sorry, I could not reach the helper right now. Please try again in a moment.',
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
      const shouldConsume = req.method === 'POST';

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
  const packages = (process.env.ANDROID_PACKAGES || 'com.familyfactory.hub,com.familyfactory.snaphelper')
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
    versionName: '1.0.0',
    apkDownloadUrl: process.env.FAMILY_HUB_APK_URL || 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.0.0/family-hub-release.apk',
    description: 'Install once to unlock all your family apps, zero-login pairing, and instant AI applets.',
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
      description: 'Your private family app store. Pair once by QR code for instant installs, updates, and applets.',
      iconEmoji: '🏠',
      accentHex: '#2563EB',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.hub',
      latestVersionCode: 1,
      latestVersionName: '1.0.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.0.0/family-hub-release.apk',
      apkSha256: '',
      modelAlias: 'voice-default',
      systemPrompt: 'You are the helpful Family Hub assistant.',
      inputModes: ['camera', 'voice', 'text'],
      quickPrompts: ['Explain simply', 'Quick tip'],
    },
    {
      slug: 'snap-helper',
      name: 'Snap Helper',
      description: 'Snap a photo of any label, letter, plant, or appliance and ask out loud for simple answers.',
      iconEmoji: '📷',
      accentHex: '#0F766E',
      deliveryMode: 'apk',
      packageName: 'com.familyfactory.snaphelper',
      latestVersionCode: 1,
      latestVersionName: '1.0.0',
      apkDownloadUrl: 'https://github.com/LuisBlanche/family-app-factory/releases/download/v1.0.0/snap-helper-release.apk',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'You are Snap Helper, a warm everyday assistant for family members. Explain what is in the photo clearly, highlight any safety notes, and keep instructions simple.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Explain simply', 'Translate & summarize', 'What is this?', 'Step-by-step help'],
    },
    {
      slug: 'fridge-chef',
      name: 'Fridge Chef',
      description: 'Instant applet: photograph what is inside the fridge and get 2 quick family meal ideas.',
      iconEmoji: '🍳',
      accentHex: '#C2410C',
      deliveryMode: 'applet',
      packageName: '',
      latestVersionCode: 1,
      latestVersionName: '1.0.0',
      apkDownloadUrl: '',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'You are a practical home cook. Look at the ingredients visible in the photo and suggest 2 fast, tasty family meal ideas with simple steps.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['15-min dinner ideas', 'Kid-friendly meal', 'What is missing?'],
    },
    {
      slug: 'letter-explainer',
      name: 'Letter Explainer',
      description: 'Instant applet: snap official mail, bills, or medical forms for a calm plain-language summary.',
      iconEmoji: '✉️',
      accentHex: '#4338CA',
      deliveryMode: 'applet',
      packageName: '',
      latestVersionCode: 1,
      latestVersionName: '1.0.0',
      apkDownloadUrl: '',
      apkSha256: '',
      modelAlias: 'vision-default',
      systemPrompt: 'You read official letters, bills, and instructions for family members. Summarize the main point, list deadlines or amounts clearly, and mention what action (if any) is needed.',
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: ['Summarize & deadlines', 'Do I need to pay?', 'Translate to French'],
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

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Family AI Gateway running at http://localhost:${port}`);
});
