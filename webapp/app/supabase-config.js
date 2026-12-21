/* =====================================================================
   Team Operations Portal — Supabase Client Config (supabase-config.js)
   =====================================================================
   Uses ONLY the public/publishable key, which is safe in browser code
   when paired with Row Level Security (RLS) policies on every table.
   NEVER put your sb_secret_... key in this file.
   ===================================================================== */

(function (global) {
  'use strict';

  var SUPABASE_URL = 'https://bjafprjpghtweztzlvjn.supabase.co';
  var SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_dCCajfOEuOZUvtHqj91x_g_W3qyzXQi';

  if (global.supabase && typeof global.supabase.createClient === 'function') {
    global.supabaseClient = global.supabase.createClient(
      SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY
    );
  } else {
    console.error('Supabase JS SDK failed to load from CDN.');
    global.supabaseClient = null;
  }

  global.SUPABASE_CONFIG = {
    url: SUPABASE_URL
  };
})(window);
