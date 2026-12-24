// FRENTE DE ADMINISTRACIÓN · admin.html
// Requiere sesión de Supabase Auth. El registro de usuarios debe estar desactivado.
'use strict';

(function () {
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');

  const CONFIG_OK =
    typeof SUPABASE_CONFIGURADO !== 'undefined' && SUPABASE_CONFIGURADO === true;
  const SDK_OK = typeof supabase !== 'undefined';

  let sb = null;
  let setupError = '';

  if (!CONFIG_OK) {
    setupError = 'config';
  } else if (!SDK_OK) {
    setupError = 'sdk';
  } else {
    try {
      const url = String(SUPABASE_URL || '').trim().replace(/\/+$/, '');
      const key = String(SUPABASE_ANON_KEY || '').trim();
      sb = supabase.createClient(url, key);
    } catch (error) {
      console.error(error);
      setupError = 'config';
    }
  }

  const ST = { draft: 'Borrador', open: 'Abierta', closed: 'Cerrada' };
  const MAX_FILE = 3 * 1024 * 1024;
  const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const CLAIM_MINUTES = 30;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const PHOTO_PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i;

  const state = {
    session: null,
    email: '',
    electionId: null,
    electionTitle: '',
    tab: 'papeleta', // papeleta | codigos | resultados
    codes: [],
    qrReady: true,
    renderId: 0,
  };

  let toastTimer = null;

  // ------------------------------------------------------------------
  // Utilidades
  // ------------------------------------------------------------------
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  async function q(promise) {
    const result = await promise;
    if (result.error) throw result.error;
    return result.data;
  }

  function photoUrl(path) {
    if (!path || !sb) return '';
    return sb.storage.from('fotos').getPublicUrl(path).data.publicUrl;
  }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function formatDate(value) {
    if (!value) return '';
    try {
      return new Date(value).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
    } catch (_) {
      return '';
    }
  }

  function slugify(text) {
    return String(text || 'votacion')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '').slice(0, 60) || 'votacion';
  }

  function showToast(message, type) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = 'toast';
    }, 3600);
  }

  function errorMessage(error) {
    let message = '';
    if (error && typeof error === 'object') {
      message = error.message || error.error_description || error.details || '';
    } else {
      message = String(error || '');
    }
    message = String(message).trim();
    if (!message) message = 'Ocurrió un error inesperado.';
    if (/failed to fetch|networkerror|network request failed|load failed|fetch/i.test(message)) {
      return 'No se pudo conectar. Revisa tu internet e intenta de nuevo.';
    }
    return message;
  }

  function authMessage(error) {
    const message = String((error && error.message) || error || '');
    if (/invalid login credentials/i.test(message)) return 'Correo o contraseña incorrectos.';
    if (/email not confirmed/i.test(message)) return 'Debes confirmar tu correo antes de entrar.';
    if (/too many requests|rate limit/i.test(message)) return 'Demasiados intentos. Espera un momento.';
    if (/failed to fetch|network/i.test(message)) return 'No se pudo conectar. Revisa tu internet.';
    return message || 'No se pudo iniciar sesión.';
  }

  function loadingHtml(message) {
    return '<div class="loading"><span class="spinner" aria-hidden="true"></span> ' + esc(message) + '</div>';
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* continúa con el método clásico */ }

    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { /* sin soporte */ }
    area.remove();
    return ok;
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
  }

  async function removePhotos(paths) {
    const list = [];
    (Array.isArray(paths) ? paths : []).forEach(function (path) {
      if (typeof path !== 'string') return;
      const clean = path.trim();
      if (!clean || !PHOTO_PATH_RE.test(clean)) return;
      if (list.indexOf(clean) === -1) list.push(clean);
    });
    if (!list.length || !sb) return;
    try {
      const result = await sb.storage.from('fotos').remove(list);
      if (result.error) console.warn('No se pudieron borrar algunas fotos:', result.error.message);
    } catch (error) {
      console.warn(error);
    }
  }

  function requireId(value, message) {
    const id = String(value == null ? '' : value).trim();
    if (!UUID_RE.test(id)) throw new Error(message);
    return id;
  }

  function photoExt(file) {
    const ext = MIME_EXT[file.type];
    if (!ext) throw new Error('La foto debe ser JPG, PNG o WebP.');
    if (file.size > MAX_FILE) throw new Error('La foto no puede superar 3 MB.');
    return ext;
  }

  async function countCodes(electionId, mode) {
    let query = sb.from('codes')
      .select('code', { count: 'exact', head: true })
      .eq('election_id', electionId);

    if (mode === 'used') {
      query = query.not('used_at', 'is', null);
    } else if (mode === 'claimed') {
      const cutoff = new Date(Date.now() - CLAIM_MINUTES * 60000).toISOString();
      query = query.is('used_at', null).gt('claimed_at', cutoff);
    }

    const result = await query;
    if (result.error) throw result.error;
    return result.count || 0;
  }

  async function fetchUnusedCodes(electionId, withClaims) {
    const all = [];
    const pageSize = 1000;
    const cutoff = Date.now() - CLAIM_MINUTES * 60000;
    // Tope de seguridad: 50 000 códigos sin usar por elección.
    for (let from = 0; from < 50000; from += pageSize) {
      const result = await sb.from('codes')
        .select(withClaims ? 'code, claimed_at' : 'code')
        .eq('election_id', electionId)
        .is('used_at', null)
        .order('code')
        .range(from, from + pageSize - 1);
      if (result.error) throw result.error;
      const page = result.data || [];
      page.forEach(function (row) {
        if (!withClaims || !row.claimed_at || new Date(row.claimed_at).getTime() < cutoff) {
          all.push(row.code);
        }
      });
      if (page.length < pageSize) break;
    }
    return all;
  }

  // ------------------------------------------------------------------
  // Pantallas base
  // ------------------------------------------------------------------
  function renderSetupError(kind) {
    state.renderId += 1;
    const isSdk = kind === 'sdk';
    app.innerHTML =
      '<section class="card hero">' +
        '<div class="hero-icon" aria-hidden="true">' + (isSdk ? '📡' : '🛠️') + '</div>' +
        '<h1>' + (isSdk ? 'No se pudo cargar Supabase' : 'Falta configurar Supabase') + '</h1>' +
        '<p>' + (isSdk
          ? 'Revisa tu conexión a internet y recarga la página. El SDK se carga desde un CDN.'
          : 'Abre <b>assets/config.js</b> y pega la URL y la anon key de tu proyecto de Supabase. Luego recarga esta página.') +
        '</p>' +
      '</section>';
  }

  function renderError(error) {
    const message = errorMessage(error);
    if (/jwt|token.*expired|invalid.*token|unauthorized/i.test(message)) {
      state.session = null;
      state.electionId = null;
      renderLogin('Tu sesión expiró. Vuelve a iniciar sesión.');
      return;
    }
    app.innerHTML =
      '<section class="card hero">' +
        '<div class="hero-icon" aria-hidden="true">⚠️</div>' +
        '<h1>No se pudo cargar</h1>' +
        '<p>' + esc(message) + '</p>' +
        '<button class="btn primary" type="button" data-action="retry">Reintentar</button>' +
      '</section>';
  }

  function renderLogin(message) {
    state.renderId += 1;
    state.session = null;
    state.electionId = null;
    document.title = 'Entrar · Administración';
    const errorBox = message
      ? '<p id="login-error" class="alert error" role="alert">' + esc(message) + '</p>'
      : '<p id="login-error" class="alert error hidden" role="alert"></p>';

    app.innerHTML =
      '<section class="card login-card">' +
        '<div class="hero-icon" aria-hidden="true">🔐</div>' +
        '<h1>Administración</h1>' +
        '<p class="muted">Entra con el correo y la contraseña del administrador.</p>' +
        '<form data-form="login" class="form-stack" novalidate>' +
          '<label class="field" for="login-email">' +
            '<span class="field-label">Correo</span>' +
            '<input id="login-email" type="email" name="email" autocomplete="username" required>' +
          '</label>' +
          '<label class="field" for="login-password">' +
            '<span class="field-label">Contraseña</span>' +
            '<input id="login-password" type="password" name="password" autocomplete="current-password" required>' +
          '</label>' +
          errorBox +
          '<button class="btn primary block" type="submit">Entrar</button>' +
        '</form>' +
        '<p class="small muted center mt-12 mb-0">Solo el administrador puede entrar. El registro de nuevos usuarios debe estar desactivado en Supabase.</p>' +
      '</section>' +
      '<p class="small muted center"><a href="index.html">Ir a la pantalla de voto</a></p>';

    const email = document.getElementById('login-email');
    if (email) email.focus();
  }

  function setLoginError(message) {
    const box = document.getElementById('login-error');
    if (!box) return;
    box.textContent = message;
    box.classList.remove('hidden');
    const email = document.getElementById('login-email');
    if (email) email.focus();
  }

  // ------------------------------------------------------------------
  // Lista de elecciones
  // ------------------------------------------------------------------
  async function renderHome() {
    const token = ++state.renderId;
    document.title = 'Elecciones · Administración';
    app.innerHTML = loadingHtml('Cargando elecciones…');

    try {
      const elections = await q(
        sb.from('elections').select('*').order('created_at', { ascending: false })
      );
      if (token !== state.renderId) return;

      const cards = elections.length
        ? elections.map(function (election) {
            return '<a class="card election-link" href="#" data-action="open-election" data-id="' + esc(election.id) + '">' +
              '<span class="grow">' +
                '<span class="title">' + esc(election.title) + '</span>' +
                '<span class="meta">Creada el ' + esc(formatDate(election.created_at)) + '</span>' +
              '</span>' +
              '<span class="badge ' + esc(election.status) + '">' + esc(ST[election.status] || election.status) + '</span>' +
            '</a>';
          }).join('')
        : '<div class="card empty">Todavía no hay elecciones. Crea la primera abajo.</div>';

      app.innerHTML =
        '<div class="page-head">' +
          '<div>' +
            '<h1>Elecciones</h1>' +
            '<p class="sub">' + esc(state.email || 'Administrador') + '</p>' +
          '</div>' +
          '<div class="row tight">' +
            '<a class="btn small ghost" href="index.html" target="_blank" rel="noopener">Ver papeleta ↗</a>' +
            '<button class="btn small ghost" type="button" data-action="logout">Salir</button>' +
          '</div>' +
        '</div>' +
        '<section class="card">' +
          '<h2>Nueva elección</h2>' +
          '<form data-form="create-election" class="row">' +
            '<input name="title" class="grow" placeholder="Ej: Elección de personero 2026" maxlength="120" required>' +
            '<button class="btn primary" type="submit">Crear</button>' +
          '</form>' +
        '</section>' +
        '<h2 class="section-title">Tus elecciones</h2>' +
        cards;
    } catch (error) {
      if (token !== state.renderId) return;
      renderError(error);
    }
  }

  // ------------------------------------------------------------------
  // Panel de una elección
  // ------------------------------------------------------------------
  async function renderManage() {
    if (!state.electionId) return renderHome();

    const id = state.electionId;
    const token = ++state.renderId;
    document.title = 'Elección · Administración';
    app.innerHTML = loadingHtml('Cargando elección…');

    try {
      const results = await Promise.all([
        q(sb.from('elections').select('*').eq('id', id).single()),
        q(sb.from('positions').select('*').eq('election_id', id).order('created_at')),
        countCodes(id, 'total'),
        countCodes(id, 'used'),
      ]);

      const election = results[0];
      const positions = results[1];
      const totalCodes = results[2];
      const usedCodes = results[3];
      const positionIds = positions.map(function (position) { return position.id; });

      let claimedCodes = 0;
      let qrReady = true;
      try {
        claimedCodes = await countCodes(id, 'claimed');
      } catch (error) {
        if (/claimed_at|column.*does not exist|schema cache/i.test(errorMessage(error))) {
          qrReady = false;
        } else {
          throw error;
        }
      }
      state.qrReady = qrReady;

      const extra = await Promise.all([
        positionIds.length
          ? q(sb.from('candidates').select('*').in('position_id', positionIds).order('created_at'))
          : [],
        state.tab === 'resultados'
          ? q(sb.rpc('results', { p_election: id }))
          : [],
        state.tab === 'codigos'
          ? fetchUnusedCodes(id, qrReady)
          : [],
      ]);

      const candidates = extra[0];
      const voteResults = extra[1];
      const freeCodes = extra[2];

      if (token !== state.renderId) return;

      state.electionTitle = election.title;
      state.codes = freeCodes;
      document.title = election.title + ' · Administración';

      const allowBlank = Boolean(election.allow_blank);

      let content = '';
      if (state.tab === 'codigos') {
        content = codesTab(totalCodes, usedCodes, claimedCodes, freeCodes, qrReady);
      } else if (state.tab === 'resultados') {
        content = resultsTab(positions, candidates, voteResults, totalCodes, usedCodes, allowBlank);
      } else {
        content = papeletaTab(positions, candidates, allowBlank);
      }

      app.innerHTML =
        '<div class="page-head">' +
          '<div>' +
            '<button class="btn linklike" type="button" data-action="back-home">← Elecciones</button>' +
            '<h1>' + esc(election.title) + '</h1>' +
            '<p class="sub">' + esc(ST[election.status] || election.status) + ' · ' +
              positions.length + ' cargo(s) · ' + candidates.length + ' candidato(s)</p>' +
          '</div>' +
          '<div class="row tight">' +
            '<a class="btn small ghost" href="index.html" target="_blank" rel="noopener">Ver papeleta ↗</a>' +
            '<button class="btn small ghost" type="button" data-action="logout">Salir</button>' +
          '</div>' +
        '</div>' +
        (election.status === 'open'
          ? '<div class="alert warn">La votación está abierta. Los cambios en la papeleta se ven al instante: evita editarla mientras la gente vota.</div>'
          : '') +
        '<section class="card">' +
          '<h2>Datos de la elección</h2>' +
          '<form data-form="rename-election" class="row">' +
            '<input name="title" class="grow" value="' + esc(election.title) + '" maxlength="120" required>' +
            '<button class="btn" type="submit">Guardar título</button>' +
          '</form>' +
          '<div class="row mt-12">' + statusButtons(election.status) + '</div>' +
        '</section>' +
        '<div class="stat-grid">' +
          '<div class="stat"><span class="n">' + positions.length + '</span><span class="l">Cargos</span></div>' +
          '<div class="stat"><span class="n">' + candidates.length + '</span><span class="l">Candidatos</span></div>' +
          '<div class="stat"><span class="n">' + totalCodes + '</span><span class="l">Códigos</span></div>' +
          '<div class="stat"><span class="n">' + usedCodes + '</span><span class="l">Votos emitidos</span></div>' +
        '</div>' +
        '<div class="tabs" role="tablist">' +
          tabButton('papeleta', 'Papeleta') +
          tabButton('codigos', 'Códigos') +
          tabButton('resultados', 'Resultados') +
        '</div>' +
        content +
        (state.tab === 'papeleta' ? dangerZone() : '');
    } catch (error) {
      if (token !== state.renderId) return;
      if (error && error.code === 'PGRST116') {
        state.electionId = null;
        showToast('La elección ya no existe.', 'error');
        return renderHome();
      }
      renderError(error);
    }
  }

  function statusButtons(current) {
    const buttons = [];
    if (current !== 'open') {
      buttons.push('<button class="btn primary" type="button" data-action="set-status" data-status="open">' +
        (current === 'closed' ? 'Reabrir votación' : 'Abrir votación') + '</button>');
    }
    if (current === 'open') {
      buttons.push('<button class="btn danger" type="button" data-action="set-status" data-status="closed">Cerrar votación</button>');
    }
    if (current !== 'draft') {
      buttons.push('<button class="btn ghost" type="button" data-action="set-status" data-status="draft">Volver a borrador</button>');
    }
    return buttons.join('');
  }

  function tabButton(key, label) {
    const active = state.tab === key;
    return '<button class="tab' + (active ? ' active' : '') + '" type="button" role="tab" ' +
      'aria-selected="' + active + '" data-action="tab" data-tab="' + key + '">' + label + '</button>';
  }

  function papeletaTab(positions, candidates, allowBlank) {
    const blocks = positions.length
      ? positions.map(function (position) {
          const list = candidates.filter(function (candidate) {
            return candidate.position_id === position.id;
          });
          return positionAdmin(position, list);
        }).join('')
      : '<div class="card empty">Agrega el primer cargo de la papeleta.</div>';

    return blankOptionsCard(allowBlank) +
      '<h2 class="section-title">Cargos y candidatos</h2>' +
      blocks +
      '<section class="card">' +
        '<h2>Agregar cargo</h2>' +
        '<form data-form="add-position" class="row">' +
          '<input name="name" class="grow" placeholder="Ej: Personero, Contralor…" maxlength="120" required>' +
          '<button class="btn primary" type="submit">+ Cargo</button>' +
        '</form>' +
      '</section>';
  }

  function blankOptionsCard(allowBlank) {
    const on = Boolean(allowBlank);

    return '<section class="card">' +
      '<h2>Opciones de la papeleta</h2>' +
      '<div class="switch-row">' +
        '<div class="switch-copy">' +
          '<label class="switch-title" for="allow-blank">Permitir voto en blanco</label>' +
          '<p id="allow-blank-help" class="small muted mb-0">Si está desactivado, el votante debe elegir a un candidato en cada cargo.</p>' +
        '</div>' +
        '<span class="switch-control">' +
          '<input id="allow-blank" class="switch-input" type="checkbox" role="switch" ' +
            'aria-checked="' + (on ? 'true' : 'false') + '" aria-describedby="allow-blank-help" ' +
            'data-toggle-blank="1"' + (on ? ' checked' : '') + '>' +
          '<span class="switch-track" aria-hidden="true"></span>' +
        '</span>' +
      '</div>' +
    '</section>';
  }

  function positionAdmin(position, candidates) {
    const list = candidates.length
      ? candidates.map(candidateAdmin).join('')
      : '<p class="small muted">Sin candidatos todavía.</p>';

    return '<section class="card admin-pos">' +
      '<div class="admin-pos-head">' +
        '<h3>' + esc(position.name) + '</h3>' +
        '<button class="btn small danger" type="button" data-action="delete-position" ' +
          'data-id="' + esc(position.id) + '" data-name="' + esc(position.name) + '">Borrar</button>' +
      '</div>' +
      '<div class="admin-pos-body">' +
        '<form data-form="rename-position" class="row">' +
          '<input type="hidden" name="id" value="' + esc(position.id) + '">' +
          '<input name="name" class="grow" value="' + esc(position.name) + '" maxlength="120" required>' +
          '<button class="btn small" type="submit">Renombrar</button>' +
        '</form>' +
        list +
        '<form data-form="add-candidate" class="form-stack mt-12">' +
          '<input type="hidden" name="position_id" value="' + esc(position.id) + '">' +
          '<input name="name" placeholder="Nombre del candidato" maxlength="120" required>' +
          '<div class="file-row">' +
            '<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" aria-label="Foto del candidato">' +
            '<span class="small muted">JPG, PNG o WebP · máx. 3 MB</span>' +
          '</div>' +
          '<button class="btn primary block" type="submit">+ Agregar candidato</button>' +
        '</form>' +
      '</div>' +
    '</section>';
  }

  function candidateAdmin(candidate) {
    const thumb = candidate.photo_path
      ? '<img class="thumb" src="' + esc(photoUrl(candidate.photo_path)) + '" alt="" loading="lazy">'
      : '<span class="thumb" aria-hidden="true">👤</span>';

    const photoText = candidate.photo_path ? 'Cambiar foto' : 'Subir foto';

    return '<div class="candidate-row">' +
      thumb +
      '<form data-form="rename-candidate" class="row tight grow">' +
        '<input type="hidden" name="id" value="' + esc(candidate.id) + '">' +
        '<input name="name" class="grow" value="' + esc(candidate.name) + '" maxlength="120" ' +
          'aria-label="Nombre del candidato" required>' +
        '<button class="btn small" type="submit">Guardar</button>' +
      '</form>' +
      '<label class="btn small file-btn">' +
        '<input type="file" accept="image/jpeg,image/png,image/webp" ' +
          'data-photo-candidate="' + esc(candidate.id) + '" ' +
          'data-photo-current="' + esc(candidate.photo_path || '') + '" ' +
          'aria-label="' + esc(photoText + ' de ' + candidate.name) + '">' +
        '<span aria-hidden="true">' + photoText + '</span>' +
      '</label>' +
      '<button class="btn small danger" type="button" data-action="delete-candidate" ' +
        'data-id="' + esc(candidate.id) + '" data-name="' + esc(candidate.name) + '" ' +
        'data-photo="' + esc(candidate.photo_path || '') + '" aria-label="Borrar candidato">✕</button>' +
    '</div>';
  }

  function dangerZone() {
    return '<section class="danger-zone">' +
      '<h2>Zona peligrosa</h2>' +
      '<p>Borrar la elección elimina sus cargos, candidatos, códigos y votos. No se puede deshacer.</p>' +
      '<button class="btn danger" type="button" data-action="delete-election">Borrar esta elección</button>' +
    '</section>';
  }

  // ------------------------------------------------------------------
  // Pestaña: códigos
  // ------------------------------------------------------------------
  function codesTab(total, used, claimed, free, qrReady) {
    const freeCount = Math.max(0, total - used - claimed);
    const pct = total ? Math.round((used / total) * 100) : 0;

    const list = free.length
      ? '<div class="code-toolbar">' +
          '<button class="btn small" type="button" data-action="copy-all-codes">Copiar todos</button>' +
          '<button class="btn small" type="button" data-action="download-codes">Descargar CSV</button>' +
        '</div>' +
        '<details class="panel"' + (free.length <= 80 ? ' open' : '') + '>' +
          '<summary>Ver códigos disponibles (' + free.length + ')</summary>' +
          '<div class="code-chips">' + free.map(codeChip).join('') + '</div>' +
        '</details>' +
        (free.length < freeCount
          ? '<p class="small muted mt-12 mb-0">Mostrando ' + free.length + ' de ' + freeCount + ' códigos disponibles.</p>'
          : '')
      : '<p class="small muted">No hay códigos disponibles.</p>';

    const qrBlock = qrReady
      ? qrCard()
      : '<section class="card">' +
          '<h2>QR para votar</h2>' +
          '<div class="alert warn" role="alert">' +
            'Para activar el QR, vuelve a ejecutar <b>schema.sql</b> en Supabase. ' +
            'Mientras tanto, los códigos manuales siguen funcionando.' +
          '</div>' +
        '</section>';

    return '<h2 class="section-title">Códigos de votantes</h2>' +
      '<div class="stat-grid">' +
        '<div class="stat"><span class="n">' + total + '</span><span class="l">Generados</span></div>' +
        '<div class="stat"><span class="n">' + used + '</span><span class="l">Usados</span></div>' +
        '<div class="stat"><span class="n">' + claimed + '</span><span class="l">Entregados</span></div>' +
        '<div class="stat"><span class="n">' + freeCount + '</span><span class="l">Disponibles</span></div>' +
      '</div>' +
      '<p class="small muted">Participación: ' + used + ' de ' + total + ' · ' + pct + '%</p>' +
      qrBlock +
      '<section class="card">' +
        '<h2>Generar códigos</h2>' +
        '<p class="small muted">Cada código permite un voto. Se generan en el servidor, son únicos y no usan letras ambiguas (O, I, 0, 1).</p>' +
        '<form data-form="generate-codes" class="row">' +
          '<input type="number" name="n" value="30" min="1" max="500" class="grow" required>' +
          '<button class="btn primary" type="submit">Generar</button>' +
        '</form>' +
      '</section>' +
      '<section class="card">' +
        '<h2>Códigos disponibles (' + freeCount + ')</h2>' +
        '<p class="small muted">Puedes entregarlos manualmente o dejar que el QR los reparta.</p>' +
        list +
      '</section>';
  }

  function qrUrl(electionId) {
    return new URL('index.html?qr=' + encodeURIComponent(electionId), window.location.href).href;
  }

  function qrCard() {
    const url = qrUrl(state.electionId);
    let svg = '';
    try {
      if (typeof qrcode === 'function') {
        const qr = qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        svg = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
      }
    } catch (error) {
      console.warn('No se pudo generar el QR:', error);
    }

    return '<section class="card qr-card">' +
      '<h2>QR para votar</h2>' +
      '<p class="small muted">Muestra este QR en la entrada. Cada persona que lo escanee recibirá un código automáticamente y pasará directo a la papeleta.</p>' +
      (svg
        ? '<div class="qr-box" data-qr-url="' + esc(url) + '">' + svg + '</div>'
        : '<div class="alert error" role="alert">No se pudo generar el QR. Revisa que <b>assets/qrcode.js</b> esté cargado.</div>') +
      '<p class="small muted center qr-url">' + esc(url) + '</p>' +
      '<div class="qr-actions">' +
        '<button class="btn small" type="button" data-action="print-qr">Imprimir QR</button>' +
        '<button class="btn small ghost" type="button" data-action="copy-qr-url" data-url="' + esc(url) + '">Copiar enlace</button>' +
      '</div>' +
      '<p class="small muted center mt-12 mb-0">Si un código no se usa, se libera solo a los ' + CLAIM_MINUTES + ' minutos.</p>' +
    '</section>';
  }

  function printQr() {
    const box = document.querySelector('.qr-box');
    const svg = box ? box.querySelector('svg') : null;
    if (!box || !svg) {
      showToast('No se pudo generar el QR.', 'error');
      return;
    }

    const url = box.dataset.qrUrl || '';
    const win = window.open('', '_blank', 'width=680,height=800');
    if (!win) {
      showToast('Permite las ventanas emergentes para imprimir el QR.', 'error');
      return;
    }

    win.document.open();
    win.document.write(
      '<!doctype html><html lang="es"><head><meta charset="utf-8">' +
      '<title>QR para votar</title><style>' +
      'body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;text-align:center;padding:28px;color:#172033}' +
      'h1{font-size:26px;margin:0 0 8px}p{max-width:560px;margin:14px auto;color:#475569;word-break:break-all}' +
      'svg{width:min(80vw,540px);height:auto}' +
      '</style></head><body><h1>Escanea para votar</h1>' +
      '<p>Este QR entrega un código automáticamente. Cada código sirve para un solo voto.</p>' +
      svg.outerHTML +
      '<p>' + esc(url) + '</p>' +
      '</body></html>'
    );
    win.document.close();
    win.focus();
    setTimeout(function () { win.print(); }, 350);
  }

  function codeChip(code) {
    return '<span class="code-chip">' + esc(code) +
      '<button type="button" data-action="copy-code" data-code="' + esc(code) + '" ' +
        'aria-label="Copiar código ' + esc(code) + '">⧉</button>' +
    '</span>';
  }

  // ------------------------------------------------------------------
  // Pestaña: resultados
  // ------------------------------------------------------------------
  function resultsTab(positions, candidates, voteResults, totalCodes, usedCodes, allowBlank) {
    const pct = totalCodes ? Math.round((usedCodes / totalCodes) * 100) : 0;
    const resultRows = Array.isArray(voteResults) ? voteResults : [];
    const hasBlankVotes = resultRows.some(function (row) {
      return row && row.candidate_id == null && Number(row.n) > 0;
    });
    const showBlank = Boolean(allowBlank) || hasBlankVotes;

    const participation =
      '<section class="card">' +
        '<h2>Participación</h2>' +
        '<div class="result-row">' +
          '<div class="top">' +
            '<span class="label">Códigos usados</span>' +
            '<span class="value"><b>' + usedCodes + '</b> de ' + totalCodes + ' · ' + pct + '%</span>' +
          '</div>' +
          '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '</div>' +
        '<p class="small muted mb-0">' + Math.max(0, totalCodes - usedCodes) + ' código(s) sin usar.</p>' +
      '</section>';

    const blocks = positions.length
      ? positions.map(function (position) {
          return resultBlock(position, candidates, voteResults, showBlank);
        }).join('')
      : '<div class="card empty">La elección todavía no tiene cargos.</div>';

    return '<div class="section-title">' +
        '<h2>Resultados por cargo</h2>' +
        '<button class="btn small" type="button" data-action="tab" data-tab="resultados">Actualizar</button>' +
      '</div>' +
      participation +
      blocks;
  }

  function resultBlock(position, candidates, voteResults, showBlank) {
    const rows = candidates
      .filter(function (candidate) { return candidate.position_id === position.id; })
      .map(function (candidate) {
        return { id: candidate.id, name: candidate.name, n: countFor(voteResults, position.id, candidate.id) };
      });

    if (showBlank) {
      rows.push({ id: null, name: 'Voto en blanco', n: countFor(voteResults, position.id, null) });
    }

    const total = rows.reduce(function (sum, row) { return sum + row.n; }, 0);
    const max = Math.max.apply(null, rows.map(function (row) { return row.n; }));
    const winners = rows.filter(function (row) { return row.n === max && row.n > 0; });

    const bars = total === 0
      ? '<p class="small muted">Aún no hay votos en este cargo.</p>'
      : rows.map(function (row) {
          const percent = (row.n / total) * 100;
          const isBlank = row.id === null;
          const isWinner = !isBlank && row.n === max && winners.length === 1;

          return '<div class="result-row">' +
            '<div class="top">' +
              '<span class="label">' + esc(row.name) + '</span>' +
              '<span class="value"><b>' + row.n + '</b> · ' + percent.toFixed(1) + '%</span>' +
            '</div>' +
            '<div class="bar' + (isBlank ? ' blank' : '') + (isWinner ? ' winner' : '') + '">' +
              '<i style="width:' + percent + '%"></i>' +
            '</div>' +
          '</div>';
        }).join('');

    return '<section class="card">' +
      '<h2>' + esc(position.name) + '</h2>' +
      bars +
      '<div class="result-total"><span>Total de votos en este cargo</span><b>' + total + '</b></div>' +
    '</section>';
  }

  function countFor(results, positionId, candidateId) {
    const list = Array.isArray(results) ? results : [];
    const row = list.find(function (item) {
      return item.position_id === positionId && (item.candidate_id || null) === candidateId;
    });
    return row ? Number(row.n) || 0 : 0;
  }

  // ------------------------------------------------------------------
  // Acciones de formularios
  // ------------------------------------------------------------------
  function cleanText(value, label) {
    const text = String(value || '').trim();
    if (!text) throw new Error('Escribe ' + label + '.');
    if (text.length > 120) throw new Error('El texto no puede superar 120 caracteres.');
    return text;
  }

  async function handleForm(action, data, form) {
    if (action === 'login') return handleLogin(data, form);
    if (!state.session) throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');

    switch (action) {
      case 'create-election': return createElection(data);
      case 'rename-election': return renameElection(data);
      case 'add-position': return addPosition(data);
      case 'rename-position': return renamePosition(data);
      case 'add-candidate': return addCandidate(data);
      case 'rename-candidate': return renameCandidate(data);
      case 'generate-codes': return generateCodes(data);
      default: throw new Error('Acción no reconocida.');
    }
  }

  async function handleLogin(data) {
    const email = String(data.email || '').trim();
    const password = String(data.password || '');

    if (!email || !password) {
      setLoginError('Escribe tu correo y contraseña.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLoginError('Escribe un correo válido.');
      return;
    }

    const result = await sb.auth.signInWithPassword({ email: email, password: password });
    if (result.error) {
      setLoginError(authMessage(result.error));
      return;
    }

    state.session = result.data.session;
    state.email = (result.data.user && result.data.user.email) || email;
    state.electionId = null;
    state.tab = 'papeleta';
    showToast('Sesión iniciada', 'success');
    await renderHome();
  }

  async function createElection(data) {
    const title = cleanText(data.title, 'un título');
    const created = await q(
      sb.from('elections').insert({ title: title }).select('id').single()
    );
    state.electionId = created.id;
    state.tab = 'papeleta';
    showToast('Elección creada', 'success');
    await renderManage();
  }

  async function renameElection(data) {
    const title = cleanText(data.title, 'un título');
    await q(sb.from('elections').update({ title: title }).eq('id', state.electionId));
    showToast('Título actualizado', 'success');
    await renderManage();
  }

  async function addPosition(data) {
    const name = cleanText(data.name, 'un nombre');
    await q(sb.from('positions').insert({ election_id: state.electionId, name: name }));
    showToast('Cargo agregado', 'success');
    await renderManage();
  }

  async function renamePosition(data) {
    const id = String(data.id || '');
    const name = cleanText(data.name, 'un nombre');
    if (!id) throw new Error('Cargo no válido.');
    await q(
      sb.from('positions').update({ name: name })
        .eq('id', id).eq('election_id', state.electionId)
    );
    showToast('Cargo renombrado', 'success');
    await renderManage();
  }

  async function addCandidate(data) {
    const name = cleanText(data.name, 'un nombre');
    const positionId = String(data.position_id || '');
    if (!positionId) throw new Error('Cargo no válido.');

    const position = await q(
      sb.from('positions').select('id')
        .eq('id', positionId).eq('election_id', state.electionId).maybeSingle()
    );
    if (!position) throw new Error('El cargo no pertenece a esta elección.');

    const file = data.photo;
    let photoPath = null;

    if (file && typeof file === 'object' && file.size > 0) {
      const ext = photoExt(file);

      photoPath = state.electionId + '/' + uid() + '.' + ext;
      const upload = await sb.storage.from('fotos').upload(photoPath, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type,
      });
      if (upload.error) throw upload.error;
    }

    try {
      await q(sb.from('candidates').insert({
        position_id: positionId,
        name: name,
        photo_path: photoPath,
      }));
    } catch (error) {
      if (photoPath) await removePhotos([photoPath]);
      throw error;
    }

    showToast('Candidato agregado', 'success');
    await renderManage();
  }

  async function renameCandidate(data) {
    const id = String(data.id || '');
    const name = cleanText(data.name, 'un nombre');
    if (!id) throw new Error('Candidato no válido.');
    await q(sb.from('candidates').update({ name: name }).eq('id', id));
    showToast('Nombre actualizado', 'success');
    await renderManage();
  }

  async function changeCandidatePhoto(input) {
    const file = input.files && input.files[0];
    const id = String(input.dataset.photoCandidate || '');
    const previousPath = String(input.dataset.photoCurrent || '');
    if (!file) return;
    input.value = '';
    if (!id) {
      showToast('Candidato no válido.', 'error');
      return;
    }

    const label = input.closest('.file-btn');
    input.disabled = true;
    if (label) label.classList.add('busy');

    try {
      const electionId = state.electionId;
      if (!electionId) throw new Error('Elección no válida.');

      const ext = photoExt(file);
      const newPath = electionId + '/' + uid() + '.' + ext;

      showToast('Subiendo foto…');
      const upload = await sb.storage.from('fotos').upload(newPath, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type,
      });
      if (upload.error) throw upload.error;

      let updated;
      try {
        updated = await q(
          sb.from('candidates').update({ photo_path: newPath }).eq('id', id).select('id')
        );
        if (!Array.isArray(updated) || !updated.length) {
          throw new Error('El candidato ya no existe.');
        }
      } catch (error) {
        await removePhotos([newPath]);
        throw error;
      }

      if (previousPath && previousPath !== newPath) {
        await removePhotos([previousPath]);
      }

      showToast('Foto actualizada', 'success');
      await renderManage();
    } catch (error) {
      showToast(errorMessage(error), 'error');
    } finally {
      input.disabled = false;
      if (label) label.classList.remove('busy');
    }
  }

  async function changeAllowBlank(input) {
    const enabled = Boolean(input.checked);
    input.setAttribute('aria-checked', enabled ? 'true' : 'false');
    input.disabled = true;

    try {
      const electionId = requireId(state.electionId, 'No se pudo guardar: la elección no es válida.');
      await q(
        sb.from('elections').update({ allow_blank: enabled }).eq('id', electionId)
      );
      showToast(enabled ? 'Voto en blanco activado' : 'Voto en blanco desactivado', 'success');
      await renderManage();
    } catch (error) {
      input.checked = !enabled;
      input.setAttribute('aria-checked', !enabled ? 'true' : 'false');
      input.disabled = false;
      showToast(errorMessage(error), 'error');
    }
  }

  async function generateCodes(data) {
    const n = Math.floor(Number(data.n));
    if (!Number.isFinite(n) || n < 1 || n > 500) {
      throw new Error('Elige un número entre 1 y 500.');
    }

    const codes = await q(sb.rpc('admin_generate_codes', {
      p_election: state.electionId,
      p_n: n,
    }));

    state.tab = 'codigos';
    showToast((Array.isArray(codes) ? codes.length : n) + ' código(s) generados', 'success');
    await renderManage();
  }

  // ------------------------------------------------------------------
  // Estado, borrados y códigos
  // ------------------------------------------------------------------
  async function setStatus(status) {
    if (!state.electionId || ['draft', 'open', 'closed'].indexOf(status) === -1) return;

    const election = await q(
      sb.from('elections').select('*').eq('id', state.electionId).single()
    );
    if (election.status === status) return;

    if (status === 'open') {
      const positions = await q(
        sb.from('positions').select('id').eq('election_id', state.electionId)
      );
      if (!positions.length) {
        showToast('Agrega al menos un cargo antes de abrir la votación.', 'error');
        return;
      }

      const ids = positions.map(function (position) { return position.id; });
      const candidates = await q(
        sb.from('candidates').select('id, position_id').in('position_id', ids)
      );
      const missing = positions.filter(function (position) {
        return !candidates.some(function (candidate) {
          return candidate.position_id === position.id;
        });
      });

      if (missing.length && !window.confirm(
        'Hay ' + missing.length + ' cargo(s) sin candidatos. En esos cargos solo se podrá votar en blanco. ¿Abrir igualmente?'
      )) return;

      if (!window.confirm('¿Abrir la votación? Los votantes ya podrán usar sus códigos.')) return;
    } else if (status === 'closed') {
      if (!window.confirm('¿Cerrar la votación? Los códigos sin usar dejarán de funcionar.')) return;
    } else {
      if (!window.confirm('¿Volver a borrador? La papeleta dejará de estar disponible.')) return;
    }

    await q(sb.from('elections').update({ status: status }).eq('id', state.electionId));
    showToast('Estado actualizado: ' + (ST[status] || status), 'success');
    await renderManage();
  }

  async function deleteElection() {
    const id = requireId(state.electionId, 'No se pudo borrar: la elección no es válida.');
    const title = state.electionTitle || 'esta elección';

    if (!window.confirm(
      '¿Borrar "' + title + '"? Se eliminarán cargos, candidatos, códigos y votos. No se puede deshacer.'
    )) return;

    const positions = await q(sb.from('positions').select('id').eq('election_id', id));
    const ids = positions.map(function (position) { return position.id; });
    const candidates = ids.length
      ? await q(sb.from('candidates').select('photo_path').in('position_id', ids))
      : [];

    const deleted = await q(
      sb.from('elections').delete().eq('id', id).select('id')
    );
    if (!Array.isArray(deleted) || !deleted.length) {
      throw new Error('La elección ya no existe.');
    }
    await removePhotos(candidates.map(function (candidate) { return candidate.photo_path; }));

    state.electionId = null;
    state.electionTitle = '';
    state.tab = 'papeleta';
    showToast('Elección eliminada', 'success');
    await renderHome();
  }

  async function deletePosition(id, name) {
    const positionId = requireId(id, 'No se pudo borrar: el cargo no es válido.');
    const electionId = requireId(state.electionId, 'No se pudo borrar: la elección no es válida.');
    if (!window.confirm(
      '¿Borrar el cargo "' + (name || '') + '"? Se borrarán sus candidatos y los votos de ese cargo.'
    )) return;

    const candidates = await q(
      sb.from('candidates').select('photo_path').eq('position_id', positionId)
    );
    const deleted = await q(
      sb.from('positions').delete()
        .eq('id', positionId)
        .eq('election_id', electionId)
        .select('id')
    );
    if (!Array.isArray(deleted) || !deleted.length) {
      throw new Error('El cargo ya no existe.');
    }
    await removePhotos(candidates.map(function (candidate) { return candidate.photo_path; }));
    showToast('Cargo eliminado', 'success');
    await renderManage();
  }

  async function deleteCandidate(id, name) {
    const candidateId = requireId(id, 'No se pudo borrar: el candidato no es válido.');
    const electionId = requireId(state.electionId, 'No se pudo borrar: la elección no es válida.');
    if (!window.confirm(
      '¿Borrar a ' + (name || 'este candidato') + '? También se borrarán los votos que haya recibido.'
    )) return;

    const candidate = await q(
      sb.from('candidates').select('id, position_id, photo_path')
        .eq('id', candidateId).maybeSingle()
    );
    if (!candidate) throw new Error('El candidato ya no existe.');

    const position = await q(
      sb.from('positions').select('id')
        .eq('id', candidate.position_id)
        .eq('election_id', electionId)
        .maybeSingle()
    );
    if (!position) throw new Error('El candidato no pertenece a esta elección.');

    const deleted = await q(
      sb.from('candidates').delete()
        .eq('id', candidateId)
        .eq('position_id', candidate.position_id)
        .select('id')
    );
    if (!Array.isArray(deleted) || !deleted.length) {
      throw new Error('El candidato ya no existe.');
    }

    await removePhotos([candidate.photo_path]);
    showToast('Candidato eliminado', 'success');
    await renderManage();
  }

  async function copyAllCodes() {
    const codes = Array.isArray(state.codes) ? state.codes : [];
    if (!codes.length) {
      showToast('No hay códigos sin usar.', 'error');
      return;
    }
    const ok = await copyText(codes.join('\n'));
    showToast(
      ok ? codes.length + ' código(s) copiados' : 'No se pudo copiar',
      ok ? 'success' : 'error'
    );
  }

  function downloadCodes() {
    const codes = Array.isArray(state.codes) ? state.codes : [];
    if (!codes.length) {
      showToast('No hay códigos sin usar para descargar.', 'error');
      return;
    }
    const csv = '\ufeffcodigo\n' + codes.join('\n');
    downloadText('codigos-' + slugify(state.electionTitle) + '.csv', csv, 'text/csv');
    showToast('CSV descargado', 'success');
  }

  // ------------------------------------------------------------------
  // Sesión, eventos y arranque
  // ------------------------------------------------------------------
  async function logout() {
    try {
      await sb.auth.signOut();
    } catch (error) {
      console.warn(error);
    }
    state.session = null;
    state.electionId = null;
    state.tab = 'papeleta';
    state.codes = [];
    renderLogin();
    showToast('Sesión cerrada');
  }

  async function refresh() {
    if (setupError) return renderSetupError(setupError);
    if (!state.session) return renderLogin();
    if (state.electionId) return renderManage();
    return renderHome();
  }

  async function onSubmit(event) {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.busy === '1') return;

    const action = form.dataset.form;
    const button = form.querySelector('button[type="submit"]');
    const original = button ? button.textContent : '';
    const busyText = action === 'login' ? 'Entrando…'
      : action === 'generate-codes' ? 'Generando…'
      : action === 'add-candidate' ? 'Subiendo…'
      : 'Guardando…';

    form.dataset.busy = '1';
    if (button) {
      button.disabled = true;
      button.textContent = busyText;
    }

    try {
      await handleForm(action, Object.fromEntries(new FormData(form)), form);
    } catch (error) {
      showToast(errorMessage(error), 'error');
    } finally {
      form.dataset.busy = '0';
      if (button && button.isConnected) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  }

  async function onClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target || !app.contains(target)) return;

    const action = target.dataset.action;
    if (!action) return;
    event.preventDefault();

    try {
      switch (action) {
        case 'retry':
          return await refresh();
        case 'logout':
          return await logout();
        case 'open-election':
          state.electionId = target.dataset.id;
          state.tab = 'papeleta';
          return await renderManage();
        case 'back-home':
          state.electionId = null;
          state.tab = 'papeleta';
          return await renderHome();
        case 'tab':
          state.tab = target.dataset.tab || 'papeleta';
          return await renderManage();
        case 'set-status':
          return await setStatus(target.dataset.status);
        case 'copy-code': {
          const ok = await copyText(target.dataset.code || '');
          showToast(ok ? 'Código copiado' : 'No se pudo copiar', ok ? 'success' : 'error');
          return;
        }
        case 'copy-all-codes':
          return await copyAllCodes();
        case 'download-codes':
          return downloadCodes();
        case 'copy-qr-url': {
          const ok = await copyText(target.dataset.url || '');
          showToast(ok ? 'Enlace copiado' : 'No se pudo copiar', ok ? 'success' : 'error');
          return;
        }
        case 'print-qr':
          return printQr();
        case 'delete-election':
          return await deleteElection();
        case 'delete-position':
          return await deletePosition(target.dataset.id, target.dataset.name);
        case 'delete-candidate':
          return await deleteCandidate(target.dataset.id, target.dataset.name);
        default:
          return;
      }
    } catch (error) {
      showToast(errorMessage(error), 'error');
    }
  }

  async function onChange(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const toggle = target.closest('input[data-toggle-blank]');
    if (toggle && app.contains(toggle)) {
      await changeAllowBlank(toggle);
      return;
    }
    const input = target.closest('input[type="file"][data-photo-candidate]');
    if (!input || !app.contains(input)) return;
    await changeCandidatePhoto(input);
  }

  async function init() {
    if (setupError) {
      renderSetupError(setupError);
      return;
    }

    app.addEventListener('submit', onSubmit);
    app.addEventListener('click', onClick);
    app.addEventListener('change', onChange);

    try {
      const sessionResult = await sb.auth.getSession();
      if (sessionResult.error) throw sessionResult.error;
      let session = sessionResult.data.session;

      if (session) {
        const userResult = await sb.auth.getUser();
        if (userResult.error) {
          const message = String(userResult.error.message || '');
          if (!/fetch|network/i.test(message)) {
            await sb.auth.signOut();
            session = null;
          }
        }
      }

      state.session = session;
      state.email = (session && session.user && session.user.email) || '';

      if (session) await renderHome();
      else renderLogin();
    } catch (error) {
      renderLogin(errorMessage(error));
    }

    sb.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') {
        state.session = null;
        state.electionId = null;
        setTimeout(function () { renderLogin(); }, 0);
      } else if (event === 'SIGNED_IN' && session && !state.session) {
        state.session = session;
        state.email = session.user ? session.user.email || '' : '';
        setTimeout(function () { refresh(); }, 0);
      }
    });
  }

  init();
})();
