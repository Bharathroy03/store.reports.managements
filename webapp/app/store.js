/* =====================================================================
   Team Operations Portal — Client-Side Data Store (store.js)
   =====================================================================
   Persists all application state in localStorage so the app works
   end-to-end without a backend. Replace these methods with fetch()
   calls to the REST API listed in 00-architecture-spec.txt for prod.
   ===================================================================== */

(function (global) {
  'use strict';

  var STORAGE_KEY = 'top_portal_state_v1';
  var SESSION_KEY = 'top_portal_session_v1';

  function uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  function isoDaysAgo(days) {
    var d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString();
  }

  function dateInputDaysFromNow(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function createSeedState() {
    var users = [
      { id: 'u_admin', name: 'Alex Morgan', email: 'admin@company.com', password: 'admin123', role: 'admin', initials: 'AM' },
      { id: 'u_elena', name: 'Elena Martinez', email: 'elena@company.com', password: 'member123', role: 'member', initials: 'EM' },
      { id: 'u_jordan', name: 'Jordan Lee', email: 'jordan@company.com', password: 'member123', role: 'member', initials: 'JL' },
      { id: 'u_sofia', name: 'Sofia Patel', email: 'sofia@company.com', password: 'member123', role: 'member', initials: 'SP' },
      { id: 'u_marcus', name: 'Marcus Chen', email: 'marcus@company.com', password: 'member123', role: 'member', initials: 'MC' },
      { id: 'u_devon', name: 'Devon Brooks', email: 'devon@company.com', password: 'member123', role: 'member', initials: 'DB' }
    ];

    var forms = [
      {
        id: 'f_daily',
        title: 'Daily Store Checklist',
        subtitle: 'Complete this daily walkthrough before opening at 8:00 AM to verify store readiness.',
        updatedAt: isoDaysAgo(1),
        questions: [
          {
            id: 'q_1',
            label: 'Storefront entrance and signage clean?',
            type: 'Dropdown',
            options: ['Yes, ready', 'Needs attention', 'N/A'],
            required: true
          },
          {
            id: 'q_2',
            label: 'Opening register cash float ($)',
            type: 'Number',
            options: [],
            required: true
          },
          {
            id: 'q_3',
            label: 'Notes on overnight deliveries or maintenance',
            type: 'Short Text',
            options: [],
            required: false
          }
        ]
      },
      {
        id: 'f_temp',
        title: 'Cold Storage Temperature Log',
        subtitle: 'Verify chiller and freezer temperatures meet safety limits.',
        updatedAt: isoDaysAgo(2),
        questions: [
          {
            id: 'q_t1',
            label: 'Chiller unit status',
            type: 'Dropdown',
            options: ['Normal (2-4°C)', 'Slightly warm', 'Out of range'],
            required: true
          },
          {
            id: 'q_t2',
            label: 'Recorded temperature (°C)',
            type: 'Number',
            options: [],
            required: true
          },
          {
            id: 'q_t3',
            label: 'Corrective action taken (if any)',
            type: 'Short Text',
            options: [],
            required: false
          }
        ]
      },
      {
        id: 'f_inv',
        title: 'Weekly Inventory Audit',
        subtitle: 'Spot-check high-value SKUs and report shrinkage.',
        updatedAt: isoDaysAgo(4),
        questions: [
          {
            id: 'q_i1',
            label: 'Count status',
            type: 'Dropdown',
            options: ['Matched', 'Minor variance', 'Recount needed'],
            required: true
          },
          {
            id: 'q_i2',
            label: 'Variance count (units)',
            type: 'Number',
            options: [],
            required: true
          }
        ]
      }
    ];

    var tasks = [
      { id: 't_1', formId: 'f_daily', assigneeId: 'u_elena', dueDate: dateInputDaysFromNow(0), status: 'Pending', completedAt: null },
      { id: 't_2', formId: 'f_temp', assigneeId: 'u_jordan', dueDate: dateInputDaysFromNow(0), status: 'Completed', completedAt: isoDaysAgo(0) },
      { id: 't_3', formId: 'f_inv', assigneeId: 'u_sofia', dueDate: dateInputDaysFromNow(1), status: 'Pending', completedAt: null },
      { id: 't_4', formId: 'f_daily', assigneeId: 'u_marcus', dueDate: dateInputDaysFromNow(-1), status: 'Completed', completedAt: isoDaysAgo(1) },
      { id: 't_5', formId: 'f_daily', assigneeId: 'u_devon', dueDate: dateInputDaysFromNow(2), status: 'Pending', completedAt: null }
    ];

    var submissions = [
      {
        id: 's_1',
        formId: 'f_daily',
        taskId: null,
        submittedBy: 'u_elena',
        submittedAt: isoDaysAgo(1),
        answers: { q_1: 'Yes, ready', q_2: '250', q_3: 'Entrance cleaned, signage lit.' }
      },
      {
        id: 's_2',
        formId: 'f_daily',
        taskId: 't_4',
        submittedBy: 'u_marcus',
        submittedAt: isoDaysAgo(1),
        answers: { q_1: 'Yes, ready', q_2: '300', q_3: 'No overnight issues.' }
      },
      {
        id: 's_3',
        formId: 'f_daily',
        taskId: null,
        submittedBy: 'u_devon',
        submittedAt: isoDaysAgo(3),
        answers: { q_1: 'Needs attention', q_2: '250', q_3: 'Side light bulb flickers.' }
      },
      {
        id: 's_4',
        formId: 'f_temp',
        taskId: 't_2',
        submittedBy: 'u_jordan',
        submittedAt: isoDaysAgo(0),
        answers: { q_t1: 'Normal (2-4°C)', q_t2: '3', q_t3: 'None needed.' }
      }
    ];

    var reportFormat = {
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

    return {
      users: users,
      forms: forms,
      tasks: tasks,
      submissions: submissions,
      reportFormat: reportFormat
    };
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.forms)) {
          return parsed;
        }
      }
    } catch (e) {
      // Fall back to seed data if storage is unavailable or corrupted
    }
    var seeded = createSeedState();
    saveState(seeded);
    return seeded;
  }

  function saveState(nextState) {
    state = nextState;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // Ignore quota errors gracefully
    }
    return state;
  }

  var state = loadState();

  function computeInitials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'TM';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  var Store = {
    uid: uid,

    resetAll: function () {
      var seeded = createSeedState();
      saveState(seeded);
      return seeded;
    },

    // --- Auth / Session ---
    getSessionUser: function () {
      try {
        var userId = localStorage.getItem(SESSION_KEY);
        if (!userId) return null;
        return state.users.find(function (u) { return u.id === userId; }) || null;
      } catch (e) {
        return null;
      }
    },

    login: function (email, password) {
      var cleanEmail = String(email || '').trim().toLowerCase();
      var user = state.users.find(function (u) {
        return u.email.toLowerCase() === cleanEmail && u.password === password;
      });
      if (!user) return null;
      try {
        localStorage.setItem(SESSION_KEY, user.id);
      } catch (e) {}
      return user;
    },

    logout: function () {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch (e) {}
    },

    // --- Users ---
    getUsers: function () {
      return state.users.slice();
    },

    getUserById: function (id) {
      return state.users.find(function (u) { return u.id === id; }) || null;
    },

    addUser: function (data) {
      var user = {
        id: uid('u'),
        name: String(data.name || '').trim(),
        email: String(data.email || '').trim().toLowerCase(),
        password: String(data.password || 'member123'),
        role: data.role === 'admin' ? 'admin' : 'member',
        initials: computeInitials(data.name)
      };
      state.users.push(user);
      saveState(state);
      return user;
    },

    deleteUser: function (id) {
      state.users = state.users.filter(function (u) { return u.id !== id; });
      saveState(state);
    },

    // --- Forms ---
    getForms: function () {
      return state.forms.slice();
    },

    getFormById: function (id) {
      return state.forms.find(function (f) { return f.id === id; }) || null;
    },

    saveForm: function (form) {
      var idx = state.forms.findIndex(function (f) { return f.id === form.id; });
      var saved = Object.assign({}, form, { updatedAt: new Date().toISOString() });
      if (idx >= 0) {
        state.forms[idx] = saved;
      } else {
        saved.id = saved.id || uid('f');
        state.forms.unshift(saved);
      }
      saveState(state);
      return saved;
    },

    deleteForm: function (id) {
      state.forms = state.forms.filter(function (f) { return f.id !== id; });
      state.tasks = state.tasks.filter(function (t) { return t.formId !== id; });
      state.submissions = state.submissions.filter(function (s) { return s.formId !== id; });
      saveState(state);
    },

    // --- Tasks ---
    getTasks: function () {
      return state.tasks.slice();
    },

    addTask: function (data) {
      var task = {
        id: uid('t'),
        formId: data.formId,
        assigneeId: data.assigneeId,
        dueDate: data.dueDate,
        status: 'Pending',
        completedAt: null
      };
      state.tasks.unshift(task);
      saveState(state);
      return task;
    },

    deleteTask: function (id) {
      state.tasks = state.tasks.filter(function (t) { return t.id !== id; });
      saveState(state);
    },

    // --- Submissions ---
    getSubmissions: function () {
      return state.submissions.slice();
    },

    submitForm: function (data) {
      var submission = {
        id: uid('s'),
        formId: data.formId,
        taskId: data.taskId || null,
        submittedBy: data.submittedBy,
        submittedAt: new Date().toISOString(),
        answers: data.answers || {}
      };
      state.submissions.unshift(submission);

      if (data.taskId) {
        var task = state.tasks.find(function (t) { return t.id === data.taskId; });
        if (task) {
          task.status = 'Completed';
          task.completedAt = submission.submittedAt;
        }
      }

      saveState(state);
      return submission;
    },

    // --- Report Format ---
    getReportFormat: function () {
      return JSON.parse(JSON.stringify(state.reportFormat));
    },

    saveReportFormat: function (format) {
      state.reportFormat = JSON.parse(JSON.stringify(format));
      saveState(state);
      return state.reportFormat;
    }
  };

  global.AppStore = Store;
})(window);
