/* =====================================================================
   Team Operations Portal — Hardened Realtime Supabase Store (store.js)
   =====================================================================
   Features:
   - Per-user allowed_pages RBAC (members default to ["reports"])
   - Supabase Realtime subscriptions on all 6 tables
   - Admin User CRUD (uses admin-users Edge Function if deployed,
     falls back safely to non-persisting auth.signUp + RLS profile CRUD)
   - Request timeouts, client rate limits, safe error masking
   - Zero console debug logs
   ===================================================================== */

(function (global) {
  'use strict';

  var ALL_PAGES = [
    'forms',
    'form-builder',
    'tasks',
    'reports',
    'report-format',
    'create-report',
    'alerts',
    'users'
  ];

  var REQUEST_TIMEOUT_MS = 15000;
  var SLOW_THRESHOLD_MS = 4000;
  var onSlowCallback = null;
  var onSessionExpiredCallback = null;
  var onRealtimeChangeCallback = null;
  var onRealtimeStatusCallback = null;
  var realtimeChannel = null;
  var realtimeDebounce = null;
  var lastLocalWriteAt = 0;
  var syncInFlight = null;
  var adminFnUnavailable = false;

  function markLocalWrite() {
    lastLocalWriteAt = Date.now();
  }

  function setHooks(hooks) {
    if (!hooks) return;
    if (typeof hooks.onSlow === 'function') onSlowCallback = hooks.onSlow;
    if (typeof hooks.onSessionExpired === 'function') onSessionExpiredCallback = hooks.onSessionExpired;
    if (typeof hooks.onRealtimeChange === 'function') onRealtimeChangeCallback = hooks.onRealtimeChange;
    if (typeof hooks.onRealtimeStatus === 'function') onRealtimeStatusCallback = hooks.onRealtimeStatus;
  }

  // --- Client-Side Sliding-Window Rate Limiter ---
  var rateBuckets = {};
  var RATE_LIMITS = {
    auth: { max: 5, windowMs: 60000, msg: 'Too many sign-in attempts. Please wait a minute and try again.' },
    reset: { max: 1, windowMs: 60000, msg: 'Please wait 60 seconds before requesting another reset email.' },
    write: { max: 30, windowMs: 30000, msg: 'Too many actions too quickly. Please pause for a few seconds.' },
    read: { max: 50, windowMs: 30000, msg: 'Too many refresh requests. Please wait a moment.' }
  };

  function checkRateLimit(bucket) {
    var rule = RATE_LIMITS[bucket] || RATE_LIMITS.write;
    var now = Date.now();
    var list = (rateBuckets[bucket] || []).filter(function (ts) { return now - ts < rule.windowMs; });
    if (list.length >= rule.max) {
      throw makeSafeError(rule.msg, 'RATE_LIMITED');
    }
    list.push(now);
    rateBuckets[bucket] = list;
  }

  function makeSafeError(message, code) {
    var err = new Error(message);
    err.isSafe = true;
    err.code = code || 'VALIDATION_ERROR';
    return err;
  }

  // --- Safe Error Sanitizer ---
  function safeErrorMessage(err) {
    if (!err) return 'Something went wrong. Please try again.';
    if (err.isSafe && typeof err.message === 'string' && err.message.length < 180) {
      return err.message;
    }

    var code = String(err.code || err.status || '');
    var raw = String(err.message || '').toLowerCase();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'You appear to be offline. Check your internet connection.';
    }
    if (raw.indexOf('timed out') !== -1 || code === 'TIMEOUT') {
      return 'Request timed out on a slow connection. Please try again.';
    }
    if (raw.indexOf('invalid login credentials') !== -1) {
      return 'Incorrect email or password.';
    }
    if (raw.indexOf('email not confirmed') !== -1) {
      return 'Please confirm your email address before signing in.';
    }
    if (raw.indexOf('user already registered') !== -1 || raw.indexOf('already exists') !== -1) {
      return 'An account with this email already exists.';
    }
    if (raw.indexOf('password should be at least') !== -1) {
      return 'Password must be at least 8 characters long.';
    }
    if (code === 'over_email_send_rate_limit' || raw.indexOf('email rate limit') !== -1) {
      return 'Supabase email limit reached. Turn off "Confirm email" in Supabase Auth or deploy the admin-users Edge Function.';
    }
    if (code === '429' || raw.indexOf('rate limit') !== -1 || raw.indexOf('too many requests') !== -1) {
      return 'Too many requests. Please wait a moment and try again.';
    }
    if (code === '42501' || raw.indexOf('permission denied') !== -1 || raw.indexOf('row-level security') !== -1) {
      return 'You do not have permission to perform this action.';
    }
    if (code === '23505') return 'This record already exists.';
    if (code === '23503') return 'The selected item is no longer available. Please refresh.';
    if (code === '23514' || code === '22P02') return 'Please check your inputs and try again.';
    if (code === 'PGRST301' || code === '401' || raw.indexOf('jwt expired') !== -1) {
      return 'Your session has expired. Please sign in again.';
    }
    if (raw.indexOf('failed to fetch') !== -1 || raw.indexOf('networkerror') !== -1) {
      return 'Network error. Please check your internet connection and retry.';
    }
    return 'Unable to complete this request. Please try again.';
  }

  // --- Timeout & Slow Network Wrapper ---
  function withTimeout(promise, ms) {
    var timeoutMs = ms || REQUEST_TIMEOUT_MS;
    var slowTimer = setTimeout(function () {
      if (onSlowCallback) onSlowCallback(true);
    }, SLOW_THRESHOLD_MS);

    var timeoutId;
    var timeoutPromise = new Promise(function (_, reject) {
      timeoutId = setTimeout(function () {
        reject(makeSafeError('Request timed out on a slow connection. Please try again.', 'TIMEOUT'));
      }, timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).then(
      function (value) {
        clearTimeout(slowTimer);
        clearTimeout(timeoutId);
        if (onSlowCallback) onSlowCallback(false);
        return value;
      },
      function (err) {
        clearTimeout(slowTimer);
        clearTimeout(timeoutId);
        if (onSlowCallback) onSlowCallback(false);
        throw err;
      }
    );
  }

  function handlePotentialAuthError(err) {
    var code = String((err && (err.code || err.status)) || '');
    var raw = String((err && err.message) || '').toLowerCase();
    if ((code === 'PGRST301' || code === '401' || raw.indexOf('jwt expired') !== -1) && onSessionExpiredCallback) {
      onSessionExpiredCallback();
    }
  }

  function getClient() {
    if (!global.supabaseClient) {
      throw makeSafeError(
        global.SUPABASE_CONFIG_ERROR || 'Service is currently unavailable.',
        'CONFIG_ERROR'
      );
    }
    return global.supabaseClient;
  }

  function getEphemeralClient() {
    var env = global.__APP_ENV__ || {};
    var url = typeof env.SUPABASE_URL === 'string' ? env.SUPABASE_URL.trim() : '';
    var key = typeof env.SUPABASE_PUBLISHABLE_KEY === 'string' ? env.SUPABASE_PUBLISHABLE_KEY.trim() : '';
    if (!url || !key || !global.supabase || typeof global.supabase.createClient !== 'function') {
      throw makeSafeError('Service configuration is missing.', 'CONFIG_ERROR');
    }
    return global.supabase.createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'sb-admin-temp-' + Date.now()
      }
    });
  }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 9);
  }

  function computeInitials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'TM';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  var DEFAULT_MEMBER_PAGES = ['forms', 'tasks', 'reports', 'create-report'];

  function normalizeRole(rawRole) {
    var val = String(rawRole || '').trim().toLowerCase();
    if (val === 'admin' || val === 'asm' || val === 'store_manager') return val;
    return 'store_manager';
  }

  function sanitizeAllowedPages(pages, role) {
    var normRole = normalizeRole(role);
    if (normRole === 'admin') return ALL_PAGES.slice();
    if (!Array.isArray(pages)) return DEFAULT_MEMBER_PAGES.slice();
    var out = [];
    pages.forEach(function (p) {
      if (typeof p === 'string' && ALL_PAGES.indexOf(p) !== -1 && out.indexOf(p) === -1) {
        out.push(p);
      }
    });
    return out;
  }

  function isSafeLogoUrl(url) {
    if (!url) return true;
    if (typeof url !== 'string' || url.length > 750000) return false;
    return /^data:image\/(png|jpeg|webp);base64,/i.test(url) || /^https:\/\//i.test(url);
  }

  function defaultReportDesign() {
    return {
      preset: 'royal-blue',
      headerStart: '#0F172A',
      headerEnd: '#1E3A8A',
      tableHeaderBg: '#1E3A8A',
      accentColor: '#1E3A8A',
      fontFamily: 'serif',
      cardRadius: 16,
      density: 'standard',
      zebraStriping: true,
      showLogoInHeader: false,
      showAchCallout: true,
      showAttachBucket: true,
      storeHeaderLabel: 'Store',
      scoreHeaderLabel: 'Score @',
      shareCaptionMode: 'slot',
      customShareCaption: ''
    };
  }

  function getScorecardPreset(mode) {
    if (mode === 'quantity') {
      return {
        mode: 'quantity',
        fields: [
          { id: 'lysdt', label: 'LYSDT', type: 'Number', section: 'sales', required: false },
          { id: 'tgt_qty', label: 'TGT Quantity', type: 'Number', section: 'sales', required: false },
          { id: 'ach_qty', label: 'ACH Quantity', type: 'Number', section: 'sales', required: false },
          { id: 'total_value', label: 'Total Value', type: 'Number', section: 'sales', required: true },
          { id: 'vas', label: 'VAS Value', type: 'Number', section: 'attach', required: true },
          { id: 'cd', label: 'CD Value', type: 'Number', section: 'attach', required: true },
          { id: 'acc', label: 'Acc Value', type: 'Number', section: 'attach', required: true }
        ],
        calc: {
          scorecardMode: 'quantity',
          achNumFieldId: 'ach_qty',
          achDenomFieldId: 'tgt_qty',
          achDecimals: 0,
          attachFieldIds: ['vas', 'cd', 'acc'],
          attachDenomFieldId: 'total_value',
          attachDecimals: 1
        }
      };
    }
    return {
      mode: 'value',
      fields: [
        { id: 'lysdt', label: 'LYSDT', type: 'Number', section: 'sales', required: false },
        { id: 'target_value', label: 'Target Value', type: 'Number', section: 'sales', required: false },
        { id: 'sp_sales_ftd', label: 'Total SP Sales FTD', type: 'Number', section: 'sales', required: false },
        { id: 'total_ach_value', label: 'Total ach Value', type: 'Number', section: 'sales', required: true },
        { id: 'vas', label: 'VAS Value', type: 'Number', section: 'attach', required: true },
        { id: 'cd', label: 'CD Value', type: 'Number', section: 'attach', required: true },
        { id: 'acc', label: 'Acc Value', type: 'Number', section: 'attach', required: true }
      ],
      calc: {
        scorecardMode: 'value',
        achNumFieldId: 'total_ach_value',
        achDenomFieldId: 'target_value',
        achDecimals: 0,
        attachFieldIds: ['vas', 'cd', 'acc'],
        attachDenomFieldId: 'total_ach_value',
        attachDecimals: 1
      }
    };
  }

  function defaultScorecardFields() {
    return getScorecardPreset('value').fields;
  }

  function defaultReportCalc() {
    var presetCalc = getScorecardPreset('value').calc;
    return {
      scorecardMode: presetCalc.scorecardMode,
      salesTitle: 'Sales & Achievement',
      totalAttachLabel: 'Total Attach',
      achNumFieldId: presetCalc.achNumFieldId,
      achDenomFieldId: presetCalc.achDenomFieldId,
      achDecimals: presetCalc.achDecimals,
      attachFieldIds: presetCalc.attachFieldIds.slice(),
      attachDenomFieldId: presetCalc.attachDenomFieldId,
      attachDecimals: presetCalc.attachDecimals,
      bucketHighMin: 10,
      bucketHighLabel: 'Above 10%',
      bucketMidMin: 5,
      bucketMidLabel: '5-10%',
      bucketLowLabel: '0-5%',
      focusPosition: 'bottom'
    };
  }

  function defaultReportFormat() {
    return {
      headerTitle: 'Operations Report',
      logoDataUrl: '',
      logoName: '',
      scorecardFields: defaultScorecardFields(),
      requiredFields: [],
      includeKpi: true,
      includeSignature: false,
      designStyle: defaultReportDesign(),
      calcConfig: defaultReportCalc()
    };
  }

  function mapReportFormatRow(fmt) {
    if (!fmt) return defaultReportFormat();
    var logoCandidate = fmt.logo_url || '';
    var rawFields = Array.isArray(fmt.required_fields) ? fmt.required_fields : [];
    var metaEntry = null;
    var visibleFields = [];
    rawFields.forEach(function (f) {
      if (f && f.id === '__report_style_calc__') {
        metaEntry = f;
      } else if (f) {
        visibleFields.push(f);
      }
    });
    var cfg = (metaEntry && metaEntry.config && typeof metaEntry.config === 'object') ? metaEntry.config : {};
    var ds = Object.assign(defaultReportDesign(), (cfg.designStyle && typeof cfg.designStyle === 'object') ? cfg.designStyle : {});
    var cc = Object.assign(defaultReportCalc(), (cfg.calcConfig && typeof cfg.calcConfig === 'object') ? cfg.calcConfig : {});
    var scFields = (Array.isArray(cfg.scorecardFields) && cfg.scorecardFields.length > 0)
      ? cfg.scorecardFields.map(function (sf) {
          return {
            id: String(sf.id || uid('sf')).slice(0, 40),
            label: String(sf.label || '').trim().slice(0, 60) || 'Field',
            type: sf.type === 'Text' ? 'Text' : 'Number',
            section: sf.section === 'attach' ? 'attach' : 'sales',
            required: !!sf.required
          };
        })
      : defaultScorecardFields();
    return {
      headerTitle: fmt.header_title || 'Operations Report',
      logoDataUrl: isSafeLogoUrl(logoCandidate) ? logoCandidate : '',
      logoName: fmt.logo_name || '',
      scorecardFields: scFields,
      requiredFields: visibleFields,
      includeKpi: fmt.include_kpi !== false,
      includeSignature: !!fmt.include_signature,
      designStyle: ds,
      calcConfig: cc
    };
  }

  var cache = {
    currentUser: null,
    users: [],
    forms: [],
    tasks: [],
    submissions: [],
    reportFormat: defaultReportFormat(),
    savedReports: []
  };

  function mapSavedReportRow(row) {
    return {
      id: row.id,
      createdBy: row.created_by,
      headerTitle: row.header_title || 'Operations Report',
      storeName: row.store_name || '',
      customData: row.custom_data || {},
      scorecard: row.scorecard || {},
      theme: row.theme || 'royal-blue',
      layout: row.layout || 'clean-card',
      createdAt: row.created_at
    };
  }

  function mapProfileRow(row) {
    var role = normalizeRole(row.role);
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: role,
      initials: row.initials || computeInitials(row.name),
      whatsappNumber: row.whatsapp_number || '',
      allowedPages: sanitizeAllowedPages(row.allowed_pages, role)
    };
  }

  var QUESTION_TYPES = [
    'Short Text',
    'Paragraph',
    'Number',
    'Mobile Number',
    'Multiple Choice',
    'Checkboxes',
    'Dropdown',
    'Date',
    'Time',
    'Photo Upload'
  ];

  function mapFormRow(row, questions) {
    var settings = { isActive: true, allowMultiple: true, isShareable: true, allowDuplicates: true, primaryKeyFieldId: '', priority: 'P1', deadline: '' };
    var visibleQuestions = [];
    (questions || []).forEach(function (q) {
      if (q.position === -1 || q.label === '__form_settings__') {
        var rawMeta = Array.isArray(q.options) ? q.options[0] : q.options;
        if (typeof rawMeta === 'string' && rawMeta.indexOf('__meta__:') === 0) {
          try { rawMeta = JSON.parse(rawMeta.slice(9)); } catch (_) { rawMeta = null; }
        }
        if (rawMeta && typeof rawMeta === 'object') {
          settings = {
            isActive: rawMeta.isActive !== false,
            allowMultiple: rawMeta.allowMultiple !== false,
            isShareable: rawMeta.isShareable !== false,
            allowDuplicates: rawMeta.allowDuplicates !== false,
            primaryKeyFieldId: String(rawMeta.primaryKeyFieldId || ''),
            priority: rawMeta.priority === 'P2' ? 'P2' : 'P1',
            deadline: String(rawMeta.deadline || '')
          };
        }
        return;
      }
      var rawOpts = q.options;
      var choices = [];
      var hint = '';
      var condition = null;
      var isPrimaryKey = false;
      var isDisplayName = false;
      var qType = q.type || 'Short Text';
      if (Array.isArray(rawOpts)) {
        rawOpts.forEach(function (item) {
          if (typeof item === 'string' && item.indexOf('__qmeta__:') === 0) {
            try {
              var qm = JSON.parse(item.slice(10));
              if (qm && typeof qm === 'object') {
                if (typeof qm.hint === 'string') hint = qm.hint;
                if (qm.fieldType && QUESTION_TYPES.indexOf(qm.fieldType) !== -1) qType = qm.fieldType;
                if (qm.condition && typeof qm.condition === 'object') condition = qm.condition;
                if (qm.isPrimaryKey) isPrimaryKey = true;
                if (qm.isDisplayName) isDisplayName = true;
              }
            } catch (_) {}
          } else {
            choices.push(item);
          }
        });
      } else if (rawOpts && typeof rawOpts === 'object') {
        if (Array.isArray(rawOpts.choices)) choices = rawOpts.choices;
        if (typeof rawOpts.hint === 'string') hint = rawOpts.hint;
        if (rawOpts.fieldType && QUESTION_TYPES.indexOf(rawOpts.fieldType) !== -1) qType = rawOpts.fieldType;
        if (rawOpts.condition && typeof rawOpts.condition === 'object') condition = rawOpts.condition;
        if (rawOpts.isPrimaryKey) isPrimaryKey = true;
        if (rawOpts.isDisplayName) isDisplayName = true;
      }
      if (isPrimaryKey && q.id) settings.primaryKeyFieldId = q.id;
      if (isDisplayName && q.id) settings.displayNameFieldId = q.id;
      visibleQuestions.push({
        id: q.id,
        label: q.label,
        type: qType,
        options: choices,
        hint: hint,
        condition: condition,
        isPrimaryKey: isPrimaryKey,
        isDisplayName: isDisplayName,
        required: !!q.required
      });
    });

    return {
      id: row.id,
      title: row.title,
      subtitle: row.subtitle || '',
      settings: settings,
      updatedAt: row.updated_at || row.created_at,
      questions: visibleQuestions
    };
  }

  function generatePublicToken() {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    var out = '';
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(16);
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
      return out;
    }
    for (var j = 0; j < 16; j++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function mapTaskRow(row) {
    return {
      id: row.id,
      formId: row.form_id,
      assigneeId: row.assignee_id,
      dueDate: row.due_date,
      status: row.status,
      priority: row.priority === 'P2' ? 'P2' : (row.priority === 'P1' ? 'P1' : ''),
      publicToken: row.public_token || '',
      completedAt: row.completed_at
    };
  }

  function mapSubmissionRow(row) {
    return {
      id: row.id,
      formId: row.form_id,
      taskId: row.task_id,
      submittedBy: row.submitted_by,
      submittedAt: row.submitted_at,
      answers: row.answers || {}
    };
  }

  // --- Supabase Realtime Subscriptions ---
  function stopRealtime() {
    if (realtimeDebounce) {
      clearTimeout(realtimeDebounce);
      realtimeDebounce = null;
    }
    if (realtimeChannel && global.supabaseClient) {
      try {
        global.supabaseClient.removeChannel(realtimeChannel);
      } catch (e) {}
    }
    realtimeChannel = null;
    if (onRealtimeStatusCallback) onRealtimeStatusCallback('DISCONNECTED');
  }

  function patchCacheFromRealtime(table, payload) {
    if (!payload) return false;
    var evt = payload.eventType;
    var row = payload.new;
    var oldRow = payload.old;

    if (table === 'profiles') {
      if (evt === 'DELETE' && oldRow && oldRow.id) {
        cache.users = cache.users.filter(function (u) { return u.id !== oldRow.id; });
        return true;
      }
      if (row && row.id) {
        var mp = mapProfileRow(row);
        var pIdx = cache.users.findIndex(function (u) { return u.id === mp.id; });
        if (pIdx >= 0) cache.users[pIdx] = mp;
        else cache.users.push(mp);
        if (cache.currentUser && cache.currentUser.id === mp.id) cache.currentUser = mp;
        return true;
      }
    }

    if (table === 'tasks') {
      if (evt === 'DELETE' && oldRow && oldRow.id) {
        cache.tasks = cache.tasks.filter(function (t) { return t.id !== oldRow.id; });
        return true;
      }
      if (row && row.id) {
        var mt = mapTaskRow(row);
        var tIdx = cache.tasks.findIndex(function (t) { return t.id === mt.id; });
        if (tIdx >= 0) cache.tasks[tIdx] = mt;
        else cache.tasks.unshift(mt);
        return true;
      }
    }

    if (table === 'form_submissions') {
      if (evt === 'DELETE' && oldRow && oldRow.id) {
        cache.submissions = cache.submissions.filter(function (s) { return s.id !== oldRow.id; });
        return true;
      }
      if (row && row.id) {
        var ms = mapSubmissionRow(row);
        var sIdx = cache.submissions.findIndex(function (s) { return s.id === ms.id; });
        if (sIdx >= 0) cache.submissions[sIdx] = ms;
        else cache.submissions.unshift(ms);
        return true;
      }
    }

    if (table === 'report_formats' && row) {
      var logoCandidate = row.logo_url || '';
      cache.reportFormat = {
        headerTitle: row.header_title || 'Operations Report',
        logoDataUrl: isSafeLogoUrl(logoCandidate) ? logoCandidate : '',
        logoName: row.logo_name || '',
        requiredFields: Array.isArray(row.required_fields) ? row.required_fields : [],
        includeKpi: row.include_kpi !== false,
        includeSignature: !!row.include_signature
      };
      return true;
    }

    if (table === 'saved_reports') {
      if (evt === 'DELETE' && oldRow && oldRow.id) {
        cache.savedReports = cache.savedReports.filter(function (r) { return r.id !== oldRow.id; });
        return true;
      }
      if (row && row.id) {
        var mr = mapSavedReportRow(row);
        var rIdx = cache.savedReports.findIndex(function (r) { return r.id === mr.id; });
        if (rIdx >= 0) cache.savedReports[rIdx] = mr;
        else cache.savedReports.unshift(mr);
        return true;
      }
    }

    return false;
  }

  function startRealtime() {
    stopRealtime();
    var sb = getClient();
    var tables = ['profiles', 'forms', 'form_questions', 'tasks', 'form_submissions', 'report_formats', 'saved_reports'];
    var ch = sb.channel('portal-live-sync');

    tables.forEach(function (tbl) {
      ch = ch.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: tbl },
        function (payload) {
          // Ignore echo from our own write that already updated local cache
          if (Date.now() - lastLocalWriteAt < 1800) return;

          // Patch in-memory cache instantly (0 extra HTTP round-trips!)
          if (patchCacheFromRealtime(tbl, payload)) {
            if (onRealtimeChangeCallback) onRealtimeChangeCallback(tbl);
            return;
          }

          // Only refetch forms/questions when structure changes externally
          if (realtimeDebounce) clearTimeout(realtimeDebounce);
          realtimeDebounce = setTimeout(function () {
            if (!cache.currentUser) return;
            Store.syncAll(cache.currentUser).then(function () {
              if (onRealtimeChangeCallback) onRealtimeChangeCallback(tbl);
            }).catch(function () {});
          }, 500);
        }
      );
    });

    realtimeChannel = ch.subscribe(function (status) {
      if (onRealtimeStatusCallback) onRealtimeStatusCallback(status);
    });
  }

  // Helper: call Python Flask /api/admin/users endpoint with current admin JWT
  async function callFlaskAdminApi(payload) {
    var sb = getClient();
    var sessRes = await withTimeout(sb.auth.getSession(), 6000);
    var token = sessRes && sessRes.data && sessRes.data.session && sessRes.data.session.access_token;
    if (!token) throw makeSafeError('Session expired. Please sign in again.');

    var res = await withTimeout(fetch('/api/admin/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify(payload)
    }), 12000);

    var data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      var err = makeSafeError((data && data.error) || 'Admin request failed.', res.status === 403 ? '42501' : 'FN_ERROR');
      throw err;
    }
    return data;
  }

  // Helper: call admin-users Edge Function if deployed
  async function invokeAdminUsersFn(payload) {
    if (adminFnUnavailable) {
      throw makeSafeError('Edge Function unavailable', 'FN_UNAVAILABLE');
    }
    var sb = getClient();
    var sessionRes = await sb.auth.getSession();
    var token = sessionRes.data && sessionRes.data.session && sessionRes.data.session.access_token;
    if (!token) throw makeSafeError('Please sign in again.', '401');

    var res = await withTimeout(
      sb.functions.invoke('admin-users', {
        body: payload,
        headers: { Authorization: 'Bearer ' + token }
      }),
      4000
    );
    if (res.error) {
      adminFnUnavailable = true;
      throw res.error;
    }
    if (res.data && res.data.error) throw makeSafeError(res.data.error, 'FN_ERROR');
    return res.data;
  }

  var Store = {
    ALL_PAGES: ALL_PAGES,
    uid: uid,
    setHooks: setHooks,
    safeErrorMessage: safeErrorMessage,
    checkRateLimit: checkRateLimit,
    isSafeLogoUrl: isSafeLogoUrl,

    // --- Access Control Helpers ---
    isAdmin: function () {
      return !!(cache.currentUser && cache.currentUser.role === 'admin');
    },

    isAsm: function () {
      return !!(cache.currentUser && cache.currentUser.role === 'asm');
    },

    canManageTasks: function () {
      return !!(cache.currentUser && (cache.currentUser.role === 'admin' || cache.currentUser.role === 'asm'));
    },

    hasPageAccess: function (pageKey) {
      if (!cache.currentUser) return false;
      if (cache.currentUser.role === 'admin') return true;
      if (cache.currentUser.role === 'asm' && (pageKey === 'users' || pageKey === 'report-format' || pageKey === 'form-builder')) {
        return false;
      }
      var pages = cache.currentUser.allowedPages || [];
      return pages.indexOf(pageKey) !== -1;
    },

    getMyPendingTasks: function () {
      if (!cache.currentUser) return [];
      var uid = cache.currentUser.id;
      return cache.tasks.filter(function (t) {
        return t.assigneeId === uid && t.status === 'Pending';
      });
    },

    getMyBlockingPendingTasks: function () {
      return Store.getMyPendingTasks().filter(function (t) {
        if (t.priority === 'P2') return false;
        if (t.priority === 'P1') return true;
        var f = cache.forms.find(function (frm) { return frm.id === t.formId; });
        var prio = (f && f.settings && f.settings.priority) ? f.settings.priority : 'P1';
        return prio !== 'P2';
      });
    },

    refreshMyPendingTasks: async function () {
      if (!cache.currentUser) return [];
      var token = await Store.getAuthToken();
      if (token) {
        try {
          var res = await withTimeout(fetch('/api/tasks/my-pending', {
            headers: { 'Authorization': 'Bearer ' + token }
          }), 8000);
          if (res.ok) {
            var data = await res.json();
            if (Array.isArray(data.tasks)) {
              var pendingById = {};
              data.tasks.forEach(function (t) { pendingById[t.id] = mapTaskRow(t); });
              var uid = cache.currentUser.id;
              cache.tasks = cache.tasks.filter(function (t) {
                return !(t.assigneeId === uid && t.status === 'Pending');
              });
              Object.keys(pendingById).forEach(function (id) {
                cache.tasks.push(pendingById[id]);
              });
            }
            return Store.getMyPendingTasks();
          }
        } catch (_) {}
      }
      return Store.getMyPendingTasks();
    },

    getDefaultRoute: function () {
      if (!cache.currentUser) return 'login';
      if (cache.currentUser.role === 'admin') return 'tasks';
      if (cache.currentUser.role === 'asm') return 'reports';
      if (cache.currentUser.role === 'store_manager') {
        if (Store.getMyBlockingPendingTasks().length > 0) return 'tasks';
        if (Store.hasPageAccess('create-report')) return 'create-report';
        if (Store.hasPageAccess('reports')) return 'reports';
      }
      var pages = cache.currentUser.allowedPages || [];
      var order = ['create-report', 'reports', 'tasks', 'forms', 'report-format', 'form-builder', 'users'];
      for (var i = 0; i < order.length; i++) {
        if (pages.indexOf(order[i]) !== -1) return order[i];
      }
      return 'no-access';
    },

    // --- Initialization & Sync ---
    initSession: async function () {
      var sb = getClient();
      sb.auth.onAuthStateChange(function (event) {
        if (event === 'SIGNED_OUT') {
          stopRealtime();
          cache.currentUser = null;
          cache.users = [];
          cache.forms = [];
          cache.tasks = [];
          cache.submissions = [];
        }
      });

      var res = await withTimeout(sb.auth.getSession());
      if (res.error || !res.data || !res.data.session) {
        cache.currentUser = null;
        return null;
      }
      await Store.syncAll(res.data.session.user);
      startRealtime();
      return cache.currentUser;
    },

    syncAll: async function (authUser) {
      // Deduplicate concurrent syncAll calls
      if (syncInFlight) return syncInFlight;
      checkRateLimit('read');
      var sb = getClient();

      syncInFlight = (async function () {
        var userId = (authUser && authUser.id) || (cache.currentUser && cache.currentUser.id) || null;
        var userEmail = (authUser && authUser.email) || (cache.currentUser && cache.currentUser.email) || '';
        if (!userId) {
          var userRes = await withTimeout(sb.auth.getUser());
          if (userRes.error || !userRes.data || !userRes.data.user) {
            cache.currentUser = null;
            handlePotentialAuthError(userRes.error);
            return;
          }
          userId = userRes.data.user.id;
          userEmail = userRes.data.user.email || '';
          authUser = userRes.data.user;
        }

        var results;
        try {
          results = await withTimeout(Promise.all([
            sb.from('profiles').select('*').order('name', { ascending: true }),
            sb.from('forms').select('id, title, subtitle, created_at, updated_at').order('updated_at', { ascending: false }),
            sb.from('form_questions').select('id, form_id, position, label, type, options, required').order('position', { ascending: true }),
            sb.from('tasks').select('id, form_id, assignee_id, due_date, status, public_token, completed_at, created_at').order('created_at', { ascending: false }),
            sb.from('form_submissions').select('id, form_id, task_id, submitted_by, answers, submitted_at').order('submitted_at', { ascending: false }),
            sb.from('report_formats').select('header_title, logo_url, logo_name, required_fields, include_kpi, include_signature').eq('id', 1).maybeSingle(),
            sb.from('saved_reports').select('id, created_by, header_title, store_name, custom_data, scorecard, theme, layout, created_at').order('created_at', { ascending: false })
          ]));
        } catch (err) {
          handlePotentialAuthError(err);
          throw err;
        }

        var firstErr = results[0].error || results[1].error || results[2].error || results[3].error || results[4].error;
        if (firstErr) {
          handlePotentialAuthError(firstErr);
          throw firstErr;
        }

        cache.users = (results[0].data || []).map(mapProfileRow);
        cache.currentUser = cache.users.find(function (u) { return u.id === userId; }) || {
          id: userId,
          name: (authUser && authUser.user_metadata && authUser.user_metadata.name) || String(userEmail).split('@')[0],
          email: userEmail,
          role: 'member',
          initials: computeInitials(userEmail),
          allowedPages: ['reports', 'create-report']
        };

        var qByForm = {};
        (results[2].data || []).forEach(function (q) {
          if (!qByForm[q.form_id]) qByForm[q.form_id] = [];
          qByForm[q.form_id].push(q);
        });

        cache.forms = (results[1].data || []).map(function (f) {
          return mapFormRow(f, qByForm[f.id] || []);
        });
        cache.tasks = (results[3].data || []).map(mapTaskRow);
        cache.submissions = (results[4].data || []).map(mapSubmissionRow);

        var fmt = results[5].data;
        cache.reportFormat = fmt ? mapReportFormatRow(fmt) : defaultReportFormat();

        if (results[6] && !results[6].error) {
          cache.savedReports = (results[6].data || []).map(mapSavedReportRow);
        }
      })();

      try {
        await syncInFlight;
      } finally {
        syncInFlight = null;
      }
    },

    // --- Auth ---
    getSessionUser: function () {
      return cache.currentUser;
    },

    login: async function (email, password) {
      checkRateLimit('auth');
      var sb = getClient();
      var res = await withTimeout(sb.auth.signInWithPassword({
        email: String(email || '').trim().toLowerCase(),
        password: String(password || '')
      }));
      if (res.error) throw res.error;
      await Store.syncAll(res.data.user);
      startRealtime();
      return cache.currentUser;
    },

    signUp: async function () {
      throw makeSafeError('Account creation requires admin approval. Contact your workspace admin.', '403');
    },

    resetPassword: async function (email) {
      checkRateLimit('reset');
      var sb = getClient();
      var res = await withTimeout(sb.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase()));
      if (res.error) throw res.error;
    },

    logout: async function () {
      stopRealtime();
      var sb = getClient();
      await withTimeout(sb.auth.signOut(), 6000);
      cache.currentUser = null;
      cache.users = [];
      cache.forms = [];
      cache.tasks = [];
      cache.submissions = [];
    },

    // --- Users CRUD (Admin) ---
    getUsers: function () {
      return cache.users.slice().sort(function (a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });
      });
    },

    getUserById: function (id) {
      return cache.users.find(function (u) { return u.id === id; }) || null;
    },

    createUser: async function (data) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can create users.', '42501');
      checkRateLimit('write');

      var name = String(data.name || '').trim();
      var email = String(data.email || '').trim().toLowerCase();
      var password = String(data.password || '');
      var role = normalizeRole(data.role);
      var allowedPages = sanitizeAllowedPages(data.allowedPages, role);

      if (name.length < 2 || name.length > 80) {
        throw makeSafeError('Store name must be between 2 and 80 characters.');
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        throw makeSafeError('Please enter a valid email address.');
      }
      if (password.length < 8 || password.length > 128) {
        throw makeSafeError('Password must be at least 8 characters long.');
      }

      // 1. Prefer Python Flask /api/admin/users (auto-confirms email, no rate limits)
      try {
        var apiCreateRes = await callFlaskAdminApi({
          action: 'create',
          name: name,
          email: email,
          password: password,
          role: role,
          whatsapp_number: String(payload.whatsappNumber || '').trim(),
          allowed_pages: allowedPages
        });
        if (apiCreateRes && apiCreateRes.user) {
          var mappedApiUser = mapProfileRow(apiCreateRes.user);
          cache.users.push(mappedApiUser);
          return { user: mappedApiUser, viaEdgeFn: true };
        }
      } catch (apiCreateErr) {
        if (apiCreateErr && (apiCreateErr.code === '42501' || apiCreateErr.code === 'FN_ERROR')) {
          throw apiCreateErr;
        }
      }

      // 2. Fallback: Edge Function if deployed
      try {
        var fnRes = await invokeAdminUsersFn({
          action: 'create',
          name: name,
          email: email,
          password: password,
          role: role,
          whatsapp_number: String(payload.whatsappNumber || '').trim(),
          allowed_pages: allowedPages
        });
        if (fnRes && fnRes.user) {
          var mappedFn = mapProfileRow(fnRes.user);
          cache.users.push(mappedFn);
          return { user: mappedFn, viaEdgeFn: true };
        }
      } catch (fnErr) {
        // Only fall back when Edge Function isn't deployed yet
        if (fnErr && fnErr.code === 'FN_ERROR') throw fnErr;
      }

      // 2. Fallback: non-persisting auth.signUp (keeps admin signed in!) + RLS profile update
      var tempSb = getEphemeralClient();
      var signUpRes = await withTimeout(tempSb.auth.signUp({
        email: email,
        password: password,
        options: { data: { name: name } }
      }));
      if (signUpRes.error) throw signUpRes.error;
      if (!signUpRes.data || !signUpRes.data.user) {
        throw makeSafeError('Could not create user account.');
      }

      var newId = signUpRes.data.user.id;
      var sb = getClient();
      var upd = await withTimeout(
        sb.from('profiles')
          .upsert({
            id: newId,
            name: name,
            email: email,
            role: role,
            initials: computeInitials(name),
            allowed_pages: allowedPages
          })
          .select('id, name, email, role, initials, allowed_pages')
          .single()
      );
      if (upd.error) throw upd.error;
      var mapped = mapProfileRow(upd.data);
      var idx = cache.users.findIndex(function (u) { return u.id === mapped.id; });
      if (idx >= 0) cache.users[idx] = mapped;
      else cache.users.push(mapped);
      return { user: mapped, viaEdgeFn: false };
    },

    updateUser: async function (userId, updates) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can update users.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var role = normalizeRole(updates.role);
      var name = String(updates.name || '').trim();
      var allowedPages = sanitizeAllowedPages(updates.allowedPages, role);

      if (name.length < 2 || name.length > 80) {
        throw makeSafeError('Store name must be between 2 and 80 characters.');
      }
      if (cache.currentUser && userId === cache.currentUser.id && role !== 'admin') {
        throw makeSafeError('You cannot remove admin role from your own account.');
      }

      // If admin entered a new password, must go through Edge Function
      if (updates.password && updates.password.length > 0) {
        var fnRes = await invokeAdminUsersFn({
          action: 'update',
          id: userId,
          name: name,
          password: updates.password,
          role: role,
          allowed_pages: allowedPages
        });
        if (fnRes && fnRes.user) {
          var mappedPw = mapProfileRow(fnRes.user);
          var pIdx = cache.users.findIndex(function (u) { return u.id === userId; });
          if (pIdx >= 0) cache.users[pIdx] = mappedPw;
          if (cache.currentUser && cache.currentUser.id === userId) cache.currentUser = mappedPw;
          return mappedPw;
        }
      }

      // Standard profile/role/page permissions update: try Flask admin API first so RLS never silently drops updates
      try {
        var apiRes = await callFlaskAdminApi({
          action: 'update',
          id: userId,
          name: name,
          role: role,
          whatsapp_number: String(updates.whatsappNumber || '').trim(),
          allowed_pages: allowedPages
        });
        if (apiRes && apiRes.user) {
          var mappedApi = mapProfileRow(apiRes.user);
          var aIdx = cache.users.findIndex(function (u) { return u.id === userId; });
          if (aIdx >= 0) cache.users[aIdx] = mappedApi;
          if (cache.currentUser && cache.currentUser.id === userId) cache.currentUser = mappedApi;
          return mappedApi;
        }
      } catch (apiErr) {
        if (apiErr && apiErr.code === '42501') throw apiErr;
      }

      // Fallback: direct RLS update
      var sb = getClient();
      var res = await withTimeout(
        sb.from('profiles')
          .update({
            name: name,
            initials: computeInitials(name),
            role: role,
            allowed_pages: allowedPages
          })
          .eq('id', userId)
          .select('id, name, email, role, initials, allowed_pages')
          .single()
      );
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      var mapped = mapProfileRow(res.data);
      var idx = cache.users.findIndex(function (u) { return u.id === userId; });
      if (idx >= 0) cache.users[idx] = mapped;
      if (cache.currentUser && cache.currentUser.id === userId) cache.currentUser = mapped;
      return mapped;
    },

    updateUserRole: async function (userId, nextRole) {
      var target = Store.getUserById(userId);
      if (!target) throw makeSafeError('User not found.');
      return Store.updateUser(userId, {
        name: target.name,
        role: nextRole,
        allowedPages: nextRole === 'admin' ? ALL_PAGES.slice() : target.allowedPages
      });
    },

    updateAllMembersAccess: async function (allowedPages) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can update member access.', '42501');
      checkRateLimit('write');
      markLocalWrite();

      var cleanPages = sanitizeAllowedPages(allowedPages, 'store_manager');
      var updatedRows = [];

      // Prefer Flask /api/admin/users so service_role persists all store manager rows reliably
      try {
        var apiRes = await callFlaskAdminApi({
          action: 'bulk_update_access',
          allowed_pages: cleanPages
        });
        if (apiRes && Array.isArray(apiRes.users)) {
          updatedRows = apiRes.users.map(mapProfileRow);
        }
      } catch (apiErr) {
        if (apiErr && apiErr.code === '42501') throw apiErr;
      }

      if (!updatedRows.length) {
        var sb = getClient();
        var res = await withTimeout(
          sb.from('profiles')
            .update({ allowed_pages: cleanPages })
            .in('role', ['store_manager', 'member'])
            .select('id, name, email, role, initials, allowed_pages')
        );
        if (res.error) {
          handlePotentialAuthError(res.error);
          throw res.error;
        }
        updatedRows = Array.isArray(res.data) ? res.data.map(mapProfileRow) : [];
      }

      if (!updatedRows.length) {
        throw makeSafeError('Could not save member permissions to database. Check admin RLS policy.', '42501');
      }

      var byId = {};
      updatedRows.forEach(function (u) { byId[u.id] = u; });

      cache.users = cache.users.map(function (u) {
        return byId[u.id] ? byId[u.id] : u;
      });
      return updatedRows.length;
    },

    deleteUser: async function (userId) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can delete users.', '42501');
      if (cache.currentUser && userId === cache.currentUser.id) {
        throw makeSafeError('You cannot delete your own account.');
      }
      checkRateLimit('write');
      markLocalWrite();

      // Prefer Python Flask /api/admin/users so auth.users record is deleted too
      try {
        await callFlaskAdminApi({ action: 'delete', id: userId });
        cache.users = cache.users.filter(function (u) { return u.id !== userId; });
        return;
      } catch (apiDelErr) {
        if (apiDelErr && (apiDelErr.code === '42501' || apiDelErr.code === 'FN_ERROR')) {
          throw apiDelErr;
        }
      }

      // Fallback: Edge Function so auth.users record is deleted too
      try {
        await invokeAdminUsersFn({ action: 'delete', id: userId });
        cache.users = cache.users.filter(function (u) { return u.id !== userId; });
        return;
      } catch (fnErr) {
        if (fnErr && fnErr.code === 'FN_ERROR') throw fnErr;
      }

      var sb = getClient();
      var res = await withTimeout(sb.from('profiles').delete().eq('id', userId));
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.users = cache.users.filter(function (u) { return u.id !== userId; });
    },

    // --- Forms ---
    getForms: function () {
      return cache.forms.slice();
    },

    getFormById: function (id) {
      return cache.forms.find(function (f) { return f.id === id; }) || null;
    },

    saveForm: async function (form) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can create or edit forms.', '42501');
      checkRateLimit('write');
      markLocalWrite();

      var title = String(form.title || '').trim();
      var subtitle = String(form.subtitle || '').trim();
      if (!title || title.length > 120) throw makeSafeError('Form title must be between 1 and 120 characters.');
      if (subtitle.length > 500) throw makeSafeError('Form description must be 500 characters or less.');
      var questions = Array.isArray(form.questions) ? form.questions : [];
      if (questions.length > 50) throw makeSafeError('A form can have at most 50 questions.');

      var sb = getClient();
      var user = cache.currentUser;
      var formId = form.id && !form.isNew ? form.id : null;
      var savedRow;

      if (formId) {
        var upd = await withTimeout(
          sb.from('forms')
            .update({ title: title, subtitle: subtitle, updated_at: new Date().toISOString() })
            .eq('id', formId)
            .select('id, title, subtitle, created_at, updated_at')
            .single()
        );
        if (upd.error) {
          handlePotentialAuthError(upd.error);
          throw upd.error;
        }
        savedRow = upd.data;
      } else {
        var ins = await withTimeout(
          sb.from('forms')
            .insert({ title: title, subtitle: subtitle, created_by: user ? user.id : null })
            .select('id, title, subtitle, created_at, updated_at')
            .single()
        );
        if (ins.error) {
          handlePotentialAuthError(ins.error);
          throw ins.error;
        }
        savedRow = ins.data;
        formId = savedRow.id;
      }

      var delQ = await withTimeout(sb.from('form_questions').delete().eq('form_id', formId));
      if (delQ.error) throw delQ.error;

      var settingsObj = form.settings && typeof form.settings === 'object' ? form.settings : {};
      var qRows = [];

      questions.forEach(function (q, idx) {
        var qType = QUESTION_TYPES.indexOf(q.type) >= 0 ? q.type : 'Short Text';
        var dbBaseType = ['Short Text', 'Dropdown', 'Number'].indexOf(qType) >= 0 ? qType : 'Short Text';
        var isChoice = ['Dropdown', 'Multiple Choice', 'Checkboxes'].indexOf(qType) >= 0;
        var cleanChoices = isChoice
          ? (q.options || []).map(function (o) { return String(o).trim().slice(0, 80); }).filter(Boolean).slice(0, 30)
          : [];
        var cleanHint = String(q.hint || '').trim().slice(0, 200);
        var cond = q.condition && q.condition.enabled && q.condition.questionId
          ? {
              enabled: true,
              questionId: String(q.condition.questionId),
              operator: ['equals', 'not_equals', 'contains'].indexOf(q.condition.operator) >= 0 ? q.condition.operator : 'equals',
              value: String(q.condition.value || '').trim()
            }
          : null;

        var isPrimaryKey = !!q.isPrimaryKey || (!!settingsObj.primaryKeyFieldId && String(q.id) === String(settingsObj.primaryKeyFieldId));
        var isDisplayName = !!q.isDisplayName || (!!settingsObj.displayNameFieldId && String(q.id) === String(settingsObj.displayNameFieldId));
        var optArr = cleanChoices.slice();
        if (qType !== dbBaseType || cleanHint || cond || isPrimaryKey || isDisplayName) {
          optArr.push('__qmeta__:' + JSON.stringify({
            fieldType: qType,
            hint: cleanHint,
            condition: cond,
            isPrimaryKey: isPrimaryKey,
            isDisplayName: isDisplayName
          }));
        }

        qRows.push({
          form_id: formId,
          position: idx,
          label: String(q.label || '').trim().slice(0, 250),
          type: dbBaseType,
          options: optArr,
          required: !!q.required
        });
      });

      var hasCustomSettings = settingsObj.isActive === false || settingsObj.allowMultiple === false || settingsObj.isShareable === false || settingsObj.allowDuplicates === false || settingsObj.priority === 'P2' || !!settingsObj.deadline;
      if (hasCustomSettings) {
        qRows.push({
          form_id: formId,
          position: questions.length,
          label: '__form_settings__',
          type: 'Short Text',
          options: ['__meta__:' + JSON.stringify({
            isActive: settingsObj.isActive !== false,
            allowMultiple: settingsObj.allowMultiple !== false,
            isShareable: settingsObj.isShareable !== false,
            allowDuplicates: settingsObj.allowDuplicates !== false,
            priority: settingsObj.priority === 'P2' ? 'P2' : 'P1',
            deadline: String(settingsObj.deadline || '')
          })],
          required: false
        });
      }

      var insertedQuestions = [];
      if (qRows.length > 0) {
        var insQ = await withTimeout(
          sb.from('form_questions')
            .insert(qRows)
            .select('id, form_id, position, label, type, options, required')
            .order('position', { ascending: true })
        );
        if (insQ.error) throw insQ.error;
        insertedQuestions = insQ.data || [];
      }

      var mapped = mapFormRow(savedRow, insertedQuestions);
      var existingIdx = cache.forms.findIndex(function (f) { return f.id === mapped.id; });
      if (existingIdx >= 0) cache.forms[existingIdx] = mapped;
      else cache.forms.unshift(mapped);
      return mapped;
    },

    deleteForm: async function (id) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can delete forms.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var sb = getClient();
      var res = await withTimeout(sb.from('forms').delete().eq('id', id));
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.forms = cache.forms.filter(function (f) { return f.id !== id; });
      cache.tasks = cache.tasks.filter(function (t) { return t.formId !== id; });
      cache.submissions = cache.submissions.filter(function (s) { return s.formId !== id; });
    },

    hardDeleteForm: async function (formId) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can hard delete forms.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var token = await Store.getAuthToken();
      var deletedViaApi = false;
      if (token) {
        try {
          var res = await withTimeout(fetch('/api/admin/forms/' + encodeURIComponent(formId) + '/hard-delete', {
            method: 'DELETE',
            headers: { 'Authorization': 'Bearer ' + token }
          }), 12000);
          if (res.ok) deletedViaApi = true;
          else if (res.status === 403 || res.status === 401) {
            var errJson = await res.json().catch(function () { return {}; });
            throw makeSafeError(errJson.error || 'Admin access required.', '42501');
          }
        } catch (apiErr) {
          if (apiErr && apiErr.code === '42501') throw apiErr;
        }
      }
      if (!deletedViaApi) {
        var sb = getClient();
        await withTimeout(sb.from('form_submissions').delete().eq('form_id', formId));
        await withTimeout(sb.from('tasks').delete().eq('form_id', formId));
        await withTimeout(sb.from('form_questions').delete().eq('form_id', formId));
        var formRes = await withTimeout(sb.from('forms').delete().eq('id', formId));
        if (formRes.error) {
          handlePotentialAuthError(formRes.error);
          throw formRes.error;
        }
      }
      cache.forms = cache.forms.filter(function (f) { return f.id !== formId; });
      cache.tasks = cache.tasks.filter(function (t) { return t.formId !== formId; });
      cache.submissions = cache.submissions.filter(function (s) { return s.formId !== formId; });
      return { message: 'Form and all associated database records permanently deleted.' };
    },

    getAuthToken: async function () {
      var sb = getClient();
      var sessRes = await withTimeout(sb.auth.getSession(), 6000);
      return (sessRes && sessRes.data && sessRes.data.session && sessRes.data.session.access_token) || '';
    },

    fetchFormTracker: async function (formId) {
      if (!Store.canManageTasks()) throw makeSafeError('Access denied.', '42501');
      var token = await Store.getAuthToken();
      if (token) {
        try {
          var res = await withTimeout(fetch('/api/forms/' + encodeURIComponent(formId) + '/tracker', {
            headers: { 'Authorization': 'Bearer ' + token }
          }), 10000);
          if (res.ok) return await res.json();
        } catch (_) {}
      }
      var tasks = cache.tasks.filter(function (t) { return t.formId === formId; });
      var completed = 0;
      var enriched = tasks.map(function (t) {
        var u = Store.getUserById(t.assigneeId);
        var isDone = t.status === 'Completed';
        if (isDone) completed++;
        return {
          id: t.id,
          form_id: t.formId,
          assignee_id: t.assigneeId,
          store_name: u ? u.name : 'Unassigned',
          email: u ? u.email : '',
          due_date: t.dueDate,
          status: t.status,
          completed_at: t.completedAt
        };
      });
      var total = enriched.length;
      return {
        total_assigned: total,
        completed_count: completed,
        pending_count: Math.max(0, total - completed),
        completion_pct: total > 0 ? Math.round((completed / total) * 100) : 0,
        tasks: enriched
      };
    },

    assignFormTasks: async function (data) {
      if (!Store.canManageTasks()) throw makeSafeError('Only admins or Area Sales Managers can assign tasks.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var token = await Store.getAuthToken();
      if (token) {
        try {
          var res = await withTimeout(fetch('/api/forms/' + encodeURIComponent(data.formId) + '/assign', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({
              assign_all: !!data.assignAll,
              assignee_ids: data.assigneeIds || [],
              due_date: data.dueDate
            })
          }), 12000);
          var json = await res.json().catch(function () { return {}; });
          if (res.ok) {
            if (Array.isArray(json.tasks)) {
              json.tasks.forEach(function (t) { cache.tasks.unshift(mapTaskRow(t)); });
            }
            return json;
          }
          if (json && json.error) {
            throw makeSafeError(json.error, String(res.status));
          }
        } catch (apiErr) {
          if (apiErr && apiErr.isSafe) throw apiErr;
        }
      }
      var ids = data.assignAll
        ? cache.users.filter(function (u) { return u.role === 'store_manager'; }).map(function (u) { return u.id; })
        : (data.assigneeIds || []);
      var count = 0;
      for (var i = 0; i < ids.length; i++) {
        await Store.addTask({ formId: data.formId, assigneeId: ids[i], dueDate: data.dueDate });
        count++;
      }
      return { assigned_count: count };
    },

    fetchFormResponses: async function (formId, filters) {
      if (!Store.canManageTasks()) throw makeSafeError('Access denied.', '42501');
      var f = filters || {};
      var qs = new URLSearchParams();
      if (f.store) qs.set('store', f.store);
      if (f.from) qs.set('from', f.from);
      if (f.to) qs.set('to', f.to);
      var token = await Store.getAuthToken();
      if (token) {
        try {
          var url = '/api/forms/' + encodeURIComponent(formId) + '/responses' + (qs.toString() ? '?' + qs.toString() : '');
          var res = await withTimeout(fetch(url, {
            headers: { 'Authorization': 'Bearer ' + token }
          }), 10000);
          if (res.ok) return await res.json();
        } catch (_) {}
      }
      var form = Store.getFormById(formId);
      var subs = cache.submissions.filter(function (s) { return s.formId === formId; });
      var rows = subs.filter(function (s) {
        var u = Store.getUserById(s.submittedBy);
        var sName = u ? u.name : 'Unknown Store';
        var day = String(s.submittedAt || '').slice(0, 10);
        if (f.store && sName.toLowerCase().indexOf(f.store.toLowerCase()) === -1) return false;
        if (f.from && day && day < f.from) return false;
        if (f.to && day && day > f.to) return false;
        return true;
      }).map(function (s) {
        var u = Store.getUserById(s.submittedBy);
        var t = cache.tasks.find(function (tk) { return tk.id === s.taskId; });
        return {
          submission_id: s.id,
          store_name: u ? u.name : 'Unknown Store',
          email: u ? u.email : '',
          submitted_at: s.submittedAt,
          task_status: t ? t.status : 'Submitted',
          answers: s.answers || {}
        };
      });
      return { form: form, questions: form ? form.questions : [], total: rows.length, responses: rows, summary: {} };
    },

    // --- Tasks ---
    getTasks: function () {
      return cache.tasks.slice();
    },

    addTask: async function (data) {
      if (!Store.canManageTasks()) throw makeSafeError('Only admins or Area Sales Managers can assign tasks.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var sb = getClient();
      var user = cache.currentUser;
      var res = await withTimeout(
        sb.from('tasks')
          .insert({
            form_id: data.formId,
            assignee_id: data.assigneeId,
            assigned_by: user ? user.id : null,
            due_date: data.dueDate,
            status: 'Pending',
            public_token: generatePublicToken()
          })
          .select('id, form_id, assignee_id, due_date, status, public_token, completed_at')
          .single()
      );
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      var mapped = mapTaskRow(res.data);
      cache.tasks.unshift(mapped);
      return mapped;
    },

    deleteTask: async function (id) {
      if (!Store.canManageTasks()) throw makeSafeError('Only admins or Area Sales Managers can delete tasks.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var sb = getClient();
      var res = await withTimeout(sb.from('tasks').delete().eq('id', id));
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.tasks = cache.tasks.filter(function (t) { return t.id !== id; });
    },

    hardDeleteTask: async function (taskId) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can hard delete tasks.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var token = await Store.getAuthToken();
      var deletedViaApi = false;
      if (token) {
        try {
          var res = await withTimeout(fetch('/api/admin/tasks/' + encodeURIComponent(taskId) + '/hard-delete', {
            method: 'DELETE',
            headers: { 'Authorization': 'Bearer ' + token }
          }), 12000);
          if (res.ok) deletedViaApi = true;
          else if (res.status === 403 || res.status === 401) {
            var errJson = await res.json().catch(function () { return {}; });
            throw makeSafeError(errJson.error || 'Admin access required.', '42501');
          }
        } catch (apiErr) {
          if (apiErr && apiErr.code === '42501') throw apiErr;
        }
      }
      if (!deletedViaApi) {
        var sb = getClient();
        await withTimeout(sb.from('form_submissions').delete().eq('task_id', taskId));
        var taskRes = await withTimeout(sb.from('tasks').delete().eq('id', taskId));
        if (taskRes.error) {
          handlePotentialAuthError(taskRes.error);
          throw taskRes.error;
        }
      }
      cache.tasks = cache.tasks.filter(function (t) { return t.id !== taskId; });
      cache.submissions = cache.submissions.filter(function (s) { return s.taskId !== taskId; });
      return { message: 'Task and all associated database records permanently deleted.' };
    },

    // --- Submissions ---
    getSubmissions: function () {
      return cache.submissions.slice();
    },

    submitForm: async function (data) {
      checkRateLimit('write');
      markLocalWrite();
      var token = await Store.getAuthToken();
      if (token) {
        try {
          var apiRes = await withTimeout(fetch('/api/forms/' + encodeURIComponent(data.formId) + '/responses', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({
              task_id: data.taskId || null,
              answers: data.answers || {}
            })
          }), 12000);
          if (apiRes.ok) {
            var json = await apiRes.json();
            var mappedApiSub = mapSubmissionRow(json.submission || {
              id: uid('sub'),
              form_id: data.formId,
              task_id: data.taskId || null,
              submitted_by: data.submittedBy,
              answers: data.answers || {},
              submitted_at: new Date().toISOString()
            });
            cache.submissions.unshift(mappedApiSub);
            var doneId = json.completed_task_id || data.taskId;
            if (doneId) {
              var doneIdx = cache.tasks.findIndex(function (t) { return t.id === doneId; });
              if (doneIdx >= 0) {
                cache.tasks[doneIdx].status = 'Completed';
                cache.tasks[doneIdx].completedAt = mappedApiSub.submittedAt;
              }
            }
            return mappedApiSub;
          }
          var errJson = await apiRes.json().catch(function () { return {}; });
          if (apiRes.status === 409 || (errJson && errJson.error)) {
            var dupErr = makeSafeError(errJson.error || 'Could not submit form.', String(apiRes.status));
            dupErr.status = apiRes.status;
            dupErr.primaryKeyFieldId = errJson.primary_key_field_id || '';
            throw dupErr;
          }
        } catch (apiErr) {
          if (apiErr && apiErr.isSafe) throw apiErr;
        }
      }

      var sb = getClient();
      var subRes = await withTimeout(
        sb.from('form_submissions')
          .insert({
            form_id: data.formId,
            task_id: data.taskId || null,
            submitted_by: data.submittedBy,
            answers: data.answers || {}
          })
          .select('id, form_id, task_id, submitted_by, answers, submitted_at')
          .single()
      );
      if (subRes.error) {
        handlePotentialAuthError(subRes.error);
        throw subRes.error;
      }
      var mappedSub = mapSubmissionRow(subRes.data);
      cache.submissions.unshift(mappedSub);

      if (data.taskId) {
        var updTask = await withTimeout(
          sb.from('tasks')
            .update({ status: 'Completed', completed_at: mappedSub.submittedAt })
            .eq('id', data.taskId)
        );
        if (updTask.error) {
          handlePotentialAuthError(updTask.error);
          throw updTask.error;
        }
        var localTask = cache.tasks.find(function (t) { return t.id === data.taskId; });
        if (localTask) {
          localTask.status = 'Completed';
          localTask.completedAt = mappedSub.submittedAt;
        }
      }
      return mappedSub;
    },

    // --- Report Format ---
    getDefaultScorecardFields: function (mode) {
      return getScorecardPreset(mode || 'value').fields;
    },

    getScorecardPreset: function (mode) {
      return getScorecardPreset(mode || 'value');
    },

    getReportFormat: function () {
      return JSON.parse(JSON.stringify(cache.reportFormat));
    },

    saveReportFormat: async function (format) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can update report formats.', '42501');
      checkRateLimit('write');
      markLocalWrite();

      var headerTitle = String(format.headerTitle || '').trim();
      if (!headerTitle || headerTitle.length > 120) {
        throw makeSafeError('Report header title must be between 1 and 120 characters.');
      }
      var logoUrl = String(format.logoDataUrl || '');
      if (!isSafeLogoUrl(logoUrl)) {
        throw makeSafeError('Only PNG, JPG, or WEBP logos are allowed.');
      }
      var fields = Array.isArray(format.requiredFields) ? format.requiredFields : [];
      if (fields.length > 20) {
        throw makeSafeError('You can add up to 20 required fields.');
      }

      var ds = Object.assign(defaultReportDesign(), (format.designStyle && typeof format.designStyle === 'object') ? format.designStyle : {});
      var cc = Object.assign(defaultReportCalc(), (format.calcConfig && typeof format.calcConfig === 'object') ? format.calcConfig : {});
      var scFields = (Array.isArray(format.scorecardFields) && format.scorecardFields.length > 0)
        ? format.scorecardFields.map(function (sf) {
            return {
              id: String(sf.id || uid('sf')).slice(0, 40),
              label: String(sf.label || '').trim().slice(0, 60),
              type: sf.type === 'Text' ? 'Text' : 'Number',
              section: sf.section === 'attach' ? 'attach' : 'sales',
              required: !!sf.required
            };
          })
        : defaultScorecardFields();
      var serializedFields = fields.map(function (f) {
        return {
          id: String(f.id || uid('rf')).slice(0, 40),
          name: String(f.name || '').trim().slice(0, 80),
          type: ['Text', 'Number', 'Long Text'].indexOf(f.type) >= 0 ? f.type : 'Text'
        };
      });
      serializedFields.push({
        id: '__report_style_calc__',
        name: '__report_style_calc__',
        type: 'Meta',
        config: { designStyle: ds, calcConfig: cc, scorecardFields: scFields }
      });

      var sb = getClient();
      var user = cache.currentUser;
      var res = await withTimeout(
        sb.from('report_formats')
          .upsert({
            id: 1,
            header_title: headerTitle,
            logo_url: logoUrl,
            logo_name: String(format.logoName || '').slice(0, 120),
            required_fields: serializedFields,
            include_kpi: !!format.includeKpi,
            include_signature: !!format.includeSignature,
            updated_by: user ? user.id : null,
            updated_at: new Date().toISOString()
          })
          .select('header_title, logo_url, logo_name, required_fields, include_kpi, include_signature')
          .single()
      );
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.reportFormat = mapReportFormatRow(res.data);
      return Store.getReportFormat();
    },

    // --- Saved Reports (Members & Admins) ---
    getSavedReports: function () {
      return cache.savedReports.slice();
    },

    saveReport: async function (data) {
      if (!Store.isAdmin() && !Store.hasPageAccess('create-report')) {
        throw makeSafeError('You do not have permission to create reports.', '42501');
      }
      checkRateLimit('write');
      markLocalWrite();
      var sb = getClient();
      var user = cache.currentUser;
      var headerTitle = String(data.headerTitle || 'Operations Report').trim().slice(0, 120);
      var storeName = String(data.storeName || '').trim().slice(0, 120);

      var res = await withTimeout(
        sb.from('saved_reports')
          .insert({
            created_by: user.id,
            header_title: headerTitle,
            store_name: storeName,
            custom_data: data.customData || {},
            scorecard: data.scorecard || {},
            theme: String(data.theme || 'royal-blue').slice(0, 32),
            layout: String(data.layout || 'clean-card').slice(0, 32)
          })
          .select('id, created_by, header_title, store_name, custom_data, scorecard, theme, layout, created_at')
          .single()
      );
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      var mapped = mapSavedReportRow(res.data);
      cache.savedReports.unshift(mapped);
      return mapped;
    },

    deleteSavedReport: async function (id) {
      checkRateLimit('write');
      markLocalWrite();
      var sb = getClient();
      var res = await withTimeout(sb.from('saved_reports').delete().eq('id', id));
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.savedReports = cache.savedReports.filter(function (r) { return r.id !== id; });
    },

    bulkUpdateWhatsApp: async function (rawText) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can bulk update store numbers.', '42501');
      checkRateLimit('write');
      markLocalWrite();
      var res = await callFlaskAdminApi({
        action: 'bulk_update_whatsapp',
        raw_text: String(rawText || '')
      });
      await Store.loadAll();
      return res;
    }
  };

  global.AppStore = Store;
})(window);
