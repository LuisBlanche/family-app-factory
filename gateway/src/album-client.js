import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

const isFirebaseProvisioned =
  firebaseConfig &&
  firebaseConfig.apiKey &&
  firebaseConfig.apiKey !== 'PENDING_PROVISIONING';

let firebaseAuth = null;
if (isFirebaseProvisioned) {
  const fbApp = initializeApp(firebaseConfig);
  firebaseAuth = getAuth(fbApp);
}

const el = (id) => document.getElementById(id);

const state = {
  actor: null,
  groups: [],
  members: [],
  albums: [],
  photos: [],
  invites: [],
  printOrders: [],
  printConfig: null,
  birthdayAlerts: [],
  periodicAlbumAlerts: [],
  activeTab: 'photos',
  activeAlbumId: '',
  selectMode: false,
  selectedIds: new Set(),
  currentPhoto: null,
  currentComments: [],
  editingAvatarBase64: '',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showBanner(text, kind = 'info') {
  const bar = el('status-banner');
  if (!bar) return;
  bar.textContent = text;
  bar.className = `banner banner-${kind}`;
  bar.hidden = false;
  if (kind === 'ok') {
    setTimeout(() => {
      if (bar.textContent === text) bar.hidden = true;
    }, 4500);
  }
}

function clearBanner() {
  const bar = el('status-banner');
  if (bar) bar.hidden = true;
}

function isParent() {
  return state.actor?.role === 'parent';
}

function canContribute() {
  return state.actor?.role === 'parent' || state.actor?.role === 'contributor';
}

function roleLabel(role) {
  if (role === 'parent') return 'Parent';
  if (role === 'contributor') return 'Contributeur';
  return 'Lecteur';
}

function formatDateFr(iso) {
  if (!iso) return '';
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

function extractTokenFromInput(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  const hashMatch = val.match(/#token=([^&\s]+)/i);
  if (hashMatch) return decodeURIComponent(hashMatch[1]);
  const queryMatch = val.match(/[?&]token=([^&\s]+)/i);
  if (queryMatch) return decodeURIComponent(queryMatch[1]);
  return val;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Erreur serveur (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function resizeImageFile(file, maxEdge, quality) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Impossible de lire le fichier.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Image invalide.'));
    i.src = dataUrl;
  });

  const longest = Math.max(img.width, img.height, 1);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const jpegUrl = canvas.toDataURL('image/jpeg', quality);
  return { base64: jpegUrl.split(',')[1] || '', width: w, height: h };
}

function getFileDateIso(file) {
  if (file?.lastModified) {
    const dt = new Date(file.lastModified);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

async function downloadZip({ photoIds, albumId, title }) {
  showBanner('Préparation de l’archive HD…', 'info');
  const res = await fetch('/v1/album/export-zip', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photoIds, albumId, title }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Échec du téléchargement ZIP.');
  }
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const nameMatch = disp.match(/filename="([^"]+)"/);
  const fileName = nameMatch ? nameMatch[1] : 'AlbumFamilial.zip';
  const a = document.createElement('a');
  const objUrl = URL.createObjectURL(blob);
  a.href = objUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  showBanner(`Archive ${fileName} téléchargée !`, 'ok');
}

// --- Modal helpers ---
function openModal(id) {
  el(id).hidden = false;
}
function closeModal(id) {
  el(id).hidden = true;
}

// --- Rendering ---
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  ['photos', 'albums', 'members', 'print', 'sharing'].forEach((t) => {
    const sec = el(`tab-${t}`);
    if (sec) sec.hidden = t !== tab;
  });
  if (tab === 'print' && isParent()) {
    loadPrintOrders();
    renderPrintSelectors();
  }
  if (tab === 'sharing' && isParent()) {
    loadInvites();
    renderGroupsList();
    renderInviteGroupChecks();
  }
}

function renderCheckChips(containerId, items, name, checkedIds = [], labelFn) {
  const container = el(containerId);
  if (!container) return;
  const checkedSet = new Set(checkedIds);
  container.innerHTML = items
    .map((item) => {
      const checked = checkedSet.has(item.id) ? 'checked' : '';
      return `<label class="check-chip"><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(item.id)}" ${checked} />${labelFn(item)}</label>`;
    })
    .join('');
}

function getCheckedValues(containerId) {
  return [...el(containerId).querySelectorAll('input[type="checkbox"]:checked')].map((i) => i.value);
}

function renderActorChrome() {
  if (!state.actor) {
    el('auth-gate').hidden = false;
    el('album-app').hidden = true;
    el('top-actions').hidden = true;
    el('actor-subtitle').textContent = 'Espace photo privé de la famille';
    return;
  }
  el('auth-gate').hidden = true;
  el('album-app').hidden = false;
  el('top-actions').hidden = false;
  el('actor-badge').textContent = `${state.actor.name} · ${roleLabel(state.actor.role)}`;
  el('actor-subtitle').textContent = `${state.groups.map((g) => `${g.emoji} ${g.name}`).join(' · ')}`;

  el('open-upload-btn').hidden = !canContribute();
  el('open-album-modal-btn').hidden = !canContribute();
  el('open-member-modal-btn').hidden = !isParent();
  el('tab-btn-print').hidden = !isParent();
  el('tab-btn-sharing').hidden = !isParent();
  el('sel-album-btn').hidden = !canContribute();
  el('sel-print-btn').hidden = !isParent();
}

function renderFilters() {
  const gSel = el('filter-group');
  const prevG = gSel.value;
  gSel.innerHTML = '<option value="">Tous les groupes</option>' +
    state.groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.emoji)} ${escapeHtml(g.name)}</option>`).join('');
  gSel.value = state.groups.some((g) => g.id === prevG) ? prevG : '';

  const mSel = el('filter-member');
  const prevM = mSel.value;
  mSel.innerHTML = '<option value="">Toute la famille</option>' +
    state.members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');
  mSel.value = state.members.some((m) => m.id === prevM) ? prevM : '';

  const banner = el('album-active-filter');
  if (state.activeAlbumId) {
    const album = state.albums.find((a) => a.id === state.activeAlbumId);
    banner.innerHTML = `Album affiché : <strong>${escapeHtml(album?.title || 'Album')}</strong> · <button id="clear-album-filter" class="btn btn-ghost btn-sm" style="margin-left:8px">Voir toutes les photos</button>`;
    banner.hidden = false;
    el('clear-album-filter')?.addEventListener('click', () => {
      state.activeAlbumId = '';
      loadPhotos();
    });
  } else {
    banner.hidden = true;
  }
}

function renderAlerts() {
  const strip = el('alerts-strip');
  const items = [];

  for (const m of state.birthdayAlerts) {
    const when = m.daysUntilBirthday === 0
      ? 'Aujourd’hui !'
      : m.daysUntilBirthday === 1
        ? 'Demain'
        : `Dans ${m.daysUntilBirthday} jours`;
    items.push(`
      <div class="alert-item">
        <span>🎂 <strong>${escapeHtml(m.name)}</strong> fête ses <strong>${Number(m.turningAge || 0)} ans</strong> — ${when}</span>
        ${canContribute() ? `<button class="btn btn-secondary btn-sm" data-quick-bday="${escapeHtml(m.id)}">Préparer l’album anniversaire</button>` : ''}
      </div>`);
  }
  for (const m of state.periodicAlbumAlerts) {
    items.push(`
      <div class="alert-item">
        <span>📘 Album périodique à préparer pour <strong>${escapeHtml(m.name)}</strong> (tous les ${Number(m.printFrequencyMonths)} mois)</span>
        ${canContribute() ? `<button class="btn btn-ghost btn-sm" data-quick-periodic="${escapeHtml(m.id)}">Créer l’album</button>` : ''}
      </div>`);
  }

  if (items.length === 0) {
    strip.hidden = true;
    return;
  }
  strip.innerHTML = items.join('');
  strip.hidden = false;

  strip.querySelectorAll('[data-quick-bday]').forEach((btn) => {
    btn.addEventListener('click', () => openAlbumModalPreset('birthday', btn.dataset.quickBday));
  });
  strip.querySelectorAll('[data-quick-periodic]').forEach((btn) => {
    btn.addEventListener('click', () => openAlbumModalPreset('child_periodic', btn.dataset.quickPeriodic));
  });
}

function renderPhotos() {
  renderFilters();
  const grid = el('photos-grid');
  const empty = el('photos-empty');
  if (!state.photos.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    updateSelectionBar();
    return;
  }
  empty.hidden = true;

  grid.innerHTML = state.photos
    .map((p) => {
      const selected = state.selectedIds.has(p.id);
      const commentBadge = p.commentCount > 0 ? `💬 ${p.commentCount}` : '';
      const dateText = p.takenDate ? formatDateFr(p.takenDate) : '';
      return `
        <article class="photo-tile ${selected ? 'selected' : ''}" data-photo-id="${escapeHtml(p.id)}">
          <img src="/v1/album/photos/${encodeURIComponent(p.id)}/thumb" loading="lazy" alt="${escapeHtml(p.caption || 'Photo de famille')}" />
          <div class="photo-overlay-top">
            <span class="photo-check" data-check-id="${escapeHtml(p.id)}" title="Sélectionner">${selected ? '✓' : ''}</span>
            <span class="photo-fav">${p.favorite ? '❤️' : ''}</span>
          </div>
          <div class="photo-overlay-bottom">
            <span>${escapeHtml(dateText)}</span>
            <span>${escapeHtml(commentBadge)}</span>
          </div>
        </article>`;
    })
    .join('');

  grid.querySelectorAll('.photo-tile').forEach((tile) => {
    tile.addEventListener('click', (e) => {
      const photoId = tile.dataset.photoId;
      if (e.target.closest('.photo-check') || state.selectMode) {
        togglePhotoSelection(photoId);
        return;
      }
      const photo = state.photos.find((x) => x.id === photoId);
      if (photo) openLightbox(photo);
    });
  });
  updateSelectionBar();
}

function togglePhotoSelection(photoId) {
  if (state.selectedIds.has(photoId)) state.selectedIds.delete(photoId);
  else state.selectedIds.add(photoId);
  renderPhotos();
}

function updateSelectionBar() {
  const count = state.selectedIds.size;
  const bar = el('selection-bar');
  el('toggle-select-btn').textContent = state.selectMode ? 'Terminer sélection' : 'Sélectionner';
  if (count === 0 && !state.selectMode) {
    bar.hidden = true;
    return;
  }
  bar.hidden = count === 0;
  el('selection-count').innerHTML = `<strong>${count}</strong> photo${count > 1 ? 's' : ''} sélectionnée${count > 1 ? 's' : ''}`;
}

function renderAlbums() {
  const grid = el('albums-grid');
  const empty = el('albums-empty');
  if (!state.albums.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const kindBadge = {
    manual: 'Manuel',
    period: 'Période',
    birthday: '🎂 Anniversaire',
    child_periodic: '📘 Périodique',
  };

  grid.innerHTML = state.albums
    .map((a) => `
      <article class="album-card">
        <div class="album-cover">
          ${a.coverPhotoId
            ? `<img src="/v1/album/photos/${encodeURIComponent(a.coverPhotoId)}/thumb" loading="lazy" alt="${escapeHtml(a.title)}" />`
            : '<span>📚</span>'}
        </div>
        <div class="card-body">
          <div style="display:flex; justify-content:space-between; gap:6px; align-items:center">
            <span class="pill pill-primary">${escapeHtml(kindBadge[a.kind] || 'Album')}</span>
            <span class="small muted">${Number(a.photoCount || 0)} photo${a.photoCount > 1 ? 's' : ''}</span>
          </div>
          <h3 class="card-title">${escapeHtml(a.title)}</h3>
          ${a.description ? `<p class="small muted" style="margin:0">${escapeHtml(a.description)}</p>` : ''}
          ${a.periodStart || a.periodEnd ? `<div class="small muted">📅 ${escapeHtml(formatDateFr(a.periodStart))} → ${escapeHtml(formatDateFr(a.periodEnd))}</div>` : ''}
          <div class="card-actions">
            <button class="btn btn-primary btn-sm" data-open-album="${escapeHtml(a.id)}">Ouvrir</button>
            <button class="btn btn-secondary btn-sm" data-zip-album="${escapeHtml(a.id)}">ZIP / Cheerz</button>
            ${isParent() ? `<button class="btn btn-ghost btn-sm" data-print-album="${escapeHtml(a.id)}">Imprimer</button>` : ''}
            ${isParent() ? `<button class="btn btn-danger-ghost btn-sm" data-del-album="${escapeHtml(a.id)}">Suppr.</button>` : ''}
          </div>
        </div>
      </article>`)
    .join('');

  grid.querySelectorAll('[data-open-album]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeAlbumId = btn.dataset.openAlbum;
      switchTab('photos');
      loadPhotos();
    });
  });
  grid.querySelectorAll('[data-zip-album]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const a = state.albums.find((x) => x.id === btn.dataset.zipAlbum);
      if (!a) return;
      try {
        await downloadZip({ albumId: a.id, title: a.title });
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
  grid.querySelectorAll('[data-print-album]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab('print');
      el('print-album-select').value = btn.dataset.printAlbum;
      el('cheerz-album-select').value = btn.dataset.printAlbum;
      updateCheerzInfo();
    });
  });
  grid.querySelectorAll('[data-del-album]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Supprimer cet album ? Les photos restent conservées dans la galerie.')) return;
      try {
        await apiJson(`/v1/album/albums/${btn.dataset.delAlbum}`, { method: 'DELETE' });
        if (state.activeAlbumId === btn.dataset.delAlbum) state.activeAlbumId = '';
        await refreshBootstrap();
        showBanner('Album supprimé.', 'ok');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderMembers() {
  const grid = el('members-grid');
  const empty = el('members-empty');
  if (!state.members.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  grid.innerHTML = state.members
    .map((m) => {
      const initial = (m.name || '?').charAt(0).toUpperCase();
      const bdayPill = m.daysUntilBirthday !== null
        ? `<span class="pill ${m.daysUntilBirthday <= 30 ? 'pill-amber' : ''}">🎂 ${m.daysUntilBirthday === 0 ? 'Aujourd’hui !' : `Dans ${m.daysUntilBirthday} j (${m.turningAge} ans)`}</span>`
        : '';
      const freqPill = m.printFrequencyMonths > 0
        ? `<span class="pill ${m.needsPeriodicAlbum ? 'pill-primary' : 'pill-teal'}">📘 Album tous les ${m.printFrequencyMonths} mois</span>`
        : '';
      return `
        <article class="member-card">
          <div class="card-body">
            <div class="member-head">
              <div class="avatar">
                ${m.avatarBase64 ? `<img src="data:image/jpeg;base64,${escapeHtml(m.avatarBase64)}" alt="${escapeHtml(m.name)}" />` : escapeHtml(initial)}
              </div>
              <div>
                <h3 class="card-title">${escapeHtml(m.name)}</h3>
                <div class="small muted">${escapeHtml(m.relation || 'Famille')}${m.ageLabel ? ` · ${escapeHtml(m.ageLabel)}` : ''}</div>
              </div>
            </div>
            ${m.birthDate ? `<div class="small">Né(e) le <strong>${escapeHtml(formatDateFr(m.birthDate))}</strong></div>` : ''}
            <div style="display:flex; flex-wrap:wrap; gap:6px">${bdayPill}${freqPill}</div>
            ${m.notes ? `<p class="small muted" style="margin:0">${escapeHtml(m.notes)}</p>` : ''}
            <div class="card-actions">
              <button class="btn btn-primary btn-sm" data-member-photos="${escapeHtml(m.id)}">Voir ses photos</button>
              ${canContribute() ? `<button class="btn btn-secondary btn-sm" data-member-bday="${escapeHtml(m.id)}">Album anniv.</button>` : ''}
              ${isParent() ? `<button class="btn btn-ghost btn-sm" data-member-edit="${escapeHtml(m.id)}">Modifier</button>` : ''}
              ${isParent() ? `<button class="btn btn-danger-ghost btn-sm" data-member-del="${escapeHtml(m.id)}">Suppr.</button>` : ''}
            </div>
          </div>
        </article>`;
    })
    .join('');

  grid.querySelectorAll('[data-member-photos]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeAlbumId = '';
      el('filter-member').value = btn.dataset.memberPhotos;
      switchTab('photos');
      loadPhotos();
    });
  });
  grid.querySelectorAll('[data-member-bday]').forEach((btn) => {
    btn.addEventListener('click', () => openAlbumModalPreset('birthday', btn.dataset.memberBday));
  });
  grid.querySelectorAll('[data-member-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.members.find((x) => x.id === btn.dataset.memberEdit);
      if (m) openMemberModal(m);
    });
  });
  grid.querySelectorAll('[data-member-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Supprimer cette fiche membre ?')) return;
      try {
        await apiJson(`/v1/album/members/${btn.dataset.memberDel}`, { method: 'DELETE' });
        await refreshBootstrap();
        showBanner('Fiche membre supprimée.', 'ok');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderPrintSelectors() {
  const albumOpts = '<option value="">Photos sélectionnées dans la galerie</option>' +
    state.albums.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.title)} (${a.photoCount} photos)</option>`).join('');
  el('cheerz-album-select').innerHTML = albumOpts;
  el('print-album-select').innerHTML = albumOpts;

  const products = (state.printConfig?.products || []).filter((p) => p.provider === 'prodigi');
  el('print-product-select').innerHTML = products
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} — ~${Number(p.unitPriceEur).toFixed(2)} € / photo</option>`)
    .join('');

  const noteEl = el('prodigi-mode-note');
  if (state.printConfig?.prodigiConfigured) {
    noteEl.className = state.printConfig.prodigiEnv === 'live' ? 'pill pill-teal' : 'pill pill-amber';
    noteEl.textContent = state.printConfig.prodigiEnv === 'live'
      ? 'API Prodigi active (Production)'
      : 'API Prodigi active (Sandbox test)';
  } else {
    noteEl.className = 'pill pill-amber';
    noteEl.textContent = 'Mode devis / simulation (clé PRODIGI_API_KEY non configurée)';
  }
  updateCheerzInfo();
}

function updateCheerzInfo() {
  const albumId = el('cheerz-album-select').value;
  if (albumId) {
    const a = state.albums.find((x) => x.id === albumId);
    el('cheerz-selection-info').textContent = `Album sélectionné : ${a?.title || ''} (${a?.photoCount || 0} photos HD).`;
  } else {
    const count = state.selectedIds.size;
    el('cheerz-selection-info').textContent = count > 0
      ? `${count} photo${count > 1 ? 's' : ''} cochée${count > 1 ? 's' : ''} dans la galerie.`
      : 'Sélectionnez un album ci-dessus ou cochez des photos dans l’onglet Photos.';
  }
}

function renderPrintOrders() {
  const container = el('print-orders-list');
  if (!state.printOrders.length) {
    container.innerHTML = '<div class="small muted">Aucune commande ou export enregistré pour le moment.</div>';
    return;
  }
  container.innerHTML = state.printOrders
    .map((o) => `
      <div class="row-item">
        <div>
          <strong>${escapeHtml(o.title)}</strong>
          <div class="small muted">${escapeHtml(o.provider.toUpperCase())} · ${escapeHtml(o.mode)} · ${Number(o.photoCount)} photo(s) · ~${Number(o.estimatedTotalEur || 0).toFixed(2)} €</div>
          ${o.message ? `<div class="small muted">${escapeHtml(o.message)}</div>` : ''}
        </div>
        <div style="display:flex; gap:8px; align-items:center">
          <span class="pill pill-primary">${escapeHtml(o.status)}</span>
          ${o.trackingUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(o.trackingUrl)}" target="_blank" rel="noopener noreferrer">Suivre</a>` : ''}
          ${o.prodigiOrderId ? `<button class="btn btn-ghost btn-sm" data-sync-order="${escapeHtml(o.id)}">Actualiser</button>` : ''}
        </div>
      </div>`)
    .join('');

  container.querySelectorAll('[data-sync-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiJson(`/v1/album/print-orders/${btn.dataset.syncOrder}/sync`, { method: 'POST' });
        await loadPrintOrders();
        showBanner('Statut de commande mis à jour.', 'ok');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderGroupsList() {
  const container = el('groups-list');
  container.innerHTML = state.groups
    .map((g) => `
      <div class="row-item">
        <div>
          <strong>${escapeHtml(g.emoji)} ${escapeHtml(g.name)}</strong>
          <div class="small muted">${g.isDefault ? 'Groupe par défaut' : 'Groupe personnalisé'}</div>
        </div>
        ${!g.isDefault ? `<button class="btn btn-danger-ghost btn-sm" data-del-group="${escapeHtml(g.id)}">Supprimer</button>` : `<span class="pill" style="border-color:${escapeHtml(g.colorHex)}">${escapeHtml(g.slug)}</span>`}
      </div>`)
    .join('');

  container.querySelectorAll('[data-del-group]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Supprimer ce groupe ?')) return;
      try {
        await apiJson(`/v1/album/groups/${btn.dataset.delGroup}`, { method: 'DELETE' });
        await refreshBootstrap();
        renderGroupsList();
        renderInviteGroupChecks();
        showBanner('Groupe supprimé.', 'ok');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

function renderInviteGroupChecks() {
  const defaultChecked = state.groups.filter((g) => g.slug === 'famille-proche').map((g) => g.id);
  renderCheckChips('invite-groups-checks', state.groups, 'invite-group', defaultChecked, (g) => `${escapeHtml(g.emoji)} ${escapeHtml(g.name)}`);
}

function renderInvitesList() {
  const container = el('invites-list');
  if (!state.invites.length) {
    container.innerHTML = '<div class="small muted">Aucun lien d’invitation créé.</div>';
    return;
  }
  const groupById = new Map(state.groups.map((g) => [g.id, `${g.emoji} ${g.name}`]));
  container.innerHTML = state.invites
    .map((inv) => {
      const gLabels = (inv.groupIds || []).map((id) => groupById.get(id) || id).join(', ');
      return `
        <div class="row-item" style="${inv.revoked ? 'opacity:0.55' : ''}">
          <div>
            <strong>${escapeHtml(inv.label)}</strong> <span class="pill">${escapeHtml(roleLabel(inv.role))}</span>
            <div class="small muted">${escapeHtml(inv.guestName)} · Groupes : ${escapeHtml(gLabels || 'Tous')} · ${Number(inv.useCount || 0)} visite(s)</div>
          </div>
          ${inv.revoked
            ? '<span class="pill pill-off">Révoqué</span>'
            : `<button class="btn btn-danger-ghost btn-sm" data-revoke-invite="${escapeHtml(inv.id)}">Révoquer</button>`}
        </div>`;
    })
    .join('');

  container.querySelectorAll('[data-revoke-invite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Révoquer ce lien d’invitation ?')) return;
      try {
        await apiJson(`/v1/album/invites/${btn.dataset.revokeInvite}/revoke`, { method: 'POST' });
        await loadInvites();
        showBanner('Lien révoqué.', 'ok');
      } catch (err) {
        showBanner(err.message, 'error');
      }
    });
  });
}

// --- Data loading ---
async function refreshBootstrap() {
  const data = await apiJson('/v1/album/bootstrap');
  state.actor = data.actor;
  state.groups = data.groups || [];
  state.members = data.members || [];
  state.albums = data.albums || [];
  state.birthdayAlerts = data.birthdayAlerts || [];
  state.periodicAlbumAlerts = data.periodicAlbumAlerts || [];
  state.printConfig = data.printConfig || null;
  renderActorChrome();
  renderAlerts();
  renderAlbums();
  renderMembers();
  if (isParent() && state.activeTab === 'print') renderPrintSelectors();
  if (isParent() && state.activeTab === 'sharing') {
    renderGroupsList();
    renderInviteGroupChecks();
  }
  await loadPhotos();
}

async function loadPhotos() {
  const params = new URLSearchParams();
  const g = el('filter-group').value;
  const m = el('filter-member').value;
  const from = el('filter-from').value;
  const to = el('filter-to').value;
  const fav = el('filter-fav').checked;
  if (g) params.set('groupId', g);
  if (m) params.set('memberId', m);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (fav) params.set('favorite', 'true');
  if (state.activeAlbumId) params.set('albumId', state.activeAlbumId);

  const data = await apiJson(`/v1/album/photos?${params.toString()}`);
  state.photos = data.photos || [];
  renderPhotos();
}

async function loadPrintOrders() {
  const data = await apiJson('/v1/album/print-orders');
  state.printOrders = data.orders || [];
  state.printConfig = data.printConfig || state.printConfig;
  renderPrintOrders();
}

async function loadInvites() {
  const data = await apiJson('/v1/album/invites');
  state.invites = data.invites || [];
  renderInvitesList();
}

// --- Lightbox ---
async function openLightbox(photo) {
  state.currentPhoto = photo;
  el('lb-img').src = `/v1/album/photos/${encodeURIComponent(photo.id)}/original`;
  el('lb-date').textContent = photo.takenDate ? formatDateFr(photo.takenDate) : 'Date non renseignée';
  el('lb-caption').textContent = photo.caption || 'Sans légende';
  el('lb-meta').textContent = `Ajoutée par ${photo.uploadedBy || 'Famille'}${photo.width ? ` · ${photo.width}×${photo.height}` : ''}`;
  el('lb-download-btn').href = `/v1/album/photos/${encodeURIComponent(photo.id)}/download`;
  el('lb-fav-btn').textContent = photo.favorite ? '❤️ Favori' : '🤍 Favori';

  const groupMap = new Map(state.groups.map((g) => [g.id, `${g.emoji} ${g.name}`]));
  const memberMap = new Map(state.members.map((m) => [m.id, m.name]));
  const tags = [
    ...(photo.groupIds || []).map((id) => `<span class="pill">${escapeHtml(groupMap.get(id) || 'Groupe')}</span>`),
    ...(photo.memberIds || []).map((id) => `<span class="pill pill-teal">👤 ${escapeHtml(memberMap.get(id) || 'Membre')}</span>`),
  ];
  el('lb-tags').innerHTML = tags.join('');

  const canEdit = isParent() || photo.uploadedById === state.actor?.actorId;
  el('lb-delete-btn').hidden = !canEdit;
  el('lb-edit-details').hidden = !canEdit;
  if (canEdit) {
    el('lb-edit-caption').value = photo.caption || '';
    el('lb-edit-date').value = photo.takenDate || '';
    renderCheckChips('lb-edit-groups', state.groups, 'lb-grp', photo.groupIds || [], (g) => `${escapeHtml(g.emoji)} ${escapeHtml(g.name)}`);
    renderCheckChips('lb-edit-members', state.members, 'lb-mem', photo.memberIds || [], (m) => `👤 ${escapeHtml(m.name)}`);
  }

  openModal('lightbox-modal');
  await loadComments(photo.id);
}

async function loadComments(photoId) {
  el('lb-comments').innerHTML = '<div class="small muted">Chargement…</div>';
  try {
    const data = await apiJson(`/v1/album/photos/${encodeURIComponent(photoId)}/comments`);
    state.currentComments = data.comments || [];
    if (!state.currentComments.length) {
      el('lb-comments').innerHTML = '<div class="small muted">Aucun commentaire pour le moment. Soyez le premier !</div>';
      return;
    }
    el('lb-comments').innerHTML = state.currentComments
      .map((c) => {
        const dt = c.createdAtMs ? new Date(c.createdAtMs).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'À l’instant';
        const canDel = isParent() || c.authorId === state.actor?.actorId;
        return `
          <div class="comment-item">
            <div class="comment-meta">
              <span><strong>${escapeHtml(c.authorName)}</strong> · ${escapeHtml(dt)}</span>
              ${canDel ? `<button class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:0.72rem" data-del-comment="${escapeHtml(c.id)}">✕</button>` : ''}
            </div>
            <div>${escapeHtml(c.text)}</div>
          </div>`;
      })
      .join('');

    el('lb-comments').querySelectorAll('[data-del-comment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiJson(`/v1/album/photos/${encodeURIComponent(photoId)}/comments/${encodeURIComponent(btn.dataset.delComment)}`, { method: 'DELETE' });
          await loadComments(photoId);
          await loadPhotos();
        } catch (err) {
          showBanner(err.message, 'error');
        }
      });
    });
  } catch (err) {
    el('lb-comments').innerHTML = `<div class="small" style="color:var(--danger)">${escapeHtml(err.message)}</div>`;
  }
}

// --- Modals openers ---
function openUploadModal() {
  el('upload-form').reset();
  el('upload-date').value = new Date().toISOString().slice(0, 10);
  el('upload-progress').hidden = true;
  el('upload-album').innerHTML = '<option value="">Aucun album</option>' +
    state.albums.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.title)}</option>`).join('');
  if (state.activeAlbumId) el('upload-album').value = state.activeAlbumId;
  const defGroups = state.groups.filter((g) => g.slug === 'famille-proche').map((g) => g.id);
  renderCheckChips('upload-groups-checks', state.groups, 'up-grp', defGroups.length ? defGroups : state.groups.slice(0, 1).map((g) => g.id), (g) => `${escapeHtml(g.emoji)} ${escapeHtml(g.name)}`);
  renderCheckChips('upload-members-checks', state.members, 'up-mem', [], (m) => `👤 ${escapeHtml(m.name)}`);
  openModal('upload-modal');
}

function syncAlbumModeFields() {
  const mode = el('album-mode').value;
  el('album-member-wrap').hidden = !(mode === 'birthday' || mode === 'child_periodic' || mode === 'period');
  el('album-start-wrap').hidden = mode !== 'period';
  el('album-end-wrap').hidden = mode !== 'period';
}

function openAlbumModalPreset(mode = 'manual', memberId = '') {
  el('album-form').reset();
  el('album-mode').value = mode;
  el('album-member').innerHTML = '<option value="">— Choisir un membre —</option>' +
    state.members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');
  if (memberId) {
    el('album-member').value = memberId;
    const m = state.members.find((x) => x.id === memberId);
    if (m && mode === 'birthday') {
      el('album-title').value = `Anniversaire de ${m.name} — ${m.turningAge || ''} ans`.replace('—  ans', '');
    } else if (m && mode === 'child_periodic') {
      el('album-title').value = `Album de ${m.name}`;
    }
  }
  const defGroups = state.groups.filter((g) => g.slug === 'famille-proche').map((g) => g.id);
  renderCheckChips('album-groups-checks', state.groups, 'alb-grp', defGroups.length ? defGroups : state.groups.map((g) => g.id), (g) => `${escapeHtml(g.emoji)} ${escapeHtml(g.name)}`);
  syncAlbumModeFields();
  openModal('album-modal');
}

function openMemberModal(member = null) {
  el('member-form').reset();
  state.editingAvatarBase64 = member?.avatarBase64 || '';
  el('member-id').value = member?.id || '';
  el('member-modal-title').textContent = member ? `Modifier ${member.name}` : 'Ajouter un membre';
  el('member-name').value = member?.name || '';
  el('member-relation').value = member?.relation || '';
  el('member-birth').value = member?.birthDate || '';
  el('member-freq').value = String(member?.printFrequencyMonths || 0);
  el('member-notes').value = member?.notes || '';
  openModal('member-modal');
}

// --- Session Login ---
async function exchangeTokenAndBoot(token) {
  clearBanner();
  await apiJson('/v1/album/session', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  await refreshBootstrap();
}

function bindEvents() {
  // Close modals
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  // Auth forms
  el('token-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = el('token-input').value;
    const token = extractTokenFromInput(raw);
    if (!token) return;
    try {
      await exchangeTokenAndBoot(token);
      el('token-input').value = '';
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('admin-google-btn').addEventListener('click', async () => {
    if (!firebaseAuth) {
      showBanner('Connexion Google non configurée.', 'error');
      return;
    }
    try {
      const cred = await signInWithPopup(firebaseAuth, new GoogleAuthProvider());
      const idToken = await cred.user.getIdToken();
      await exchangeTokenAndBoot(idToken);
    } catch (err) {
      showBanner(err.message || 'Échec de la connexion Google.', 'error');
    }
  });

  el('logout-btn').addEventListener('click', async () => {
    await apiJson('/v1/album/logout', { method: 'POST' }).catch(() => {});
    state.actor = null;
    state.photos = [];
    state.albums = [];
    state.members = [];
    state.selectedIds.clear();
    renderActorChrome();
    showBanner('Vous êtes déconnecté.', 'info');
  });

  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Filters & selection
  ['filter-group', 'filter-member', 'filter-from', 'filter-to', 'filter-fav'].forEach((id) => {
    el(id).addEventListener('change', () => loadPhotos().catch((e) => showBanner(e.message, 'error')));
  });
  el('refresh-photos-btn').addEventListener('click', () => refreshBootstrap().catch((e) => showBanner(e.message, 'error')));
  el('toggle-select-btn').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedIds.clear();
    renderPhotos();
  });
  el('sel-clear-btn').addEventListener('click', () => {
    state.selectedIds.clear();
    state.selectMode = false;
    renderPhotos();
  });
  el('sel-zip-btn').addEventListener('click', async () => {
    try {
      await downloadZip({ photoIds: [...state.selectedIds], title: 'Selection_Famille' });
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });
  el('sel-cheerz-btn').addEventListener('click', async () => {
    try {
      await downloadZip({ photoIds: [...state.selectedIds], title: 'Selection_Cheerz' });
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });
  el('sel-album-btn').addEventListener('click', () => {
    el('assign-album-select').innerHTML = state.albums
      .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.title)}</option>`)
      .join('');
    if (!state.albums.length) {
      showBanner('Créez d’abord un album dans l’onglet Albums.', 'info');
      return;
    }
    openModal('assign-album-modal');
  });
  el('sel-print-btn').addEventListener('click', () => {
    switchTab('print');
    el('print-album-select').value = '';
    el('cheerz-album-select').value = '';
    updateCheerzInfo();
  });

  // Assign album submit
  el('assign-album-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const albumId = el('assign-album-select').value;
    if (!albumId || !state.selectedIds.size) return;
    try {
      await apiJson(`/v1/album/albums/${encodeURIComponent(albumId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ addPhotoIds: [...state.selectedIds] }),
      });
      closeModal('assign-album-modal');
      state.selectedIds.clear();
      state.selectMode = false;
      await refreshBootstrap();
      showBanner('Photos ajoutées à l’album.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  // Upload
  el('open-upload-btn').addEventListener('click', openUploadModal);
  el('upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = [...(el('upload-files').files || [])];
    if (!files.length) return;
    const groupIds = getCheckedValues('upload-groups-checks');
    const memberIds = getCheckedValues('upload-members-checks');
    const caption = el('upload-caption').value.trim();
    const albumId = el('upload-album').value;
    const chosenDate = el('upload-date').value;
    const btn = el('upload-submit-btn');
    const prog = el('upload-progress');
    btn.disabled = true;
    prog.hidden = false;

    try {
      let okCount = 0;
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        prog.textContent = `Envoi ${i + 1} / ${files.length} : ${f.name}…`;
        const hd = await resizeImageFile(f, 2400, 0.9);
        const thumb = await resizeImageFile(f, 480, 0.78);
        await apiJson('/v1/album/photos', {
          method: 'POST',
          body: JSON.stringify({
            imageBase64: hd.base64,
            thumbBase64: thumb.base64,
            width: hd.width,
            height: hd.height,
            caption,
            takenDate: chosenDate || getFileDateIso(f),
            groupIds,
            memberIds,
            albumIds: albumId ? [albumId] : [],
          }),
        });
        okCount += 1;
      }
      closeModal('upload-modal');
      await refreshBootstrap();
      showBanner(`${okCount} photo${okCount > 1 ? 's' : ''} ajoutée${okCount > 1 ? 's' : ''} en HD !`, 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    } finally {
      btn.disabled = false;
      prog.hidden = true;
    }
  });

  // Lightbox actions
  el('lb-fav-btn').addEventListener('click', async () => {
    const p = state.currentPhoto;
    if (!p) return;
    try {
      const next = !p.favorite;
      const out = await apiJson(`/v1/album/photos/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ favorite: next }),
      });
      state.currentPhoto = out.photo;
      el('lb-fav-btn').textContent = out.photo.favorite ? '❤️ Favori' : '🤍 Favori';
      await loadPhotos();
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('lb-delete-btn').addEventListener('click', async () => {
    const p = state.currentPhoto;
    if (!p || !confirm('Supprimer définitivement cette photo et ses commentaires ?')) return;
    try {
      await apiJson(`/v1/album/photos/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      closeModal('lightbox-modal');
      await refreshBootstrap();
      showBanner('Photo supprimée.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('lb-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = state.currentPhoto;
    if (!p) return;
    try {
      const out = await apiJson(`/v1/album/photos/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          caption: el('lb-edit-caption').value.trim(),
          takenDate: el('lb-edit-date').value,
          groupIds: getCheckedValues('lb-edit-groups'),
          memberIds: getCheckedValues('lb-edit-members'),
        }),
      });
      await loadPhotos();
      await openLightbox(out.photo);
      showBanner('Photo mise à jour.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('lb-comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = state.currentPhoto;
    const text = el('lb-comment-input').value.trim();
    if (!p || !text) return;
    try {
      await apiJson(`/v1/album/photos/${encodeURIComponent(p.id)}/comments`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      el('lb-comment-input').value = '';
      await loadComments(p.id);
      await loadPhotos();
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  // Albums
  el('open-album-modal-btn').addEventListener('click', () => openAlbumModalPreset('manual'));
  el('album-mode').addEventListener('change', syncAlbumModeFields);
  el('album-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const autoMode = el('album-mode').value;
      const body = {
        autoMode,
        title: el('album-title').value.trim(),
        description: el('album-desc').value.trim(),
        memberId: el('album-member').value,
        periodStart: el('album-start').value,
        periodEnd: el('album-end').value,
        groupIds: getCheckedValues('album-groups-checks'),
        photoIds: autoMode === 'manual' ? [...state.selectedIds] : [],
      };
      const out = await apiJson('/v1/album/albums', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      closeModal('album-modal');
      await refreshBootstrap();
      switchTab('albums');
      showBanner(`Album « ${out.album.title} » créé (${out.album.photoCount} photos) !`, 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  // Members
  el('open-member-modal-btn').addEventListener('click', () => openMemberModal());
  el('member-avatar-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const resized = await resizeImageFile(f, 220, 0.72);
      state.editingAvatarBase64 = resized.base64;
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });
  el('member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = el('member-id').value;
    const body = {
      name: el('member-name').value.trim(),
      relation: el('member-relation').value.trim(),
      birthDate: el('member-birth').value,
      printFrequencyMonths: parseInt(el('member-freq').value || '0', 10),
      notes: el('member-notes').value.trim(),
      avatarBase64: state.editingAvatarBase64,
    };
    try {
      if (id) {
        await apiJson(`/v1/album/members/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
      } else {
        await apiJson('/v1/album/members', { method: 'POST', body: JSON.stringify(body) });
      }
      closeModal('member-modal');
      await refreshBootstrap();
      showBanner('Fiche membre enregistrée.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  // Print & Cheerz
  el('cheerz-album-select').addEventListener('change', updateCheerzInfo);
  el('cheerz-download-btn').addEventListener('click', async () => {
    const albumId = el('cheerz-album-select').value;
    const photoIds = albumId ? [] : [...state.selectedIds];
    if (!albumId && photoIds.length === 0) {
      showBanner('Sélectionnez un album ou cochez des photos dans la galerie.', 'info');
      return;
    }
    try {
      const a = state.albums.find((x) => x.id === albumId);
      await downloadZip({ albumId, photoIds, title: a?.title || 'Selection_Cheerz' });
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('print-quote-btn').addEventListener('click', async () => {
    const albumId = el('print-album-select').value;
    const album = state.albums.find((x) => x.id === albumId);
    const photoCount = album ? album.photoCount : state.selectedIds.size;
    if (photoCount <= 0) {
      showBanner('Choisissez un album contenant des photos ou cochez des photos.', 'info');
      return;
    }
    try {
      const q = await apiJson('/v1/album/print-orders/quote', {
        method: 'POST',
        body: JSON.stringify({
          productId: el('print-product-select').value,
          photoCount,
          copies: parseInt(el('print-copies').value || '1', 10),
          shippingMethod: el('print-shipping-method').value,
          countryCode: el('print-country').value.trim() || 'FR',
        }),
      });
      const box = el('quote-result');
      box.innerHTML = `
        <strong>Estimation : ${Number(q.totalEur).toFixed(2)} ${escapeHtml(q.currency)}</strong>
        <div class="small muted">${q.photoCount} photo(s) × ${q.copies} ex. : ${Number(q.itemsTotalEur).toFixed(2)} € + livraison ${Number(q.shippingEur).toFixed(2)} €</div>
        <div class="small muted" style="margin-top:4px">${escapeHtml(q.note)}</div>`;
      box.hidden = false;
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('print-order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const albumId = el('print-album-select').value;
    const photoIds = albumId ? [] : [...state.selectedIds];
    if (!albumId && photoIds.length === 0) {
      showBanner('Sélectionnez un album ou des photos à imprimer.', 'info');
      return;
    }
    try {
      const out = await apiJson('/v1/album/print-orders', {
        method: 'POST',
        body: JSON.stringify({
          albumId,
          photoIds,
          productId: el('print-product-select').value,
          copies: parseInt(el('print-copies').value || '1', 10),
          shippingMethod: el('print-shipping-method').value,
          recipient: {
            name: el('print-name').value.trim(),
            email: el('print-email').value.trim(),
            address: {
              line1: el('print-line1').value.trim(),
              postalOrZipCode: el('print-zip').value.trim(),
              townOrCity: el('print-city').value.trim(),
              countryCode: (el('print-country').value.trim() || 'FR').toUpperCase(),
            },
          },
        }),
      });
      await loadPrintOrders();
      showBanner(out.order.message || 'Commande enregistrée.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  // Groups & invites
  el('group-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiJson('/v1/album/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: el('group-name').value.trim(),
          emoji: el('group-emoji').value.trim() || '🎉',
          colorHex: el('group-color').value,
        }),
      });
      el('group-form').reset();
      el('group-emoji').value = '🎉';
      el('group-color').value = '#0F766E';
      await refreshBootstrap();
      renderGroupsList();
      renderInviteGroupChecks();
      showBanner('Groupe créé.', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const out = await apiJson('/v1/album/invites', {
        method: 'POST',
        body: JSON.stringify({
          label: el('invite-label').value.trim(),
          guestName: el('invite-guest').value.trim(),
          role: el('invite-role').value,
          groupIds: getCheckedValues('invite-groups-checks'),
        }),
      });
      el('invite-qr-title').textContent = `Lien prêt pour ${out.invite.guestName}`;
      el('invite-qr-img').src = out.qrDataUrl;
      el('invite-qr-url').value = out.inviteUrl;
      el('invite-qr-box').hidden = false;
      el('invite-form').reset();
      renderInviteGroupChecks();
      await loadInvites();
      showBanner('Lien d’invitation généré !', 'ok');
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  el('invite-copy-btn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(el('invite-qr-url').value);
    showBanner('Lien d’invitation copié !', 'ok');
  });
}

async function init() {
  bindEvents();

  // Check URL hash #token=...
  const hash = window.location.hash || '';
  const match = hash.match(/token=([^&]+)/i);
  if (match) {
    const rawToken = decodeURIComponent(match[1]);
    history.replaceState(null, '', window.location.pathname + window.location.search);
    try {
      await exchangeTokenAndBoot(rawToken);
      return;
    } catch (err) {
      showBanner(err.message, 'error');
    }
  }

  // Try existing cookie session silently
  try {
    await refreshBootstrap();
  } catch {
    renderActorChrome();
  }
}

init();
