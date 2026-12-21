/* =====================================================================
   Team Operations Portal — Supabase Client Config (supabase-config.js)
   =====================================================================
   Reads runtime values from window.__APP_ENV__ (loaded from gitignored
   env.js) so API keys are not hardcoded in tracked source files.
   ===================================================================== */

(function (global) {
  'use strict';

  var env = global.__APP_ENV__ || {};
  var url = typeof env.SUPABASE_URL === 'string' ? env.SUPABASE_URL.trim() : '';
  var key = typeof env.SUPABASE_PUBLISHABLE_KEY === 'string' ? env.SUPABASE_PUBLISHABLE_KEY.trim() : '';

  var isPlaceholder =
    !url ||
    !key ||
    url.indexOf('YOUR_PROJECT_REF') !== -1 ||
    key.indexOf('YOUR_PUBLISHABLE_KEY') !== -1;

  var isHttps = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url);
  var isForbiddenSecret = /^sb_secret_/i.test(key);

  if (
    !isPlaceholder &&
    isHttps &&
    !isForbiddenSecret &&
    global.supabase &&
    typeof global.supabase.createClient === 'function'
  ) {
    global.supabaseClient = global.supabase.createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    global.SUPABASE_CONFIG_ERROR = '';
  } else {
    global.supabaseClient = null;
    global.SUPABASE_CONFIG_ERROR = isForbiddenSecret
      ? 'Unsafe key detected. Only publishable keys are allowed in the browser.'
      : 'Service configuration is missing. Contact your administrator.';
  }
})(window);
