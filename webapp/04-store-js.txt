/* =====================================================================
   Team Operations Portal — Supabase Data Store (store.js)
   =====================================================================
   Backed by Supabase Auth + Postgres with Row Level Security (RLS).
   Uses an in-memory cache hydrated by syncAll() for snappy rendering.
   ===================================================================== */

(function (global) {
  'use strict';

  function getClient() {
    if (!global.supabaseClient) {
      throw new Error('Supabase client is not initialized.');
    }
    return global.supabaseClient;
  }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 9);
  }

  function defaultReportFormat() {
    return {
      headerTitle: 'Daily Operations Summary',
      logoDataUrl: '',
      logoName: '',
      requiredFields: [
        { id: 'rf_1', name: 'Branch Name', type: 'Text' },
        { id: 'rf_2', name: 'Total Sales', type: 'Number' },
        { id: 'rf_3', name: 'Remarks', type: 'Long Text' }
      ],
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

    // --- Initialization & Sync ---
    initSession: async function () {
      var sb = getClient();
      var res = await sb.auth.getSession();
      if (res.error || !res.data || !res.data.session) {
        cache.currentUser = null;
        return null;
      }
      await Store.syncAll(res.data.session.user);
      return cache.currentUser;
    },

    syncAll: async function (authUser) {
      var sb = getClient();
      if (!authUser) {
        var userRes = await sb.auth.getUser();
        if (userRes.error || !userRes.data || !userRes.data.user) {
          cache.currentUser = null;
          return;
        }
        authUser = userRes.data.user;
      }

      var results = await Promise.all([
        sb.from('profiles').select('id, name, email, role, initials').order('created_at', { ascending: true }),
        sb.from('forms').select('id, title, subtitle, created_at, updated_at').order('updated_at', { ascending: false }),
        sb.from('form_questions').select('id, form_id, position, label, type, options, required').order('position', { ascending: true }),
        sb.from('tasks').select('id, form_id, assignee_id, due_date, status, completed_at, created_at').order('created_at', { ascending: false }),
        sb.from('form_submissions').select('id, form_id, task_id, submitted_by, answers, submitted_at').order('submitted_at', { ascending: false }),
        sb.from('report_formats').select('header_title, logo_url, logo_name, required_fields, include_kpi, include_signature').eq('id', 1).maybeSingle()
      ]);

      var profilesRes = results[0];
      var formsRes = results[1];
      var questionsRes = results[2];
      var tasksRes = results[3];
      var subsRes = results[4];
      var formatRes = results[5];

      if (profilesRes.error) throw profilesRes.error;
      if (formsRes.error) throw formsRes.error;
      if (questionsRes.error) throw questionsRes.error;
      if (tasksRes.error) throw tasksRes.error;
      if (subsRes.error) throw subsRes.error;

      cache.users = profilesRes.data || [];
      cache.currentUser = cache.users.find(function (u) { return u.id === authUser.id; }) || {
        id: authUser.id,
        name: (authUser.user_metadata && authUser.user_metadata.name) || authUser.email.split('@')[0],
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
        cache.reportFormat = {
          headerTitle: formatRes.data.header_title || 'Daily Operations Summary',
          logoDataUrl: formatRes.data.logo_url || '',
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

    login: async function (email, password) {
      var sb = getClient();
      var res = await sb.auth.signInWithPassword({
        email: String(email || '').trim().toLowerCase(),
        password: String(password || '')
      });
      if (res.error) throw res.error;
      await Store.syncAll(res.data.user);
      return cache.currentUser;
    },

    signUp: async function (name, email, password) {
      var sb = getClient();
      var res = await sb.auth.signUp({
        email: String(email || '').trim().toLowerCase(),
        password: String(password || ''),
        options: {
          data: { name: String(name || '').trim() }
        }
      });
      if (res.error) throw res.error;
      if (res.data && res.data.session && res.data.user) {
        await Store.syncAll(res.data.user);
        return { needsEmailConfirmation: false, user: cache.currentUser };
      }
      return { needsEmailConfirmation: true, user: null };
    },

    resetPassword: async function (email) {
      var sb = getClient();
      var res = await sb.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase());
      if (res.error) throw res.error;
    },

    logout: async function () {
      var sb = getClient();
      await sb.auth.signOut();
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
      var sb = getClient();
      var res = await sb.from('profiles')
        .update({ role: nextRole === 'admin' ? 'admin' : 'member' })
        .eq('id', userId)
        .select('id, name, email, role, initials')
        .single();
      if (res.error) throw res.error;
      var idx = cache.users.findIndex(function (u) { return u.id === userId; });
      if (idx >= 0) cache.users[idx] = res.data;
      if (cache.currentUser && cache.currentUser.id === userId) cache.currentUser = res.data;
      return res.data;
    },

    deleteUser: async function (userId) {
      var sb = getClient();
      var res = await sb.from('profiles').delete().eq('id', userId);
      if (res.error) throw res.error;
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
      var sb = getClient();
      var user = cache.currentUser;
      var formId = form.id && !form.isNew ? form.id : null;
      var savedRow;

      if (formId) {
        var upd = await sb.from('forms')
          .update({
            title: form.title || 'Untitled Form',
            subtitle: form.subtitle || '',
            updated_at: new Date().toISOString()
          })
          .eq('id', formId)
          .select('id, title, subtitle, created_at, updated_at')
          .single();
        if (upd.error) throw upd.error;
        savedRow = upd.data;
      } else {
        var ins = await sb.from('forms')
          .insert({
            title: form.title || 'Untitled Form',
            subtitle: form.subtitle || '',
            created_by: user ? user.id : null
          })
          .select('id, title, subtitle, created_at, updated_at')
          .single();
        if (ins.error) throw ins.error;
        savedRow = ins.data;
        formId = savedRow.id;
      }

      // Replace questions in order
      var delQ = await sb.from('form_questions').delete().eq('form_id', formId);
      if (delQ.error) throw delQ.error;

      var insertedQuestions = [];
      if (form.questions && form.questions.length > 0) {
        var qRows = form.questions.map(function (q, idx) {
          return {
            form_id: formId,
            position: idx,
            label: q.label || 'Untitled question',
            type: q.type || 'Short Text',
            options: q.type === 'Dropdown' ? (q.options || []) : [],
            required: !!q.required
          };
        });
        var insQ = await sb.from('form_questions')
          .insert(qRows)
          .select('id, form_id, position, label, type, options, required')
          .order('position', { ascending: true });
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
      var sb = getClient();
      var res = await sb.from('forms').delete().eq('id', id);
      if (res.error) throw res.error;
      cache.forms = cache.forms.filter(function (f) { return f.id !== id; });
      cache.tasks = cache.tasks.filter(function (t) { return t.formId !== id; });
      cache.submissions = cache.submissions.filter(function (s) { return s.formId !== id; });
    },

    // --- Tasks ---
    getTasks: function () {
      return cache.tasks.slice();
    },

    addTask: async function (data) {
      var sb = getClient();
      var user = cache.currentUser;
      var res = await sb.from('tasks')
        .insert({
          form_id: data.formId,
          assignee_id: data.assigneeId,
          assigned_by: user ? user.id : null,
          due_date: data.dueDate,
          status: 'Pending'
        })
        .select('id, form_id, assignee_id, due_date, status, completed_at')
        .single();
      if (res.error) throw res.error;
      var mapped = mapTaskRow(res.data);
      cache.tasks.unshift(mapped);
      return mapped;
    },

    deleteTask: async function (id) {
      var sb = getClient();
      var res = await sb.from('tasks').delete().eq('id', id);
      if (res.error) throw res.error;
      cache.tasks = cache.tasks.filter(function (t) { return t.id !== id; });
    },

    // --- Submissions ---
    getSubmissions: function () {
      return cache.submissions.slice();
    },

    submitForm: async function (data) {
      var sb = getClient();
      var subRes = await sb.from('form_submissions')
        .insert({
          form_id: data.formId,
          task_id: data.taskId || null,
          submitted_by: data.submittedBy,
          answers: data.answers || {}
        })
        .select('id, form_id, task_id, submitted_by, answers, submitted_at')
        .single();
      if (subRes.error) throw subRes.error;
      var mappedSub = mapSubmissionRow(subRes.data);
      cache.submissions.unshift(mappedSub);

      if (data.taskId) {
        var updTask = await sb.from('tasks')
          .update({
            status: 'Completed',
            completed_at: mappedSub.submittedAt
          })
          .eq('id', data.taskId);
        if (updTask.error) throw updTask.error;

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
      var sb = getClient();
      var user = cache.currentUser;
      var res = await sb.from('report_formats')
        .upsert({
          id: 1,
          header_title: format.headerTitle || 'Daily Operations Summary',
          logo_url: format.logoDataUrl || '',
          logo_name: format.logoName || '',
          required_fields: format.requiredFields || [],
          include_kpi: !!format.includeKpi,
          include_signature: !!format.includeSignature,
          updated_by: user ? user.id : null,
          updated_at: new Date().toISOString()
        })
        .select('header_title, logo_url, logo_name, required_fields, include_kpi, include_signature')
        .single();
      if (res.error) throw res.error;
      cache.reportFormat = {
        headerTitle: res.data.header_title,
        logoDataUrl: res.data.logo_url || '',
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
