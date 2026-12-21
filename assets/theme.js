// Tema claro/oscuro persistente para index.html y admin.html
(function () {
  'use strict';

  const KEY = 'votacion-tema';
  const root = document.documentElement;
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function systemTheme() {
    return mq && mq.matches ? 'dark' : 'light';
  }

  function storedTheme() {
    try {
      const value = localStorage.getItem(KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch (_) {
      return null;
    }
  }

  function currentTheme() {
    return storedTheme() || systemTheme();
  }

  function updateMeta(theme) {
    const meta = document.getElementById('theme-color');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0B1A33' : '#0F2342');
  }

  function updateButton() {
    const btn = document.getElementById('theme-toggle');
    if (!btn) return;
    const dark = currentTheme() === 'dark';
    btn.textContent = dark ? '☀️' : '🌙';
    btn.setAttribute('aria-label', dark ? 'Activar modo claro' : 'Activar modo oscuro');
    btn.title = dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  }

  function apply(theme, persist) {
    root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
    if (persist) {
      try { localStorage.setItem(KEY, theme); } catch (_) { /* modo privado */ }
    }
    updateMeta(theme);
    updateButton();
  }

  // El script del <head> ya aplicó la preferencia guardada; esto cubre
  // el caso de que theme.js se cargue sin ese script.
  const saved = storedTheme();
  if (saved) {
    root.dataset.theme = saved;
    updateMeta(saved);
  }

  document.addEventListener('DOMContentLoaded', function () {
    updateMeta(currentTheme());
    updateButton();
    const btn = document.getElementById('theme-toggle');
    if (btn) {
      btn.addEventListener('click', function () {
        apply(currentTheme() === 'dark' ? 'light' : 'dark', true);
      });
    }
  });

  if (mq && mq.addEventListener) {
    mq.addEventListener('change', function () {
      if (!storedTheme()) {
        updateMeta(systemTheme());
        updateButton();
      }
    });
  }

  window.VotacionTema = { current: currentTheme, apply: apply };
})();
