/* =====================================================================
   Team Operations Portal — Hardened Supabase Data Store (store.js)
   =====================================================================
   Includes:
   - Request timeouts & slow-network callback hook
   - Client-side sliding-window rate limiting
   - Safe error message mapping (hides raw DB/SQL/stack errors)
   - Input validation & safe URL checks
   - Zero console debug logs
   ===================================================================== */

(function (global) {
  'use strict';

  var REQUEST_TIMEOUT_MS = 12000;
  var SLOW_THRESHOLD_MS = 2500;
  var onSlowCallback = null;
  var onSessionExpiredCallback = null;

  function setHooks(hooks) {
    if (!hooks) return;
    if (typeof hooks.onSlow === 'function') onSlowCallback = hooks.onSlow;
    if (typeof hooks.onSessionExpired === 'function') onSessionExpiredCallback = hooks.onSessionExpired;
  }

  // --- Client-Side Sliding-Window Rate Limiter ---
  var rateBuckets = {};
  var RATE_LIMITS = {
    auth: { max: 5, windowMs: 60000, msg: 'Too many sign-in attempts. Please wait a minute and try again.' },
    reset: { max: 1, windowMs: 60000, msg: 'Please wait 60 seconds before requesting another reset email.' },
    write: { max: 20, windowMs: 30000, msg: 'Too many actions too quickly. Please pause for a few seconds.' },
    read: { max: 40, windowMs: 30000, msg: 'Too many refresh requests. Please wait a moment.' }
  };

  function checkRateLimit(bucket) {
    var rule = RATE_LIMITS[bucket] || RATE_LIMITS.write;
    var now = Date.now();
    var list = (rateBuckets[bucket] || []).filter(function (ts) { return now - ts < rule.windowMs; });
    if (list.length >= rule.max) {
      var err = new Error(rule.msg);
      err.isSafe = true;
      err.code = 'RATE_LIMITED';
      throw err;
    }
    list.push(now);
    rateBuckets[bucket] = list;
  }

  // --- Safe Error Sanitizer (never exposes raw SQL, tables, or stack traces) ---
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
    if (raw.indexOf('user already registered') !== -1) {
      return 'An account with this email already exists.';
    }
    if (raw.indexOf('password should be at least') !== -1) {
      return 'Password must be at least 8 characters long.';
    }
    if (code === '429' || raw.indexOf('rate limit') !== -1 || raw.indexOf('too many requests') !== -1) {
      return 'Too many requests. Please wait a moment and try again.';
    }
    if (code === '42501' || raw.indexOf('permission denied') !== -1 || raw.indexOf('row-level security') !== -1) {
      return 'You do not have permission to perform this action.';
    }
    if (code === '23505') {
      return 'This record already exists.';
    }
    if (code === '23503') {
      return 'The selected item is no longer available. Please refresh.';
    }
    if (code === '23514' || code === '22P02') {
      return 'Please check your inputs and try again.';
    }
    if (code === 'PGRST301' || code === '401' || raw.indexOf('jwt expired') !== -1) {
      return 'Your session has expired. Please sign in again.';
    }
    if (raw.indexOf('failed to fetch') !== -1 || raw.indexOf('networkerror') !== -1) {
      return 'Network error. Please check your internet connection and retry.';
    }
    return 'Unable to complete this request. Please try again.';
  }

  function makeSafeError(message, code) {
    var err = new Error(message);
    err.isSafe = true;
    err.code = code || 'VALIDATION_ERROR';
    return err;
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

  function uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 9);
  }

  function isSafeLogoUrl(url) {
    if (!url) return true;
    if (typeof url !== 'string' || url.length > 750000) return false;
    return /^data:image\/(png|jpeg|webp);base64,/i.test(url) || /^https:\/\//i.test(url);
  }

  function defaultReportFormat() {
    return {
      headerTitle: 'Operations Report',
      logoDataUrl: '',
      logoName: '',
      requiredFields: [],
      includeKpi: true,
      includeSignature: false
    };
  }

  var cache = {
    currentUser: null,
    users: [],
    forms: [],
    tasks: [],
    submissions: [],
    reportFormat: defaultReportFormat()
  };

  function mapFormRow(row, questions) {
    return {
      id: row.id,
      title: row.title,
      subtitle: row.subtitle || '',
      updatedAt: row.updated_at || row.created_at,
      questions: (questions || []).map(function (q) {
        return {
          id: q.id,
          label: q.label,
          type: q.type,
          options: Array.isArray(q.options) ? q.options : [],
          required: !!q.required
        };
      })
    };
  }

  function mapTaskRow(row) {
    return {
      id: row.id,
      formId: row.form_id,
      assigneeId: row.assignee_id,
      dueDate: row.due_date,
      status: row.status,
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

  var Store = {
    uid: uid,
    setHooks: setHooks,
    safeErrorMessage: safeErrorMessage,
    checkRateLimit: checkRateLimit,
    isSafeLogoUrl: isSafeLogoUrl,

    // --- Initialization & Sync ---
    initSession: async function () {
      var sb = getClient();
      sb.auth.onAuthStateChange(function (event) {
        if (event === 'SIGNED_OUT') {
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
      return cache.currentUser;
    },

    syncAll: async function (authUser) {
      checkRateLimit('read');
      var sb = getClient();
      if (!authUser) {
        var userRes = await withTimeout(sb.auth.getUser());
        if (userRes.error || !userRes.data || !userRes.data.user) {
          cache.currentUser = null;
          handlePotentialAuthError(userRes.error);
          return;
        }
        authUser = userRes.data.user;
      }

      var results;
      try {
        results = await withTimeout(Promise.all([
          sb.from('profiles').select('id, name, email, role, initials').order('created_at', { ascending: true }),
          sb.from('forms').select('id, title, subtitle, created_at, updated_at').order('updated_at', { ascending: false }),
          sb.from('form_questions').select('id, form_id, position, label, type, options, required').order('position', { ascending: true }),
          sb.from('tasks').select('id, form_id, assignee_id, due_date, status, completed_at, created_at').order('created_at', { ascending: false }),
          sb.from('form_submissions').select('id, form_id, task_id, submitted_by, answers, submitted_at').order('submitted_at', { ascending: false }),
          sb.from('report_formats').select('header_title, logo_url, logo_name, required_fields, include_kpi, include_signature').eq('id', 1).maybeSingle()
        ]));
      } catch (err) {
        handlePotentialAuthError(err);
        throw err;
      }

      var profilesRes = results[0];
      var formsRes = results[1];
      var questionsRes = results[2];
      var tasksRes = results[3];
      var subsRes = results[4];
      var formatRes = results[5];

      var firstErr = profilesRes.error || formsRes.error || questionsRes.error || tasksRes.error || subsRes.error;
      if (firstErr) {
        handlePotentialAuthError(firstErr);
        throw firstErr;
      }

      cache.users = profilesRes.data || [];
      cache.currentUser = cache.users.find(function (u) { return u.id === authUser.id; }) || {
        id: authUser.id,
        name: (authUser.user_metadata && authUser.user_metadata.name) || String(authUser.email || '').split('@')[0],
        email: authUser.email,
        role: 'member',
        initials: String(authUser.email || 'TM').slice(0, 2).toUpperCase()
      };

      var qByForm = {};
      (questionsRes.data || []).forEach(function (q) {
        if (!qByForm[q.form_id]) qByForm[q.form_id] = [];
        qByForm[q.form_id].push(q);
      });

      cache.forms = (formsRes.data || []).map(function (f) {
        return mapFormRow(f, qByForm[f.id] || []);
      });
      cache.tasks = (tasksRes.data || []).map(mapTaskRow);
      cache.submissions = (subsRes.data || []).map(mapSubmissionRow);

      if (formatRes.data) {
        var logoCandidate = formatRes.data.logo_url || '';
        cache.reportFormat = {
          headerTitle: formatRes.data.header_title || 'Operations Report',
          logoDataUrl: isSafeLogoUrl(logoCandidate) ? logoCandidate : '',
          logoName: formatRes.data.logo_name || '',
          requiredFields: Array.isArray(formatRes.data.required_fields) ? formatRes.data.required_fields : [],
          includeKpi: formatRes.data.include_kpi !== false,
          includeSignature: !!formatRes.data.include_signature
        };
      } else {
        cache.reportFormat = defaultReportFormat();
      }
    },

    // --- Auth ---
    getSessionUser: function () {
      return cache.currentUser;
    },

    isAdmin: function () {
      return !!(cache.currentUser && cache.currentUser.role === 'admin');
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
      return cache.currentUser;
    },

    signUp: async function (name, email, password) {
      checkRateLimit('auth');
      var cleanName = String(name || '').trim();
      var cleanPass = String(password || '');
      if (cleanName.length < 2 || cleanName.length > 80) {
        throw makeSafeError('Full name must be between 2 and 80 characters.');
      }
      if (cleanPass.length < 8) {
        throw makeSafeError('Password must be at least 8 characters long.');
      }
      var sb = getClient();
      var res = await withTimeout(sb.auth.signUp({
        email: String(email || '').trim().toLowerCase(),
        password: cleanPass,
        options: {
          data: { name: cleanName }
        }
      }));
      if (res.error) throw res.error;
      if (res.data && res.data.session && res.data.user) {
        await Store.syncAll(res.data.user);
        return { needsEmailConfirmation: false, user: cache.currentUser };
      }
      return { needsEmailConfirmation: true, user: null };
    },

    resetPassword: async function (email) {
      checkRateLimit('reset');
      var sb = getClient();
      var res = await withTimeout(sb.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase()));
      if (res.error) throw res.error;
    },

    logout: async function () {
      var sb = getClient();
      await withTimeout(sb.auth.signOut(), 6000);
      cache.currentUser = null;
      cache.users = [];
      cache.forms = [];
      cache.tasks = [];
      cache.submissions = [];
    },

    // --- Users ---
    getUsers: function () {
      return cache.users.slice();
    },

    getUserById: function (id) {
      return cache.users.find(function (u) { return u.id === id; }) || null;
    },

    updateUserRole: async function (userId, nextRole) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can change user roles.', '42501');
      checkRateLimit('write');
      var sb = getClient();
      var role = nextRole === 'admin' ? 'admin' : 'member';
      var res = await withTimeout(
        sb.from('profiles')
          .update({ role: role })
          .eq('id', userId)
          .select('id, name, email, role, initials')
          .single()
      );
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      var idx = cache.users.findIndex(function (u) { return u.id === userId; });
      if (idx >= 0) cache.users[idx] = res.data;
      if (cache.currentUser && cache.currentUser.id === userId) cache.currentUser = res.data;
      return res.data;
    },

    deleteUser: async function (userId) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can remove profiles.', '42501');
      checkRateLimit('write');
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

      var title = String(form.title || '').trim();
      var subtitle = String(form.subtitle || '').trim();
      if (!title || title.length > 120) {
        throw makeSafeError('Form title must be between 1 and 120 characters.');
      }
      if (subtitle.length > 500) {
        throw makeSafeError('Form description must be 500 characters or less.');
      }
      var questions = Array.isArray(form.questions) ? form.questions : [];
      if (questions.length > 50) {
        throw makeSafeError('A form can have at most 50 questions.');
      }

      var sb = getClient();
      var user = cache.currentUser;
      var formId = form.id && !form.isNew ? form.id : null;
      var savedRow;

      if (formId) {
        var upd = await withTimeout(
          sb.from('forms')
            .update({
              title: title,
              subtitle: subtitle,
              updated_at: new Date().toISOString()
            })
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
            .insert({
              title: title,
              subtitle: subtitle,
              created_by: user ? user.id : null
            })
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

      var insertedQuestions = [];
      if (questions.length > 0) {
        var qRows = questions.map(function (q, idx) {
          return {
            form_id: formId,
            position: idx,
            label: String(q.label || '').trim().slice(0, 250),
            type: ['Short Text', 'Dropdown', 'Number'].indexOf(q.type) >= 0 ? q.type : 'Short Text',
            options: q.type === 'Dropdown' ? (q.options || []).map(function (o) { return String(o).trim().slice(0, 80); }).filter(Boolean).slice(0, 30) : [],
            required: !!q.required
          };
        });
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

    // --- Tasks ---
    getTasks: function () {
      return cache.tasks.slice();
    },

    addTask: async function (data) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can assign tasks.', '42501');
      checkRateLimit('write');
      var sb = getClient();
      var user = cache.currentUser;
      var res = await withTimeout(
        sb.from('tasks')
          .insert({
            form_id: data.formId,
            assignee_id: data.assigneeId,
            assigned_by: user ? user.id : null,
            due_date: data.dueDate,
            status: 'Pending'
          })
          .select('id, form_id, assignee_id, due_date, status, completed_at')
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
      if (!Store.isAdmin()) throw makeSafeError('Only admins can delete tasks.', '42501');
      checkRateLimit('write');
      var sb = getClient();
      var res = await withTimeout(sb.from('tasks').delete().eq('id', id));
      if (res.error) {
        handlePotentialAuthError(res.error);
        throw res.error;
      }
      cache.tasks = cache.tasks.filter(function (t) { return t.id !== id; });
    },

    // --- Submissions ---
    getSubmissions: function () {
      return cache.submissions.slice();
    },

    submitForm: async function (data) {
      checkRateLimit('write');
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
            .update({
              status: 'Completed',
              completed_at: mappedSub.submittedAt
            })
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
    getReportFormat: function () {
      return JSON.parse(JSON.stringify(cache.reportFormat));
    },

    saveReportFormat: async function (format) {
      if (!Store.isAdmin()) throw makeSafeError('Only admins can update report formats.', '42501');
      checkRateLimit('write');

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

      var sb = getClient();
      var user = cache.currentUser;
      var res = await withTimeout(
        sb.from('report_formats')
          .upsert({
            id: 1,
            header_title: headerTitle,
            logo_url: logoUrl,
            logo_name: String(format.logoName || '').slice(0, 120),
            required_fields: fields.map(function (f) {
              return {
                id: String(f.id || uid('rf')).slice(0, 40),
                name: String(f.name || '').trim().slice(0, 80),
                type: ['Text', 'Number', 'Long Text'].indexOf(f.type) >= 0 ? f.type : 'Text'
              };
            }),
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
      cache.reportFormat = {
        headerTitle: res.data.header_title,
        logoDataUrl: isSafeLogoUrl(res.data.logo_url) ? (res.data.logo_url || '') : '',
        logoName: res.data.logo_name || '',
        requiredFields: Array.isArray(res.data.required_fields) ? res.data.required_fields : [],
        includeKpi: res.data.include_kpi !== false,
        includeSignature: !!res.data.include_signature
      };
      return Store.getReportFormat();
    }
  };

  global.AppStore = Store;
})(window);
