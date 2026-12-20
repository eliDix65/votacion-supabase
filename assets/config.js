// ============================================================
//  CONFIGURACIÓN DE SUPABASE
//  Supabase > Project Settings > API
//
//  La "anon key" es pública: se ve en el navegador. La seguridad
//  real la dan las políticas RLS y las funciones del schema.sql.
//  NUNCA pongas aquí la "service_role key".
// ============================================================

const SUPABASE_URL = 'https://jmgqrlikocythskvllbd.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_y6MxkRhochmyW6amCTecRA_2xnUtYVx';

// Se calcula sola: no tienes que tocar esta línea. Comprueba que los
// dos valores fueron reemplazados y que la URL tiene forma válida.
const SUPABASE_CONFIGURADO = (function () {
  const url = String(SUPABASE_URL || '').trim();
  const key = String(SUPABASE_ANON_KEY || '').trim();
  return (
    /^https?:\/\/[^\s/]+/i.test(url) &&
    url.toUpperCase().indexOf('TU-PROYECTO') === -1 &&
    key.length >= 20 &&
    key.toUpperCase().indexOf('TU-CLAVE') === -1
  );
})();
