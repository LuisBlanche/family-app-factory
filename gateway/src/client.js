import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const standaloneUrl = new URL(window.location.href);
if (standaloneUrl.hostname === '127.0.0.1') {
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

const isProvisioned =
  firebaseConfig &&
  firebaseConfig.apiKey &&
  firebaseConfig.apiKey !== 'PENDING_PROVISIONING';

let app = null;
let auth = null;
let db = null;

if (isProvisioned) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified || false,
      isAnonymous: u?.isAnonymous || false,
      tenantId: u?.tenantId || null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  showBanner(`Erreur base de données (${operationType} ${path}) : ${errInfo.error}`, 'error');
  return errInfo;
}

const state = {
  user: null,
  apps: [],
  routes: [],
  devices: [],
  logs: [],
  albumGroups: [],
  albumInvites: [],
  unsubs: [],
};

const el = (id) => document.getElementById(id);

function showBanner(text, kind = 'info') {
  const bar = el('status-banner');
  if (!bar) return;
  bar.textContent = text;
  bar.className = `banner banner-${kind}`;
  bar.hidden = false;
}

function clearBanner() {
  const bar = el('status-banner');
  if (bar) bar.hidden = true;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showPopupFallback() {
  const box = el('popup-fallback');
  if (!box) return;
  const link = el('open-browser-link');
  if (link) link.href = standaloneUrl.toString();
  box.hidden = false;
}

async function apiFetch(path, options = {}) {
  if (!auth?.currentUser) throw new Error('Veuillez vous connecter d’abord.');
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Échec de la requête (${res.status})`);
  return body;
}

function clearSubscriptions() {
  for (const unsub of state.unsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  state.unsubs = [];
}

function attachSubscriptions(user) {
  clearSubscriptions();

  const appsQ = query(collection(db, 'apps'), where('ownerId', '==', user.uid));
  state.unsubs.push(
    onSnapshot(
      appsQ,
      (snap) => {
        state.apps = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => a.name.localeCompare(b.name));
        renderApps();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'apps')
    )
  );

  const routesQ = query(collection(db, 'model_routes'), where('ownerId', '==', user.uid));
  state.unsubs.push(
    onSnapshot(
      routesQ,
      (snap) => {
        state.routes = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => a.alias.localeCompare(b.alias));
        renderRoutes();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'model_routes')
    )
  );

  const devicesQ = query(collection(db, 'devices'), where('ownerId', '==', user.uid));
  state.unsubs.push(
    onSnapshot(
      devicesQ,
      (snap) => {
        state.devices = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => String(a.label).localeCompare(String(b.label)));
        renderDevices();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'devices')
    )
  );

  const logsQ = query(
    collection(db, 'usage_logs'),
    where('ownerId', '==', user.uid),
    limit(50)
  );
  state.unsubs.push(
    onSnapshot(
      logsQ,
      (snap) => {
        state.logs = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
          .slice(0, 20);
        renderLogs();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'usage_logs')
    )
  );

  loadAdminAlbumMeta();
}

async function loadAdminAlbumMeta() {
  try {
    const [gOut, iOut] = await Promise.all([
      apiFetch('/api/admin/album/groups'),
      apiFetch('/api/admin/album/invites'),
    ]);
    state.albumGroups = gOut.groups || [];
    state.albumInvites = iOut.invites || [];
    renderAlbumGroupPickers();
    renderAlbumInvites();
    renderDevices();
  } catch (err) {
    console.warn('Album meta load warning:', err.message);
  }
}

function renderAlbumGroupPickers() {
  const renderChecks = (containerId, name) => {
    const box = el(containerId);
    if (!box) return;
    box.innerHTML = state.albumGroups
      .map(
        (g) => `
        <label class="chip" style="flex-direction:row; align-items:center; gap:5px; cursor:pointer">
          <input type="checkbox" name="${name}" value="${escapeHtml(g.id)}" style="margin:0;padding:0;width:auto" ${g.slug === 'famille-proche' ? 'checked' : ''} />
          <span>${escapeHtml(g.emoji)} ${escapeHtml(g.name)}</span>
        </label>`
      )
      .join('');
  };
  renderChecks('device-album-groups', 'dev-alb-grp');
  renderChecks('adm-inv-groups', 'adm-inv-grp');
}

function renderAlbumInvites() {
  const container = el('album-invites-list');
  if (!container) return;
  if (!state.albumInvites.length) {
    container.innerHTML = '<div class="empty-state">Aucun lien d’invitation créé pour le moment.</div>';
    return;
  }
  const grpName = new Map(state.albumGroups.map((g) => [g.id, `${g.emoji} ${g.name}`]));
  container.innerHTML = state.albumInvites
    .map((inv) => {
      const labels = (inv.groupIds || []).map((id) => grpName.get(id) || id).join(', ');
      return `
        <div class="device-row ${inv.revoked ? 'revoked' : ''}">
          <div>
            <strong>${escapeHtml(inv.label)}</strong>
            <div class="muted small">${escapeHtml(inv.guestName)} · ${escapeHtml(inv.role)} · ${escapeHtml(labels || 'Tous')} · ${Number(inv.useCount || 0)} visite(s)</div>
          </div>
          <div class="row-actions">
            <span class="pill ${inv.revoked ? 'pill-off' : 'pill-on'}">${inv.revoked ? 'Révoqué' : 'Actif'}</span>
            ${!inv.revoked ? `<button class="btn btn-sm btn-danger-ghost" data-revoke-adm-inv="${escapeHtml(inv.id)}">Révoquer</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  container.querySelectorAll('[data-revoke-adm-inv]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Révoquer ce lien d’invitation ?')) return;
      try {
        await apiFetch(`/api/admin/album/invites/${btn.dataset.revokeAdmInv}/revoke`, { method: 'POST' });
        await loadAdminAlbumMeta();
        showBanner('Invitation révoquée.', 'info');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderStats() {
  el('stat-apps').textContent = String(state.apps.length);
  el('stat-phones').textContent = String(state.devices.filter((d) => !d.revoked).length);
  el('stat-routes').textContent = String(state.routes.length);
}

function renderApps() {
  renderStats();
  const container = el('apps-list');
  if (!state.apps.length) {
    container.innerHTML =
      '<div class="empty-state">Aucune application pour le moment. Cliquez sur <strong>Charger / mettre à jour le catalogue</strong> ci-dessus.</div>';
    return;
  }

  container.innerHTML = state.apps
    .map(
      (a) => `
      <div class="item-card">
        <div class="item-header">
          <div class="app-badge" style="background:${escapeHtml(a.accentHex)}1A; color:${escapeHtml(a.accentHex)}">
            <span>${escapeHtml(a.iconEmoji)}</span>
          </div>
          <div class="item-meta">
            <strong>${escapeHtml(a.name)}</strong>
            <div class="chips">
              <span class="chip">${a.deliveryMode === 'apk' ? 'App Android (APK)' : 'Applet instantané'}</span>
              <span class="chip">v${escapeHtml(a.latestVersionName)}</span>
              <span class="chip">${escapeHtml(a.modelAlias)}</span>
            </div>
          </div>
        </div>
        <p class="item-desc">${escapeHtml(a.description)}</p>
        ${a.apkDownloadUrl ? `<div class="muted small">APK : <code>${escapeHtml(a.apkDownloadUrl.slice(0, 72))}</code></div>` : ''}
        <div class="item-actions">
          <button class="btn btn-sm btn-ghost" data-edit-app="${escapeHtml(a.slug)}">Modifier</button>
          <button class="btn btn-sm btn-danger-ghost" data-delete-app="${escapeHtml(a.slug)}">Supprimer</button>
        </div>
      </div>`
    )
    .join('');

  container.querySelectorAll('[data-edit-app]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.apps.find((x) => x.slug === btn.dataset.editApp);
      if (target) populateAppForm(target);
    });
  });
  container.querySelectorAll('[data-delete-app]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const slug = btn.dataset.deleteApp;
      if (!confirm(`Retirer « ${slug} » du catalogue familial ?`)) return;
      try {
        await deleteDoc(doc(db, 'apps', slug));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `apps/${slug}`);
      }
    });
  });
}

function populateAppForm(appItem) {
  el('app-slug').value = appItem.slug;
  el('app-slug').readOnly = true;
  el('app-name').value = appItem.name;
  el('app-emoji').value = appItem.iconEmoji;
  el('app-accent').value = appItem.accentHex;
  el('app-mode').value = appItem.deliveryMode;
  el('app-model-alias').value = appItem.modelAlias;
  el('app-package').value = appItem.packageName || '';
  el('app-version-name').value = appItem.latestVersionName || '1.2.0';
  el('app-version-code').value = String(appItem.latestVersionCode || 2);
  el('app-apk-url').value = appItem.apkDownloadUrl || '';
  el('app-apk-sha').value = appItem.apkSha256 || '';
  el('app-description').value = appItem.description;
  el('app-system-prompt').value = appItem.systemPrompt;
  el('app-quick-prompts').value = (appItem.quickPrompts || []).join(', ');
  el('app-form').dataset.editing = 'true';
  el('app-submit-btn').textContent = 'Mettre à jour';
  el('app-form-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function resetAppForm() {
  el('app-form').reset();
  el('app-slug').readOnly = false;
  el('app-accent').value = '#0F766E';
  el('app-emoji').value = '✨';
  el('app-version-name').value = '1.2.0';
  el('app-version-code').value = '2';
  el('app-model-alias').value = 'vision-default';
  delete el('app-form').dataset.editing;
  el('app-submit-btn').textContent = 'Enregistrer';
}

function renderDevices() {
  renderStats();
  const container = el('devices-list');
  if (!state.devices.length) {
    container.innerHTML =
      '<div class="empty-state">Aucun téléphone associé. Utilisez le formulaire ci-dessous pour générer un QR code.</div>';
    return;
  }

  const grpName = new Map(state.albumGroups.map((g) => [g.id, g.name]));
  container.innerHTML = state.devices
    .map(
      (d) => {
        const aRole = d.albumRole || 'parent';
        const aGroups = Array.isArray(d.albumGroups) && d.albumGroups.length
          ? d.albumGroups.map((id) => grpName.get(id) || id).join(', ')
          : 'Tous les groupes';
        return `
      <div class="device-row ${d.revoked ? 'revoked' : ''}">
        <div>
          <strong>${escapeHtml(d.label)}</strong>
          <div class="muted small">${escapeHtml(d.memberName)} · ${Number(d.requestsToday || 0)} / ${Number(d.dailyLimit || 100)} aujourd’hui</div>
          <div class="muted small">Album : ${escapeHtml(aRole)} · ${escapeHtml(aGroups)}</div>
        </div>
        <div class="row-actions">
          <span class="pill ${d.revoked ? 'pill-off' : 'pill-on'}">${d.revoked ? 'Révoqué' : 'Actif'}</span>
          ${!d.revoked ? `<button class="btn btn-sm btn-danger-ghost" data-revoke="${escapeHtml(d.id)}">Révoquer</button>` : ''}
        </div>
      </div>`;
      }
    )
    .join('');

  container.querySelectorAll('[data-revoke]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Révoquer ce téléphone ? Il perdra l’accès immédiatement jusqu’à une nouvelle association.')) return;
      try {
        await apiFetch(`/api/admin/devices/${btn.dataset.revoke}/revoke`, { method: 'POST' });
        showBanner('Accès révoqué.', 'info');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderRoutes() {
  renderStats();
  const container = el('routes-list');
  if (!state.routes.length) {
    container.innerHTML = '<div class="empty-state">Aucune route IA configurée pour le moment.</div>';
    return;
  }

  container.innerHTML = state.routes
    .map(
      (r) => `
      <div class="device-row">
        <div>
          <strong><code>${escapeHtml(r.alias)}</code></strong>
          <div class="muted small">${escapeHtml(r.provider)} · ${escapeHtml(r.modelId)} · max ${Number(r.maxTokens)} tokens</div>
        </div>
        <button class="btn btn-sm btn-ghost" data-edit-route="${escapeHtml(r.alias)}">Modifier</button>
      </div>`
    )
    .join('');

  container.querySelectorAll('[data-edit-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = state.routes.find((x) => x.alias === btn.dataset.editRoute);
      if (!r) return;
      el('route-alias').value = r.alias;
      el('route-provider').value = r.provider;
      el('route-model-id').value = r.modelId;
      el('route-max-tokens').value = String(r.maxTokens);
      el('route-temp').value = String(r.temperature);
    });
  });
}

function renderLogs() {
  const tbody = el('logs-body');
  if (!state.logs.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">Aucune requête pour le moment.</td></tr>';
    return;
  }
  tbody.innerHTML = state.logs
    .map((l) => {
      const dt = l.createdAt?.toDate ? l.createdAt.toDate().toLocaleString('fr-FR') : 'à l’instant';
      return `
        <tr>
          <td>${escapeHtml(dt)}</td>
          <td>${escapeHtml(l.deviceLabel)}</td>
          <td><code>${escapeHtml(l.appSlug)}</code></td>
          <td>${escapeHtml(l.provider)} / ${escapeHtml(l.modelAlias)}</td>
          <td><span class="pill ${l.status === 'ok' ? 'pill-on' : 'pill-off'}">${escapeHtml(l.status)} (${Number(l.latencyMs || 0)}ms)</span></td>
        </tr>`;
    })
    .join('');
}

function bindForms() {
  el('seed-btn').addEventListener('click', async () => {
    try {
      const out = await apiFetch('/api/admin/seed-defaults', { method: 'POST' });
      showBanner(`Catalogue mis à jour (${out.createdApps} apps, ${out.createdRoutes} routes IA).`, 'info');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('app-reset-btn').addEventListener('click', resetAppForm);

  el('app-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const slug = el('app-slug').value.trim().toLowerCase();
    const editing = state.apps.find((a) => a.slug === slug);
    const payload = {
      slug,
      name: el('app-name').value.trim(),
      iconEmoji: el('app-emoji').value.trim() || '✨',
      accentHex: el('app-accent').value.trim() || '#0F766E',
      deliveryMode: el('app-mode').value,
      modelAlias: el('app-model-alias').value.trim() || 'vision-default',
      packageName: el('app-package').value.trim(),
      latestVersionName: el('app-version-name').value.trim() || '1.2.0',
      latestVersionCode: Math.max(1, parseInt(el('app-version-code').value || '2', 10)),
      apkDownloadUrl: el('app-apk-url').value.trim(),
      apkSha256: el('app-apk-sha').value.trim().toLowerCase(),
      description: el('app-description').value.trim(),
      systemPrompt: el('app-system-prompt').value.trim(),
      inputModes: ['camera', 'gallery', 'voice', 'text'],
      quickPrompts: el('app-quick-prompts')
        .value.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8),
      ownerId: state.user.uid,
      createdAt: editing?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'apps', slug), payload);
      showBanner(`« ${payload.name} » enregistrée dans le catalogue.`, 'info');
      resetAppForm();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `apps/${slug}`);
    }
  });

  el('device-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = el('device-label').value.trim();
    const memberName = el('device-member').value.trim() || label;
    const dailyLimit = parseInt(el('device-limit').value || '100', 10);
    const albumRole = el('device-album-role')?.value || 'parent';
    const albumGroups = [...document.querySelectorAll('#device-album-groups input[type="checkbox"]:checked')].map((i) => i.value);
    try {
      const out = await apiFetch('/api/admin/devices', {
        method: 'POST',
        body: JSON.stringify({
          label,
          memberName,
          dailyLimit,
          albumRole,
          albumGroups: albumRole === 'parent' ? [] : albumGroups,
        }),
      });
      el('qr-image').src = out.qrDataUrl;
      el('qr-link').value = out.pairUri;
      el('qr-title').textContent = `Scanner avec ${out.label} (${out.memberName})`;
      el('qr-panel').hidden = false;
      el('device-form').reset();
      el('device-limit').value = '100';
      renderAlbumGroupPickers();
      showBanner(`QR code prêt pour ${out.label}.`, 'info');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('album-invite-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = el('adm-inv-label').value.trim();
    const guestName = el('adm-inv-guest').value.trim() || label;
    const role = el('adm-inv-role').value;
    const groupIds = [...document.querySelectorAll('#adm-inv-groups input[type="checkbox"]:checked')].map((i) => i.value);
    try {
      const out = await apiFetch('/api/admin/album/invites', {
        method: 'POST',
        body: JSON.stringify({ label, guestName, role, groupIds }),
      });
      el('adm-inv-qr-title').textContent = `Lien privé pour ${out.invite.guestName}`;
      el('adm-inv-qr-image').src = out.qrDataUrl;
      el('adm-inv-qr-link').value = out.inviteUrl;
      el('adm-inv-qr-panel').hidden = false;
      el('album-invite-form').reset();
      await loadAdminAlbumMeta();
      showBanner(`Lien d’invitation prêt pour ${out.invite.guestName}.`, 'info');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('adm-inv-copy-btn')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(el('adm-inv-qr-link').value);
    showBanner('Lien d’invitation Album copié.', 'info');
  });

  el('copy-link-btn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(el('qr-link').value);
    showBanner('Lien d’association copié.', 'info');
  });

  el('route-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const alias = el('route-alias').value.trim().toLowerCase();
    const existing = state.routes.find((r) => r.alias === alias);
    const payload = {
      alias,
      provider: el('route-provider').value,
      modelId: el('route-model-id').value.trim(),
      maxTokens: Math.max(64, Math.min(8192, parseInt(el('route-max-tokens').value || '800', 10))),
      temperature: Math.max(0, Math.min(2, parseFloat(el('route-temp').value || '0.4'))),
      ownerId: state.user.uid,
      createdAt: existing?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'model_routes', alias), payload);
      showBanner(`Route « ${alias} » mise à jour.`, 'info');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `model_routes/${alias}`);
    }
  });

  el('test-ai-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    el('test-ai-output').textContent = 'Test en cours…';
    try {
      const out = await apiFetch('/api/admin/test-ai', {
        method: 'POST',
        body: JSON.stringify({
          modelAlias: el('test-alias').value,
          prompt: el('test-prompt').value,
        }),
      });
      el('test-ai-output').textContent = JSON.stringify(out, null, 2);
    } catch (err) {
      el('test-ai-output').textContent = `Erreur : ${err.message}`;
    }
  });
}

function initAuthUi() {
  const signInBtn = el('signin-btn');
  const signOutBtn = el('signout-btn');

  if (!isProvisioned) {
    signInBtn.disabled = true;
    showBanner('La connexion s’activera automatiquement après le déploiement.', 'info');
    return;
  }

  if (window.self !== window.top) {
    showPopupFallback();
  }

  signInBtn.addEventListener('click', async () => {
    clearBanner();
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/popup-closed-by-user' ||
        err?.code === 'auth/cancelled-popup-request' ||
        err?.code === 'auth/unauthorized-domain'
      ) {
        showPopupFallback();
      }
      showBanner(err.message || 'Échec de la connexion.', 'error');
    }
  });

  signOutBtn.addEventListener('click', () => signOut(auth));

  onAuthStateChanged(auth, (user) => {
    state.user = user;
    clearSubscriptions();
    if (user) {
      el('user-pill').textContent = user.email || user.displayName || 'Connecté';
      el('user-pill').hidden = false;
      signInBtn.hidden = true;
      signOutBtn.hidden = false;
      el('signed-out-hero').hidden = true;
      el('console-sections').hidden = false;
      el('popup-fallback').hidden = true;
      attachSubscriptions(user);
    } else {
      el('user-pill').hidden = true;
      signInBtn.hidden = false;
      signOutBtn.hidden = true;
      el('signed-out-hero').hidden = false;
      el('console-sections').hidden = true;
      state.apps = [];
      state.routes = [];
      state.devices = [];
      state.logs = [];
      renderStats();
    }
  });
}

bindForms();
initAuthUi();
