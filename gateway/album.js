import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Storage } from '@google-cloud/storage';
import JSZip from 'jszip';
import QRCode from 'qrcode';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

const SESSION_COOKIE_NAME = 'family_album_session';
const DEFAULT_BUCKET_NAME = 'family-album-photos-family-app-factory-2026';
const MAX_ORIGINAL_BYTES = 12 * 1024 * 1024;
const MAX_THUMB_BYTES = 600 * 1024;
const MAX_ZIP_PHOTOS = 150;
const ASSET_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const DEFAULT_ALBUM_GROUPS = [
  {
    slug: 'parents',
    name: 'Parents uniquement',
    emoji: '🔒',
    colorHex: '#7C3AED',
    sortOrder: 1,
    isDefault: true,
  },
  {
    slug: 'famille-proche',
    name: 'Famille proche',
    emoji: '❤️',
    colorHex: '#BE185D',
    sortOrder: 2,
    isDefault: true,
  },
  {
    slug: 'famille-eloignee',
    name: 'Famille éloignée',
    emoji: '🌍',
    colorHex: '#0F766E',
    sortOrder: 3,
    isDefault: true,
  },
];

export const PRINT_PRODUCTS = [
  {
    id: 'prints_10x15',
    provider: 'prodigi',
    sku: 'GLOBAL-PHO-4X6',
    name: 'Tirages 10×15 cm',
    description: 'Tirages photo papier brillant/mat classiques (4×6"), expédiés en France.',
    unitPriceEur: 0.45,
    shippingEstimateEur: 4.9,
  },
  {
    id: 'prints_square',
    provider: 'prodigi',
    sku: 'GLOBAL-PHO-4X4',
    name: 'Tirages carrés 10×10 cm (style Cheerz)',
    description: 'Format carré iconique, idéal pour les murs photos et boîtes souvenirs.',
    unitPriceEur: 0.55,
    shippingEstimateEur: 4.9,
  },
  {
    id: 'prints_13x18',
    provider: 'prodigi',
    sku: 'GLOBAL-PHO-5X7',
    name: 'Tirages 13×18 cm',
    description: 'Format intermédiaire parfait pour les cadres photo de famille.',
    unitPriceEur: 0.75,
    shippingEstimateEur: 5.5,
  },
  {
    id: 'prints_20x25',
    provider: 'prodigi',
    sku: 'GLOBAL-PHO-8X10',
    name: 'Agrandissements 20×25 cm',
    description: 'Grands tirages haute définition prêts à encadrer.',
    unitPriceEur: 2.9,
    shippingEstimateEur: 6.5,
  },
  {
    id: 'cheerz_album_pack',
    provider: 'cheerz',
    sku: 'CHEERZ-EXPORT-HD',
    name: 'Pack Export Cheerz (Album / Box)',
    description: 'Archive HD numérotée chronologiquement avec guide d’import Cheerz.',
    unitPriceEur: 0,
    shippingEstimateEur: 0,
  },
];

const PRINT_PRODUCT_MAP = new Map(PRINT_PRODUCTS.map((p) => [p.id, p]));

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function isSecureRequest(req) {
  const xfProto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https';
}

function toEpochMs(val) {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

function sanitizeFileSegment(str, fallback = 'album') {
  const cleaned = String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const dt = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

function todayIsoDate(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function parseIsoDateToMs(value, fallbackMs = Date.now()) {
  if (!isValidIsoDate(value)) return fallbackMs;
  const ms = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

function subtractMonthsIso(isoDate, months) {
  const dt = new Date(`${isoDate}T12:00:00Z`);
  dt.setUTCMonth(dt.getUTCMonth() - months);
  return dt.toISOString().slice(0, 10);
}

function decodeBase64Payload(raw, maxBytes) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let cleaned = raw.trim();
  const commaIdx = cleaned.indexOf(',');
  if (cleaned.startsWith('data:') && commaIdx !== -1) {
    cleaned = cleaned.slice(commaIdx + 1);
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (!buf.length || buf.length > maxBytes) {
    return null;
  }
  return buf;
}

function isValidHexColor(hex) {
  return typeof hex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(hex);
}

function isValidId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function safeStringArray(raw, maxItems = 50, maxLen = 128) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const val = String(item || '').trim().slice(0, maxLen);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function isParent(actor) {
  return Boolean(actor && actor.role === 'parent');
}

export function canContribute(actor) {
  return Boolean(actor && (actor.role === 'parent' || actor.role === 'contributor'));
}

export function canSeeGroups(actor, groupIds) {
  if (!actor) return false;
  if (actor.role === 'parent' || actor.allowedGroupIds === null) return true;
  if (!Array.isArray(actor.allowedGroupIds) || actor.allowedGroupIds.length === 0) return false;
  if (!Array.isArray(groupIds) || groupIds.length === 0) return false;
  const allowed = new Set(actor.allowedGroupIds);
  return groupIds.some((gid) => allowed.has(gid));
}

export function verifyAssetKey(providedKey, expectedKey) {
  if (typeof providedKey !== 'string' || typeof expectedKey !== 'string') return false;
  if (!providedKey || !expectedKey) return false;
  const a = Buffer.from(providedKey, 'utf8');
  const b = Buffer.from(expectedKey, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function enrichMember(member, nowDate = new Date()) {
  const birthDate = isValidIsoDate(member.birthDate) ? member.birthDate : '';
  const printFrequencyMonths = Math.max(0, Math.min(36, Math.round(Number(member.printFrequencyMonths || 0))));
  const lastAlbumCreatedAtMs = toEpochMs(member.lastAlbumCreatedAt || member.lastAlbumCreatedAtMs);

  let ageYears = null;
  let ageMonths = null;
  let ageLabel = '';
  let daysUntilBirthday = null;
  let nextBirthdayDate = '';
  let turningAge = null;

  if (birthDate) {
    const [by, bm, bd] = birthDate.split('-').map(Number);
    const cy = nowDate.getUTCFullYear();
    const cm = nowDate.getUTCMonth() + 1;
    const cd = nowDate.getUTCDate();

    let totalMonths = (cy - by) * 12 + (cm - bm);
    if (cd < bd) totalMonths -= 1;
    if (totalMonths < 0) totalMonths = 0;

    ageYears = Math.floor(totalMonths / 12);
    ageMonths = totalMonths % 12;

    if (ageYears < 1) {
      ageLabel = ageMonths <= 1 ? `${ageMonths} mois` : `${ageMonths} mois`;
    } else if (ageYears < 6) {
      const yText = ageYears > 1 ? `${ageYears} ans` : '1 an';
      ageLabel = ageMonths > 0 ? `${yText} et ${ageMonths} mois` : yText;
    } else {
      ageLabel = ageYears > 1 ? `${ageYears} ans` : '1 an';
    }

    const todayMidnight = Date.UTC(cy, cm - 1, cd);
    const makeBday = (year) => {
      // Handle Feb 29 on non-leap years as Feb 28
      const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
      const day = bm === 2 && bd === 29 && !isLeap ? 28 : bd;
      return Date.UTC(year, bm - 1, day);
    };

    let nextYear = cy;
    let nextMs = makeBday(nextYear);
    if (nextMs < todayMidnight) {
      nextYear += 1;
      nextMs = makeBday(nextYear);
    }

    daysUntilBirthday = Math.round((nextMs - todayMidnight) / 86400000);
    nextBirthdayDate = new Date(nextMs).toISOString().slice(0, 10);
    turningAge = Math.max(0, nextYear - by);
  }

  let needsPeriodicAlbum = false;
  let nextPeriodicDueDate = '';
  if (printFrequencyMonths > 0) {
    if (!lastAlbumCreatedAtMs) {
      needsPeriodicAlbum = true;
      nextPeriodicDueDate = todayIsoDate(nowDate);
    } else {
      const dueDate = new Date(lastAlbumCreatedAtMs);
      dueDate.setUTCMonth(dueDate.getUTCMonth() + printFrequencyMonths);
      nextPeriodicDueDate = dueDate.toISOString().slice(0, 10);
      needsPeriodicAlbum = dueDate.getTime() <= nowDate.getTime();
    }
  }

  return {
    id: member.id,
    name: member.name || '',
    relation: member.relation || '',
    birthDate,
    avatarBase64: member.avatarBase64 || '',
    notes: member.notes || '',
    printFrequencyMonths,
    lastAlbumCreatedAtMs,
    ageYears,
    ageMonths,
    ageLabel,
    daysUntilBirthday,
    nextBirthdayDate,
    turningAge,
    needsPeriodicAlbum,
    nextPeriodicDueDate,
    createdAtMs: toEpochMs(member.createdAt || member.createdAtMs),
  };
}

export function buildProdigiOrderPayload({
  orderId,
  sku,
  photoIds,
  assetAccessToken,
  baseUrl,
  recipient,
  shippingMethod = 'Budget',
  copies = 1,
}) {
  const safeBase = String(baseUrl || '').replace(/\/+$/, '');
  const safeCopies = Math.max(1, Math.min(20, Math.round(Number(copies || 1))));
  const cleanRecipient = {
    name: String(recipient?.name || '').trim().slice(0, 120),
    email: String(recipient?.email || '').trim().slice(0, 120) || undefined,
    phoneNumber: String(recipient?.phoneNumber || '').trim().slice(0, 40) || undefined,
    address: {
      line1: String(recipient?.address?.line1 || recipient?.line1 || '').trim().slice(0, 160),
      line2: String(recipient?.address?.line2 || recipient?.line2 || '').trim().slice(0, 160) || undefined,
      postalOrZipCode: String(recipient?.address?.postalOrZipCode || recipient?.postalOrZipCode || '').trim().slice(0, 24),
      countryCode: String(recipient?.address?.countryCode || recipient?.countryCode || 'FR').trim().toUpperCase().slice(0, 2) || 'FR',
      townOrCity: String(recipient?.address?.townOrCity || recipient?.townOrCity || '').trim().slice(0, 100),
      stateOrCounty: String(recipient?.address?.stateOrCounty || recipient?.stateOrCounty || '').trim().slice(0, 100) || undefined,
    },
  };

  return {
    merchantReference: `family-album-${orderId}`,
    shippingMethod: ['Budget', 'Standard', 'Express', 'Overnight'].includes(shippingMethod) ? shippingMethod : 'Budget',
    recipient: cleanRecipient,
    items: photoIds.map((photoId, idx) => ({
      merchantReference: `${orderId}-${idx + 1}`,
      sku,
      copies: safeCopies,
      sizing: 'fillPrintArea',
      assets: [
        {
          printArea: 'default',
          url: `${safeBase}/v1/album/print-assets/${encodeURIComponent(orderId)}/${encodeURIComponent(photoId)}?key=${encodeURIComponent(assetAccessToken)}`,
        },
      ],
    })),
    metadata: {
      source: 'family-app-factory',
      orderId,
    },
  };
}

export async function buildCheerzExportZip({ title, photos, readPhotoBuffer }) {
  const zip = new JSZip();
  const safeTitle = sanitizeFileSegment(title || 'Selection_Famille', 'Selection_Famille');
  const sorted = [...photos].sort((a, b) => (a.takenAtMs || 0) - (b.takenAtMs || 0));

  const lines = [
    `ALBUM FAMILIAL — EXPORT PRÊT POUR CHEERZ`,
    `Sélection : ${title || 'Sélection Famille'}`,
    `Date d'export : ${new Date().toLocaleDateString('fr-FR')}`,
    `Nombre de photos : ${sorted.length}`,
    ``,
    `COMMENT IMPRIMER SUR CHEERZ :`,
    `1. Décompressez ce fichier ZIP sur votre téléphone ou ordinateur.`,
    `2. Rendez-vous sur https://www.cheerz.com/fr ou ouvrez l'application Cheerz.`,
    `3. Choisissez votre produit (Album photo, Tirages carrés, Box souvenirs...).`,
    `4. Importez les photos ci-dessous : elles sont déjà numérotées par ordre chronologique !`,
    ``,
    `LISTE DES PHOTOS :`,
  ];

  let added = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    const buf = await readPhotoBuffer(p);
    if (!buf || !buf.length) continue;
    added += 1;
    const seq = String(added).padStart(3, '0');
    const datePart = isValidIsoDate(p.takenDate) ? p.takenDate : 'sans-date';
    const captionPart = p.caption ? `_${sanitizeFileSegment(p.caption, '')}` : '';
    const fileName = `${seq}_${datePart}${captionPart}.jpg`;
    zip.file(fileName, buf);
    lines.push(`${seq}. ${fileName}${p.caption ? ` — ${p.caption}` : ''}`);
  }

  zip.file('LISEZMOI_CHEERZ.txt', `${lines.join('\n')}\n`);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 3 } });
  return { buffer, fileName: `Cheerz_${safeTitle}.zip`, photoCount: added };
}

function createMediaStore() {
  const localDir = (process.env.ALBUM_LOCAL_STORAGE_DIR || '').trim();
  const bucketName = (process.env.ALBUM_STORAGE_BUCKET || DEFAULT_BUCKET_NAME).trim();
  let gcsStorage = null;

  function getBucket() {
    if (!gcsStorage) {
      gcsStorage = new Storage();
    }
    return gcsStorage.bucket(bucketName);
  }

  function localFilePath(objectPath) {
    const resolved = path.resolve(localDir, objectPath);
    const rootResolved = path.resolve(localDir);
    if (!resolved.startsWith(rootResolved + path.sep)) {
      throw new Error('Invalid storage path.');
    }
    return resolved;
  }

  return {
    bucketName,
    isLocal: Boolean(localDir),
    async write(objectPath, buffer, contentType = 'image/jpeg') {
      if (localDir) {
        const dest = localFilePath(objectPath);
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.writeFile(dest, buffer);
        return;
      }
      const file = getBucket().file(objectPath);
      await file.save(buffer, {
        contentType,
        resumable: false,
        metadata: {
          cacheControl: 'private, max-age=3600',
        },
      });
    },
    async read(objectPath) {
      if (localDir) {
        const dest = localFilePath(objectPath);
        try {
          return await fs.promises.readFile(dest);
        } catch (err) {
          if (err.code === 'ENOENT') return null;
          throw err;
        }
      }
      const file = getBucket().file(objectPath);
      try {
        const [data] = await file.download();
        return data;
      } catch (err) {
        if (err.code === 404) return null;
        throw err;
      }
    },
    async remove(objectPath) {
      if (localDir) {
        const dest = localFilePath(objectPath);
        await fs.promises.rm(dest, { force: true }).catch(() => {});
        return;
      }
      await getBucket().file(objectPath).delete({ ignoreNotFound: true }).catch(() => {});
    },
  };
}

function serializeGroup(id, d) {
  return {
    id,
    slug: d.slug || id,
    name: d.name || '',
    emoji: d.emoji || '👪',
    colorHex: d.colorHex || '#0F766E',
    sortOrder: Number(d.sortOrder || 0),
    isDefault: Boolean(d.isDefault),
    createdAtMs: toEpochMs(d.createdAt),
  };
}

function serializePhoto(id, d) {
  return {
    id,
    caption: d.caption || '',
    takenDate: d.takenDate || '',
    takenAtMs: toEpochMs(d.takenAt),
    uploadedBy: d.uploadedBy || '',
    uploadedById: d.uploadedById || '',
    groupIds: Array.isArray(d.groupIds) ? d.groupIds : [],
    memberIds: Array.isArray(d.memberIds) ? d.memberIds : [],
    albumIds: Array.isArray(d.albumIds) ? d.albumIds : [],
    favorite: Boolean(d.favorite),
    commentCount: Number(d.commentCount || 0),
    width: Number(d.width || 0),
    height: Number(d.height || 0),
    sizeBytes: Number(d.sizeBytes || 0),
    createdAtMs: toEpochMs(d.createdAt),
    updatedAtMs: toEpochMs(d.updatedAt),
  };
}

function serializeAlbum(id, d, photoCount = 0, coverPhotoId = '') {
  return {
    id,
    title: d.title || '',
    description: d.description || '',
    kind: d.kind || 'manual',
    periodStart: d.periodStart || '',
    periodEnd: d.periodEnd || '',
    memberId: d.memberId || '',
    groupIds: Array.isArray(d.groupIds) ? d.groupIds : [],
    photoIds: Array.isArray(d.photoIds) ? d.photoIds : [],
    coverPhotoId: coverPhotoId || d.coverPhotoId || '',
    photoCount,
    createdBy: d.createdBy || '',
    createdAtMs: toEpochMs(d.createdAt),
    updatedAtMs: toEpochMs(d.updatedAt),
  };
}

function serializeComment(id, d) {
  return {
    id,
    photoId: d.photoId || '',
    authorName: d.authorName || '',
    authorId: d.authorId || '',
    text: d.text || '',
    createdAtMs: toEpochMs(d.createdAt),
  };
}

function serializeInvite(id, d) {
  return {
    id,
    label: d.label || '',
    guestName: d.guestName || '',
    role: d.role || 'viewer',
    groupIds: Array.isArray(d.groupIds) ? d.groupIds : [],
    revoked: Boolean(d.revoked),
    useCount: Number(d.useCount || 0),
    lastUsedAtMs: toEpochMs(d.lastUsedAt),
    createdBy: d.createdBy || '',
    createdAtMs: toEpochMs(d.createdAt),
  };
}

function serializePrintOrder(id, d) {
  return {
    id,
    albumId: d.albumId || '',
    title: d.title || '',
    provider: d.provider || 'prodigi',
    mode: d.mode || 'demo',
    productId: d.productId || 'prints_10x15',
    sku: d.sku || '',
    copies: Number(d.copies || 1),
    photoCount: Array.isArray(d.photoIds) ? d.photoIds.length : Number(d.photoCount || 0),
    photoIds: Array.isArray(d.photoIds) ? d.photoIds : [],
    status: d.status || 'draft',
    prodigiOrderId: d.prodigiOrderId || '',
    shippingMethod: d.shippingMethod || 'Budget',
    recipient: d.recipient || null,
    estimatedTotalEur: Number(d.estimatedTotalEur || 0),
    currency: d.currency || 'EUR',
    trackingUrl: d.trackingUrl || '',
    message: d.message || '',
    createdBy: d.createdBy || '',
    createdAtMs: toEpochMs(d.createdAt),
    updatedAtMs: toEpochMs(d.updatedAt),
  };
}

export function registerAlbumRoutes(app, { ensureFirebaseAdmin, requireAdmin, getPublicBaseUrl, sha256Hex, ADMIN_EMAIL }) {
  const media = createMediaStore();

  function getProdigiConfig() {
    const apiKey = (process.env.PRODIGI_API_KEY || '').trim();
    const env = String(process.env.PRODIGI_ENV || 'sandbox').trim().toLowerCase() === 'live' ? 'live' : 'sandbox';
    const baseUrl = env === 'live' ? 'https://api.prodigi.com/v4.0' : 'https://api.sandbox.prodigi.com/v4.0';
    return { configured: Boolean(apiKey), apiKey, env, baseUrl };
  }

  async function resolveActorFromToken(rawToken, firestore, adminAuth) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const token = rawToken.trim();
    if (token.length < 16 || token.length > 4096) return null;

    // 1. Check paired devices (Android phones)
    if (token.length <= 256) {
      const tokenHash = sha256Hex(token);
      const devSnap = await firestore.collection('devices').where('tokenHash', '==', tokenHash).limit(1).get();
      if (!devSnap.empty) {
        const doc = devSnap.docs[0];
        const d = doc.data();
        if (d.revoked === true) {
          return { errorStatus: 403, errorMessage: 'Ce téléphone a été révoqué par l’administrateur familial.' };
        }
        const role = ['parent', 'contributor', 'viewer'].includes(d.albumRole) ? d.albumRole : 'parent';
        const allowedGroupIds = Array.isArray(d.albumGroups) && d.albumGroups.length > 0 ? d.albumGroups : null;
        return {
          kind: 'device',
          actorId: `device:${doc.id}`,
          deviceId: doc.id,
          name: d.memberName || d.label || 'Famille',
          ownerId: d.ownerId,
          role,
          allowedGroupIds,
        };
      }

      // 2. Check web invite links
      const invSnap = await firestore.collection('album_invites').where('tokenHash', '==', tokenHash).limit(1).get();
      if (!invSnap.empty) {
        const doc = invSnap.docs[0];
        const inv = doc.data();
        if (inv.revoked === true) {
          return { errorStatus: 403, errorMessage: 'Ce lien d’invitation a été révoqué.' };
        }
        doc.ref.update({
          lastUsedAt: FieldValue.serverTimestamp(),
          useCount: FieldValue.increment(1),
        }).catch(() => {});
        const role = ['parent', 'contributor', 'viewer'].includes(inv.role) ? inv.role : 'viewer';
        const allowedGroupIds = role === 'parent' ? null : (Array.isArray(inv.groupIds) ? inv.groupIds : []);
        return {
          kind: 'invite',
          actorId: `invite:${doc.id}`,
          inviteId: doc.id,
          name: inv.guestName || inv.label || 'Proche',
          ownerId: inv.ownerId,
          role,
          allowedGroupIds,
        };
      }
    }

    // 3. Check Firebase Admin ID token
    if (adminAuth && token.split('.').length === 3) {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        if (decoded.email === ADMIN_EMAIL && decoded.email_verified === true) {
          return {
            kind: 'admin',
            actorId: `admin:${decoded.uid}`,
            uid: decoded.uid,
            name: decoded.name || 'Administrateur',
            ownerId: decoded.uid,
            role: 'parent',
            allowedGroupIds: null,
          };
        }
      } catch {
        // Fall through to unauthorized
      }
    }

    return null;
  }

  async function requireAlbumActor(req, res, next) {
    const { db: firestore, adminAuth } = ensureFirebaseAdmin();
    if (!firestore) {
      return res.status(503).json({ error: 'Les services cloud ne sont pas encore configurés.' });
    }
    const header = req.get('authorization') || '';
    let token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      const cookies = parseCookies(req.get('cookie') || '');
      token = cookies[SESSION_COOKIE_NAME] || '';
    }
    if (!token) {
      return res.status(401).json({ error: 'Accès privé : ouvrez votre lien d’invitation ou associez ce téléphone dans Family Hub.' });
    }

    try {
      const actor = await resolveActorFromToken(token, firestore, adminAuth);
      if (!actor) {
        return res.status(401).json({ error: 'Session expirée ou lien invalide.' });
      }
      if (actor.errorStatus) {
        return res.status(actor.errorStatus).json({ error: actor.errorMessage });
      }
      req.albumActor = actor;
      req.db = firestore;
      next();
    } catch (err) {
      console.error('Album auth error:', err.message);
      return res.status(500).json({ error: 'Impossible de vérifier votre accès pour le moment.' });
    }
  }

  async function ensureDefaultGroups(firestore, ownerId) {
    const snap = await firestore.collection('album_groups').where('ownerId', '==', ownerId).get();
    if (!snap.empty) {
      return snap.docs
        .map((doc) => serializeGroup(doc.id, doc.data()))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }

    const batch = firestore.batch();
    for (const g of DEFAULT_ALBUM_GROUPS) {
      const docId = `${ownerId}_${g.slug}`;
      batch.set(firestore.collection('album_groups').doc(docId), {
        ownerId,
        slug: g.slug,
        name: g.name,
        emoji: g.emoji,
        colorHex: g.colorHex,
        sortOrder: g.sortOrder,
        isDefault: true,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    const fresh = await firestore.collection('album_groups').where('ownerId', '==', ownerId).get();
    return fresh.docs
      .map((doc) => serializeGroup(doc.id, doc.data()))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  async function getVisibleGroups(firestore, actor) {
    const all = await ensureDefaultGroups(firestore, actor.ownerId);
    if (actor.role === 'parent' || actor.allowedGroupIds === null) return all;
    const allowed = new Set(actor.allowedGroupIds);
    return all.filter((g) => allowed.has(g.id) || allowed.has(g.slug));
  }

  function expandAllowedGroupIds(actor, allGroups) {
    if (actor.role === 'parent' || actor.allowedGroupIds === null) return null;
    const allowed = new Set(actor.allowedGroupIds);
    const expanded = new Set(actor.allowedGroupIds);
    for (const g of allGroups) {
      if (allowed.has(g.id) || allowed.has(g.slug)) {
        expanded.add(g.id);
      }
    }
    return [...expanded];
  }

  function actorWithExpandedGroups(actor, allGroups) {
    const expanded = expandAllowedGroupIds(actor, allGroups);
    if (expanded === null) return actor;
    return { ...actor, allowedGroupIds: expanded };
  }

  // --- Session management (Web portal) ---
  app.post('/v1/album/session', async (req, res) => {
    const { db: firestore, adminAuth } = ensureFirebaseAdmin();
    if (!firestore) {
      return res.status(503).json({ error: 'Les services cloud ne sont pas encore configurés.' });
    }
    const token = String(req.body?.token || '').trim();
    if (!token) {
      return res.status(400).json({ error: 'Lien ou jeton d’accès requis.' });
    }
    try {
      const actor = await resolveActorFromToken(token, firestore, adminAuth);
      if (!actor) {
        return res.status(401).json({ error: 'Ce lien d’accès est invalide ou expiré.' });
      }
      if (actor.errorStatus) {
        return res.status(actor.errorStatus).json({ error: actor.errorMessage });
      }
      const cookieParts = [
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
        'HttpOnly',
        'SameSite=Lax',
        'Path=/',
        `Max-Age=${30 * 24 * 60 * 60}`,
      ];
      if (isSecureRequest(req)) cookieParts.push('Secure');
      res.setHeader('Set-Cookie', cookieParts.join('; '));

      const groups = await getVisibleGroups(firestore, actor);
      res.json({
        actor: {
          actorId: actor.actorId,
          kind: actor.kind,
          name: actor.name,
          role: actor.role,
          allowedGroupIds: actor.allowedGroupIds,
        },
        groups,
      });
    } catch (err) {
      console.error('Album session error:', err.message);
      res.status(500).json({ error: 'Impossible de créer la session.' });
    }
  });

  app.post('/v1/album/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  // --- Bootstrap ---
  app.get('/v1/album/bootstrap', requireAlbumActor, async (req, res) => {
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);
      const visibleGroups = actor.allowedGroupIds === null
        ? allGroups
        : allGroups.filter((g) => actor.allowedGroupIds.includes(g.id));

      const [membersSnap, albumsSnap, photosSnap] = await Promise.all([
        req.db.collection('album_members').where('ownerId', '==', ownerId).get(),
        req.db.collection('album_albums').where('ownerId', '==', ownerId).get(),
        req.db.collection('album_photos').where('ownerId', '==', ownerId).get(),
      ]);

      const now = new Date();
      const members = membersSnap.docs
        .map((doc) => enrichMember({ id: doc.id, ...doc.data() }, now))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

      const visiblePhotos = photosSnap.docs
        .map((doc) => serializePhoto(doc.id, doc.data()))
        .filter((p) => canSeeGroups(actor, p.groupIds))
        .sort((a, b) => b.takenAtMs - a.takenAtMs);

      const visiblePhotoIds = new Set(visiblePhotos.map((p) => p.id));

      const albums = albumsSnap.docs
        .map((doc) => {
          const d = doc.data();
          const albumGroupIds = Array.isArray(d.groupIds) ? d.groupIds : [];
          const pIds = (Array.isArray(d.photoIds) ? d.photoIds : []).filter((pid) => visiblePhotoIds.has(pid));
          if (!isParent(actor) && !canSeeGroups(actor, albumGroupIds) && pIds.length === 0) {
            return null;
          }
          const coverId = (d.coverPhotoId && visiblePhotoIds.has(d.coverPhotoId))
            ? d.coverPhotoId
            : (pIds[0] || '');
          return serializeAlbum(doc.id, { ...d, photoIds: pIds }, pIds.length, coverId);
        })
        .filter(Boolean)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

      const birthdayAlerts = members
        .filter((m) => m.daysUntilBirthday !== null && m.daysUntilBirthday <= 30)
        .sort((a, b) => a.daysUntilBirthday - b.daysUntilBirthday);

      const periodicAlbumAlerts = members.filter((m) => m.needsPeriodicAlbum);

      const prodigi = getProdigiConfig();

      res.json({
        actor: {
          actorId: actor.actorId,
          kind: actor.kind,
          name: actor.name,
          role: actor.role,
          allowedGroupIds: actor.allowedGroupIds,
        },
        groups: visibleGroups,
        members,
        albums,
        stats: {
          photoCount: visiblePhotos.length,
          albumCount: albums.length,
          memberCount: members.length,
        },
        birthdayAlerts,
        periodicAlbumAlerts,
        printConfig: {
          prodigiConfigured: prodigi.configured,
          prodigiEnv: prodigi.env,
          cheerzUrl: 'https://www.cheerz.com/fr',
          products: PRINT_PRODUCTS,
        },
      });
    } catch (err) {
      console.error('Album bootstrap error:', err.message);
      res.status(500).json({ error: 'Impossible de charger l’album familial.' });
    }
  });

  // --- Groups CRUD ---
  app.get('/v1/album/groups', requireAlbumActor, async (req, res) => {
    try {
      const groups = await getVisibleGroups(req.db, req.albumActor);
      res.json({ groups });
    } catch (err) {
      console.error('List groups error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les groupes.' });
    }
  });

  app.post('/v1/album/groups', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent créer un groupe.' });
    }
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'Le nom du groupe est requis.' });
    const emoji = String(req.body?.emoji || '👪').trim().slice(0, 12) || '👪';
    const colorHex = isValidHexColor(req.body?.colorHex) ? req.body.colorHex : '#0F766E';
    const slug = sanitizeFileSegment(name.toLowerCase(), 'groupe').replaceAll('_', '-').slice(0, 40);

    try {
      const existing = await ensureDefaultGroups(req.db, req.albumActor.ownerId);
      const ref = req.db.collection('album_groups').doc();
      await ref.set({
        ownerId: req.albumActor.ownerId,
        slug,
        name,
        emoji,
        colorHex,
        sortOrder: existing.length + 1,
        isDefault: false,
        createdAt: FieldValue.serverTimestamp(),
      });
      const saved = await ref.get();
      res.status(201).json({ group: serializeGroup(saved.id, saved.data()) });
    } catch (err) {
      console.error('Create group error:', err.message);
      res.status(500).json({ error: 'Impossible de créer le groupe.' });
    }
  });

  app.patch('/v1/album/groups/:id', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent modifier un groupe.' });
    }
    const groupId = req.params.id;
    if (!isValidId(groupId)) return res.status(400).json({ error: 'Identifiant de groupe invalide.' });
    try {
      const ref = req.db.collection('album_groups').doc(groupId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Groupe introuvable.' });
      }
      const updates = {};
      if (typeof req.body?.name === 'string' && req.body.name.trim()) {
        updates.name = req.body.name.trim().slice(0, 60);
      }
      if (typeof req.body?.emoji === 'string' && req.body.emoji.trim()) {
        updates.emoji = req.body.emoji.trim().slice(0, 12);
      }
      if (isValidHexColor(req.body?.colorHex)) {
        updates.colorHex = req.body.colorHex;
      }
      if (Object.keys(updates).length > 0) {
        await ref.update(updates);
      }
      const fresh = await ref.get();
      res.json({ group: serializeGroup(fresh.id, fresh.data()) });
    } catch (err) {
      console.error('Update group error:', err.message);
      res.status(500).json({ error: 'Impossible de mettre à jour le groupe.' });
    }
  });

  app.delete('/v1/album/groups/:id', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent supprimer un groupe.' });
    }
    const groupId = req.params.id;
    if (!isValidId(groupId)) return res.status(400).json({ error: 'Identifiant de groupe invalide.' });
    try {
      const ref = req.db.collection('album_groups').doc(groupId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Groupe introuvable.' });
      }
      await ref.delete();
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete group error:', err.message);
      res.status(500).json({ error: 'Impossible de supprimer le groupe.' });
    }
  });

  // --- Members CRUD (manual tagging + birthdates) ---
  app.get('/v1/album/members', requireAlbumActor, async (req, res) => {
    try {
      const snap = await req.db.collection('album_members').where('ownerId', '==', req.albumActor.ownerId).get();
      const now = new Date();
      const members = snap.docs
        .map((doc) => enrichMember({ id: doc.id, ...doc.data() }, now))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      res.json({ members });
    } catch (err) {
      console.error('List members error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les membres.' });
    }
  });

  app.post('/v1/album/members', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent gérer les fiches famille.' });
    }
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: 'Le prénom ou nom est requis.' });
    const relation = String(req.body?.relation || '').trim().slice(0, 60);
    const birthDate = isValidIsoDate(req.body?.birthDate) ? req.body.birthDate : '';
    const avatarBase64 = typeof req.body?.avatarBase64 === 'string' ? req.body.avatarBase64.slice(0, 65000) : '';
    const notes = String(req.body?.notes || '').trim().slice(0, 600);
    const printFrequencyMonths = Math.max(0, Math.min(36, Math.round(Number(req.body?.printFrequencyMonths || 0))));

    try {
      const ref = req.db.collection('album_members').doc();
      await ref.set({
        ownerId: req.albumActor.ownerId,
        name,
        relation,
        birthDate,
        avatarBase64,
        notes,
        printFrequencyMonths,
        lastAlbumCreatedAt: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const saved = await ref.get();
      res.status(201).json({ member: enrichMember({ id: saved.id, ...saved.data() }) });
    } catch (err) {
      console.error('Create member error:', err.message);
      res.status(500).json({ error: 'Impossible de créer la fiche membre.' });
    }
  });

  app.patch('/v1/album/members/:id', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent modifier une fiche membre.' });
    }
    const memberId = req.params.id;
    if (!isValidId(memberId)) return res.status(400).json({ error: 'Identifiant membre invalide.' });
    try {
      const ref = req.db.collection('album_members').doc(memberId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Membre introuvable.' });
      }
      const updates = { updatedAt: FieldValue.serverTimestamp() };
      if (typeof req.body?.name === 'string' && req.body.name.trim()) {
        updates.name = req.body.name.trim().slice(0, 80);
      }
      if (typeof req.body?.relation === 'string') {
        updates.relation = req.body.relation.trim().slice(0, 60);
      }
      if (typeof req.body?.birthDate === 'string') {
        updates.birthDate = isValidIsoDate(req.body.birthDate) ? req.body.birthDate : '';
      }
      if (typeof req.body?.avatarBase64 === 'string') {
        updates.avatarBase64 = req.body.avatarBase64.slice(0, 65000);
      }
      if (typeof req.body?.notes === 'string') {
        updates.notes = req.body.notes.trim().slice(0, 600);
      }
      if (req.body?.printFrequencyMonths !== undefined) {
        updates.printFrequencyMonths = Math.max(0, Math.min(36, Math.round(Number(req.body.printFrequencyMonths || 0))));
      }
      await ref.update(updates);
      const fresh = await ref.get();
      res.json({ member: enrichMember({ id: fresh.id, ...fresh.data() }) });
    } catch (err) {
      console.error('Update member error:', err.message);
      res.status(500).json({ error: 'Impossible de mettre à jour la fiche membre.' });
    }
  });

  app.delete('/v1/album/members/:id', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent supprimer une fiche membre.' });
    }
    const memberId = req.params.id;
    if (!isValidId(memberId)) return res.status(400).json({ error: 'Identifiant membre invalide.' });
    try {
      const ref = req.db.collection('album_members').doc(memberId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Membre introuvable.' });
      }
      await ref.delete();
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete member error:', err.message);
      res.status(500).json({ error: 'Impossible de supprimer la fiche membre.' });
    }
  });

  // --- Photos CRUD & media streaming ---
  app.get('/v1/album/photos', requireAlbumActor, async (req, res) => {
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const groupIdFilter = String(req.query?.groupId || '').trim();
      const albumIdFilter = String(req.query?.albumId || '').trim();
      const memberIdFilter = String(req.query?.memberId || '').trim();
      const fromFilter = isValidIsoDate(req.query?.from) ? req.query.from : '';
      const toFilter = isValidIsoDate(req.query?.to) ? req.query.to : '';
      const favoriteOnly = String(req.query?.favorite || '') === 'true';

      let albumPhotoIdSet = null;
      if (albumIdFilter && isValidId(albumIdFilter)) {
        const albumSnap = await req.db.collection('album_albums').doc(albumIdFilter).get();
        if (!albumSnap.exists || albumSnap.data().ownerId !== ownerId) {
          return res.json({ photos: [] });
        }
        albumPhotoIdSet = new Set(Array.isArray(albumSnap.data().photoIds) ? albumSnap.data().photoIds : []);
      }

      const snap = await req.db.collection('album_photos').where('ownerId', '==', ownerId).get();
      const photos = snap.docs
        .map((doc) => serializePhoto(doc.id, doc.data()))
        .filter((p) => {
          if (!canSeeGroups(actor, p.groupIds)) return false;
          if (groupIdFilter && !p.groupIds.includes(groupIdFilter)) return false;
          if (memberIdFilter && !p.memberIds.includes(memberIdFilter)) return false;
          if (albumPhotoIdSet && !albumPhotoIdSet.has(p.id) && !p.albumIds.includes(albumIdFilter)) return false;
          if (favoriteOnly && !p.favorite) return false;
          if (fromFilter && p.takenDate && p.takenDate < fromFilter) return false;
          if (toFilter && p.takenDate && p.takenDate > toFilter) return false;
          return true;
        })
        .sort((a, b) => b.takenAtMs - a.takenAtMs || b.createdAtMs - a.createdAtMs);

      res.json({ photos });
    } catch (err) {
      console.error('List photos error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les photos.' });
    }
  });

  app.post('/v1/album/photos', requireAlbumActor, async (req, res) => {
    if (!canContribute(req.albumActor)) {
      return res.status(403).json({ error: 'Votre accès est en lecture seule : vous ne pouvez pas ajouter de photos.' });
    }

    const originalBuf = decodeBase64Payload(req.body?.imageBase64, MAX_ORIGINAL_BYTES);
    if (!originalBuf) {
      return res.status(400).json({ error: 'Photo invalide ou trop volumineuse (max 12 Mo).' });
    }
    const thumbBuf = decodeBase64Payload(req.body?.thumbBase64, MAX_THUMB_BYTES) || originalBuf.subarray(0, Math.min(originalBuf.length, MAX_THUMB_BYTES));

    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      let groupIds = safeStringArray(req.body?.groupIds, 30, 128);
      if (actor.allowedGroupIds !== null) {
        const allowed = new Set(actor.allowedGroupIds);
        groupIds = groupIds.filter((gid) => allowed.has(gid));
      }
      if (groupIds.length === 0) {
        if (actor.allowedGroupIds !== null && actor.allowedGroupIds.length > 0) {
          groupIds = [actor.allowedGroupIds[0]];
        } else {
          const defaultGroup = allGroups.find((g) => g.slug === 'famille-proche') || allGroups[0];
          groupIds = defaultGroup ? [defaultGroup.id] : [];
        }
      }

      const memberIds = safeStringArray(req.body?.memberIds, 30, 128);
      const albumIds = safeStringArray(req.body?.albumIds, 20, 128);
      const caption = String(req.body?.caption || '').trim().slice(0, 500);
      const takenDate = isValidIsoDate(req.body?.takenDate) ? req.body.takenDate : todayIsoDate();
      const takenAtMs = parseIsoDateToMs(takenDate);
      const width = Math.max(0, Math.min(20000, Math.round(Number(req.body?.width || 0))));
      const height = Math.max(0, Math.min(20000, Math.round(Number(req.body?.height || 0))));
      const favorite = req.body?.favorite === true;

      const photoRef = req.db.collection('album_photos').doc();
      const photoId = photoRef.id;
      const originalPath = `photos/${ownerId}/${photoId}/original.jpg`;
      const thumbPath = `photos/${ownerId}/${photoId}/thumb.jpg`;

      await Promise.all([
        media.write(originalPath, originalBuf, 'image/jpeg'),
        media.write(thumbPath, thumbBuf, 'image/jpeg'),
      ]);

      const batch = req.db.batch();
      batch.set(photoRef, {
        ownerId,
        storagePath: originalPath,
        thumbPath,
        caption,
        takenDate,
        takenAt: Timestamp.fromMillis(takenAtMs),
        uploadedBy: actor.name,
        uploadedById: actor.actorId,
        groupIds,
        memberIds,
        albumIds,
        favorite,
        commentCount: 0,
        width,
        height,
        sizeBytes: originalBuf.length,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      for (const albumId of albumIds) {
        if (!isValidId(albumId)) continue;
        const aRef = req.db.collection('album_albums').doc(albumId);
        const aSnap = await aRef.get();
        if (aSnap.exists && aSnap.data().ownerId === ownerId) {
          const existingIds = Array.isArray(aSnap.data().photoIds) ? aSnap.data().photoIds : [];
          if (!existingIds.includes(photoId)) {
            batch.update(aRef, {
              photoIds: [...existingIds, photoId],
              coverPhotoId: aSnap.data().coverPhotoId || photoId,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
      }

      await batch.commit();
      const saved = await photoRef.get();
      res.status(201).json({ photo: serializePhoto(saved.id, saved.data()) });
    } catch (err) {
      console.error('Upload photo error:', err.message);
      res.status(500).json({ error: 'Impossible d’enregistrer la photo.' });
    }
  });

  app.patch('/v1/album/photos/:id', requireAlbumActor, async (req, res) => {
    const photoId = req.params.id;
    if (!isValidId(photoId)) return res.status(400).json({ error: 'Identifiant photo invalide.' });
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const ref = req.db.collection('album_photos').doc(photoId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Photo introuvable.' });
      }
      const current = snap.data();
      if (!canSeeGroups(actor, current.groupIds)) {
        return res.status(403).json({ error: 'Accès refusé à cette photo.' });
      }
      const canEdit = isParent(actor) || current.uploadedById === actor.actorId;
      if (!canEdit) {
        return res.status(403).json({ error: 'Seuls les parents ou l’auteur peuvent modifier cette photo.' });
      }

      const updates = { updatedAt: FieldValue.serverTimestamp() };
      if (typeof req.body?.caption === 'string') {
        updates.caption = req.body.caption.trim().slice(0, 500);
      }
      if (isValidIsoDate(req.body?.takenDate)) {
        updates.takenDate = req.body.takenDate;
        updates.takenAt = Timestamp.fromMillis(parseIsoDateToMs(req.body.takenDate));
      }
      if (Array.isArray(req.body?.groupIds)) {
        let nextGroups = safeStringArray(req.body.groupIds, 30, 128);
        if (actor.allowedGroupIds !== null) {
          const allowed = new Set(actor.allowedGroupIds);
          nextGroups = nextGroups.filter((gid) => allowed.has(gid));
        }
        if (nextGroups.length > 0) updates.groupIds = nextGroups;
      }
      if (Array.isArray(req.body?.memberIds)) {
        updates.memberIds = safeStringArray(req.body.memberIds, 30, 128);
      }
      if (Array.isArray(req.body?.albumIds)) {
        updates.albumIds = safeStringArray(req.body.albumIds, 20, 128);
      }
      if (typeof req.body?.favorite === 'boolean') {
        updates.favorite = req.body.favorite;
      }

      await ref.update(updates);
      const fresh = await ref.get();
      res.json({ photo: serializePhoto(fresh.id, fresh.data()) });
    } catch (err) {
      console.error('Update photo error:', err.message);
      res.status(500).json({ error: 'Impossible de modifier la photo.' });
    }
  });

  app.delete('/v1/album/photos/:id', requireAlbumActor, async (req, res) => {
    const photoId = req.params.id;
    if (!isValidId(photoId)) return res.status(400).json({ error: 'Identifiant photo invalide.' });
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const ref = req.db.collection('album_photos').doc(photoId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Photo introuvable.' });
      }
      const data = snap.data();
      if (!canSeeGroups(actor, data.groupIds)) {
        return res.status(403).json({ error: 'Accès refusé à cette photo.' });
      }
      if (!isParent(actor) && data.uploadedById !== actor.actorId) {
        return res.status(403).json({ error: 'Seuls les parents ou l’auteur peuvent supprimer cette photo.' });
      }

      const [commentsSnap, albumsSnap] = await Promise.all([
        req.db.collection('album_comments').where('ownerId', '==', ownerId).get(),
        req.db.collection('album_albums').where('ownerId', '==', ownerId).get(),
      ]);

      const batch = req.db.batch();
      batch.delete(ref);
      for (const c of commentsSnap.docs) {
        if (c.data().photoId === photoId) batch.delete(c.ref);
      }
      for (const a of albumsSnap.docs) {
        const pIds = Array.isArray(a.data().photoIds) ? a.data().photoIds : [];
        if (pIds.includes(photoId)) {
          const filtered = pIds.filter((x) => x !== photoId);
          batch.update(a.ref, {
            photoIds: filtered,
            coverPhotoId: a.data().coverPhotoId === photoId ? (filtered[0] || '') : (a.data().coverPhotoId || ''),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }
      await batch.commit();

      await Promise.all([
        media.remove(data.storagePath || `photos/${ownerId}/${photoId}/original.jpg`),
        media.remove(data.thumbPath || `photos/${ownerId}/${photoId}/thumb.jpg`),
      ]);

      res.json({ ok: true });
    } catch (err) {
      console.error('Delete photo error:', err.message);
      res.status(500).json({ error: 'Impossible de supprimer la photo.' });
    }
  });

  async function servePhotoVariant(req, res, variant) {
    const photoId = req.params.id;
    if (!isValidId(photoId)) return res.status(400).json({ error: 'Identifiant photo invalide.' });
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const snap = await req.db.collection('album_photos').doc(photoId).get();
      if (!snap.exists || snap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Photo introuvable.' });
      }
      const d = snap.data();
      if (!canSeeGroups(actor, d.groupIds)) {
        return res.status(403).json({ error: 'Accès refusé à cette photo.' });
      }
      const objectPath = variant === 'thumb'
        ? (d.thumbPath || `photos/${ownerId}/${photoId}/thumb.jpg`)
        : (d.storagePath || `photos/${ownerId}/${photoId}/original.jpg`);

      let buf = await media.read(objectPath);
      if (!buf && variant === 'thumb') {
        buf = await media.read(d.storagePath || `photos/${ownerId}/${photoId}/original.jpg`);
      }
      if (!buf) {
        return res.status(404).json({ error: 'Fichier image introuvable.' });
      }

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (variant === 'download') {
        const datePart = isValidIsoDate(d.takenDate) ? d.takenDate : 'photo';
        const fileName = `AlbumFamilial_${datePart}_${photoId.slice(0, 8)}.jpg`;
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Cache-Control', 'no-store');
      } else {
        res.setHeader('Cache-Control', 'private, max-age=3600');
      }
      res.send(buf);
    } catch (err) {
      console.error('Serve photo error:', err.message);
      res.status(500).json({ error: 'Impossible de charger l’image.' });
    }
  }

  app.get('/v1/album/photos/:id/thumb', requireAlbumActor, (req, res) => servePhotoVariant(req, res, 'thumb'));
  app.get('/v1/album/photos/:id/original', requireAlbumActor, (req, res) => servePhotoVariant(req, res, 'original'));
  app.get('/v1/album/photos/:id/download', requireAlbumActor, (req, res) => servePhotoVariant(req, res, 'download'));

  // --- Bulk ZIP export (Cheerz & Downloads) ---
  app.post('/v1/album/export-zip', requireAlbumActor, async (req, res) => {
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      let targetPhotoIds = safeStringArray(req.body?.photoIds, MAX_ZIP_PHOTOS, 128);
      let title = String(req.body?.title || '').trim().slice(0, 80);

      if (req.body?.albumId && isValidId(req.body.albumId)) {
        const albumSnap = await req.db.collection('album_albums').doc(req.body.albumId).get();
        if (albumSnap.exists && albumSnap.data().ownerId === ownerId) {
          title = title || albumSnap.data().title || 'Album';
          if (targetPhotoIds.length === 0) {
            targetPhotoIds = safeStringArray(albumSnap.data().photoIds, MAX_ZIP_PHOTOS, 128);
          }
        }
      }

      if (targetPhotoIds.length === 0) {
        return res.status(400).json({ error: 'Sélectionnez au moins une photo à exporter.' });
      }

      const snap = await req.db.collection('album_photos').where('ownerId', '==', ownerId).get();
      const targetSet = new Set(targetPhotoIds);
      const photos = snap.docs
        .filter((doc) => targetSet.has(doc.id))
        .map((doc) => ({ id: doc.id, ...doc.data(), takenAtMs: toEpochMs(doc.data().takenAt) }))
        .filter((p) => canSeeGroups(actor, p.groupIds));

      if (photos.length === 0) {
        return res.status(404).json({ error: 'Aucune photo accessible trouvée pour cet export.' });
      }

      const result = await buildCheerzExportZip({
        title: title || 'Selection_Famille',
        photos,
        readPhotoBuffer: (p) => media.read(p.storagePath || `photos/${ownerId}/${p.id}/original.jpg`),
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(result.buffer);
    } catch (err) {
      console.error('Export ZIP error:', err.message);
      res.status(500).json({ error: 'Impossible de générer l’archive ZIP.' });
    }
  });

  // --- Comments ---
  app.get('/v1/album/photos/:id/comments', requireAlbumActor, async (req, res) => {
    const photoId = req.params.id;
    if (!isValidId(photoId)) return res.status(400).json({ error: 'Identifiant photo invalide.' });
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const photoSnap = await req.db.collection('album_photos').doc(photoId).get();
      if (!photoSnap.exists || photoSnap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Photo introuvable.' });
      }
      if (!canSeeGroups(actor, photoSnap.data().groupIds)) {
        return res.status(403).json({ error: 'Accès refusé à cette photo.' });
      }

      const snap = await req.db.collection('album_comments').where('ownerId', '==', ownerId).get();
      const comments = snap.docs
        .filter((doc) => doc.data().photoId === photoId)
        .map((doc) => serializeComment(doc.id, doc.data()))
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      res.json({ comments });
    } catch (err) {
      console.error('List comments error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les commentaires.' });
    }
  });

  app.post('/v1/album/photos/:id/comments', requireAlbumActor, async (req, res) => {
    const photoId = req.params.id;
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    if (!isValidId(photoId) || !text) {
      return res.status(400).json({ error: 'Le commentaire ne peut pas être vide.' });
    }
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const photoRef = req.db.collection('album_photos').doc(photoId);
      const photoSnap = await photoRef.get();
      if (!photoSnap.exists || photoSnap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Photo introuvable.' });
      }
      if (!canSeeGroups(actor, photoSnap.data().groupIds)) {
        return res.status(403).json({ error: 'Accès refusé à cette photo.' });
      }

      const commentRef = req.db.collection('album_comments').doc();
      const batch = req.db.batch();
      batch.set(commentRef, {
        ownerId,
        photoId,
        authorName: actor.name,
        authorId: actor.actorId,
        text,
        createdAt: FieldValue.serverTimestamp(),
      });
      batch.update(photoRef, {
        commentCount: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      });
      await batch.commit();

      const saved = await commentRef.get();
      res.status(201).json({ comment: serializeComment(saved.id, saved.data()) });
    } catch (err) {
      console.error('Create comment error:', err.message);
      res.status(500).json({ error: 'Impossible d’ajouter le commentaire.' });
    }
  });

  app.delete('/v1/album/photos/:id/comments/:commentId', requireAlbumActor, async (req, res) => {
    const photoId = req.params.id;
    const commentId = req.params.commentId;
    if (!isValidId(photoId) || !isValidId(commentId)) {
      return res.status(400).json({ error: 'Identifiant invalide.' });
    }
    try {
      const ownerId = req.albumActor.ownerId;
      const commentRef = req.db.collection('album_comments').doc(commentId);
      const snap = await commentRef.get();
      if (!snap.exists || snap.data().ownerId !== ownerId || snap.data().photoId !== photoId) {
        return res.status(404).json({ error: 'Commentaire introuvable.' });
      }
      if (!isParent(req.albumActor) && snap.data().authorId !== req.albumActor.actorId) {
        return res.status(403).json({ error: 'Seuls les parents ou l’auteur peuvent supprimer ce commentaire.' });
      }
      const photoRef = req.db.collection('album_photos').doc(photoId);
      const photoSnap = await photoRef.get();
      const batch = req.db.batch();
      batch.delete(commentRef);
      if (photoSnap.exists) {
        const nextCount = Math.max(0, Number(photoSnap.data().commentCount || 1) - 1);
        batch.update(photoRef, { commentCount: nextCount, updatedAt: FieldValue.serverTimestamp() });
      }
      await batch.commit();
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete comment error:', err.message);
      res.status(500).json({ error: 'Impossible de supprimer le commentaire.' });
    }
  });

  // --- Albums CRUD (manual, period, birthday, child periodic) ---
  app.get('/v1/album/albums', requireAlbumActor, async (req, res) => {
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const [albumsSnap, photosSnap] = await Promise.all([
        req.db.collection('album_albums').where('ownerId', '==', ownerId).get(),
        req.db.collection('album_photos').where('ownerId', '==', ownerId).get(),
      ]);

      const visiblePhotoIds = new Set(
        photosSnap.docs
          .filter((doc) => canSeeGroups(actor, doc.data().groupIds))
          .map((doc) => doc.id)
      );

      const albums = albumsSnap.docs
        .map((doc) => {
          const d = doc.data();
          const pIds = (Array.isArray(d.photoIds) ? d.photoIds : []).filter((pid) => visiblePhotoIds.has(pid));
          if (!isParent(actor) && !canSeeGroups(actor, d.groupIds) && pIds.length === 0) return null;
          const coverId = (d.coverPhotoId && visiblePhotoIds.has(d.coverPhotoId)) ? d.coverPhotoId : (pIds[0] || '');
          return serializeAlbum(doc.id, { ...d, photoIds: pIds }, pIds.length, coverId);
        })
        .filter(Boolean)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

      res.json({ albums });
    } catch (err) {
      console.error('List albums error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les albums.' });
    }
  });

  app.post('/v1/album/albums', requireAlbumActor, async (req, res) => {
    if (!canContribute(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents ou contributeurs peuvent créer un album.' });
    }
    try {
      const ownerId = req.albumActor.ownerId;
      const allGroups = await ensureDefaultGroups(req.db, ownerId);
      const actor = actorWithExpandedGroups(req.albumActor, allGroups);

      const autoMode = ['manual', 'period', 'birthday', 'child_periodic'].includes(req.body?.autoMode)
        ? req.body.autoMode
        : 'manual';
      let title = String(req.body?.title || '').trim().slice(0, 100);
      const description = String(req.body?.description || '').trim().slice(0, 400);
      let periodStart = isValidIsoDate(req.body?.periodStart) ? req.body.periodStart : '';
      let periodEnd = isValidIsoDate(req.body?.periodEnd) ? req.body.periodEnd : '';
      const memberId = isValidId(req.body?.memberId) ? req.body.memberId : '';
      let groupIds = safeStringArray(req.body?.groupIds, 30, 128);
      let photoIds = safeStringArray(req.body?.photoIds, 500, 128);

      if (actor.allowedGroupIds !== null) {
        const allowed = new Set(actor.allowedGroupIds);
        groupIds = groupIds.filter((gid) => allowed.has(gid));
      }
      if (groupIds.length === 0) {
        groupIds = actor.allowedGroupIds !== null
          ? actor.allowedGroupIds.slice(0, 1)
          : allGroups.map((g) => g.id);
      }

      let memberDoc = null;
      let memberRef = null;
      if (memberId && (autoMode === 'birthday' || autoMode === 'child_periodic')) {
        memberRef = req.db.collection('album_members').doc(memberId);
        const mSnap = await memberRef.get();
        if (mSnap.exists && mSnap.data().ownerId === ownerId) {
          memberDoc = enrichMember({ id: mSnap.id, ...mSnap.data() });
        }
      }

      if (autoMode !== 'manual') {
        const photosSnap = await req.db.collection('album_photos').where('ownerId', '==', ownerId).get();
        const visible = photosSnap.docs
          .map((doc) => ({ id: doc.id, ...doc.data(), takenAtMs: toEpochMs(doc.data().takenAt) }))
          .filter((p) => canSeeGroups(actor, p.groupIds));

        const today = todayIsoDate();
        if (autoMode === 'period') {
          if (!periodStart && !periodEnd) {
            periodStart = subtractMonthsIso(today, 3);
            periodEnd = today;
          }
          const matched = visible.filter((p) => {
            if (periodStart && (!p.takenDate || p.takenDate < periodStart)) return false;
            if (periodEnd && (!p.takenDate || p.takenDate > periodEnd)) return false;
            if (memberId && !(Array.isArray(p.memberIds) && p.memberIds.includes(memberId))) return false;
            return true;
          }).sort((a, b) => a.takenAtMs - b.takenAtMs);
          photoIds = matched.map((p) => p.id);
          if (!title) title = `Période ${periodStart || '...'} → ${periodEnd || '...'}`;
        } else if (autoMode === 'birthday') {
          periodEnd = periodEnd || today;
          periodStart = periodStart || subtractMonthsIso(periodEnd, 12);
          const matched = visible.filter((p) => {
            if (memberId && !(Array.isArray(p.memberIds) && p.memberIds.includes(memberId))) return false;
            if (periodStart && (!p.takenDate || p.takenDate < periodStart)) return false;
            if (periodEnd && (!p.takenDate || p.takenDate > periodEnd)) return false;
            return true;
          }).sort((a, b) => a.takenAtMs - b.takenAtMs);
          photoIds = matched.map((p) => p.id);
          if (!title && memberDoc) {
            const ageText = memberDoc.turningAge !== null ? `${memberDoc.turningAge} an${memberDoc.turningAge > 1 ? 's' : ''}` : 'Anniversaire';
            title = `Anniversaire de ${memberDoc.name} — ${ageText}`;
          }
        } else if (autoMode === 'child_periodic') {
          const months = memberDoc?.printFrequencyMonths || 3;
          periodEnd = periodEnd || today;
          if (!periodStart) {
            if (memberDoc?.lastAlbumCreatedAtMs) {
              periodStart = new Date(memberDoc.lastAlbumCreatedAtMs).toISOString().slice(0, 10);
            } else {
              periodStart = subtractMonthsIso(periodEnd, months);
            }
          }
          const matched = visible.filter((p) => {
            if (memberId && !(Array.isArray(p.memberIds) && p.memberIds.includes(memberId))) return false;
            if (periodStart && (!p.takenDate || p.takenDate < periodStart)) return false;
            if (periodEnd && (!p.takenDate || p.takenDate > periodEnd)) return false;
            return true;
          }).sort((a, b) => a.takenAtMs - b.takenAtMs);
          photoIds = matched.map((p) => p.id);
          if (!title && memberDoc) {
            title = `Album ${memberDoc.name} (${periodStart} → ${periodEnd})`;
          }
        }
      }

      if (!title) {
        return res.status(400).json({ error: 'Le titre de l’album est requis.' });
      }

      const albumRef = req.db.collection('album_albums').doc();
      const batch = req.db.batch();
      batch.set(albumRef, {
        ownerId,
        title,
        description,
        kind: autoMode,
        periodStart,
        periodEnd,
        memberId,
        groupIds,
        photoIds,
        coverPhotoId: photoIds[0] || '',
        createdBy: actor.name,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      if (memberRef && memberDoc && (autoMode === 'child_periodic' || autoMode === 'birthday')) {
        batch.update(memberRef, {
          lastAlbumCreatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      await batch.commit();

      const saved = await albumRef.get();
      res.status(201).json({
        album: serializeAlbum(saved.id, saved.data(), photoIds.length, photoIds[0] || ''),
      });
    } catch (err) {
      console.error('Create album error:', err.message);
      res.status(500).json({ error: 'Impossible de créer l’album.' });
    }
  });

  app.patch('/v1/album/albums/:id', requireAlbumActor, async (req, res) => {
    if (!canContribute(req.albumActor)) {
      return res.status(403).json({ error: 'Accès en lecture seule.' });
    }
    const albumId = req.params.id;
    if (!isValidId(albumId)) return res.status(400).json({ error: 'Identifiant album invalide.' });
    try {
      const ownerId = req.albumActor.ownerId;
      const ref = req.db.collection('album_albums').doc(albumId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== ownerId) {
        return res.status(404).json({ error: 'Album introuvable.' });
      }
      const current = snap.data();
      const updates = { updatedAt: FieldValue.serverTimestamp() };
      if (typeof req.body?.title === 'string' && req.body.title.trim()) {
        updates.title = req.body.title.trim().slice(0, 100);
      }
      if (typeof req.body?.description === 'string') {
        updates.description = req.body.description.trim().slice(0, 400);
      }
      if (Array.isArray(req.body?.groupIds)) {
        updates.groupIds = safeStringArray(req.body.groupIds, 30, 128);
      }
      if (Array.isArray(req.body?.photoIds)) {
        updates.photoIds = safeStringArray(req.body.photoIds, 500, 128);
      }
      if (Array.isArray(req.body?.addPhotoIds)) {
        const existing = Array.isArray(current.photoIds) ? current.photoIds : [];
        updates.photoIds = safeStringArray([...existing, ...req.body.addPhotoIds], 500, 128);
      }
      if (Array.isArray(req.body?.removePhotoIds)) {
        const removeSet = new Set(safeStringArray(req.body.removePhotoIds, 500, 128));
        const base = updates.photoIds || (Array.isArray(current.photoIds) ? current.photoIds : []);
        updates.photoIds = base.filter((pid) => !removeSet.has(pid));
      }
      if (typeof req.body?.coverPhotoId === 'string') {
        updates.coverPhotoId = isValidId(req.body.coverPhotoId) ? req.body.coverPhotoId : '';
      } else if (updates.photoIds && !updates.photoIds.includes(current.coverPhotoId)) {
        updates.coverPhotoId = updates.photoIds[0] || '';
      }

      await ref.update(updates);
      const fresh = await ref.get();
      const pIds = Array.isArray(fresh.data().photoIds) ? fresh.data().photoIds : [];
      res.json({ album: serializeAlbum(fresh.id, fresh.data(), pIds.length, fresh.data().coverPhotoId || pIds[0] || '') });
    } catch (err) {
      console.error('Update album error:', err.message);
      res.status(500).json({ error: 'Impossible de mettre à jour l’album.' });
    }
  });

  app.delete('/v1/album/albums/:id', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent supprimer un album.' });
    }
    const albumId = req.params.id;
    if (!isValidId(albumId)) return res.status(400).json({ error: 'Identifiant album invalide.' });
    try {
      const ref = req.db.collection('album_albums').doc(albumId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Album introuvable.' });
      }
      await ref.delete();
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete album error:', err.message);
      res.status(500).json({ error: 'Impossible de supprimer l’album.' });
    }
  });

  // --- Web Invites (Parents + Admin Console) ---
  async function listInvitesForOwner(firestore, ownerId) {
    const snap = await firestore.collection('album_invites').where('ownerId', '==', ownerId).get();
    return snap.docs
      .map((doc) => serializeInvite(doc.id, doc.data()))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  async function createInviteForOwner(req, firestore, ownerId, createdBy) {
    const label = String(req.body?.label || '').trim().slice(0, 80);
    const guestName = String(req.body?.guestName || label || 'Proche').trim().slice(0, 80);
    const role = ['parent', 'contributor', 'viewer'].includes(req.body?.role) ? req.body.role : 'viewer';
    const allGroups = await ensureDefaultGroups(firestore, ownerId);
    let groupIds = safeStringArray(req.body?.groupIds, 30, 128);
    if (groupIds.length === 0) {
      const defaultG = allGroups.find((g) => g.slug === 'famille-proche') || allGroups[0];
      groupIds = defaultG ? [defaultG.id] : [];
    }
    if (!label) {
      return { errorStatus: 400, error: 'Le nom de l’invitation est requis.' };
    }

    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const ref = await firestore.collection('album_invites').add({
      ownerId,
      label,
      guestName,
      role,
      groupIds: role === 'parent' ? allGroups.map((g) => g.id) : groupIds,
      tokenHash,
      revoked: false,
      useCount: 0,
      lastUsedAt: null,
      createdBy,
      createdAt: FieldValue.serverTimestamp(),
    });

    const baseUrl = getPublicBaseUrl(req);
    const inviteUrl = `${baseUrl}/album#token=${encodeURIComponent(rawToken)}`;
    const qrDataUrl = await QRCode.toDataURL(inviteUrl, { width: 260, margin: 2 });
    const saved = await ref.get();
    return {
      invite: serializeInvite(saved.id, saved.data()),
      inviteUrl,
      qrDataUrl,
    };
  }

  app.get('/v1/album/invites', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent gérer les invitations.' });
    }
    try {
      res.json({ invites: await listInvitesForOwner(req.db, req.albumActor.ownerId) });
    } catch (err) {
      console.error('List invites error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les invitations.' });
    }
  });

  app.post('/v1/album/invites', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent créer une invitation.' });
    }
    try {
      const out = await createInviteForOwner(req, req.db, req.albumActor.ownerId, req.albumActor.name);
      if (out.errorStatus) return res.status(out.errorStatus).json({ error: out.error });
      res.status(201).json(out);
    } catch (err) {
      console.error('Create invite error:', err.message);
      res.status(500).json({ error: 'Impossible de créer l’invitation.' });
    }
  });

  app.post('/v1/album/invites/:id/revoke', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent révoquer une invitation.' });
    }
    const inviteId = req.params.id;
    if (!isValidId(inviteId)) return res.status(400).json({ error: 'Identifiant invalide.' });
    try {
      const ref = req.db.collection('album_invites').doc(inviteId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Invitation introuvable.' });
      }
      await ref.update({ revoked: true });
      res.json({ ok: true, id: inviteId });
    } catch (err) {
      console.error('Revoke invite error:', err.message);
      res.status(500).json({ error: 'Impossible de révoquer l’invitation.' });
    }
  });

  // --- Admin Console routes for devices & invites ---
  app.patch('/api/admin/devices/:id', requireAdmin, async (req, res) => {
    const deviceId = req.params.id;
    if (!isValidId(deviceId)) return res.status(400).json({ error: 'Identifiant appareil invalide.' });
    try {
      const ref = req.db.collection('devices').doc(deviceId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.adminUser.uid) {
        return res.status(404).json({ error: 'Téléphone introuvable.' });
      }
      const updates = {};
      if (['parent', 'contributor', 'viewer'].includes(req.body?.albumRole)) {
        updates.albumRole = req.body.albumRole;
      }
      if (Array.isArray(req.body?.albumGroups)) {
        updates.albumGroups = safeStringArray(req.body.albumGroups, 30, 128);
      }
      if (Object.keys(updates).length > 0) {
        await ref.update(updates);
      }
      res.json({ ok: true, deviceId, updates });
    } catch (err) {
      console.error('Update device album settings error:', err.message);
      res.status(500).json({ error: 'Impossible de mettre à jour ce téléphone.' });
    }
  });

  app.get('/api/admin/album/groups', requireAdmin, async (req, res) => {
    try {
      res.json({ groups: await ensureDefaultGroups(req.db, req.adminUser.uid) });
    } catch (err) {
      console.error('Admin list album groups error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les groupes.' });
    }
  });

  app.get('/api/admin/album/invites', requireAdmin, async (req, res) => {
    try {
      res.json({ invites: await listInvitesForOwner(req.db, req.adminUser.uid) });
    } catch (err) {
      console.error('Admin list invites error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les invitations.' });
    }
  });

  app.post('/api/admin/album/invites', requireAdmin, async (req, res) => {
    try {
      const out = await createInviteForOwner(req, req.db, req.adminUser.uid, req.adminUser.name || 'Admin');
      if (out.errorStatus) return res.status(out.errorStatus).json({ error: out.error });
      res.status(201).json(out);
    } catch (err) {
      console.error('Admin create invite error:', err.message);
      res.status(500).json({ error: 'Impossible de créer l’invitation.' });
    }
  });

  app.post('/api/admin/album/invites/:id/revoke', requireAdmin, async (req, res) => {
    const inviteId = req.params.id;
    if (!isValidId(inviteId)) return res.status(400).json({ error: 'Identifiant invalide.' });
    try {
      const ref = req.db.collection('album_invites').doc(inviteId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.adminUser.uid) {
        return res.status(404).json({ error: 'Invitation introuvable.' });
      }
      await ref.update({ revoked: true });
      res.json({ ok: true, id: inviteId });
    } catch (err) {
      console.error('Admin revoke invite error:', err.message);
      res.status(500).json({ error: 'Impossible de révoquer l’invitation.' });
    }
  });

  // --- Print Orders (Prodigi API v4 + Cheerz export tracking) ---
  app.get('/v1/album/print-orders', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent consulter les commandes d’impression.' });
    }
    try {
      const snap = await req.db.collection('album_print_orders').where('ownerId', '==', req.albumActor.ownerId).get();
      const orders = snap.docs
        .map((doc) => serializePrintOrder(doc.id, doc.data()))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      const prodigi = getProdigiConfig();
      res.json({
        orders,
        printConfig: {
          prodigiConfigured: prodigi.configured,
          prodigiEnv: prodigi.env,
          cheerzUrl: 'https://www.cheerz.com/fr',
          products: PRINT_PRODUCTS,
        },
      });
    } catch (err) {
      console.error('List print orders error:', err.message);
      res.status(500).json({ error: 'Impossible de charger les commandes.' });
    }
  });

  app.post('/v1/album/print-orders/quote', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent simuler un devis.' });
    }
    const product = PRINT_PRODUCT_MAP.get(String(req.body?.productId || 'prints_10x15')) || PRINT_PRODUCTS[0];
    const photoCount = Math.max(1, Math.min(200, Math.round(Number(req.body?.photoCount || 1))));
    const copies = Math.max(1, Math.min(20, Math.round(Number(req.body?.copies || 1))));
    const countryCode = String(req.body?.countryCode || 'FR').trim().toUpperCase().slice(0, 2) || 'FR';
    const shippingMethod = ['Budget', 'Standard', 'Express', 'Overnight'].includes(req.body?.shippingMethod)
      ? req.body.shippingMethod
      : 'Budget';

    const itemsTotal = Number((product.unitPriceEur * photoCount * copies).toFixed(2));
    const shippingTotal = product.provider === 'cheerz' ? 0 : product.shippingEstimateEur;
    const totalEur = Number((itemsTotal + shippingTotal).toFixed(2));

    const prodigi = getProdigiConfig();
    if (product.provider === 'prodigi' && prodigi.configured) {
      try {
        const quoteRes = await fetch(`${prodigi.baseUrl}/quotes`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': prodigi.apiKey,
          },
          body: JSON.stringify({
            shippingMethod,
            destinationCountryCode: countryCode,
            currencyCode: 'EUR',
            items: [
              {
                sku: product.sku,
                copies: photoCount * copies,
                assets: [{ printArea: 'default' }],
              },
            ],
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (quoteRes.ok) {
          const data = await quoteRes.json();
          const quote = Array.isArray(data?.quotes) ? data.quotes[0] : null;
          const liveItems = Number(quote?.costSummary?.items?.amount || itemsTotal);
          const liveShipping = Number(quote?.costSummary?.shipping?.amount || shippingTotal);
          return res.json({
            mode: prodigi.env,
            product,
            photoCount,
            copies,
            itemsTotalEur: liveItems,
            shippingEur: liveShipping,
            totalEur: Number((liveItems + liveShipping).toFixed(2)),
            currency: quote?.costSummary?.totalCost?.currency || 'EUR',
            note: `Devis direct Prodigi (${prodigi.env === 'live' ? 'Production' : 'Sandbox'}).`,
          });
        }
      } catch (err) {
        console.warn('Prodigi live quote fallback:', err.message);
      }
    }

    res.json({
      mode: product.provider === 'cheerz' ? 'cheerz' : 'demo',
      product,
      photoCount,
      copies,
      itemsTotalEur: itemsTotal,
      shippingEur: shippingTotal,
      totalEur,
      currency: 'EUR',
      note: product.provider === 'cheerz'
        ? 'Export ZIP haute définition gratuit prêt à importer sur Cheerz.'
        : 'Estimation indicative (configurez PRODIGI_API_KEY dans Secret Manager pour les devis et commandes en direct).',
    });
  });

  app.post('/v1/album/print-orders', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Seuls les parents peuvent passer une commande d’impression.' });
    }
    try {
      const ownerId = req.albumActor.ownerId;
      const product = PRINT_PRODUCT_MAP.get(String(req.body?.productId || 'prints_10x15')) || PRINT_PRODUCTS[0];
      const albumId = isValidId(req.body?.albumId) ? req.body.albumId : '';
      let photoIds = safeStringArray(req.body?.photoIds, MAX_ZIP_PHOTOS, 128);
      let title = String(req.body?.title || '').trim().slice(0, 100);
      const copies = Math.max(1, Math.min(20, Math.round(Number(req.body?.copies || 1))));
      const shippingMethod = ['Budget', 'Standard', 'Express', 'Overnight'].includes(req.body?.shippingMethod)
        ? req.body.shippingMethod
        : 'Budget';
      const recipient = req.body?.recipient || null;

      if (albumId && photoIds.length === 0) {
        const aSnap = await req.db.collection('album_albums').doc(albumId).get();
        if (aSnap.exists && aSnap.data().ownerId === ownerId) {
          title = title || aSnap.data().title || 'Album';
          photoIds = safeStringArray(aSnap.data().photoIds, MAX_ZIP_PHOTOS, 128);
        }
      }
      if (photoIds.length === 0) {
        return res.status(400).json({ error: 'Sélectionnez au moins une photo à imprimer.' });
      }

      const photosSnap = await req.db.collection('album_photos').where('ownerId', '==', ownerId).get();
      const validIds = new Set(photosSnap.docs.map((doc) => doc.id));
      photoIds = photoIds.filter((pid) => validIds.has(pid));
      if (photoIds.length === 0) {
        return res.status(404).json({ error: 'Aucune photo valide trouvée.' });
      }

      if (product.provider === 'prodigi') {
        const line1 = String(recipient?.address?.line1 || recipient?.line1 || '').trim();
        const zip = String(recipient?.address?.postalOrZipCode || recipient?.postalOrZipCode || '').trim();
        const city = String(recipient?.address?.townOrCity || recipient?.townOrCity || '').trim();
        const name = String(recipient?.name || '').trim();
        if (!name || !line1 || !zip || !city) {
          return res.status(400).json({ error: 'Renseignez le nom et l’adresse postale complète de livraison.' });
        }
      }

      const orderRef = req.db.collection('album_print_orders').doc();
      const orderId = orderRef.id;
      const assetAccessToken = crypto.randomBytes(24).toString('base64url');
      const assetExpiresAt = Timestamp.fromMillis(Date.now() + ASSET_TOKEN_TTL_MS);
      const estimatedTotalEur = Number(
        (product.unitPriceEur * photoIds.length * copies + (product.provider === 'cheerz' ? 0 : product.shippingEstimateEur)).toFixed(2)
      );

      const prodigi = getProdigiConfig();
      let mode = 'demo';
      let status = 'simulated';
      let prodigiOrderId = '';
      let message = 'Commande simulée (ajoutez PRODIGI_API_KEY pour envoyer réellement à Prodigi).';
      let trackingUrl = '';

      if (product.provider === 'cheerz') {
        mode = 'cheerz';
        status = 'export_ready';
        message = 'Export Cheerz prêt à télécharger et importer sur cheerz.com/fr.';
      } else if (prodigi.configured) {
        const baseUrl = getPublicBaseUrl(req);
        const payload = buildProdigiOrderPayload({
          orderId,
          sku: product.sku,
          photoIds,
          assetAccessToken,
          baseUrl,
          recipient,
          shippingMethod,
          copies,
        });

        const apiRes = await fetch(`${prodigi.baseUrl}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': prodigi.apiKey,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(25000),
        });
        const apiBody = await apiRes.json().catch(() => ({}));
        if (!apiRes.ok) {
          const detail = apiBody?.statusText || apiBody?.message || JSON.stringify(apiBody).slice(0, 240);
          return res.status(502).json({ error: `Erreur Prodigi (${apiRes.status}) : ${detail}` });
        }
        mode = prodigi.env;
        prodigiOrderId = apiBody?.order?.id || '';
        status = apiBody?.order?.status?.stage || 'InProgress';
        message = `Commande envoyée à Prodigi (${prodigi.env === 'live' ? 'Production' : 'Sandbox'}).`;
      }

      await orderRef.set({
        ownerId,
        albumId,
        title: title || `${product.name} (${photoIds.length} photos)`,
        provider: product.provider,
        mode,
        productId: product.id,
        sku: product.sku,
        copies,
        photoIds,
        photoCount: photoIds.length,
        assetAccessToken,
        assetExpiresAt,
        status,
        prodigiOrderId,
        shippingMethod,
        recipient: recipient || null,
        estimatedTotalEur,
        currency: 'EUR',
        trackingUrl,
        message,
        createdBy: req.albumActor.name,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      const saved = await orderRef.get();
      res.status(201).json({ order: serializePrintOrder(saved.id, saved.data()) });
    } catch (err) {
      console.error('Create print order error:', err.message);
      res.status(500).json({ error: 'Impossible de créer la commande d’impression.' });
    }
  });

  app.post('/v1/album/print-orders/:id/sync', requireAlbumActor, async (req, res) => {
    if (!isParent(req.albumActor)) {
      return res.status(403).json({ error: 'Accès réservé aux parents.' });
    }
    const orderId = req.params.id;
    if (!isValidId(orderId)) return res.status(400).json({ error: 'Identifiant commande invalide.' });
    try {
      const ref = req.db.collection('album_print_orders').doc(orderId);
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== req.albumActor.ownerId) {
        return res.status(404).json({ error: 'Commande introuvable.' });
      }
      const d = snap.data();
      const prodigi = getProdigiConfig();
      if (!d.prodigiOrderId || !prodigi.configured) {
        return res.json({ order: serializePrintOrder(snap.id, d) });
      }

      const apiRes = await fetch(`${prodigi.baseUrl}/orders/${encodeURIComponent(d.prodigiOrderId)}`, {
        headers: { 'X-API-Key': prodigi.apiKey },
        signal: AbortSignal.timeout(15000),
      });
      if (!apiRes.ok) {
        return res.status(502).json({ error: `Impossible de synchroniser Prodigi (HTTP ${apiRes.status}).` });
      }
      const body = await apiRes.json();
      const orderData = body?.order || {};
      const nextStatus = orderData?.status?.stage || d.status;
      const trackingUrl = orderData?.shipments?.[0]?.tracking?.url || d.trackingUrl || '';
      await ref.update({
        status: nextStatus,
        trackingUrl,
        updatedAt: FieldValue.serverTimestamp(),
      });
      const fresh = await ref.get();
      res.json({ order: serializePrintOrder(fresh.id, fresh.data()) });
    } catch (err) {
      console.error('Sync print order error:', err.message);
      res.status(500).json({ error: 'Impossible de synchroniser la commande.' });
    }
  });

  // --- Signed-token asset proxy for Prodigi download ---
  app.get('/v1/album/print-assets/:orderId/:photoId', async (req, res) => {
    const orderId = req.params.orderId;
    const photoId = req.params.photoId;
    const key = String(req.query?.key || '');
    if (!isValidId(orderId) || !isValidId(photoId) || !key) {
      return res.status(403).send('Forbidden');
    }
    const { db: firestore } = ensureFirebaseAdmin();
    if (!firestore) return res.status(503).send('Unavailable');

    try {
      const orderSnap = await firestore.collection('album_print_orders').doc(orderId).get();
      if (!orderSnap.exists) return res.status(404).send('Not found');
      const order = orderSnap.data();

      if (!verifyAssetKey(key, order.assetAccessToken)) {
        return res.status(403).send('Forbidden');
      }
      const expiresMs = toEpochMs(order.assetExpiresAt);
      if (expiresMs && expiresMs < Date.now()) {
        return res.status(410).send('Expired');
      }
      if (!Array.isArray(order.photoIds) || !order.photoIds.includes(photoId)) {
        return res.status(403).send('Forbidden');
      }

      const photoSnap = await firestore.collection('album_photos').doc(photoId).get();
      if (!photoSnap.exists || photoSnap.data().ownerId !== order.ownerId) {
        return res.status(404).send('Not found');
      }
      const objectPath = photoSnap.data().storagePath || `photos/${order.ownerId}/${photoId}/original.jpg`;
      const buf = await media.read(objectPath);
      if (!buf) return res.status(404).send('Not found');

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buf);
    } catch (err) {
      console.error('Print asset proxy error:', err.message);
      res.status(500).send('Error');
    }
  });
}
