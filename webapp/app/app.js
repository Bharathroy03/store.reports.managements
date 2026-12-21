/* =====================================================================
   Team Operations Portal — App Controller (Clean Slugs, SEO, & UX)
   ===================================================================== */

(function () {
  'use strict';

  var Store = window.AppStore;
  var ADMIN_ROUTES = ['form-builder', 'reports', 'report-format', 'create-report'];
  var MAX_LOGO_BYTES = 500 * 1024;
  var ALLOWED_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  var ALLOWED_LOGO_EXTS = /\.(png|jpe?g|webp)$/i;
  var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // Clean URL slug mapping
  var ROUTE_META = {
    'login':         { path: '/login',          title: 'Sign In — Team Operations Portal' },
    'forms':         { path: '/forms',          title: 'Forms Library — Team Operations Portal' },
    'form-builder':  { path: '/forms/builder',  title: 'Form Builder — Team Operations Portal' },
    'tasks':         { path: '/tasks',          title: 'Assigned Tasks — Team Operations Portal' },
    'reports':       { path: '/reports',        title: 'Analytics & Reports — Team Operations Portal' },
    'report-format': { path: '/reports/format', title: 'Report Format Setup — Team Operations Portal' },
    'create-report': { path: '/reports/create', title: 'Create & Export Report — Team Operations Portal' },
    'users':         { path: '/users',          title: 'Team Members — Team Operations Portal' },
    'not-found':     { path: '/404',            title: 'Page Not Found (404) — Team Operations Portal' }
  };

  var PATH_TO_ROUTE = {};
  Object.keys(ROUTE_META).forEach(function (key) {
    PATH_TO_ROUTE[ROUTE_META[key].path] = key;
  });

  var appState = {
    authMode: 'signin',
    currentRoute: 'tasks',
    taskFilter: 'All',
    editingForm: null,
    selectedReportFormId: null,
    selectedReportDays: 'all',
    formatDraft: null,
    scorecardTheme: 'royal-blue',
    scorecardLayout: 'clean-card',
    inFlight: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeNonNegativeNum(raw) {
    if (raw === '' || raw == null) return 0;
    var n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return 0;
    return n;
  }

  function formatDate(isoOrDate) {
    if (!isoOrDate) return '—';
    var d = new Date(String(isoOrDate).length === 10 ? isoOrDate + 'T00:00:00' : isoOrDate);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatDateTimeNow() {
    var d = new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var hours = d.getHours();
    var ampm = hours >= 12 ? 'PM' : 'AM';
    var h12 = hours % 12 || 12;
    return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear() + ' ' + pad(h12) + ':' + pad(d.getMinutes()) + ' ' + ampm;
  }

  // --- SEO: Unique title, Canonical tag, and strictly ONE <h1> in DOM ---
  function getCanonicalOrigin() {
    var env = window.__APP_ENV__ || {};
    var configured = typeof env.SITE_URL === 'string' ? env.SITE_URL.trim().replace(/\/+$/, '') : '';
    if (configured && configured.indexOf('YOUR_DOMAIN') === -1 && /^https:\/\//i.test(configured)) {
      return configured;
    }
    return window.location.origin;
  }

  function updateSeoMeta(route) {
    var meta = ROUTE_META[route] || ROUTE_META['not-found'];
    var titleText = meta.title;
    if (route === 'users' && !Store.isAdmin()) {
      titleText = 'My Profile — Team Operations Portal';
    }
    document.title = titleText;

    var canonical = $('canonical-link');
    if (canonical) {
      canonical.setAttribute('href', getCanonicalOrigin() + meta.path);
    }
  }

  // Ensures document.querySelectorAll('h1').length === 1 at all times
  function swapTag(el, newTag) {
    if (!el || el.tagName.toLowerCase() === newTag.toLowerCase()) return el;
    var replacement = document.createElement(newTag);
    for (var i = 0; i < el.attributes.length; i++) {
      replacement.setAttribute(el.attributes[i].name, el.attributes[i].value);
    }
    while (el.firstChild) replacement.appendChild(el.firstChild);
    el.parentNode.replaceChild(replacement, el);
    return replacement;
  }

  function syncSingleH1(isLoginView) {
    if (isLoginView) {
      swapTag($('header-title'), 'div');
      swapTag($('login-title'), 'h1');
    } else {
      swapTag($('login-title'), 'div');
      swapTag($('header-title'), 'h1');
    }
  }

  function parseRouteFromLocation() {
    // Support legacy hash links like #reports gracefully
    var hash = window.location.hash.replace(/^#\/?/, '').trim();
    if (hash && ROUTE_META[hash]) return hash;

    var path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/index.html') return 'tasks';
    if (PATH_TO_ROUTE[path]) return PATH_TO_ROUTE[path];
    return 'not-found';
  }

  function showToast(message, type) {
    var container = $('toast-container');
    if (!container) return;
    var el = document.createElement('div');
    var bgClass = type === 'error' ? 'bg-light-error text-light-on-error' : 'bg-dark-slate text-card-white';
    el.className = 'toast-item pointer-events-auto px-lg py-sm rounded-full shadow-lg text-label-md ' + bgClass;
    el.textContent = String(message || 'Done');
    container.appendChild(el);
    setTimeout(function () { el.remove(); }, 3000);
  }

  function showError(err) {
    showToast(Store.safeErrorMessage(err), 'error');
  }

  function setNetworkBanner(mode, text) {
    var banner = $('network-banner');
    var label = $('network-banner-text');
    if (!banner || !label) return;
    if (!mode) {
      banner.hidden = true;
      return;
    }
    label.textContent = text;
    banner.hidden = false;
  }

  function openModal(title, bodyHtml) {
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = bodyHtml;
    $('modal-backdrop').hidden = false;
  }

  function closeModal() {
    $('modal-backdrop').hidden = true;
    $('modal-body').innerHTML = '';
  }

  function setSwitchState(btn, checked) {
    btn.setAttribute('aria-checked', String(checked));
    var knob = btn.querySelector('.toggle-knob');
    if (checked) {
      btn.classList.remove('bg-light-outline-variant');
      btn.classList.add('bg-light-primary');
      if (knob) {
        knob.classList.remove('translate-x-0');
        knob.classList.add('translate-x-5');
      }
    } else {
      btn.classList.remove('bg-light-primary');
      btn.classList.add('bg-light-outline-variant');
      if (knob) {
        knob.classList.remove('translate-x-5');
        knob.classList.add('translate-x-0');
      }
    }
  }

  // --- Magic-byte verification for safe image uploads ---
  function detectImageMimeFromBytes(bytes) {
    if (!bytes || bytes.length < 12) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
        bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
      return 'image/png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'image/webp';
    }
    return null;
  }

  function validateAndReadLogoFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file) return reject(new Error('No file selected.'));
      if (file.size === 0) return reject(new Error('Selected file is empty.'));
      if (file.size > MAX_LOGO_BYTES) return reject(new Error('Logo must be 500 KB or smaller.'));
      if (!ALLOWED_LOGO_EXTS.test(file.name || '')) {
        return reject(new Error('Only .png, .jpg, or .webp image files are allowed.'));
      }
      if (ALLOWED_LOGO_TYPES.indexOf(file.type) === -1) {
        return reject(new Error('Unsupported file type. SVG and other formats are blocked for security.'));
      }

      var headerReader = new FileReader();
      headerReader.onerror = function () { reject(new Error('Could not read the selected file.')); };
      headerReader.onload = function (ev) {
        var bytes = new Uint8Array(ev.target.result);
        var detected = detectImageMimeFromBytes(bytes);
        if (!detected || detected !== file.type) {
          return reject(new Error('File content does not match a valid PNG, JPG, or WEBP image.'));
        }

        var dataReader = new FileReader();
        dataReader.onerror = function () { reject(new Error('Could not read image data.')); };
        dataReader.onload = function (dataEv) {
          var dataUrl = String(dataEv.target.result || '');
          if (!Store.isSafeLogoUrl(dataUrl)) {
            return reject(new Error('Invalid image encoding.'));
          }
          var img = new Image();
          img.onerror = function () { reject(new Error('Image file appears corrupted.')); };
          img.onload = function () {
            if (img.width < 1 || img.height < 1 || img.width > 4096 || img.height > 4096) {
              return reject(new Error('Image dimensions must be between 1x1 and 4096x4096 pixels.'));
            }
            resolve({ dataUrl: dataUrl, name: String(file.name).slice(0, 120) });
          };
          img.src = dataUrl;
        };
        dataReader.readAsDataURL(file);
      };
      headerReader.readAsArrayBuffer(file.slice(0, 16));
    });
  }

  function exportElementAsPng(element, filename, btnEl, labelEl, idleText) {
    if (typeof window.html2canvas !== 'function') {
      showToast('Export tool is unavailable right now. Check your internet connection.', 'error');
      return;
    }
    labelEl.textContent = 'Exporting...';
    btnEl.disabled = true;
    window.html2canvas(element, {
      backgroundColor: '#FFFFFF',
      scale: 2,
      useCORS: true,
      logging: false
    }).then(function (canvas) {
      var link = document.createElement('a');
      link.download = filename;
      link.href = canvas.toDataURL('image/png');
      link.click();
      labelEl.textContent = 'Saved PNG';
      showToast('PNG downloaded successfully.');
    }).catch(function () {
      showToast('Could not generate PNG image.', 'error');
      labelEl.textContent = idleText;
    }).finally(function () {
      btnEl.disabled = false;
      setTimeout(function () {
        labelEl.textContent = idleText;
      }, 1500);
    });
  }

  // --- Header & Navigation ---
  function configureHeader(opts) {
    $('header-title').textContent = opts.title || 'Team Operations Portal';
    $('header-subtitle').textContent = opts.subtitle || '';
    var backBtn = $('header-back-btn');
    var logo = $('header-logo');
    if (opts.backTo) {
      backBtn.hidden = false;
      logo.hidden = true;
      backBtn.onclick = function () { navigate(opts.backTo); };
    } else {
      backBtn.hidden = true;
      logo.hidden = false;
    }
    $('header-actions').innerHTML = opts.actionsHtml || '';
    if (typeof opts.onBindActions === 'function') {
      opts.onBindActions();
    }
  }

  function updateBottomNav(route) {
    var isAdmin = Store.isAdmin();
    var nav = $('bottom-nav');
    document.querySelectorAll('[data-admin-only="true"]').forEach(function (el) {
      el.hidden = !isAdmin;
    });
    nav.classList.toggle('grid-cols-4', isAdmin);
    nav.classList.toggle('grid-cols-3', !isAdmin);

    var activeTab = route;
    if (route === 'form-builder') activeTab = 'forms';
    if (route === 'report-format' || route === 'create-report') activeTab = 'reports';

    document.querySelectorAll('.nav-tab').forEach(function (tab) {
      var isCurrent = tab.getAttribute('data-nav') === activeTab;
      if (isCurrent) {
        tab.setAttribute('aria-current', 'page');
        tab.classList.add('bg-light-primary-container/60', 'text-light-primary');
        tab.classList.remove('text-light-on-surface-variant');
      } else {
        tab.removeAttribute('aria-current');
        tab.classList.remove('bg-light-primary-container/60', 'text-light-primary');
        tab.classList.add('text-light-on-surface-variant');
      }
    });
  }

  function showOnlyView(viewId) {
    document.querySelectorAll('.app-view').forEach(function (v) {
      v.hidden = v.id !== viewId;
    });
  }

  function pushCleanUrl(path, replace) {
    if (!window.history || typeof window.history.pushState !== 'function') return;
    if (window.location.pathname === path && !window.location.hash) return;
    try {
      if (replace) window.history.replaceState({}, '', path);
      else window.history.pushState({}, '', path);
    } catch (e) {
      // Ignore History API errors on file:// origins
    }
  }

  function navigate(route, options) {
    var opts = options || {};
    var user = Store.getSessionUser();
    if (!user) {
      $('app-shell').hidden = true;
      showOnlyView('view-login');
      syncSingleH1(true);
      updateSeoMeta('login');
      pushCleanUrl(ROUTE_META.login.path, !!opts.replace);
      return;
    }

    if (!ROUTE_META[route] || route === 'login') {
      route = route === 'login' ? 'tasks' : 'not-found';
    }

    if (ADMIN_ROUTES.indexOf(route) !== -1 && !Store.isAdmin()) {
      showToast('Admin access is required for that section.', 'error');
      route = 'tasks';
    }

    appState.currentRoute = route;
    $('app-shell').hidden = false;
    syncSingleH1(false);
    updateSeoMeta(route);
    pushCleanUrl(ROUTE_META[route].path, !!opts.replace);
    updateBottomNav(route);
    showOnlyView('view-' + route);

    if (route === 'forms') renderFormsView();
    else if (route === 'form-builder') renderFormBuilderView();
    else if (route === 'tasks') renderTasksView();
    else if (route === 'reports') renderReportsView();
    else if (route === 'report-format') renderReportFormatView();
    else if (route === 'create-report') renderCreateReportView();
    else if (route === 'users') renderUsersView();
    else if (route === 'not-found') {
      configureHeader({
        title: 'Page Not Found',
        subtitle: 'Error 404',
        backTo: 'tasks'
      });
    }
  }

  // --- VIEW: LOGIN / SIGN UP ---
  function setAuthMode(mode) {
    appState.authMode = mode;
    var isSignup = mode === 'signup';
    $('signup-name-field').hidden = !isSignup;
    $('password-hint').hidden = !isSignup;
    $('forgot-password-btn').hidden = isSignup;
    $('auth-subtitle').textContent = isSignup ? 'Create your portal account' : 'Sign in to manage tasks and forms';
    $('login-submit-label').textContent = isSignup ? 'Create Account' : 'Sign In';
    $('login-password').setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
    $('login-feedback').hidden = true;
    $('login-success').hidden = true;

    $('auth-tab-signin').setAttribute('aria-selected', String(!isSignup));
    $('auth-tab-signup').setAttribute('aria-selected', String(isSignup));
    $('auth-tab-signup').className = 'btn btn-sm w-full ' + (isSignup ? 'btn-secondary shadow-sm' : 'text-light-on-surface-variant');
    $('auth-tab-signin').className = 'btn btn-sm w-full ' + (!isSignup ? 'btn-secondary shadow-sm' : 'text-light-on-surface-variant');
  }

  function initLogin() {
    if (window.SUPABASE_CONFIG_ERROR) {
      $('config-error-banner').textContent = window.SUPABASE_CONFIG_ERROR;
      $('config-error-banner').hidden = false;
      $('login-submit-btn').disabled = true;
    }

    $('auth-tab-signin').addEventListener('click', function () { setAuthMode('signin'); });
    $('auth-tab-signup').addEventListener('click', function () { setAuthMode('signup'); });

    $('toggle-password-btn').addEventListener('click', function () {
      var input = $('login-password');
      var isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      $('toggle-password-icon').textContent = isHidden ? 'visibility_off' : 'visibility';
    });

    $('forgot-password-btn').addEventListener('click', async function () {
      var email = $('login-email').value.trim();
      var feedback = $('login-feedback');
      var success = $('login-success');
      feedback.hidden = true;
      success.hidden = true;
      if (!email || !EMAIL_REGEX.test(email)) {
        feedback.textContent = 'Enter a valid email address first.';
        feedback.hidden = false;
        return;
      }
      try {
        await Store.resetPassword(email);
        success.textContent = 'If an account matches that email, a reset link has been sent.';
        success.hidden = false;
      } catch (err) {
        feedback.textContent = Store.safeErrorMessage(err);
        feedback.hidden = false;
      }
    });

    $('login-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (appState.inFlight) return;
      var name = $('login-name').value.trim();
      var email = $('login-email').value.trim();
      var pass = $('login-password').value;
      var feedback = $('login-feedback');
      var success = $('login-success');
      var submitBtn = $('login-submit-btn');
      var submitLabel = $('login-submit-label');

      feedback.hidden = true;
      success.hidden = true;

      if (!EMAIL_REGEX.test(email)) {
        feedback.textContent = 'Please enter a valid email address.';
        feedback.hidden = false;
        return;
      }
      if (!pass) {
        feedback.textContent = 'Please enter your password.';
        feedback.hidden = false;
        return;
      }
      if (appState.authMode === 'signup') {
        if (name.length < 2 || name.length > 80) {
          feedback.textContent = 'Full name must be between 2 and 80 characters.';
          feedback.hidden = false;
          return;
        }
        if (pass.length < 8) {
          feedback.textContent = 'Password must be at least 8 characters long.';
          feedback.hidden = false;
          return;
        }
      }

      appState.inFlight = true;
      submitBtn.disabled = true;
      submitLabel.textContent = appState.authMode === 'signup' ? 'Creating Account...' : 'Signing In...';

      try {
        if (appState.authMode === 'signup') {
          var res = await Store.signUp(name, email, pass);
          if (res.needsEmailConfirmation) {
            success.textContent = 'Account created! Check your email to confirm, then sign in.';
            success.hidden = false;
            setAuthMode('signin');
          } else {
            showToast('Welcome, ' + res.user.name + '!');
            navigate('tasks', { replace: true });
          }
        } else {
          var user = await Store.login(email, pass);
          showToast('Welcome back, ' + user.name + '!');
          navigate('tasks', { replace: true });
        }
      } catch (err) {
        feedback.textContent = Store.safeErrorMessage(err);
        feedback.hidden = false;
      } finally {
        appState.inFlight = false;
        submitBtn.disabled = false;
        submitLabel.textContent = appState.authMode === 'signup' ? 'Create Account' : 'Sign In';
      }
    });
  }

  // --- VIEW: FORMS LIST ---
  function renderFormsView() {
    var isAdmin = Store.isAdmin();
    var forms = Store.getForms();

    configureHeader({
      title: 'Forms',
      subtitle: forms.length + (forms.length === 1 ? ' template' : ' templates'),
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () {
        $('logout-header-btn').onclick = handleLogout;
      }
    });

    $('new-form-btn').hidden = !isAdmin;

    var container = $('forms-list-container');
    if (forms.length === 0) {
      container.innerHTML = '<div class="p-2xl text-center rounded-lg border border-dashed border-light-outline-variant bg-light-surface-container-lowest text-body-sm text-light-on-surface-variant">' +
        (isAdmin ? 'No forms yet. Click New Form to create your first checklist.' : 'No forms are available yet.') +
        '</div>';
      return;
    }

    container.innerHTML = forms.map(function (form) {
      var qCount = (form.questions || []).length;
      var adminBtns = isAdmin
        ? '<button type="button" data-action="edit" data-id="' + escapeHtml(form.id) + '" class="btn btn-outline-primary btn-sm">Edit</button>' +
          '<button type="button" data-action="delete" data-id="' + escapeHtml(form.id) + '" class="btn-icon btn-icon-danger" aria-label="Delete form"><span class="material-symbols-outlined text-title-md">delete</span></button>'
        : '';
      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-start justify-between gap-md">' +
            '<div class="min-w-0 flex-1">' +
              '<h3 class="text-title-md text-light-on-surface break-anywhere">' + escapeHtml(form.title) + '</h3>' +
              '<p class="text-body-sm text-light-on-surface-variant mt-xs break-anywhere">' + escapeHtml(form.subtitle) + '</p>' +
            '</div>' +
            '<span class="px-sm py-xs rounded-full bg-light-primary-container text-light-on-primary-container text-label-sm shrink-0 tabular-nums">' + qCount + ' Q</span>' +
          '</div>' +
          '<div class="pt-sm border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-sm">' +
            '<span class="text-label-sm text-light-on-surface-variant">Updated ' + escapeHtml(formatDate(form.updatedAt)) + '</span>' +
            '<div class="flex items-center gap-xs">' +
              '<button type="button" data-action="fill" data-id="' + escapeHtml(form.id) + '" class="btn btn-primary btn-sm">Open Form</button>' +
              adminBtns +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function startNewForm() {
    if (!Store.isAdmin()) return;
    appState.editingForm = {
      id: null,
      isNew: true,
      title: '',
      subtitle: '',
      questions: [
        { id: Store.uid('q'), label: '', type: 'Short Text', options: [], required: true }
      ]
    };
    navigate('form-builder');
  }

  // --- VIEW: FORM BUILDER ---
  function renderFormBuilderView() {
    if (!appState.editingForm) {
      navigate('forms', { replace: true });
      return;
    }

    var form = appState.editingForm;
    configureHeader({
      title: form.title || 'New Form',
      subtitle: 'Form Builder',
      backTo: 'forms',
      actionsHtml: '<button id="builder-save-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">check</span><span>Save</span></button>',
      onBindActions: function () {
        $('builder-save-btn').onclick = async function () {
          var btn = $('builder-save-btn');
          form.title = $('builder-form-title').value.trim();
          form.subtitle = $('builder-form-subtitle').value.trim();

          if (!form.title || form.title.length > 120) {
            showToast('Enter a form title (1–120 characters).', 'error');
            return;
          }
          if (form.subtitle.length > 500) {
            showToast('Description must be 500 characters or less.', 'error');
            return;
          }
          if (!form.questions.length) {
            showToast('Add at least one question before saving.', 'error');
            return;
          }
          for (var i = 0; i < form.questions.length; i++) {
            var q = form.questions[i];
            if (!String(q.label || '').trim()) {
              showToast('Question ' + (i + 1) + ' cannot be empty.', 'error');
              return;
            }
            if (q.type === 'Dropdown' && (!q.options || q.options.length === 0)) {
              showToast('Question ' + (i + 1) + ' needs at least one dropdown option.', 'error');
              return;
            }
          }

          btn.disabled = true;
          try {
            await Store.saveForm(form);
            appState.editingForm = null;
            showToast('Form saved!');
            navigate('forms');
          } catch (err) {
            showError(err);
          } finally {
            btn.disabled = false;
          }
        };
      }
    });

    $('builder-form-title').value = form.title || '';
    $('builder-form-subtitle').value = form.subtitle || '';
    renderBuilderQuestions();
  }

  function renderBuilderQuestions() {
    var form = appState.editingForm;
    var list = $('builder-questions-list');

    list.innerHTML = form.questions.map(function (q, idx) {
      var optionsHtml = q.type === 'Dropdown'
        ? '<label class="flex flex-col gap-xs"><span class="text-label-sm text-light-on-surface-variant">Dropdown Options (comma separated)</span>' +
          '<input data-q-field="options" data-q-index="' + idx + '" type="text" maxlength="500" value="' + escapeHtml((q.options || []).join(', ')) + '" placeholder="Option 1, Option 2" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm focus:outline-none focus:border-light-primary"></label>'
        : '<div class="px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm text-light-on-surface-variant">' +
          (q.type === 'Number' ? 'Numeric value input' : 'Short answer text input') +
          '</div>';

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-center justify-between gap-sm">' +
            '<span class="text-label-sm text-light-on-surface-variant">Question ' + (idx + 1) + '</span>' +
            '<div class="flex items-center gap-xs">' +
              '<button type="button" data-q-move="up" data-q-index="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' class="btn-icon" aria-label="Move up"><span class="material-symbols-outlined text-title-md">arrow_upward</span></button>' +
              '<button type="button" data-q-move="down" data-q-index="' + idx + '" ' + (idx === form.questions.length - 1 ? 'disabled' : '') + ' class="btn-icon" aria-label="Move down"><span class="material-symbols-outlined text-title-md">arrow_downward</span></button>' +
            '</div>' +
          '</div>' +
          '<input data-q-field="label" data-q-index="' + idx + '" type="text" maxlength="250" value="' + escapeHtml(q.label) + '" placeholder="Enter question text" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-md focus:outline-none focus:bg-light-surface-container-lowest focus:border-light-primary">' +
          '<label class="flex flex-col gap-xs">' +
            '<span class="text-label-sm text-light-on-surface-variant">Answer Type</span>' +
            '<select data-q-field="type" data-q-index="' + idx + '" class="w-full px-md py-sm rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-body-md">' +
              '<option value="Short Text"' + (q.type === 'Short Text' ? ' selected' : '') + '>Short Text</option>' +
              '<option value="Dropdown"' + (q.type === 'Dropdown' ? ' selected' : '') + '>Dropdown</option>' +
              '<option value="Number"' + (q.type === 'Number' ? ' selected' : '') + '>Number</option>' +
            '</select>' +
          '</label>' +
          optionsHtml +
          '<footer class="pt-md border-t border-light-outline-variant flex items-center justify-between gap-md">' +
            '<div class="flex items-center gap-sm">' +
              '<span class="text-label-md text-light-on-surface">Required</span>' +
              '<button type="button" data-q-toggle="required" data-q-index="' + idx + '" role="switch" aria-checked="' + String(!!q.required) + '" aria-label="Required" class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full ' + (q.required ? 'bg-light-primary' : 'bg-light-outline-variant') + ' p-xs transition-colors cursor-pointer">' +
                '<span class="toggle-knob inline-block h-4 w-4 ' + (q.required ? 'translate-x-5' : 'translate-x-0') + ' rounded-full bg-light-on-primary transition-transform"></span>' +
              '</button>' +
            '</div>' +
            '<button type="button" data-q-delete="' + idx + '" aria-label="Delete question" class="btn-icon btn-icon-danger"><span class="material-symbols-outlined text-title-md">delete</span></button>' +
          '</footer>' +
        '</article>'
      );
    }).join('');
  }

  // --- VIEW: TASKS ---
  function renderTasksView() {
    var user = Store.getSessionUser();
    var isAdmin = Store.isAdmin();
    var allTasks = Store.getTasks();
    var visibleTasks = isAdmin
      ? allTasks
      : allTasks.filter(function (t) { return t.assigneeId === user.id; });

    var filtered = appState.taskFilter === 'All'
      ? visibleTasks
      : visibleTasks.filter(function (t) { return t.status === appState.taskFilter; });

    configureHeader({
      title: 'Assigned Tasks',
      subtitle: visibleTasks.length + ' total · ' + visibleTasks.filter(function (t) { return t.status === 'Pending'; }).length + ' pending',
      actionsHtml: isAdmin
        ? '<button id="assign-task-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">add</span><span>Assign</span></button>'
        : '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () {
        if ($('assign-task-btn')) $('assign-task-btn').onclick = openAssignTaskModal;
        if ($('logout-header-btn')) $('logout-header-btn').onclick = handleLogout;
      }
    });

    document.querySelectorAll('.task-filter-chip').forEach(function (chip) {
      var active = chip.getAttribute('data-task-filter') === appState.taskFilter;
      chip.className = 'task-filter-chip chip' + (active ? ' chip-active' : '');
    });

    var container = $('tasks-list-container');
    if (filtered.length === 0) {
      container.innerHTML = '<div class="p-2xl text-center rounded-lg border border-dashed border-light-outline-variant bg-light-surface-container-lowest text-body-sm text-light-on-surface-variant flex flex-col items-center gap-sm">' +
        '<span>' + (isAdmin ? 'No tasks yet. Assign a form to get started.' : 'No tasks match this filter.') + '</span>' +
        '<a href="/forms" data-link class="btn btn-outline-primary btn-sm">Browse Forms</a>' +
        '</div>';
      return;
    }

    container.innerHTML = filtered.map(function (task) {
      var form = Store.getFormById(task.formId);
      var assignee = Store.getUserById(task.assigneeId);
      var isDone = task.status === 'Completed';
      var badgeCls = isDone
        ? 'bg-light-success-container text-light-on-success-container'
        : 'bg-light-warning-container text-light-on-warning-container';
      var dotCls = isDone ? 'bg-light-success' : 'bg-light-warning';

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-start justify-between gap-md">' +
            '<h2 class="text-title-md text-light-on-surface break-anywhere min-w-0 flex-1">' + escapeHtml(form ? form.title : 'Form Unavailable') + '</h2>' +
            '<span class="inline-flex items-center gap-xs px-sm py-xs rounded-full text-label-sm shrink-0 ' + badgeCls + '">' +
              '<span class="w-1.5 h-1.5 rounded-full ' + dotCls + '"></span>' +
              '<span>' + escapeHtml(task.status) + '</span>' +
            '</span>' +
          '</div>' +
          '<div class="flex flex-wrap items-center justify-between gap-sm pt-sm border-t border-light-outline-variant">' +
            '<div class="flex items-center gap-sm min-w-0">' +
              '<div class="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center shrink-0 text-label-sm font-semibold">' + escapeHtml(assignee ? assignee.initials : '??') + '</div>' +
              '<div class="flex flex-col min-w-0">' +
                '<span class="text-body-sm text-light-on-surface truncate">' + escapeHtml(assignee ? assignee.name : 'Unassigned') + '</span>' +
                '<span class="text-label-sm text-light-on-surface-variant tabular-nums">Due ' + escapeHtml(formatDate(task.dueDate)) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="flex items-center gap-xs shrink-0">' +
              '<button type="button" data-open-task="' + escapeHtml(task.id) + '" class="btn btn-outline-primary btn-sm">' + (isDone ? 'Fill Again' : 'Open Form') + '</button>' +
              (isAdmin ? '<button type="button" data-delete-task="' + escapeHtml(task.id) + '" aria-label="Delete task" class="btn-icon btn-icon-danger"><span class="material-symbols-outlined text-title-md">delete</span></button>' : '') +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function openAssignTaskModal() {
    if (!Store.isAdmin()) return;
    var forms = Store.getForms();
    var users = Store.getUsers();
    if (forms.length === 0) {
      showToast('Create a form first before assigning a task.', 'error');
      return;
    }
    if (users.length === 0) {
      showToast('No team members available to assign.', 'error');
      return;
    }

    var formOpts = forms.map(function (f) { return '<option value="' + escapeHtml(f.id) + '">' + escapeHtml(f.title) + '</option>'; }).join('');
    var userOpts = users.map(function (u) { return '<option value="' + escapeHtml(u.id) + '">' + escapeHtml(u.name) + ' (' + escapeHtml(u.role) + ')</option>'; }).join('');
    var defaultDue = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    openModal('Assign New Task',
      '<form id="assign-task-form" class="flex flex-col gap-md">' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Form</span><select name="formId" required class="w-full px-md py-sm rounded-lg border border-light-outline-variant">' + formOpts + '</select></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Assign To</span><select name="assigneeId" required class="w-full px-md py-sm rounded-lg border border-light-outline-variant">' + userOpts + '</select></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Due Date</span><input name="dueDate" type="date" required value="' + defaultDue + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<button type="submit" id="assign-task-submit" class="btn btn-primary btn-lg btn-block">Assign Task</button>' +
      '</form>'
    );

    $('assign-task-form').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var dueDate = String(fd.get('dueDate') || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        showToast('Please select a valid due date.', 'error');
        return;
      }
      var btn = $('assign-task-submit');
      btn.disabled = true;
      try {
        await Store.addTask({
          formId: fd.get('formId'),
          assigneeId: fd.get('assigneeId'),
          dueDate: dueDate
        });
        closeModal();
        showToast('Task assigned!');
        renderTasksView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    };
  }

  function openFillFormModal(formId, taskId) {
    var form = Store.getFormById(formId);
    if (!form) {
      showToast('This form is no longer available.', 'error');
      return;
    }

    var fieldsHtml = (form.questions || []).map(function (q) {
      var reqMark = q.required ? ' <span class="text-light-error">*</span>' : '';
      var reqAttr = q.required ? ' required' : '';
      var control = '';
      if (q.type === 'Dropdown') {
        var opts = (q.options || []).map(function (o) {
          return '<option value="' + escapeHtml(o) + '">' + escapeHtml(o) + '</option>';
        }).join('');
        control = '<select name="' + escapeHtml(q.id) + '"' + reqAttr + ' class="w-full px-md py-sm rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"><option value="">Select an option...</option>' + opts + '</select>';
      } else if (q.type === 'Number') {
        control = '<input type="number" step="any" min="-1000000000" max="1000000000" name="' + escapeHtml(q.id) + '"' + reqAttr + ' placeholder="0" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono tabular-nums">';
      } else {
        control = '<input type="text" maxlength="1000" name="' + escapeHtml(q.id) + '"' + reqAttr + ' placeholder="Your answer..." class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
      }
      return '<label class="flex flex-col gap-xs"><span class="text-label-md text-light-on-surface break-anywhere">' + escapeHtml(q.label) + reqMark + '</span>' + control + '</label>';
    }).join('');

    openModal(form.title,
      '<p class="text-body-sm text-light-on-surface-variant break-anywhere">' + escapeHtml(form.subtitle) + '</p>' +
      '<form id="fill-form-submit" class="flex flex-col gap-md">' +
        fieldsHtml +
        '<button type="submit" id="fill-submit-btn" class="btn btn-primary btn-lg btn-block">Submit Response</button>' +
      '</form>'
    );

    $('fill-form-submit').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var answers = {};
      for (var i = 0; i < (form.questions || []).length; i++) {
        var q = form.questions[i];
        var val = String(fd.get(q.id) || '').trim();
        if (q.required && !val) {
          showToast('Please answer: ' + q.label, 'error');
          return;
        }
        if (val && q.type === 'Number' && !Number.isFinite(Number(val))) {
          showToast('Enter a valid number for: ' + q.label, 'error');
          return;
        }
        if (val && q.type === 'Dropdown' && (q.options || []).indexOf(val) === -1) {
          showToast('Invalid option selected for: ' + q.label, 'error');
          return;
        }
        if (val.length > 1000) {
          showToast('Answer is too long for: ' + q.label, 'error');
          return;
        }
        answers[q.id] = val;
      }

      var user = Store.getSessionUser();
      var btn = $('fill-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Submitting...';
      try {
        await Store.submitForm({
          formId: form.id,
          taskId: taskId || null,
          submittedBy: user.id,
          answers: answers
        });
        closeModal();
        showToast(taskId ? 'Response saved & task completed!' : 'Response saved!');
        if (appState.currentRoute === 'tasks') renderTasksView();
        if (appState.currentRoute === 'reports') renderReportsView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Submit Response';
      }
    };
  }

  // --- VIEW: REPORTS ---
  function renderReportsView() {
    var forms = Store.getForms();
    if (!appState.selectedReportFormId || !Store.getFormById(appState.selectedReportFormId)) {
      appState.selectedReportFormId = forms[0] ? forms[0].id : null;
    }

    configureHeader({
      title: 'Reports',
      subtitle: 'Admin Analytics',
      actionsHtml: '<button id="rep-download-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">download</span><span id="rep-download-label">PNG</span></button>',
      onBindActions: function () {
        $('rep-download-btn').onclick = function () {
          var form = Store.getFormById(appState.selectedReportFormId);
          var fname = (form ? form.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'report') + '.png';
          exportElementAsPng($('report-export-card'), fname, $('rep-download-btn'), $('rep-download-label'), 'PNG');
        };
      }
    });

    var selector = $('report-form-selector');
    selector.innerHTML = forms.length
      ? forms.map(function (f) {
          return '<option value="' + escapeHtml(f.id) + '"' + (f.id === appState.selectedReportFormId ? ' selected' : '') + '>' + escapeHtml(f.title) + '</option>';
        }).join('')
      : '<option value="">No forms available</option>';
    $('report-date-selector').value = appState.selectedReportDays;

    var format = Store.getReportFormat();
    $('report-brand-header').textContent = format.headerTitle || 'Operations Report';
    $('report-kpi-section').hidden = !format.includeKpi;
    $('report-signature-box').hidden = !format.includeSignature;
    if (format.logoDataUrl && Store.isSafeLogoUrl(format.logoDataUrl)) {
      $('report-brand-logo-img').src = format.logoDataUrl;
      $('report-brand-logo-img').hidden = false;
    } else {
      $('report-brand-logo-img').hidden = true;
    }

    var form = Store.getFormById(appState.selectedReportFormId);
    $('report-card-title').textContent = form ? form.title : 'No Form Selected';
    $('report-card-date').textContent = appState.selectedReportDays === 'all' ? 'All Time' : 'Last ' + appState.selectedReportDays + ' Days';

    var tasks = Store.getTasks().filter(function (t) { return t.formId === appState.selectedReportFormId; });
    var submissions = Store.getSubmissions().filter(function (s) {
      if (s.formId !== appState.selectedReportFormId) return false;
      if (appState.selectedReportDays === 'all') return true;
      var cutoff = Date.now() - Number(appState.selectedReportDays) * 86400000;
      return new Date(s.submittedAt).getTime() >= cutoff;
    });

    $('kpi-submissions').textContent = String(submissions.length);
    $('kpi-completed').textContent = String(tasks.filter(function (t) { return t.status === 'Completed'; }).length);
    $('kpi-pending').textContent = String(tasks.filter(function (t) { return t.status === 'Pending'; }).length);

    var memberRows = Store.getUsers().map(function (u) {
      var userTasks = tasks.filter(function (t) { return t.assigneeId === u.id; });
      if (userTasks.length === 0) return '';
      var done = userTasks.filter(function (t) { return t.status === 'Completed'; }).length;
      var rate = Math.round((done / userTasks.length) * 100);
      var rateColor = rate === 100 ? 'text-light-success' : rate >= 50 ? 'text-light-on-surface' : 'text-light-warning';
      return '<tr><td class="px-md py-sm text-body-sm">' + escapeHtml(u.name) + '</td><td class="px-sm py-sm text-right text-body-sm tabular-nums">' + done + '/' + userTasks.length + '</td><td class="px-md py-sm text-right text-label-md tabular-nums ' + rateColor + '">' + rate + '%</td></tr>';
    }).filter(Boolean).join('');

    $('report-member-tbody').innerHTML = memberRows || '<tr><td colspan="3" class="px-md py-md text-center text-body-sm text-light-on-surface-variant">No assigned tasks for this form yet.</td></tr>';

    var qs = form ? (form.questions || []) : [];
    $('report-responses-thead').innerHTML =
      '<tr class="border-b border-light-outline-variant bg-light-surface">' +
      '<th class="px-md py-sm text-label-sm text-light-on-surface-variant whitespace-nowrap">Submitted By</th>' +
      qs.map(function (q) {
        return '<th class="px-sm py-sm text-label-sm text-light-on-surface-variant whitespace-nowrap">' + escapeHtml(q.label.slice(0, 18)) + (q.label.length > 18 ? '…' : '') + '</th>';
      }).join('') +
      '</tr>';

    if (submissions.length === 0) {
      $('report-responses-tbody').innerHTML = '<tr><td colspan="' + (qs.length + 1) + '" class="px-md py-md text-center text-body-sm text-light-on-surface-variant">No responses submitted in this period.</td></tr>';
    } else {
      $('report-responses-tbody').innerHTML = submissions.map(function (s) {
        var u = Store.getUserById(s.submittedBy);
        return '<tr><td class="px-md py-sm text-body-sm whitespace-nowrap">' + escapeHtml(u ? u.name : 'Unknown') + '</td>' +
          qs.map(function (q) {
            return '<td class="px-sm py-sm text-body-sm break-anywhere">' + escapeHtml(s.answers[q.id] || '—') + '</td>';
          }).join('') +
          '</tr>';
      }).join('');
    }
  }

  // --- VIEW: REPORT FORMAT SETUP ---
  function renderReportFormatView() {
    appState.formatDraft = Store.getReportFormat();
    var draft = appState.formatDraft;

    configureHeader({
      title: 'Report Format',
      subtitle: 'Reusable Export Template',
      backTo: 'reports',
      actionsHtml: '<button id="format-save-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">check</span><span>Save</span></button>',
      onBindActions: function () {
        $('format-save-btn').onclick = async function () {
          var btn = $('format-save-btn');
          draft.headerTitle = $('format-header-title').value.trim();
          if (!draft.headerTitle || draft.headerTitle.length > 120) {
            showToast('Header title must be 1–120 characters.', 'error');
            return;
          }
          btn.disabled = true;
          try {
            await Store.saveReportFormat(draft);
            showToast('Report format saved!');
            navigate('reports');
          } catch (err) {
            showError(err);
          } finally {
            btn.disabled = false;
          }
        };
      }
    });

    $('format-header-title').value = draft.headerTitle;
    setSwitchState($('toggle-include-kpi'), !!draft.includeKpi);
    setSwitchState($('toggle-include-signature'), !!draft.includeSignature);
    updateFormatLogoUI();
    renderFormatFields();
  }

  function updateFormatLogoUI() {
    var draft = appState.formatDraft;
    if (draft.logoDataUrl && Store.isSafeLogoUrl(draft.logoDataUrl)) {
      $('format-logo-preview').src = draft.logoDataUrl;
      $('format-logo-preview').hidden = false;
      $('format-logo-placeholder-icon').hidden = true;
      $('format-logo-title').textContent = draft.logoName || 'Brand logo uploaded';
      $('format-logo-subtitle').textContent = 'Click to replace';
      $('format-logo-clear-btn').hidden = false;
    } else {
      $('format-logo-preview').hidden = true;
      $('format-logo-placeholder-icon').hidden = false;
      $('format-logo-title').textContent = 'Upload Brand Logo';
      $('format-logo-subtitle').textContent = 'PNG, JPG, or WEBP, max 500 KB';
      $('format-logo-clear-btn').hidden = true;
    }
  }

  function renderFormatFields() {
    var fields = appState.formatDraft.requiredFields || [];
    $('format-fields-count').textContent = fields.length === 1 ? '1 field' : fields.length + ' fields';
    $('format-fields-list').innerHTML = fields.length
      ? fields.map(function (f, idx) {
          return (
            '<div class="flex items-center gap-xs sm:gap-sm px-sm sm:px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant">' +
              '<span class="material-symbols-outlined text-title-md text-light-outline shrink-0">drag_indicator</span>' +
              '<input data-rf-index="' + idx + '" data-rf-prop="name" type="text" maxlength="80" value="' + escapeHtml(f.name) + '" placeholder="Field name" class="flex-1 min-w-0 bg-transparent border-0 p-0 text-body-md focus:ring-0">' +
              '<select data-rf-index="' + idx + '" data-rf-prop="type" class="text-label-sm px-xs sm:px-sm py-xs rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant shrink-0">' +
                '<option value="Text"' + (f.type === 'Text' ? ' selected' : '') + '>Text</option>' +
                '<option value="Number"' + (f.type === 'Number' ? ' selected' : '') + '>Number</option>' +
                '<option value="Long Text"' + (f.type === 'Long Text' ? ' selected' : '') + '>Long Text</option>' +
              '</select>' +
              '<button type="button" data-rf-remove="' + idx + '" aria-label="Remove field" class="btn-icon btn-icon-danger"><span class="material-symbols-outlined text-title-md">close</span></button>' +
            '</div>'
          );
        }).join('')
      : '<p class="text-body-sm text-light-on-surface-variant text-center py-md">No custom fields added yet.</p>';
  }

  // --- VIEW: CREATE & EXPORT SCORECARD ---
  function renderCreateReportView() {
    configureHeader({
      title: 'Create Report',
      subtitle: 'Store Scorecard Builder',
      backTo: 'reports'
    });

    var nowLabel = formatDateTimeNow();
    $('sc-timestamp-label').textContent = nowLabel;
    $('sc-p-time').textContent = nowLabel;

    var format = Store.getReportFormat();
    $('sc-preview-brand-title').textContent = format.headerTitle || 'Operations Report';
    $('sc-signature-box').hidden = !format.includeSignature;
    if (format.logoDataUrl && Store.isSafeLogoUrl(format.logoDataUrl)) {
      $('sc-preview-logo').src = format.logoDataUrl;
      $('sc-preview-logo').hidden = false;
    } else {
      $('sc-preview-logo').hidden = true;
    }

    syncScorecard();
  }

  function applyPctBadge(cellEl, pct) {
    cellEl.classList.remove('bg-light-success-container', 'text-light-on-success-container', 'bg-light-error', 'text-light-on-error', 'bg-light-warning-container', 'text-light-on-warning-container');
    if (pct >= 2) {
      cellEl.classList.add('bg-light-success-container', 'text-light-on-success-container');
    } else if (pct === 1) {
      cellEl.classList.add('bg-light-warning-container', 'text-light-on-warning-container');
    } else {
      cellEl.classList.add('bg-light-error', 'text-light-on-error');
    }
  }

  function syncScorecard() {
    var store = $('sc-store-name').value.trim() || '—';
    var lysdt = safeNonNegativeNum($('sc-lysdt').value);
    var tgt = safeNonNegativeNum($('sc-tgt-qty').value);
    var ach = safeNonNegativeNum($('sc-ach-qty').value);
    var totalVal = safeNonNegativeNum($('sc-total-value').value);
    var vas = safeNonNegativeNum($('sc-vas').value);
    var cd = safeNonNegativeNum($('sc-cd').value);
    var acc = safeNonNegativeNum($('sc-acc').value);
    var totalAtt = vas + cd + acc;

    var achPct = tgt > 0 ? Math.min(999, Math.round((ach / tgt) * 100)) : 0;
    var vasPct = totalVal > 0 ? Math.min(999, Math.round((vas / totalVal) * 100)) : 0;
    var cdPct = totalVal > 0 ? Math.min(999, Math.round((cd / totalVal) * 100)) : 0;
    var accPct = totalVal > 0 ? Math.min(999, Math.round((acc / totalVal) * 100)) : 0;
    var attPct = totalVal > 0 ? Math.min(999, Math.round((totalAtt / totalVal) * 100)) : 0;

    $('sc-p-store').textContent = store;
    $('sc-p-lysdt').textContent = String(lysdt);
    $('sc-p-tgt').textContent = String(tgt);
    $('sc-p-ach').textContent = String(ach);
    $('sc-p-ach-pct').textContent = achPct + '%';
    $('sc-p-total').textContent = String(totalVal);
    $('sc-p-vas').textContent = String(vas);
    $('sc-p-cd').textContent = String(cd);
    $('sc-p-acc').textContent = String(acc);
    $('sc-p-att-total').textContent = String(totalAtt);
    $('sc-p-vas-pct').textContent = vasPct + '%';
    $('sc-p-cd-pct').textContent = cdPct + '%';
    $('sc-p-acc-pct').textContent = accPct + '%';
    $('sc-p-att-pct').textContent = attPct + '%';

    applyPctBadge($('sc-p-vas-pct-cell'), vasPct);
    applyPctBadge($('sc-p-cd-pct-cell'), cdPct);
    applyPctBadge($('sc-p-acc-pct-cell'), accPct);
  }

  // --- VIEW: USERS ---
  function renderUsersView() {
    var currentUser = Store.getSessionUser();
    var isAdmin = Store.isAdmin();
    var users = Store.getUsers();

    $('users-heading').textContent = isAdmin ? 'Team Members' : 'My Profile';
    $('users-subheading').textContent = isAdmin
      ? 'New members join via Create Account on Sign In. Admins can assign roles below.'
      : 'Your account details and assigned role.';

    configureHeader({
      title: isAdmin ? 'Users' : 'Profile',
      subtitle: isAdmin ? users.length + (users.length === 1 ? ' member' : ' members') : currentUser.role,
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () {
        $('logout-header-btn').onclick = handleLogout;
      }
    });

    $('users-list-container').innerHTML = users.map(function (u) {
      var roleBadge = u.role === 'admin'
        ? 'bg-light-primary-container text-light-on-primary-container'
        : 'bg-light-surface border border-light-outline-variant text-light-on-surface-variant';
      var isSelf = u.id === currentUser.id;
      var adminControls = (isAdmin && !isSelf)
        ? '<select data-role-user="' + escapeHtml(u.id) + '" aria-label="Role" class="px-sm py-xs rounded-lg border border-light-outline-variant text-label-sm bg-light-surface-container-lowest min-h-[36px]">' +
            '<option value="member"' + (u.role === 'member' ? ' selected' : '') + '>Member</option>' +
            '<option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>Admin</option>' +
          '</select>' +
          '<button type="button" data-delete-user="' + escapeHtml(u.id) + '" aria-label="Remove profile" class="btn-icon btn-icon-danger"><span class="material-symbols-outlined text-title-md">delete</span></button>'
        : '<span class="px-sm py-xs rounded-full text-label-sm capitalize shrink-0 ' + roleBadge + '">' + escapeHtml(u.role) + '</span>';

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-md sm:p-lg flex items-center justify-between gap-sm sm:gap-md">' +
          '<div class="flex items-center gap-sm sm:gap-md min-w-0 flex-1">' +
            '<div class="w-10 h-10 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center text-label-lg font-semibold shrink-0">' + escapeHtml(u.initials) + '</div>' +
            '<div class="min-w-0 flex-1">' +
              '<div class="text-label-lg text-light-on-surface truncate">' + escapeHtml(u.name) + (isSelf ? ' (You)' : '') + '</div>' +
              '<div class="text-body-sm text-light-on-surface-variant truncate">' + escapeHtml(u.email) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="flex items-center gap-xs shrink-0">' + adminControls + '</div>' +
        '</article>'
      );
    }).join('');
  }

  async function handleLogout() {
    try {
      await Store.logout();
      navigate('login', { replace: true });
    } catch (err) {
      showError(err);
    }
  }

  // --- Global Event Wiring ---
  function initEvents() {
    // Intercept clean internal <a data-link href="/..."> links
    document.addEventListener('click', function (e) {
      var link = e.target.closest('a[data-link]');
      if (!link) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      var href = link.getAttribute('href') || '';
      if (!href.startsWith('/')) return;
      e.preventDefault();
      var route = PATH_TO_ROUTE[href.replace(/\/+$/, '')] || 'not-found';
      navigate(route);
    });

    // Browser Back / Forward navigation
    window.addEventListener('popstate', function () {
      navigate(parseRouteFromLocation(), { replace: true });
    });

    // Offline & slow-network listeners
    window.addEventListener('offline', function () {
      setNetworkBanner('offline', 'You are offline. Changes cannot be saved until reconnected.');
    });
    window.addEventListener('online', function () {
      setNetworkBanner(null);
      showToast('Back online!');
    });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNetworkBanner('offline', 'You are offline. Changes cannot be saved until reconnected.');
    }

    window.addEventListener('unhandledrejection', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      showError(e ? e.reason : null);
    });

    Store.setHooks({
      onSlow: function (isSlow) {
        if (navigator.onLine === false) return;
        if (isSlow) setNetworkBanner('slow', 'Slow internet connection detected. Still working...');
        else setNetworkBanner(null);
      },
      onSessionExpired: function () {
        showToast('Session expired. Please sign in again.', 'error');
        navigate('login', { replace: true });
      }
    });

    $('modal-close-btn').addEventListener('click', closeModal);
    $('modal-backdrop').addEventListener('click', function (e) {
      if (e.target === $('modal-backdrop')) closeModal();
    });

    // Forms List
    $('new-form-btn').addEventListener('click', startNewForm);
    $('forms-list-container').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');
      if (action === 'fill') openFillFormModal(id, null);
      else if (action === 'edit') {
        if (!Store.isAdmin()) return;
        appState.editingForm = JSON.parse(JSON.stringify(Store.getFormById(id)));
        appState.editingForm.isNew = false;
        navigate('form-builder');
      } else if (action === 'delete') {
        if (!Store.isAdmin()) return;
        btn.disabled = true;
        try {
          await Store.deleteForm(id);
          showToast('Form deleted.');
          renderFormsView();
        } catch (err) {
          showError(err);
        } finally {
          btn.disabled = false;
        }
      }
    });

    // Form Builder
    $('builder-form-title').addEventListener('input', function () {
      if (!appState.editingForm) return;
      appState.editingForm.title = $('builder-form-title').value;
      $('header-title').textContent = appState.editingForm.title.trim() || 'New Form';
    });
    $('builder-add-question-btn').addEventListener('click', function () {
      if (!appState.editingForm) return;
      if (appState.editingForm.questions.length >= 50) {
        showToast('Maximum 50 questions per form.', 'error');
        return;
      }
      appState.editingForm.questions.push({
        id: Store.uid('q'),
        label: '',
        type: 'Short Text',
        options: [],
        required: false
      });
      renderBuilderQuestions();
    });
    $('builder-questions-list').addEventListener('input', function (e) {
      var idx = e.target.getAttribute('data-q-index');
      var field = e.target.getAttribute('data-q-field');
      if (idx == null || !field) return;
      var q = appState.editingForm.questions[Number(idx)];
      if (field === 'label') q.label = e.target.value;
      else if (field === 'options') {
        q.options = e.target.value.split(',').map(function (s) { return s.trim().slice(0, 80); }).filter(Boolean).slice(0, 30);
      }
    });
    $('builder-questions-list').addEventListener('change', function (e) {
      if (e.target.getAttribute('data-q-field') !== 'type') return;
      var idx = Number(e.target.getAttribute('data-q-index'));
      var q = appState.editingForm.questions[idx];
      q.type = e.target.value;
      if (q.type === 'Dropdown' && (!q.options || q.options.length === 0)) {
        q.options = ['Yes', 'No'];
      }
      renderBuilderQuestions();
    });
    $('builder-questions-list').addEventListener('click', function (e) {
      var toggle = e.target.closest('button[data-q-toggle="required"]');
      if (toggle) {
        var tIdx = Number(toggle.getAttribute('data-q-index'));
        appState.editingForm.questions[tIdx].required = !appState.editingForm.questions[tIdx].required;
        setSwitchState(toggle, appState.editingForm.questions[tIdx].required);
        return;
      }
      var del = e.target.closest('button[data-q-delete]');
      if (del) {
        appState.editingForm.questions.splice(Number(del.getAttribute('data-q-delete')), 1);
        renderBuilderQuestions();
        return;
      }
      var mv = e.target.closest('button[data-q-move]');
      if (mv) {
        var mIdx = Number(mv.getAttribute('data-q-index'));
        var dir = mv.getAttribute('data-q-move') === 'up' ? -1 : 1;
        var target = mIdx + dir;
        var arr = appState.editingForm.questions;
        if (target >= 0 && target < arr.length) {
          var tmp = arr[mIdx];
          arr[mIdx] = arr[target];
          arr[target] = tmp;
          renderBuilderQuestions();
        }
      }
    });

    // Tasks
    document.querySelectorAll('.task-filter-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        appState.taskFilter = chip.getAttribute('data-task-filter');
        renderTasksView();
      });
    });
    $('tasks-list-container').addEventListener('click', async function (e) {
      var openBtn = e.target.closest('button[data-open-task]');
      if (openBtn) {
        var t = Store.getTasks().find(function (x) { return x.id === openBtn.getAttribute('data-open-task'); });
        if (t) openFillFormModal(t.formId, t.id);
        return;
      }
      var delBtn = e.target.closest('button[data-delete-task]');
      if (delBtn) {
        if (!Store.isAdmin()) return;
        delBtn.disabled = true;
        try {
          await Store.deleteTask(delBtn.getAttribute('data-delete-task'));
          showToast('Task removed.');
          renderTasksView();
        } catch (err) {
          showError(err);
        } finally {
          delBtn.disabled = false;
        }
      }
    });

    // Reports
    $('report-form-selector').addEventListener('change', function (e) {
      appState.selectedReportFormId = e.target.value;
      renderReportsView();
    });
    $('report-date-selector').addEventListener('change', function (e) {
      appState.selectedReportDays = e.target.value;
      renderReportsView();
    });

    // Report Format Setup
    $('format-add-field-btn').addEventListener('click', function () {
      if (appState.formatDraft.requiredFields.length >= 20) {
        showToast('Maximum 20 custom fields allowed.', 'error');
        return;
      }
      appState.formatDraft.requiredFields.push({ id: Store.uid('rf'), name: '', type: 'Text' });
      renderFormatFields();
    });
    $('format-fields-list').addEventListener('input', function (e) {
      var idx = e.target.getAttribute('data-rf-index');
      if (idx == null || e.target.getAttribute('data-rf-prop') !== 'name') return;
      appState.formatDraft.requiredFields[Number(idx)].name = e.target.value;
    });
    $('format-fields-list').addEventListener('change', function (e) {
      var idx = e.target.getAttribute('data-rf-index');
      if (idx == null || e.target.getAttribute('data-rf-prop') !== 'type') return;
      appState.formatDraft.requiredFields[Number(idx)].type = e.target.value;
    });
    $('format-fields-list').addEventListener('click', function (e) {
      var rem = e.target.closest('button[data-rf-remove]');
      if (!rem) return;
      appState.formatDraft.requiredFields.splice(Number(rem.getAttribute('data-rf-remove')), 1);
      renderFormatFields();
    });
    $('toggle-include-kpi').addEventListener('click', function () {
      appState.formatDraft.includeKpi = !appState.formatDraft.includeKpi;
      setSwitchState($('toggle-include-kpi'), appState.formatDraft.includeKpi);
    });
    $('toggle-include-signature').addEventListener('click', function () {
      appState.formatDraft.includeSignature = !appState.formatDraft.includeSignature;
      setSwitchState($('toggle-include-signature'), appState.formatDraft.includeSignature);
    });
    $('format-logo-input').addEventListener('change', async function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        var result = await validateAndReadLogoFile(file);
        appState.formatDraft.logoDataUrl = result.dataUrl;
        appState.formatDraft.logoName = result.name;
        updateFormatLogoUI();
        showToast('Logo validated and ready.');
      } catch (err) {
        $('format-logo-input').value = '';
        showToast(err.message || 'Invalid image file.', 'error');
      }
    });
    $('format-logo-clear-btn').addEventListener('click', function () {
      appState.formatDraft.logoDataUrl = '';
      appState.formatDraft.logoName = '';
      $('format-logo-input').value = '';
      updateFormatLogoUI();
    });

    // Scorecard Builder
    ['sc-store-name', 'sc-lysdt', 'sc-tgt-qty', 'sc-ach-qty', 'sc-total-value', 'sc-vas', 'sc-cd', 'sc-acc'].forEach(function (id) {
      $(id).addEventListener('input', syncScorecard);
    });
    $('sc-tab-enter').addEventListener('click', function () {
      $('sc-tab-enter').className = 'btn btn-sm btn-outline-primary w-full border-light-primary bg-light-primary-container text-light-on-primary-container';
      $('sc-tab-design').className = 'btn btn-sm w-full text-light-on-surface-variant';
      $('sc-enter-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('sc-tab-design').addEventListener('click', function () {
      $('sc-tab-design').className = 'btn btn-sm btn-outline-primary w-full border-light-primary bg-light-primary-container text-light-on-primary-container';
      $('sc-tab-enter').className = 'btn btn-sm w-full text-light-on-surface-variant';
      $('sc-design-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    var themeClasses = {
      'royal-blue': { bg: 'bg-light-primary', ring: 'ring-light-primary' },
      'emerald': { bg: 'bg-light-success', ring: 'ring-light-success' },
      'dark-slate': { bg: 'bg-light-on-surface', ring: 'ring-light-on-surface' }
    };
    document.querySelectorAll('.sc-theme-swatch').forEach(function (swatch) {
      swatch.addEventListener('click', function () {
        var selected = swatch.getAttribute('data-theme');
        appState.scorecardTheme = selected;
        document.querySelectorAll('.sc-theme-swatch').forEach(function (s) {
          var t = s.getAttribute('data-theme');
          s.setAttribute('aria-checked', String(t === selected));
          s.classList.remove('ring-2', 'ring-offset-2', 'ring-light-primary', 'ring-light-success', 'ring-light-on-surface');
          if (t === selected) {
            s.classList.add('ring-2', 'ring-offset-2', themeClasses[t].ring);
            s.classList.remove('ring-1', 'ring-light-outline-variant');
          } else {
            s.classList.add('ring-1', 'ring-light-outline-variant');
          }
        });
        [$('sc-header-rows'), $('sc-p-ach-pct-cell'), $('sc-params-header'), $('sc-total-row')].forEach(function (el) {
          el.classList.remove('bg-light-primary', 'bg-light-success', 'bg-light-on-surface');
          el.classList.add(themeClasses[selected].bg);
        });
      });
    });
    document.querySelectorAll('.sc-layout-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var layout = chip.getAttribute('data-layout');
        appState.scorecardLayout = layout;
        document.querySelectorAll('.sc-layout-chip').forEach(function (c) {
          var active = c.getAttribute('data-layout') === layout;
          c.setAttribute('aria-checked', String(active));
          c.className = 'sc-layout-chip chip w-full' + (active ? ' chip-active' : '');
        });
        var card = $('sc-preview-card');
        card.classList.toggle('gap-sm', layout === 'executive-table');
        card.classList.toggle('p-sm', layout === 'executive-table');
        card.classList.toggle('gap-md', layout !== 'executive-table');
        card.classList.toggle('p-md', layout !== 'executive-table');
      });
    });
    $('sc-export-png-btn').addEventListener('click', function () {
      var slug = ($('sc-store-name').value.trim() || 'store').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      exportElementAsPng($('sc-preview-card'), slug + '-scorecard.png', $('sc-export-png-btn'), $('sc-export-png-label'), 'Save Report as PNG');
    });

    // Users
    $('users-list-container').addEventListener('change', async function (e) {
      var userId = e.target.getAttribute('data-role-user');
      if (!userId || !Store.isAdmin()) return;
      try {
        await Store.updateUserRole(userId, e.target.value);
        showToast('Role updated.');
      } catch (err) {
        showError(err);
        renderUsersView();
      }
    });
    $('users-list-container').addEventListener('click', async function (e) {
      var del = e.target.closest('button[data-delete-user]');
      if (!del || !Store.isAdmin()) return;
      del.disabled = true;
      try {
        await Store.deleteUser(del.getAttribute('data-delete-user'));
        showToast('Team member profile removed.');
        renderUsersView();
      } catch (err) {
        showError(err);
      } finally {
        del.disabled = false;
      }
    });
    $('refresh-data-btn').addEventListener('click', async function () {
      var btn = $('refresh-data-btn');
      btn.disabled = true;
      try {
        await Store.syncAll();
        showToast('Data refreshed.');
        renderUsersView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // --- Bootstrap ---
  async function bootstrap() {
    initLogin();
    initEvents();

    var initialRoute = parseRouteFromLocation();
    try {
      var user = await Store.initSession();
      if (user) {
        navigate(initialRoute === 'login' ? 'tasks' : initialRoute, { replace: true });
      } else {
        navigate('login', { replace: true });
      }
    } catch (err) {
      showError(err);
      navigate('login', { replace: true });
    }
  }

  bootstrap();
})();
