// FRENTE DE VOTO · index.html
// RPC públicas: get_ballot, cast_vote y claim_code (QR).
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

  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const QR_PARAM = 'qr';
  const CLAIM_PREFIX = 'votacion-codigo-';
  const state = {
    view: 'enter',       // enter | loading | ballot | review | success
    code: '',
    ballot: null,
    choices: {},         // id del cargo -> id del candidato | 'blank'
    sending: false,
    qrMode: false,
    qrElectionId: '',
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

  function photoUrl(path) {
    if (!path || !sb) return '';
    return sb.storage.from('fotos').getPublicUrl(path).data.publicUrl;
  }

  function setVotingClass(on) {
    document.body.classList.toggle('is-voting', on);
  }

  function showToast(message, type) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = 'toast';
    }, 3400);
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

  function scrollTop() {
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------
  // Código automático por navegador (QR)
  // ------------------------------------------------------------------
  function claimKey(electionId) {
    return CLAIM_PREFIX + electionId;
  }

  function readClaim(electionId) {
    try {
      const raw = window.localStorage.getItem(claimKey(electionId));
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || typeof data.code !== 'string' || !data.claimedAt) return null;
      return data;
    } catch (_) {
      return null;
    }
  }

  function saveClaim(electionId, code) {
    try {
      window.localStorage.setItem(
        claimKey(electionId),
        JSON.stringify({ code: code, claimedAt: new Date().toISOString() })
      );
    } catch (_) { /* almacenamiento no disponible */ }
  }

  function clearClaim(electionId) {
    try {
      window.localStorage.removeItem(claimKey(electionId));
    } catch (_) { /* almacenamiento no disponible */ }
  }

  function renderLoading(message) {
    state.view = 'loading';
    state.sending = true;
    setVotingClass(false);
    document.title = 'Preparando tu voto · Votación';
    app.innerHTML =
      '<div class="loading">' +
        '<span class="spinner" aria-hidden="true"></span> ' + esc(message) +
      '</div>';
    scrollTop();
  }

  function renderQrError(message) {
    state.view = 'enter';
    state.sending = false;
    setVotingClass(false);
    document.title = 'No se pudo preparar el voto · Votación';

    let text = message;
    if (/claim_code|schema cache|does not exist/i.test(text)) {
      text = 'El QR todavía no está activado. Avisa al administrador.';
    }

    app.innerHTML =
      '<section class="card hero">' +
        '<div class="hero-icon" aria-hidden="true">⚠️</div>' +
        '<h1>No se pudo preparar tu voto</h1>' +
        '<p>' + esc(text) + '</p>' +
        '<a class="btn primary block mt-16" href="index.html">Volver al inicio</a>' +
      '</section>';
    scrollTop();
  }

  // ------------------------------------------------------------------
  // Pantallas de configuración / error
  // ------------------------------------------------------------------
  function renderSetupError(kind) {
    setVotingClass(false);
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

  // ------------------------------------------------------------------
  // 1. Ingreso del código
  // ------------------------------------------------------------------
  function renderEnter(message) {
    state.view = 'enter';
    state.ballot = null;
    state.choices = {};
    state.code = '';
    state.sending = false;
    state.qrMode = false;
    state.qrElectionId = '';
    setVotingClass(false);
    document.title = 'Votación · Emitir mi voto';

    app.innerHTML =
      '<section class="card hero">' +
        '<div class="hero-icon" aria-hidden="true">🗳️</div>' +
        '<h1>Vota por tus representantes</h1>' +
        '<p>Ingresa el código de 6 caracteres que te entregaron. Cada código sirve una sola vez y tu voto es anónimo.</p>' +
      '</section>' +
      '<form id="code-form" class="card" novalidate>' +
        (message ? '<div class="alert error" role="alert">' + esc(message) + '</div>' : '') +
        '<label class="field" for="code">' +
          '<span class="field-label">Código de votación</span>' +
          '<input id="code" name="code" class="code-input" type="text" inputmode="text" ' +
            'maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" ' +
            'placeholder="ABC234" aria-describedby="code-help" required>' +
        '</label>' +
        '<p id="code-error" class="alert error hidden" role="alert"></p>' +
        '<button class="btn primary block" type="submit">Entrar a la papeleta</button>' +
        '<p id="code-help" class="small muted center mt-12 mb-0">' +
          'No incluye las letras O, I ni los números 0, 1.' +
        '</p>' +
      '</form>';

    const form = document.getElementById('code-form');
    const input = document.getElementById('code');
    const errorBox = document.getElementById('code-error');

    input.addEventListener('input', function () {
      const clean = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (input.value !== clean) input.value = clean;
      if (errorBox) {
        errorBox.textContent = '';
        errorBox.classList.add('hidden');
      }
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (state.sending) return;
      const value = input.value.trim().toUpperCase();

      if (!value) {
        return setFormError('Escribe tu código de votación.');
      }
      if (!CODE_RE.test(value)) {
        return setFormError('El código debe tener 6 caracteres y no incluye O, 0, I ni 1.');
      }

      loadBallot(value, form);
    });

    input.focus();
  }

  function setFormError(message) {
    const box = document.getElementById('code-error');
    if (box) {
      box.textContent = message;
      box.classList.remove('hidden');
    }
    const input = document.getElementById('code');
    if (input) input.focus();
  }

  async function loadBallot(code, form, options) {
    const opts = options || {};
    state.code = code;
    state.sending = true;
    if (opts.qr) state.qrMode = true;

    const button = form ? form.querySelector('button[type="submit"]') : null;
    if (button) {
      button.disabled = true;
      button.textContent = 'Buscando…';
    }

    try {
      const response = await sb.rpc('get_ballot', { p_code: code });
      if (response.error) throw response.error;

      const data = response.data;
      if (!data || !Array.isArray(data.positions) || data.positions.length === 0) {
        throw new Error('La papeleta todavía no tiene cargos.');
      }

      state.ballot = data;
      state.choices = {};
      state.sending = false;
      renderBallot();
      return true;
    } catch (error) {
      state.sending = false;
      const message = errorMessage(error);

      if (button) {
        button.disabled = false;
        button.textContent = 'Entrar a la papeleta';
        setFormError(message);
        return false;
      }

      if (/ya fue usado/i.test(message)) {
        renderAlreadyUsed();
        return false;
      }

      if (state.qrMode && /Código inválido/i.test(message) && !opts.retried) {
        clearClaim(state.qrElectionId);
        return claimAndLoad(state.qrElectionId, true);
      }

      renderQrError(message);
      return false;
    }
  }

  async function startQr(electionId) {
    state.qrMode = true;
    state.qrElectionId = electionId;
    renderLoading('Preparando tu código…');

    const saved = readClaim(electionId);
    if (saved) {
      await loadBallot(saved.code, null, { qr: true });
      return;
    }

    await claimAndLoad(electionId, false);
  }

  async function claimAndLoad(electionId, retried) {
    renderLoading('Buscando un código disponible…');

    try {
      const response = await sb.rpc('claim_code', { p_election: electionId });
      if (response.error) throw response.error;

      const code = String(response.data || '').trim().toUpperCase();
      if (!CODE_RE.test(code)) {
        throw new Error('No se pudo obtener un código válido.');
      }

      saveClaim(electionId, code);
      await loadBallot(code, null, { qr: true, retried: Boolean(retried) });
    } catch (error) {
      renderQrError(errorMessage(error));
    }
  }

  // ------------------------------------------------------------------
  // 2. Papeleta
  // ------------------------------------------------------------------
  function renderBallot() {
    state.view = 'ballot';
    setVotingClass(true);
    document.title = state.ballot.title + ' · Votación';

    const positions = state.ballot.positions;

    app.innerHTML =
      '<div class="page-head">' +
        '<div>' +
          '<h1>' + esc(state.ballot.title) + '</h1>' +
          '<p class="sub">' +
            (state.qrMode ? 'Código <b>' + esc(state.code) + '</b> asignado. ' : '') +
            'Elige una opción en cada cargo. Puedes revisar antes de enviar.' +
          '</p>' +
        '</div>' +
        '<button class="btn small ghost" id="exit-ballot" type="button">Salir</button>' +
      '</div>' +
      '<div class="alert info">Tu voto es anónimo. El código solo se usa para confirmar que no votas dos veces.</div>' +
      '<form id="ballot-form" novalidate>' +
        positions.map(function (position, index) {
          return positionHtml(position, index);
        }).join('') +
      '</form>' +
      '<div class="vote-bar">' +
        '<div class="vote-bar-inner">' +
          '<div class="vote-bar-meta">' +
            '<span id="vote-progress-label">0 de ' + positions.length + ' cargos</span>' +
            '<span id="vote-progress-hint">Elige una opción en cada cargo</span>' +
          '</div>' +
          '<div class="progress" id="vote-progress" role="progressbar" aria-label="Progreso de la papeleta" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
            '<i></i>' +
          '</div>' +
          '<button class="btn primary" id="review-btn" type="submit" form="ballot-form" disabled>Revisar mi voto</button>' +
        '</div>' +
      '</div>';

    const form = document.getElementById('ballot-form');
    form.addEventListener('change', onChoiceChange);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      goReview();
    });

    document.getElementById('exit-ballot').addEventListener('click', function () {
      window.location.href = 'index.html';
    });

    wirePhotos();
    updateProgress();
    scrollTop();
  }

  function positionHtml(position, index) {
    const titleId = 'pos-title-' + index;
    const done = Boolean(state.choices[position.id]);
    const candidates = Array.isArray(position.candidates) ? position.candidates : [];
    const allowBlank = Boolean(state.ballot && state.ballot.allow_blank);
    const blankCard = allowBlank ? blankHtml(position) : '';

    return (
      '<section class="card position' + (done ? ' answered' : '') + '" ' +
        'data-pos-card="' + esc(position.id) + '" aria-labelledby="' + titleId + '">' +
        '<div class="position-head">' +
          '<h2 id="' + titleId + '">' + esc(position.name) + '</h2>' +
          '<span class="position-state" data-pos-state>' + (done ? 'Elegido' : 'Pendiente') + '</span>' +
        '</div>' +
        '<div class="position-body">' +
          '<div class="candidates" role="radiogroup" aria-labelledby="' + titleId + '">' +
            candidates.map(function (candidate) {
              return candidateHtml(position, candidate);
            }).join('') +
            blankCard +
          '</div>' +
        '</div>' +
      '</section>'
    );
  }

  function candidateHtml(position, candidate) {
    const photo = photoUrl(candidate.photo);
    const checked = state.choices[position.id] === candidate.id;
    const description = candidate.grade || candidate.description || '';

    return (
      '<label class="candidate' + (checked ? ' selected' : '') + '">' +
        '<input type="radio" name="pos-' + esc(position.id) + '" ' +
          'value="' + esc(candidate.id) + '" data-position="' + esc(position.id) + '"' +
          (checked ? ' checked' : '') + '>' +
        '<span class="tick" aria-hidden="true">✓</span>' +
        '<span class="photo-wrap ' + (photo ? 'has-photo' : 'no-photo') + '">' +
          (photo
            ? '<img src="' + esc(photo) + '" alt="Foto de ' + esc(candidate.name) + '" loading="lazy" decoding="async">'
            : '') +
          '<span class="photo-fallback" aria-hidden="true">' +
            '<svg viewBox="0 0 100 100" focusable="false">' +
              '<circle cx="50" cy="34" r="16"></circle>' +
              '<path d="M17 91c2-20 15-31 33-31s31 11 33 31"></path>' +
            '</svg>' +
          '</span>' +
        '</span>' +
        '<span class="candidate-copy">' +
          '<span class="name">' + esc(candidate.name) + '</span>' +
          (description ? '<span class="description">' + esc(description) + '</span>' : '') +
        '</span>' +
      '</label>'
    );
  }

  function blankHtml(position) {
    const checked = state.choices[position.id] === 'blank';

    return (
      '<label class="candidate blank' + (checked ? ' selected' : '') + '">' +
        '<input type="radio" name="pos-' + esc(position.id) + '" ' +
          'value="blank" data-position="' + esc(position.id) + '"' +
          (checked ? ' checked' : '') + '>' +
        '<span class="tick" aria-hidden="true">✓</span>' +
        '<span class="photo-wrap no-photo">' +
          '<span class="photo-fallback" aria-hidden="true">EN BLANCO</span>' +
        '</span>' +
        '<span class="name">Voto en blanco</span>' +
      '</label>'
    );
  }

  function onChoiceChange(event) {
    const input = event.target.closest('input[type="radio"]');
    if (!input) return;

    const positionId = input.dataset.position;
    state.choices[positionId] = input.value;

    const card = input.closest('[data-pos-card]');
    if (card) {
      card.querySelectorAll('.candidate').forEach(function (label) {
        const radio = label.querySelector('input[type="radio"]');
        label.classList.toggle('selected', Boolean(radio && radio.checked));
      });
    }

    updateProgress();
  }

  function updateProgress() {
    if (!state.ballot) return;

    const positions = state.ballot.positions;
    const total = positions.length;
    let answered = 0;

    positions.forEach(function (position) {
      if (state.choices[position.id]) answered += 1;

      const card = Array.from(document.querySelectorAll('[data-pos-card]')).find(
        function (element) { return element.dataset.posCard === position.id; }
      );

      if (card) {
        const done = Boolean(state.choices[position.id]);
        card.classList.toggle('answered', done);
        const stateLabel = card.querySelector('[data-pos-state]');
        if (stateLabel) stateLabel.textContent = done ? 'Elegido' : 'Pendiente';
      }
    });

    const percent = total ? Math.round((answered / total) * 100) : 0;
    const progress = document.getElementById('vote-progress');
    if (progress) {
      progress.setAttribute('aria-valuenow', String(percent));
      const bar = progress.querySelector('i');
      if (bar) bar.style.width = percent + '%';
      progress.classList.toggle('success', answered === total);
    }

    const label = document.getElementById('vote-progress-label');
    if (label) label.textContent = answered + ' de ' + total + ' cargos';

    const hint = document.getElementById('vote-progress-hint');
    if (hint) {
      hint.textContent = answered === total
        ? 'Todo listo para revisar'
        : 'Elige una opción en cada cargo';
    }

    const button = document.getElementById('review-btn');
    if (button) button.disabled = total === 0 || answered !== total;
  }

  function wirePhotos() {
    document.querySelectorAll('.photo-wrap.has-photo img').forEach(function (img) {
      function fail() {
        const wrap = img.closest('.photo-wrap');
        if (!wrap) return;
        wrap.classList.remove('has-photo');
        wrap.classList.add('no-photo');
      }
      img.addEventListener('error', fail, { once: true });
      if (img.complete && img.naturalWidth === 0) fail();
    });
  }

  // ------------------------------------------------------------------
  // 3. Revisión y envío
  // ------------------------------------------------------------------
  function goReview() {
    const missing = state.ballot.positions.filter(function (position) {
      return !state.choices[position.id];
    });

    if (missing.length) {
      showToast('Te falta elegir en: ' + missing.map(function (p) { return p.name; }).join(', '), 'error');
      return;
    }

    renderReview();
  }

  function renderReview() {
    state.view = 'review';
    setVotingClass(false);
    document.title = 'Revisa tu voto · Votación';

    const rows = state.ballot.positions.map(function (position) {
      const choice = state.choices[position.id];
      let label = 'Voto en blanco';

      if (choice !== 'blank') {
        const candidate = (position.candidates || []).find(function (item) {
          return item.id === choice;
        });
        label = candidate ? candidate.name : '—';
      }

      return (
        '<li>' +
          '<span class="pos">' + esc(position.name) + '</span>' +
          '<span class="choice">' + esc(label) + '</span>' +
        '</li>'
      );
    }).join('');

    app.innerHTML =
      '<div class="page-head">' +
        '<div>' +
          '<h1>Revisa tu voto</h1>' +
          '<p class="sub">' + esc(state.ballot.title) +
            (state.qrMode ? ' · Código ' + esc(state.code) : '') +
          '</p>' +
        '</div>' +
      '</div>' +
      '<div class="alert warn" role="alert">' +
        'Después de confirmar no podrás cambiar tu voto. Revisa bien tus elecciones.' +
      '</div>' +
      '<section class="card">' +
        '<ul class="review-list">' + rows + '</ul>' +
      '</section>' +
      '<div id="review-error"></div>' +
      '<div class="form-stack">' +
        '<button class="btn primary block" id="review-confirm" type="button">Confirmar y enviar</button>' +
        '<button class="btn ghost block" id="review-back" type="button">Volver a la papeleta</button>' +
      '</div>' +
      '<p class="small muted center mt-16">Tu voto se guarda sin relacionarlo con tu código.</p>';

    document.getElementById('review-back').addEventListener('click', renderBallot);
    document.getElementById('review-confirm').addEventListener('click', confirmVote);
    scrollTop();
  }

  async function confirmVote() {
    if (state.sending || !state.ballot) return;
    state.sending = true;

    const confirmButton = document.getElementById('review-confirm');
    const backButton = document.getElementById('review-back');

    if (confirmButton) {
      confirmButton.disabled = true;
      confirmButton.textContent = 'Enviando…';
    }
    if (backButton) backButton.disabled = true;

    const choices = {};
    state.ballot.positions.forEach(function (position) {
      choices[position.id] = state.choices[position.id];
    });

    try {
      const response = await sb.rpc('cast_vote', {
        p_code: state.code,
        p_choices: choices,
      });
      if (response.error) throw response.error;

      renderSuccess();
    } catch (error) {
      state.sending = false;
      if (confirmButton) {
        confirmButton.disabled = false;
        confirmButton.textContent = 'Confirmar y enviar';
      }
      if (backButton) backButton.disabled = false;

      const message = errorMessage(error);

      if (/ya fue usado/i.test(message)) {
        renderAlreadyUsed();
        return;
      }

      const box = document.getElementById('review-error');
      if (box) {
        box.innerHTML = '<div class="alert error" role="alert">' + esc(message) + '</div>';
      }
      showToast('No se pudo enviar el voto', 'error');
    }
  }

  function renderSuccess() {
    state.view = 'success';
    state.sending = false;
    state.code = '';
    state.ballot = null;
    state.choices = {};
    setVotingClass(false);
    document.title = 'Voto registrado · Votación';

    app.innerHTML =
      '<section class="card success-box">' +
        '<div class="success-icon" aria-hidden="true">✓</div>' +
        '<h1>¡Voto registrado!</h1>' +
        '<p class="muted">Gracias por participar. Tu voto quedó guardado de forma anónima y no se puede modificar.</p>' +
        '<button class="btn primary block mt-16" id="finish" type="button">Finalizar</button>' +
      '</section>';

    document.getElementById('finish').addEventListener('click', function () {
      window.location.href = 'index.html';
    });
    scrollTop();
  }

  function renderAlreadyUsed() {
    state.view = 'success';
    state.sending = false;
    state.code = '';
    state.ballot = null;
    state.choices = {};
    setVotingClass(false);
    document.title = 'Código ya usado · Votación';

    app.innerHTML =
      '<section class="card success-box">' +
        '<div class="hero-icon" aria-hidden="true">🔒</div>' +
        '<h1>Este código ya fue usado</h1>' +
        '<p class="muted">Si ya enviaste tu voto, quedó registrado correctamente. Cada código permite votar una sola vez.</p>' +
        '<a class="btn primary block mt-16" href="index.html">Volver al inicio</a>' +
      '</section>';
    scrollTop();
  }

  // ------------------------------------------------------------------
  // Arranque
  // ------------------------------------------------------------------
  if (setupError) {
    renderSetupError(setupError);
    return;
  }

  function start() {
    const params = new URLSearchParams(window.location.search);
    const qr = params.get(QR_PARAM);

    if (qr) {
      if (!UUID_RE.test(qr)) {
        renderQrError('El enlace del QR no es válido.');
        return;
      }
      startQr(qr);
      return;
    }

    renderEnter('');
  }

  start();

  window.addEventListener('beforeunload', function (event) {
    if (state.view === 'ballot' || state.view === 'review') {
      event.preventDefault();
      event.returnValue = '';
    }
  });
})();
