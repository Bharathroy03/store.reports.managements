
/* =====================================================================
   Team Operations Portal — App Controller
   (Realtime RBAC, Per-Page Access Control, Admin User CRUD, Clean URLs)
   ===================================================================== */

(function () {
  'use strict';

  var Store = window.AppStore;
  var MAX_LOGO_BYTES = 500 * 1024;
  var MAX_PHOTO_BYTES = 10 * 1024 * 1024;
  var ALLOWED_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  var ALLOWED_LOGO_EXTS = /\.(png|jpe?g|webp)$/i;
  var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function makeApiError(msg) {
    var e = new Error(msg);
    e.isSafe = true;
    return e;
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var ms = timeoutMs || 15000;
    if (typeof AbortController === 'undefined') {
      return fetch(url, options);
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    var opts = Object.assign({}, options || {}, { signal: ctrl.signal });
    return fetch(url, opts).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        throw new Error('Request timed out on slow connection. Please try again.');
      }
      throw err;
    });
  }

  var ROLE_META = {
    admin: {
      label: 'Admin',
      badgeClass: 'bg-purple-100 text-purple-800 border border-purple-200'
    },
    asm: {
      label: 'Area Sales Manager',
      badgeClass: 'bg-indigo-100 text-indigo-800 border border-indigo-200'
    },
    store_manager: {
      label: 'Store Manager',
      badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200'
    }
  };

  function getRoleMeta(role) {
    return ROLE_META[role] || ROLE_META.store_manager;
  }

  var PAGE_LABELS = [
    { key: 'reports',       label: 'Reports (View)' },
    { key: 'tasks',         label: 'Assigned Tasks' },
    { key: 'forms',         label: 'Forms Library' },
    { key: 'create-report', label: 'Create Report' },
    { key: 'report-format', label: 'Report Format' },
    { key: 'form-builder',  label: 'Form Builder' },
    { key: 'users',         label: 'Users Directory' }
  ];

  var ROUTE_META = {
    'login':         { path: '/login',          title: 'Sign In — Team Operations Portal' },
    'forms':         { path: '/forms',          title: 'Forms Library — Team Operations Portal' },
    'form-builder':  { path: '/forms/builder',  title: 'Form Builder — Team Operations Portal' },
    'tasks':         { path: '/tasks',          title: 'Assigned Tasks — Team Operations Portal' },
    'reports':       { path: '/reports',        title: 'Analytics & Reports — Team Operations Portal' },
    'report-format': { path: '/reports/format', title: 'Report Format Setup — Team Operations Portal' },
    'create-report': { path: '/reports/create', title: 'Create & Export Report — Team Operations Portal' },
    'alerts':        { path: '/alerts',         title: 'Alerts Management — Team Operations Portal' },
    'users':         { path: '/users',          title: 'Team Members — Team Operations Portal' },
    'no-access':     { path: '/no-access',      title: 'Access Restricted — Team Operations Portal' },
    'not-found':     { path: '/404',            title: 'Page Not Found (404) — Team Operations Portal' }
  };

  var PATH_TO_ROUTE = {};
  Object.keys(ROUTE_META).forEach(function (key) {
    PATH_TO_ROUTE[ROUTE_META[key].path] = key;
  });

  var appState = {
    authMode: 'signin',
    currentRoute: 'reports',
    formsSubTab: 'library',
    trackerFormId: null,
    trackerFilter: 'All',
    trackerPollTimer: null,
    respFormId: null,
    respView: 'summary',
    respData: null,
    taskFilter: 'All',
    editingForm: null,
    selectedReportFormId: null,
    selectedReportDays: 'all',
    formatDraft: null,
    lastExportBlob: null,
    lastExportFilename: 'Store-Report.png',
    lastExportStoreName: 'Store',
    scorecardTheme: 'royal-blue',
    scorecardLayout: 'clean-card',
    scorecardValues: {},
    customReportData: {},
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

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      });
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return Promise.resolve();
  }

  async function shareTaskLink(info) {
    var text = 'Hi ' + info.storeName + ', please complete "' + info.formTitle + '"' +
      (info.dueDate ? ' (Due: ' + formatDate(info.dueDate) + ')' : '') +
      ': ' + info.url;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: info.formTitle + ' — ' + info.storeName,
          text: text,
          url: info.url
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener,noreferrer');
  }

  function formatDate(isoOrDate) {
    if (!isoOrDate) return '—';
    var d = new Date(String(isoOrDate).length === 10 ? isoOrDate + 'T00:00:00' : isoOrDate);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatDateTimeNow() {
    var d = new Date();
    var formatted = new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).format(d);
    return formatted.replace(/\b(am|pm)\b/gi, function (m) { return m.toUpperCase(); });
  }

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
    document.title = meta.title;
    var canonical = $('canonical-link');
    if (canonical) canonical.setAttribute('href', getCanonicalOrigin() + meta.path);
  }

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
    var hash = window.location.hash.replace(/^#\/?/, '').trim();
    if (hash && ROUTE_META[hash]) return hash;
    var path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/index.html') return null; // use role default route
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

  function confirmActionDialog(opts) {
    var cfg = opts || {};
    return new Promise(function (resolve) {
      var backdrop = $('confirm-backdrop');
      var titleEl = $('confirm-title');
      var msgEl = $('confirm-message');
      var cancelBtn = $('confirm-cancel-btn');
      var okBtn = $('confirm-ok-btn');
      if (!backdrop || !cancelBtn || !okBtn) {
        resolve(window.confirm(cfg.message || 'Are you sure?'));
        return;
      }
      titleEl.textContent = cfg.title || 'Confirm Action';
      msgEl.textContent = cfg.message || 'Are you sure you want to proceed?';
      var useHold = !!(cfg.isDanger || cfg.holdToConfirm);
      var baseLabel = cfg.confirmText || 'Confirm';
      okBtn.className = cfg.isDanger
        ? ('btn btn-md flex-1 bg-light-error text-light-on-error hover:opacity-90' + (useHold ? ' btn-hold-confirm' : ''))
        : 'btn btn-primary btn-md flex-1';

      var holdTimer = null;
      var holdStart = 0;
      var HOLD_MS = 1000;

      function resetHold() {
        if (holdTimer) { cancelAnimationFrame(holdTimer); holdTimer = null; }
        okBtn.classList.remove('is-holding');
        var fill = okBtn.querySelector('.hold-fill');
        if (fill) fill.style.width = '0%';
      }

      function cleanup(result) {
        resetHold();
        backdrop.hidden = true;
        cancelBtn.onclick = null;
        okBtn.onclick = null;
        okBtn.onpointerdown = null;
        okBtn.onpointerup = null;
        okBtn.onpointerleave = null;
        okBtn.onpointercancel = null;
        okBtn.onkeydown = null;
        okBtn.onkeyup = null;
        backdrop.onclick = null;
        resolve(result);
      }

      if (useHold) {
        okBtn.innerHTML = '<span class="hold-fill"></span><span class="hold-label">Hold: ' + escapeHtml(baseLabel) + '</span>';
        var startHold = function (e) {
          if (e && e.type === 'keydown' && e.key !== ' ' && e.key !== 'Enter') return;
          if (e && e.type === 'keydown') e.preventDefault();
          if (holdTimer) return;
          holdStart = performance.now();
          okBtn.classList.add('is-holding');
          var tick = function (now) {
            var pct = Math.min(100, ((now - holdStart) / HOLD_MS) * 100);
            var fill = okBtn.querySelector('.hold-fill');
            if (fill) fill.style.width = pct + '%';
            if (pct >= 100) {
              cleanup(true);
              return;
            }
            holdTimer = requestAnimationFrame(tick);
          };
          holdTimer = requestAnimationFrame(tick);
        };
        okBtn.onpointerdown = startHold;
        okBtn.onpointerup = resetHold;
        okBtn.onpointerleave = resetHold;
        okBtn.onpointercancel = resetHold;
        okBtn.onkeydown = startHold;
        okBtn.onkeyup = resetHold;
      } else {
        okBtn.textContent = baseLabel;
        okBtn.onclick = function () { cleanup(true); };
      }

      cancelBtn.onclick = function () { cleanup(false); };
      backdrop.onclick = function (e) { if (e.target === backdrop) cleanup(false); };
      backdrop.hidden = false;
    });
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
    btn.classList.remove('is-squashing');
    void btn.offsetWidth;
    btn.classList.add('is-squashing');
    setTimeout(function () { btn.classList.remove('is-squashing'); }, 340);
  }

  function hideBootSkeleton() {
    var sk = $('app-boot-skeleton');
    if (sk && !sk.hidden) sk.hidden = true;
  }

  function skeletonCardsHtml(count) {
    var n = count || 3;
    var out = '';
    for (var i = 0; i < n; i++) {
      out += '<div class="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-lowest p-lg flex flex-col gap-sm">' +
        '<div class="flex justify-between items-center gap-md">' +
          '<div class="h-4 w-44 skeleton-shimmer"></div>' +
          '<div class="h-5 w-20 rounded-full skeleton-shimmer"></div>' +
        '</div>' +
        '<div class="h-3 w-2/3 skeleton-shimmer"></div>' +
        '<div class="flex gap-xs pt-xs">' +
          '<div class="h-8 w-24 rounded-lg skeleton-shimmer"></div>' +
          '<div class="h-8 w-20 rounded-lg skeleton-shimmer"></div>' +
        '</div>' +
      '</div>';
    }
    return '<div class="flex flex-col gap-md">' + out + '</div>';
  }

  function skeletonTableHtml(rows, cols) {
    var r = rows || 5;
    var c = cols || 4;
    var trs = '';
    for (var i = 0; i < r; i++) {
      var tds = '';
      for (var j = 0; j < c; j++) {
        tds += '<td class="px-md py-sm"><div class="h-3.5 ' + (j === 0 ? 'w-32' : 'w-16') + ' skeleton-shimmer"></div></td>';
      }
      trs += '<tr class="border-b border-light-outline-variant">' + tds + '</tr>';
    }
    return '<div class="table-scroll bg-light-surface-container-lowest border border-light-outline-variant rounded-lg shadow-sm">' +
      '<table class="w-full border-collapse"><tbody>' + trs + '</tbody></table>' +
    '</div>';
  }

  function handoffHtml(el, html) {
    if (!el) return;
    el.innerHTML = html;
    el.classList.remove('skeleton-handoff-enter');
    void el.offsetWidth;
    el.classList.add('skeleton-handoff-enter');
  }

  function setButtonProgress(btn, active, progressText) {
    if (!btn) return;
    if (active) {
      if (btn.dataset.origHtml == null) btn.dataset.origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.classList.add('btn-progress');
      if (progressText) btn.textContent = progressText;
    } else {
      btn.disabled = false;
      btn.classList.remove('btn-progress');
      if (btn.dataset.origHtml != null) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
    }
  }

  function syncPillGlide(containerId, activeSelector, tone) {
    var wrap = $(containerId);
    if (!wrap || wrap.hidden) return;
    var activeEl = wrap.querySelector(activeSelector);
    if (!activeEl) return;
    var ind = wrap.querySelector('.pill-glide-indicator');
    if (!ind) {
      ind = document.createElement('span');
      ind.className = 'pill-glide-indicator';
      if (tone === 'white') {
        ind.style.background = '#FFFFFF';
        ind.style.boxShadow = '0 1px 4px rgba(15, 23, 42, 0.12)';
      }
      wrap.insertBefore(ind, wrap.firstChild);
    }
    requestAnimationFrame(function () {
      var wRect = wrap.getBoundingClientRect();
      var aRect = activeEl.getBoundingClientRect();
      if (!wRect.width || !aRect.width) return;
      ind.style.width = aRect.width + 'px';
      ind.style.transform = 'translateX(' + (aRect.left - wRect.left) + 'px)';
    });
  }

  var microInteractionsBound = false;
  function initMicroInteractions() {
    if (microInteractionsBound) return;
    microInteractionsBound = true;

    // Search Expand clear & value state
    document.addEventListener('input', function (e) {
      var inp = e.target && e.target.closest ? e.target.closest('.search-expand-input') : null;
      if (inp && inp.parentElement) {
        inp.parentElement.classList.toggle('has-value', !!String(inp.value || '').trim());
      }
    });
    document.addEventListener('click', function (e) {
      var clr = e.target && e.target.closest ? e.target.closest('.search-expand-clear') : null;
      if (clr && clr.parentElement) {
        var inp = clr.parentElement.querySelector('.search-expand-input');
        if (inp) {
          inp.value = '';
          clr.parentElement.classList.remove('has-value');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.focus();
        }
      }
    });

    var isFine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!isFine || reduce) return;

    // Magnetic Button (buttons only — cards stay completely still on hover)
    var activeMag = null;
    document.addEventListener('pointermove', function (e) {
      var mag = e.target && e.target.closest ? e.target.closest('.btn-primary, .btn-magnetic') : null;
      if (activeMag && activeMag !== mag) {
        activeMag.style.transform = '';
        activeMag = null;
      }
      if (mag && !mag.disabled) {
        activeMag = mag;
        var r = mag.getBoundingClientRect();
        var dx = ((e.clientX - (r.left + r.width / 2)) / (r.width / 2 || 1)) * 4;
        var dy = ((e.clientY - (r.top + r.height / 2)) / (r.height / 2 || 1)) * 3;
        mag.style.transform = 'translate(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px)';
      }
    }, { passive: true });

    document.addEventListener('pointerleave', function () {
      if (activeMag) { activeMag.style.transform = ''; activeMag = null; }
    });
  }

  function detectImageMimeFromBytes(bytes) {
    if (!bytes || bytes.length < 12) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
        bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
      return 'image/png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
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
          if (!Store.isSafeLogoUrl(dataUrl)) return reject(new Error('Invalid image encoding.'));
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

  function triggerBlobDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename || 'Store-Report.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function buildScorecardShareCaption(storeName) {
    var fmt = Store.getReportFormat();
    var ds = (fmt && fmt.designStyle) ? fmt.designStyle : {};
    var mode = ds.shareCaptionMode || 'slot';
    var cleanStore = (storeName ? String(storeName).trim() : '') || 'Store';
    var slotLbl = appState.currentSlotLabel || (cleanStore + ' Report');

    if (mode === 'store') {
      return cleanStore + ' Report';
    }
    if (mode === 'hour') {
      try {
        var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: true }).formatToParts(new Date());
        var hr = (parts.find(function (p) { return p.type === 'hour'; }) || {}).value || '12';
        var dp = (parts.find(function (p) { return p.type === 'dayPeriod'; }) || {}).value || 'PM';
        return hr + dp.toUpperCase() + ' Report';
      } catch (_) {
        var h = new Date().getHours();
        var ampm = h >= 12 ? 'PM' : 'AM';
        var h12 = (h % 12) || 12;
        return h12 + ampm + ' Report';
      }
    }
    if (mode === 'custom') {
      var tpl = String(ds.customShareCaption || '').trim();
      if (tpl) {
        return tpl.replace(/\{store\}/gi, cleanStore).replace(/\{slot\}/gi, slotLbl);
      }
    }
    return slotLbl;
  }

  async function sharePngBlob(blob, filename, storeName) {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File !== 'function') {
      return false;
    }
    var file = new File([blob], filename || 'Store-Report.png', { type: 'image/png' });
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
      return false;
    }
    var caption = buildScorecardShareCaption(storeName);
    await navigator.share({
      files: [file],
      title: caption,
      text: caption
    });
    return true;
  }

  async function exportElementAsPng(element, filename, btnEl, labelEl, idleText, fixedWidth, onSuccess) {
    if (typeof window.html2canvas !== 'function') {
      showToast('Export tool is unavailable right now. Check your internet connection.', 'error');
      return;
    }
    var outName = filename || 'Store-Report.png';
    labelEl.textContent = 'Preparing Report...';
    btnEl.disabled = true;

    var target = element;
    var tempWrap = null;
    try {
      if (fixedWidth) {
        tempWrap = document.createElement('div');
        tempWrap.style.position = 'fixed';
        tempWrap.style.left = '-9999px';
        tempWrap.style.top = '0';
        tempWrap.style.width = fixedWidth + 'px';
        tempWrap.style.background = '#FFFFFF';
        var clone = element.cloneNode(true);
        clone.style.width = fixedWidth + 'px';
        clone.style.height = 'auto';
        clone.style.overflow = 'visible';
        var clonedBanner = clone.querySelector('#sc-card-banner');
        if (clonedBanner) {
          clonedBanner.className = 'flex flex-row items-center justify-between gap-4';
        }
        var clonedScoreWrap = clone.querySelector('#sc-card-score-wrap');
        if (clonedScoreWrap) {
          clonedScoreWrap.className = 'text-right shrink-0';
        }
        tempWrap.appendChild(clone);
        document.body.appendChild(tempWrap);
        target = clone;
      }

      var canvas = await window.html2canvas(target, {
        backgroundColor: '#FFFFFF',
        scale: 3,
        width: fixedWidth || undefined,
        windowWidth: fixedWidth || undefined,
        height: target.scrollHeight || undefined,
        scrollX: 0,
        scrollY: 0,
        useCORS: true,
        logging: false
      });

      var blob = await new Promise(function (resolve, reject) {
        canvas.toBlob(function (b) {
          if (b) resolve(b);
          else reject(new Error('Failed to create PNG blob.'));
        }, 'image/png');
      });

      appState.lastExportBlob = blob;
      appState.lastExportFilename = outName;
      appState.lastExportStoreName = getActiveScorecardStoreName();

      triggerBlobDownload(blob, outName);

      var shareBtn = $('sc-share-png-btn');
      var canFileShare = false;
      if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
        try {
          canFileShare = navigator.canShare({ files: [new File([blob], outName, { type: 'image/png' })] });
        } catch (_) {
          canFileShare = false;
        }
      }
      if (shareBtn) {
        shareBtn.hidden = !canFileShare;
      }

      var isStandalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        Boolean(window.navigator.standalone);
      var isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
      if (isStandalone && isTouchDevice && canFileShare) {
        try {
          await sharePngBlob(blob, outName, appState.lastExportStoreName);
        } catch (shareErr) {
          if (!shareErr || shareErr.name !== 'AbortError') {
            showToast('PNG downloaded. Use Share PNG to send to WhatsApp.', 'info');
          }
        }
      }

      labelEl.textContent = 'Saved PNG';
      if (typeof onSuccess === 'function') onSuccess();
    } catch (err) {
      showToast('Could not generate PNG image. Please try again.', 'error');
      labelEl.textContent = idleText;
    } finally {
      if (tempWrap && tempWrap.parentNode) tempWrap.parentNode.removeChild(tempWrap);
      btnEl.disabled = false;
      setTimeout(function () {
        labelEl.textContent = idleText;
      }, 1500);
    }
  }

  // --- Header & Dynamic Bottom Nav ---
  function configureHeader(opts) {
    $('header-title').textContent = opts.title || 'Team Operations Portal';
    $('header-subtitle').textContent = opts.subtitle || '';
    var backBtn = $('header-back-btn');
    var logo = $('header-logo');
    if (opts.backTo && Store.hasPageAccess(opts.backTo)) {
      backBtn.hidden = false;
      logo.hidden = true;
      backBtn.onclick = function () { navigate(opts.backTo); };
    } else {
      backBtn.hidden = true;
      logo.hidden = false;
    }
    $('header-actions').innerHTML = opts.actionsHtml || '';
    if (typeof opts.onBindActions === 'function') opts.onBindActions();
  }

  function updateBottomNav(route) {
    var nav = $('bottom-nav');
    var user = Store.getSessionUser();
    var isStoreMgr = !!(user && user.role === 'store_manager');
    var pendingCount = isStoreMgr ? Store.getMyPendingTasks().length : 0;
    var blockingCount = isStoreMgr ? Store.getMyBlockingPendingTasks().length : 0;
    var visibleCount = 0;

    var tasksLabel = $('nav-tasks-label');
    var reportsIcon = $('nav-reports-icon');
    var reportsLabel = $('nav-reports-label');

    document.querySelectorAll('.nav-tab').forEach(function (tab) {
      var key = tab.getAttribute('data-page-key');
      var allowed = Store.hasPageAccess(key);

      if (key === 'alerts') {
        allowed = !!(user && user.role === 'admin');
      }

      if (isStoreMgr && key === 'tasks') {
        allowed = true;
        if (tasksLabel) {
          tasksLabel.innerHTML = pendingCount > 0
            ? 'Tasks <span class="ml-0.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-bold">' + pendingCount + '</span>'
            : 'Tasks';
        }
      }

      if (isStoreMgr && key === 'reports') {
        allowed = Store.hasPageAccess('reports') || Store.hasPageAccess('create-report');
        if (reportsIcon) reportsIcon.textContent = blockingCount > 0 ? 'lock' : 'bar_chart';
        if (reportsLabel) reportsLabel.textContent = blockingCount > 0 ? 'Reports' : 'Reports';
        tab.setAttribute('href', (blockingCount === 0 && Store.hasPageAccess('create-report')) ? '/reports/create' : '/reports');
      }

      tab.hidden = !allowed;
      if (allowed) visibleCount++;
    });

    if (visibleCount === 0) {
      nav.hidden = true;
      return;
    }
    nav.hidden = false;
    nav.classList.remove('grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4', 'grid-cols-5');
    nav.classList.add('grid-cols-' + Math.min(5, visibleCount));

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
    hideBootSkeleton();
    document.querySelectorAll('.app-view').forEach(function (v) {
      var show = v.id === viewId;
      v.hidden = !show;
      if (show) {
        v.classList.remove('skeleton-handoff-enter');
        void v.offsetWidth;
        v.classList.add('skeleton-handoff-enter');
      }
    });
  }

  function pushCleanUrl(path, replace) {
    if (!window.history || typeof window.history.pushState !== 'function') return;
    if (window.location.pathname === path && !window.location.hash) return;
    try {
      if (replace) window.history.replaceState({}, '', path);
      else window.history.pushState({}, '', path);
    } catch (e) {}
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

    if (!route || route === 'login') {
      route = Store.getDefaultRoute();
    }

    if (!ROUTE_META[route]) {
      route = 'not-found';
    }

    // Task-First Workflow Gate for store_manager users (P1 mandatory tasks only)
    if (user.role === 'store_manager' && Store.getMyBlockingPendingTasks().length > 0 && (route === 'reports' || route === 'create-report')) {
      if (!opts.silent) {
        showToast('Please complete your mandatory P1 task before creating a report.', 'error');
      }
      route = 'tasks';
    }

    // Strict per-page access guard (members can ONLY view pages admin enabled!)
    if (route !== 'not-found' && route !== 'no-access' && !Store.hasPageAccess(route)) {
      var fallback = Store.getDefaultRoute();
      if (!opts.silent) {
        showToast('Access restricted by your admin.', 'error');
      }
      route = fallback;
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
    else if (route === 'alerts') renderAlertsView();
    else if (route === 'users') renderUsersView();
    else if (route === 'no-access') {
      configureHeader({
        title: 'Access Restricted',
        subtitle: user.email,
        actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
        onBindActions: function () { $('logout-header-btn').onclick = handleLogout; }
      });
    } else if (route === 'not-found') {
      configureHeader({
        title: 'Page Not Found',
        subtitle: 'Error 404',
        backTo: Store.getDefaultRoute()
      });
    }
  }

  // --- VIEW: LOGIN / SIGN UP ---
  function initLogin() {
    if (window.SUPABASE_CONFIG_ERROR) {
      $('config-error-banner').textContent = window.SUPABASE_CONFIG_ERROR;
      $('config-error-banner').hidden = false;
      $('login-submit-btn').disabled = true;
    }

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

      appState.inFlight = true;
      setButtonProgress(submitBtn, true, 'Signing In...');

      try {
        var user = await Store.login(email, pass);
        recordLoginLogNonBlocking(user, true);
        if (user && user.role === 'store_manager') {
          await Store.refreshMyPendingTasks();
        }
        showToast('Welcome back, ' + user.name + '!');
        navigate(Store.getDefaultRoute(), { replace: true });
        maybePromptPushNotifications(user);
        pollMyNotifications();
      } catch (err) {
        feedback.textContent = Store.safeErrorMessage(err);
        feedback.hidden = false;
      } finally {
        appState.inFlight = false;
        setButtonProgress(submitBtn, false);
      }
    });
  }

  function stopTrackerPolling() {
    if (appState.trackerPollTimer) {
      clearInterval(appState.trackerPollTimer);
      appState.trackerPollTimer = null;
    }
  }

  function startTrackerPolling() {
    stopTrackerPolling();
    appState.trackerPollTimer = setInterval(function () {
      if (appState.currentRoute === 'forms' && appState.formsSubTab === 'tracker' && Store.canManageTasks()) {
        refreshLiveTracker(true);
      } else {
        stopTrackerPolling();
      }
    }, 10000);
  }

  // --- VIEW: FORMS LIST / TRACKER / RESPONSES ---
  function renderFormsView() {
    var isAdmin = Store.isAdmin();
    var canManage = Store.canManageTasks();
    var forms = Store.getForms();

    configureHeader({
      title: 'Forms',
      subtitle: forms.length + (forms.length === 1 ? ' template' : ' templates'),
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () { $('logout-header-btn').onclick = handleLogout; }
    });

    $('forms-mode-switcher').hidden = !canManage;
    if (!canManage) {
      appState.formsSubTab = 'library';
    }

    document.querySelectorAll('.forms-subtab-btn').forEach(function (btn) {
      var active = btn.getAttribute('data-forms-subtab') === appState.formsSubTab;
      btn.className = 'forms-subtab-btn btn btn-sm w-full text-[12px] ' +
        (active ? 'text-white font-semibold' : 'text-light-on-surface-variant');
      if (active) btn.setAttribute('data-pill-active', '1');
      else btn.removeAttribute('data-pill-active');
    });
    syncPillGlide('forms-mode-switcher', '.forms-subtab-btn[data-pill-active="1"]');

    $('forms-library-panel').hidden = appState.formsSubTab !== 'library';
    $('forms-tracker-panel').hidden = !canManage || appState.formsSubTab !== 'tracker';
    $('forms-responses-panel').hidden = !canManage || appState.formsSubTab !== 'responses';

    if (appState.formsSubTab === 'tracker' && canManage) {
      renderFormsTrackerPanel(forms);
      startTrackerPolling();
      return;
    }
    stopTrackerPolling();

    if (appState.formsSubTab === 'responses' && canManage) {
      renderFormsResponsesPanel(forms);
      return;
    }

    $('new-form-btn').hidden = !isAdmin;
    $('forms-heading').textContent = canManage ? 'Forms Library' : 'Assigned & Available Forms';
    $('forms-subheading').textContent = isAdmin
      ? 'Build checklists, assign stores, and track responses.'
      : (canManage ? 'Preview forms and assign them to Store Managers.' : 'Fill out operational checklists assigned to your store.');

    var user = Store.getSessionUser();
    var visibleForms = canManage
      ? forms
      : forms.filter(function (f) { return !f.settings || f.settings.isActive !== false; });

    var container = $('forms-list-container');
    if (visibleForms.length === 0) {
      container.innerHTML = '<div class="p-2xl text-center rounded-lg border border-dashed border-light-outline-variant bg-light-surface-container-lowest text-body-sm text-light-on-surface-variant">' +
        (isAdmin ? 'No forms yet. Click New Form to create your first checklist.' : 'No active forms are available right now.') +
        '</div>';
      return;
    }

    container.innerHTML = visibleForms.map(function (form) {
      var qCount = (form.questions || []).length;
      var settings = form.settings || { isActive: true, allowMultiple: true, isShareable: true, deadline: '' };
      var statusBadge = settings.isActive === false
        ? '<span class="px-sm py-0.5 rounded-full bg-red-100 text-red-700 text-[11px] font-semibold">Closed</span>'
        : '<span class="px-sm py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[11px] font-semibold">Active</span>';
      var shareBadge = settings.isShareable === false
        ? '<span class="px-sm py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold">Non-Shareable</span>'
        : '<span class="px-sm py-0.5 rounded-full bg-sky-100 text-sky-700 text-[11px] font-semibold">Shareable</span>';
      var deadlineHtml = settings.deadline
        ? '<span class="text-[11px] text-light-on-surface-variant">Due ' + escapeHtml(settings.deadline.replace('T', ' ')) + '</span>'
        : '';

      var adminBtns = '';
      if (isAdmin) {
        adminBtns =
          '<button type="button" data-action="edit" data-id="' + escapeHtml(form.id) + '" class="btn btn-outline-primary btn-sm">Edit</button>' +
          '<button type="button" data-action="delete" data-id="' + escapeHtml(form.id) + '" class="btn btn-sm bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100">Archive</button>' +
          '<button type="button" data-action="hard-delete" data-id="' + escapeHtml(form.id) + '" class="btn btn-sm text-white hover:opacity-90" style="background:#DC2626;"><span class="material-symbols-outlined text-[15px]">delete_forever</span><span>Hard Delete</span></button>';
      }
      var assignBtn = canManage
        ? '<button type="button" data-action="assign" data-id="' + escapeHtml(form.id) + '" class="btn btn-secondary btn-sm">Assign</button>'
        : '';

      var alreadyDone = !canManage && settings.allowMultiple === false &&
        Store.getSubmissions().some(function (s) { return s.formId === form.id && s.submittedBy === user.id; });

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-start justify-between gap-md">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex flex-wrap items-center gap-xs">' +
                '<h3 class="text-title-md text-light-on-surface break-anywhere">' + escapeHtml(form.title) + '</h3>' +
                statusBadge +
                shareBadge +
              '</div>' +
              '<p class="text-body-sm text-light-on-surface-variant mt-xs break-anywhere">' + escapeHtml(form.subtitle) + '</p>' +
              deadlineHtml +
            '</div>' +
            '<span class="px-sm py-xs rounded-full bg-light-primary-container text-light-on-primary-container text-label-sm shrink-0 tabular-nums">' + qCount + ' Q</span>' +
          '</div>' +
          '<div class="pt-sm border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-sm">' +
            '<span class="text-label-sm text-light-on-surface-variant">Updated ' + escapeHtml(formatDate(form.updatedAt)) + '</span>' +
            '<div class="flex flex-wrap items-center gap-xs">' +
              (alreadyDone
                ? '<span class="px-sm py-xs rounded-lg bg-light-success-container text-light-on-success-container text-label-sm">Submitted</span>'
                : '<button type="button" data-action="fill" data-id="' + escapeHtml(form.id) + '" class="btn btn-primary btn-sm">Open Form</button>') +
              assignBtn +
              adminBtns +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function renderFormsTrackerPanel(forms) {
    var sel = $('tracker-form-select');
    if (!forms.length) {
      sel.innerHTML = '<option value="">No forms available</option>';
      $('tracker-list-container').innerHTML = '<div class="p-xl text-center text-body-sm text-light-on-surface-variant bg-light-surface-container-lowest rounded-lg border border-dashed border-light-outline-variant">Create a form first to track store completions.</div>';
      return;
    }
    if (!appState.trackerFormId || !forms.some(function (f) { return f.id === appState.trackerFormId; })) {
      appState.trackerFormId = forms[0].id;
    }
    sel.innerHTML = forms.map(function (f) {
      return '<option value="' + escapeHtml(f.id) + '"' + (f.id === appState.trackerFormId ? ' selected' : '') + '>' + escapeHtml(f.title) + '</option>';
    }).join('');
    document.querySelectorAll('.tracker-filter-chip').forEach(function (chip) {
      var active = chip.getAttribute('data-tracker-filter') === appState.trackerFilter;
      chip.className = 'tracker-filter-chip chip' + (active ? ' chip-active' : '');
    });
    refreshLiveTracker(false);
  }

  async function refreshLiveTracker(silent) {
    if (!appState.trackerFormId) return;
    var container = $('tracker-list-container');
    if (!silent) {
      container.innerHTML = skeletonCardsHtml(3);
    }
    try {
      var data = await Store.fetchFormTracker(appState.trackerFormId);
      $('tracker-kpi-text').textContent = 'Completed: ' + data.completed_count + ' / ' + data.total_assigned;
      $('tracker-kpi-pct').textContent = data.completion_pct + '%';
      $('tracker-kpi-bar').style.width = data.completion_pct + '%';

      var tasks = (data.tasks || []).filter(function (t) {
        if (appState.trackerFilter === 'All') return true;
        return t.status === appState.trackerFilter;
      });
      if (!tasks.length) {
        container.innerHTML = '<div class="p-xl text-center text-body-sm text-light-on-surface-variant bg-light-surface-container-lowest rounded-lg border border-dashed border-light-outline-variant">No assigned stores match this filter.</div>';
        return;
      }

      var form = Store.getFormById(appState.trackerFormId);
      var formTitle = form ? form.title : 'Form';
      var isShareable = !form || !form.settings || form.settings.isShareable !== false;
      container.innerHTML = tasks.map(function (t) {
        var isDone = t.status === 'Completed';
        var badge = isDone
          ? '<span class="px-sm py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">Completed</span>'
          : '<span class="px-sm py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">Pending</span>';
        var meta = isDone && t.completed_at
          ? 'Submitted ' + new Date(t.completed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })
          : 'Due ' + escapeHtml(formatDate(t.due_date));
        var taskUrl = (isShareable && t.public_token) ? (window.location.origin + '/t/' + t.public_token) : '';
        var reminderMsg = taskUrl
          ? ('Hi ' + t.store_name + ', please complete your assigned task "' + formTitle + '" (Due: ' + formatDate(t.due_date) + ') using your direct store link: ' + taskUrl)
          : ('Reminder: Please complete "' + formTitle + '" for ' + t.store_name + (t.due_date ? ' (Due ' + t.due_date + ')' : '') + '.');
        var waUrl = 'https://wa.me/?text=' + encodeURIComponent(reminderMsg);
        var isAdmin = Store.isAdmin();
        var linkHtml = taskUrl
          ? '<div class="text-[11px] font-mono text-light-primary truncate mt-1">' + escapeHtml(taskUrl) + '</div>'
          : (!isShareable ? '<div class="text-[11px] text-light-on-surface-variant mt-1">Non-shareable form (login required)</div>' : '');
        var actionHtml =
          (taskUrl ? '<button type="button" data-copy-task-link="' + escapeHtml(taskUrl) + '" class="btn btn-secondary btn-sm text-[12px]">Copy Link</button>' : '') +
          (taskUrl ? '<button type="button" data-share-task-link="' + escapeHtml(taskUrl) + '" data-share-store="' + escapeHtml(t.store_name) + '" data-share-form="' + escapeHtml(formTitle) + '" data-share-due="' + escapeHtml(t.due_date || '') + '" class="btn btn-secondary btn-sm text-[12px]">Share</button>' : '') +
          (isShareable ? '<a href="' + waUrl + '" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm text-[12px]">WhatsApp</a>' : '') +
          (isAdmin
            ? '<button type="button" data-tracker-hard-delete="' + escapeHtml(t.id) + '" class="btn btn-sm text-white text-[12px] hover:opacity-90" style="background:#DC2626;"><span class="material-symbols-outlined text-[14px]">delete_forever</span><span>Hard Delete</span></button>'
            : '');

        return (
          '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-md shadow-sm flex flex-wrap items-center justify-between gap-sm">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-xs flex-wrap">' +
                '<span class="text-label-lg text-light-on-surface truncate">' + escapeHtml(t.store_name) + '</span>' +
                badge +
              '</div>' +
              '<div class="text-body-sm text-light-on-surface-variant tabular-nums mt-0.5">' + escapeHtml(meta) + '</div>' +
              linkHtml +
            '</div>' +
            '<div class="flex flex-wrap items-center gap-xs shrink-0">' + actionHtml + '</div>' +
          '</article>'
        );
      }).join('');
    } catch (err) {
      if (!silent) showError(err);
    }
  }

  function openAssignStoresModal(formId) {
    if (!Store.canManageTasks()) return;
    var form = Store.getFormById(formId);
    var storeManagers = Store.getUsers().filter(function (u) { return u.role === 'store_manager'; });
    if (!form) return;
    if (!storeManagers.length) return showToast('No Store Manager accounts available.', 'error');

    var defaultDue = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    var checkboxes = storeManagers.map(function (u) {
      return '<label data-store-row="' + escapeHtml(u.name.toLowerCase()) + '" class="flex items-center gap-sm text-body-sm text-light-on-surface cursor-pointer">' +
        '<input type="checkbox" name="assigneeIds" value="' + escapeHtml(u.id) + '" class="assign-store-cb rounded border-light-outline-variant text-light-primary">' +
        '<span class="truncate">' + escapeHtml(u.name) + '</span>' +
      '</label>';
    }).join('');

    openModal('Assign: ' + form.title,
      '<form id="bulk-assign-form" class="flex flex-col gap-md">' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Due Date</span><input id="bulk-assign-due" name="dueDate" type="date" required value="' + defaultDue + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<div class="flex flex-col gap-xs">' +
          '<div class="flex flex-wrap items-center justify-between gap-xs">' +
            '<span id="assign-selected-count" class="px-sm py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container text-label-sm font-semibold tabular-nums">0 of ' + storeManagers.length + ' stores selected</span>' +
            '<button type="button" id="toggle-select-all-stores-btn" class="btn btn-secondary btn-sm">Select All / Unselect All</button>' +
          '</div>' +
          '<input id="assign-store-search" type="text" placeholder="Search store name..." class="w-full px-md py-xs rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">' +
        '</div>' +
        '<div id="assign-stores-list" class="max-h-56 overflow-y-auto flex flex-col gap-xs p-md rounded-lg bg-light-surface border border-light-outline-variant">' + checkboxes + '</div>' +
        '<div class="flex flex-col sm:flex-row gap-xs">' +
          '<button type="submit" id="bulk-assign-submit" class="btn btn-primary btn-lg flex-1">Assign Selected Stores</button>' +
          '<button type="button" id="assign-all-stores-btn" class="btn btn-secondary btn-lg shrink-0">Assign All</button>' +
        '</div>' +
      '</form>'
    );

    function syncSelectedStoreCount() {
      var checkedCount = $('assign-stores-list').querySelectorAll('.assign-store-cb:checked').length;
      $('assign-selected-count').textContent = checkedCount + ' of ' + storeManagers.length + ' stores selected';
    }

    $('assign-stores-list').addEventListener('change', syncSelectedStoreCount);

    $('assign-store-search').addEventListener('input', function (e) {
      var q = String(e.target.value || '').trim().toLowerCase();
      $('assign-stores-list').querySelectorAll('[data-store-row]').forEach(function (row) {
        var name = row.getAttribute('data-store-row') || '';
        row.hidden = q.length > 0 && name.indexOf(q) === -1;
      });
    });

    $('toggle-select-all-stores-btn').onclick = function () {
      var visibleCbs = Array.prototype.slice.call($('assign-stores-list').querySelectorAll('[data-store-row]:not([hidden]) .assign-store-cb'));
      var allChecked = visibleCbs.length > 0 && visibleCbs.every(function (cb) { return cb.checked; });
      visibleCbs.forEach(function (cb) { cb.checked = !allChecked; });
      syncSelectedStoreCount();
    };

    $('assign-all-stores-btn').onclick = async function () {
      var due = $('bulk-assign-due').value;
      if (!due) return showToast('Select a due date.', 'error');
      var ok = await confirmActionDialog({
        title: 'Assign to All Stores?',
        message: 'Assign "' + form.title + '" to all ' + storeManagers.length + ' Store Manager accounts (Due ' + due + ')?',
        confirmText: 'Assign All'
      });
      if (!ok) return;
      var btn = $('assign-all-stores-btn');
      btn.disabled = true;
      try {
        var res = await Store.assignFormTasks({ formId: form.id, assignAll: true, dueDate: due });
        closeModal();
        showToast('Assigned to all ' + (res.assigned_count || storeManagers.length) + ' stores!');
        if (appState.currentRoute === 'forms' && appState.formsSubTab === 'tracker') refreshLiveTracker(false);
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    };

    $('bulk-assign-form').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var ids = fd.getAll('assigneeIds');
      var due = String(fd.get('dueDate') || '');
      if (!ids.length) return showToast('Select at least one store.', 'error');
      var ok = await confirmActionDialog({
        title: 'Assign Selected Stores?',
        message: 'Assign "' + form.title + '" to ' + ids.length + ' selected Store Manager(s) (Due ' + due + ')?',
        confirmText: 'Assign'
      });
      if (!ok) return;
      var btn = $('bulk-assign-submit');
      btn.disabled = true;
      try {
        var res = await Store.assignFormTasks({ formId: form.id, assignAll: false, assigneeIds: ids, dueDate: due });
        closeModal();
        showToast('Assigned to ' + (res.assigned_count || ids.length) + ' store(s)!');
        if (appState.currentRoute === 'forms' && appState.formsSubTab === 'tracker') refreshLiveTracker(false);
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    };
  }

  function renderFormsResponsesPanel(forms) {
    var sel = $('resp-form-select');
    if (!forms.length) {
      sel.innerHTML = '<option value="">No forms available</option>';
      $('forms-responses-content').innerHTML = '<div class="p-xl text-center text-body-sm text-light-on-surface-variant bg-light-surface-container-lowest rounded-lg border border-dashed border-light-outline-variant">Create a form first to view responses.</div>';
      return;
    }
    if (!appState.respFormId || !forms.some(function (f) { return f.id === appState.respFormId; })) {
      appState.respFormId = forms[0].id;
    }
    sel.innerHTML = forms.map(function (f) {
      return '<option value="' + escapeHtml(f.id) + '"' + (f.id === appState.respFormId ? ' selected' : '') + '>' + escapeHtml(f.title) + '</option>';
    }).join('');
    document.querySelectorAll('.resp-view-btn').forEach(function (btn) {
      var active = btn.getAttribute('data-resp-view') === appState.respView;
      btn.className = 'resp-view-btn btn btn-sm text-[12px] ' + (active ? 'btn-secondary shadow-xs' : 'text-light-on-surface-variant');
    });
    loadFormResponsesData();
  }

  async function loadFormResponsesData() {
    if (!appState.respFormId) return;
    var container = $('forms-responses-content');
    container.innerHTML = skeletonTableHtml(5, 4);
    try {
      var filters = {
        store: ($('resp-store-filter').value || '').trim(),
        from: $('resp-from-filter').value || '',
        to: $('resp-to-filter').value || ''
      };
      var data = await Store.fetchFormResponses(appState.respFormId, filters);
      appState.respData = data;
      $('resp-count-label').textContent = (data.total || 0) + ((data.total === 1) ? ' response' : ' responses');
      renderResponsesContent();
    } catch (err) {
      showError(err);
    }
  }

  function renderResponsesContent() {
    var data = appState.respData;
    var container = $('forms-responses-content');
    if (!data || !data.responses || !data.responses.length) {
      container.innerHTML = '<div class="p-xl text-center text-body-sm text-light-on-surface-variant bg-light-surface-container-lowest rounded-lg border border-dashed border-light-outline-variant">No responses match the selected filters.</div>';
      return;
    }

    if (appState.respView === 'summary') {
      var countsByStore = {};
      data.responses.forEach(function (r) {
        var name = String(r.store_name || '').trim() || 'Unassigned';
        countsByStore[name] = (countsByStore[name] || 0) + 1;
      });
      var storeRows = Object.keys(countsByStore).sort(function (a, b) {
        return a.localeCompare(b, undefined, { sensitivity: 'base' });
      });
      var summaryRowsHtml = storeRows.map(function (storeName, idx) {
        return '<tr class="border-b border-light-outline-variant hover:bg-slate-50/60">' +
          '<td class="px-md py-sm text-body-sm text-light-on-surface-variant tabular-nums w-12">' + (idx + 1) + '</td>' +
          '<td class="px-md py-sm text-body-sm font-medium text-light-on-surface">' + escapeHtml(storeName) + '</td>' +
          '<td class="px-md py-sm text-body-sm font-semibold text-right text-light-on-surface tabular-nums">' + countsByStore[storeName] + '</td>' +
        '</tr>';
      }).join('');
      var totalRowHtml = '<tr class="bg-light-surface font-semibold">' +
        '<td class="px-md py-sm text-body-sm text-light-on-surface" colspan="2">Total (' + storeRows.length + ' ' + (storeRows.length === 1 ? 'store' : 'stores') + ')</td>' +
        '<td class="px-md py-sm text-body-sm text-right text-light-primary tabular-nums">' + data.responses.length + '</td>' +
      '</tr>';
      container.innerHTML = '<div class="table-scroll bg-light-surface-container-lowest border border-light-outline-variant rounded-lg shadow-sm">' +
        '<table class="w-full border-collapse">' +
          '<thead><tr>' +
            '<th class="px-md py-sm text-left text-label-sm font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant w-12">#</th>' +
            '<th class="px-md py-sm text-left text-label-sm font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant">Store Name</th>' +
            '<th class="px-md py-sm text-right text-label-sm font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant whitespace-nowrap">Entries</th>' +
          '</tr></thead>' +
          '<tbody>' + summaryRowsHtml + totalRowHtml + '</tbody>' +
        '</table>' +
      '</div>';
      return;
    }

    var questions = data.questions || [];
    var ths = ['Store Name', 'Submitted At', 'Status'].concat(questions.map(function (q) { return q.label; }));
    var thead = '<tr>' + ths.map(function (h) {
      return '<th class="px-md py-sm text-left text-label-sm font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant whitespace-nowrap">' + escapeHtml(h) + '</th>';
    }).join('') + '</tr>';

    var tbody = data.responses.map(function (r) {
      var cells = [
        escapeHtml(r.store_name),
        escapeHtml(r.submitted_at ? new Date(r.submitted_at).toLocaleString('en-IN') : ''),
        escapeHtml(r.task_status || 'Submitted')
      ].concat(questions.map(function (q) {
        var val = (r.answers || {})[q.id];
        if (Array.isArray(val)) return escapeHtml(val.join(', '));
        if (typeof val === 'string' && val.indexOf('data:image/') === 0) {
          return '<img src="' + val + '" alt="Photo" loading="lazy" decoding="async" class="h-10 w-10 object-cover rounded">';
        }
        return escapeHtml(val == null ? '' : String(val));
      }));
      return '<tr class="border-b border-light-outline-variant">' + cells.map(function (c) {
        return '<td class="px-md py-sm text-body-sm text-light-on-surface align-top">' + c + '</td>';
      }).join('') + '</tr>';
    }).join('');

    container.innerHTML = '<div class="table-scroll bg-light-surface-container-lowest border border-light-outline-variant rounded-lg shadow-sm">' +
      '<table class="w-full border-collapse"><thead>' + thead + '</thead><tbody>' + tbody + '</tbody></table>' +
    '</div>';
  }

  async function exportResponsesToExcel() {
    if (!appState.respFormId) return;
    var form = Store.getFormById(appState.respFormId);
    var slug = ((form && form.title) || 'Form').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Form';
    var today = new Date().toISOString().slice(0, 10);
    var filename = slug + '_' + today + '.xlsx';

    var data = appState.respData;
    if (typeof window.XLSX === 'object' && data && Array.isArray(data.responses)) {
      var questions = data.questions || [];
      var sheetRows = data.responses.map(function (r) {
        var row = {
          'Submission ID': r.submission_id || '',
          'Store Name': r.store_name || '',
          'Submitted At': r.submitted_at || '',
          'Task Status': r.task_status || 'Submitted'
        };
        questions.forEach(function (q) {
          var val = (r.answers || {})[q.id];
          if (Array.isArray(val)) row[q.label] = val.join(', ');
          else if (typeof val === 'string' && val.indexOf('data:image/') === 0) row[q.label] = '[Photo Attached]';
          else row[q.label] = val == null ? '' : String(val);
        });
        return row;
      });
      var ws = window.XLSX.utils.json_to_sheet(sheetRows);
      var wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, 'Responses');
      window.XLSX.writeFile(wb, filename);
      showToast('Exported ' + filename);
      return;
    }

    // Fallback to Flask openpyxl endpoint using Authorization header (no token in URL)
    var token = await Store.getAuthToken();
    var qs = new URLSearchParams();
    if ($('resp-store-filter').value.trim()) qs.set('store', $('resp-store-filter').value.trim());
    if ($('resp-from-filter').value) qs.set('from', $('resp-from-filter').value);
    if ($('resp-to-filter').value) qs.set('to', $('resp-to-filter').value);
    try {
      var xlRes = await fetchWithTimeout('/api/forms/' + encodeURIComponent(appState.respFormId) + '/export.xlsx?' + qs.toString(), {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 20000);
      if (!xlRes.ok) {
        var errJson = await xlRes.json().catch(function () { return {}; });
        throw makeApiError(errJson.error || 'Could not export Excel file.');
      }
      var blob = await xlRes.blob();
      var dlUrl = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = dlUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(dlUrl); }, 1000);
      showToast('Exported ' + filename);
    } catch (err) {
      showError(err);
    }
  }

  function startNewForm() {
    if (!Store.isAdmin()) return;
    appState.editingForm = {
      id: null,
      isNew: true,
      title: '',
      subtitle: '',
      settings: { isActive: true, allowMultiple: true, isShareable: true, allowDuplicates: false, primaryKeyFieldId: '', priority: 'P1', deadline: '' },
      questions: [{ id: Store.uid('q'), label: '', type: 'Short Text', options: [], hint: '', condition: null, isPrimaryKey: false, required: true }]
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
    if (!form.settings) form.settings = { isActive: true, allowMultiple: true, isShareable: true, deadline: '' };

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
          var restrictDup = $('builder-setting-restrict-dup') ? $('builder-setting-restrict-dup').getAttribute('aria-checked') === 'true' : false;
          var priorityVal = ($('builder-setting-priority') && $('builder-setting-priority').value === 'P2') ? 'P2' : 'P1';
          var pkQ = form.questions.find(function (qq) { return !!qq.isPrimaryKey; });
          form.settings = {
            isActive: $('builder-setting-active').getAttribute('aria-checked') === 'true',
            allowMultiple: $('builder-setting-multiple').getAttribute('aria-checked') === 'true',
            isShareable: $('builder-setting-shareable').getAttribute('aria-checked') === 'true',
            allowDuplicates: !restrictDup,
            primaryKeyFieldId: pkQ ? pkQ.id : '',
            priority: priorityVal,
            deadline: $('builder-setting-deadline').value || ''
          };

          if (restrictDup && !pkQ) {
            showToast('Select a Primary Key (Unique) question when Restrict Duplicate Entries is ON.', 'error');
            return;
          }

          if (!form.title || form.title.length > 120) {
            showToast('Enter a form title (1–120 characters).', 'error');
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
            if (['Dropdown', 'Multiple Choice', 'Checkboxes'].indexOf(q.type) >= 0 && (!q.options || q.options.length === 0)) {
              showToast('Question ' + (i + 1) + ' needs at least one option.', 'error');
              return;
            }
          }

          var ok = await confirmActionDialog({
            title: form.isNew ? 'Create Form?' : 'Save Form Changes?',
            message: (form.isNew ? 'Create new form "' : 'Save changes to "') + form.title + '" with ' + form.questions.length + ' question(s)?',
            confirmText: form.isNew ? 'Create Form' : 'Save Changes'
          });
          if (!ok) return;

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
    setSwitchState($('builder-setting-active'), form.settings.isActive !== false);
    setSwitchState($('builder-setting-multiple'), form.settings.allowMultiple !== false);
    setSwitchState($('builder-setting-shareable'), form.settings.isShareable !== false);
    var restrictDupOn = form.settings.allowDuplicates === false;
    if ($('builder-setting-restrict-dup')) setSwitchState($('builder-setting-restrict-dup'), restrictDupOn);
    if ($('builder-setting-priority')) $('builder-setting-priority').value = (form.settings.priority === 'P2' ? 'P2' : 'P1');
    $('builder-setting-deadline').value = form.settings.deadline || '';
    renderBuilderQuestions();
  }

  function renderBuilderQuestions() {
    var form = appState.editingForm;
    var list = $('builder-questions-list');
    var allTypes = ['Short Text', 'Paragraph', 'Number', 'Mobile Number', 'Multiple Choice', 'Checkboxes', 'Dropdown', 'Date', 'Time', 'Photo Upload'];
    var restrictDupOn = $('builder-setting-restrict-dup')
      ? $('builder-setting-restrict-dup').getAttribute('aria-checked') === 'true'
      : (form.settings && form.settings.allowDuplicates === false);

    list.innerHTML = form.questions.map(function (q, idx) {
      var isChoice = ['Dropdown', 'Multiple Choice', 'Checkboxes'].indexOf(q.type) >= 0;
      var optionsHtml = isChoice
        ? '<label class="flex flex-col gap-xs"><span class="text-label-sm text-light-on-surface-variant">Options (comma separated)</span>' +
          '<input data-q-field="options" data-q-index="' + idx + '" type="text" maxlength="500" value="' + escapeHtml((q.options || []).join(', ')) + '" placeholder="Comma-separated options" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm focus:outline-none focus:border-light-primary"></label>'
        : '<div class="px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm text-light-on-surface-variant">' +
          escapeHtml(q.type) + ' input' +
          '</div>';

      var typeOpts = allTypes.map(function (t) {
        return '<option value="' + t + '"' + (q.type === t ? ' selected' : '') + '>' + t + '</option>';
      }).join('');

      var cond = q.condition && q.condition.enabled ? q.condition : { enabled: false, questionId: '', operator: 'equals', value: '' };
      var prevQuestions = form.questions.slice(0, idx);
      var condHtml = '';
      if (idx > 0) {
        var prevOpts = prevQuestions.map(function (pq, pIdx) {
          return '<option value="' + escapeHtml(pq.id) + '"' + (cond.questionId === pq.id ? ' selected' : '') + '>Q' + (pIdx + 1) + ': ' + escapeHtml(pq.label || 'Untitled') + '</option>';
        }).join('');
        condHtml =
          '<div class="pt-sm border-t border-light-outline-variant flex flex-col gap-xs">' +
            '<label class="flex items-center gap-xs text-label-sm text-light-on-surface cursor-pointer">' +
              '<input type="checkbox" data-q-cond-toggle="' + idx + '"' + (cond.enabled ? ' checked' : '') + ' class="rounded border-light-outline-variant text-light-primary">' +
              '<span>Add Condition (Show ONLY IF previous question matches)</span>' +
            '</label>' +
            (cond.enabled
              ? '<div class="grid grid-cols-1 sm:grid-cols-3 gap-xs">' +
                  '<select data-q-cond-field="questionId" data-q-index="' + idx + '" class="px-sm py-xs rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">' + prevOpts + '</select>' +
                  '<select data-q-cond-field="operator" data-q-index="' + idx + '" class="px-sm py-xs rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">' +
                    '<option value="equals"' + (cond.operator === 'equals' ? ' selected' : '') + '>equals</option>' +
                    '<option value="not_equals"' + (cond.operator === 'not_equals' ? ' selected' : '') + '>not equals</option>' +
                    '<option value="contains"' + (cond.operator === 'contains' ? ' selected' : '') + '>contains</option>' +
                  '</select>' +
                  '<input type="text" data-q-cond-field="value" data-q-index="' + idx + '" value="' + escapeHtml(cond.value || '') + '" placeholder="Target value" class="px-sm py-xs rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">' +
                '</div>'
              : '') +
          '</div>';
      }

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-center justify-between gap-sm">' +
            '<span class="text-label-sm text-light-on-surface-variant">Question ' + (idx + 1) +
              (restrictDupOn && q.isPrimaryKey ? ' <span class="ml-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold">Primary Key</span>' : '') +
            '</span>' +
            '<div class="flex items-center gap-xs">' +
              '<button type="button" data-q-duplicate="' + idx + '" class="btn-icon" aria-label="Duplicate question" title="Duplicate"><span class="material-symbols-outlined text-title-md">content_copy</span></button>' +
              '<button type="button" data-q-move="up" data-q-index="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' class="btn-icon" aria-label="Move up"><span class="material-symbols-outlined text-title-md">arrow_upward</span></button>' +
              '<button type="button" data-q-move="down" data-q-index="' + idx + '" ' + (idx === form.questions.length - 1 ? 'disabled' : '') + ' class="btn-icon" aria-label="Move down"><span class="material-symbols-outlined text-title-md">arrow_downward</span></button>' +
            '</div>' +
          '</div>' +
          '<input data-q-field="label" data-q-index="' + idx + '" type="text" maxlength="250" value="' + escapeHtml(q.label) + '" placeholder="Enter question text" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-md focus:outline-none focus:bg-light-surface-container-lowest focus:border-light-primary">' +
          '<input data-q-field="hint" data-q-index="' + idx + '" type="text" maxlength="200" value="' + escapeHtml(q.hint || '') + '" placeholder="Helper / hint text (optional)" class="w-full px-md py-xs rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">' +
          '<label class="flex flex-col gap-xs">' +
            '<span class="text-label-sm text-light-on-surface-variant">Answer Type</span>' +
            '<select data-q-field="type" data-q-index="' + idx + '" class="w-full px-md py-sm rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-body-md">' + typeOpts + '</select>' +
          '</label>' +
          optionsHtml +
          condHtml +
          '<footer class="pt-md border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-sm">' +
            '<div class="flex flex-wrap items-center gap-md">' +
              '<div class="flex items-center gap-sm">' +
                '<span class="text-label-md text-light-on-surface">Required</span>' +
                '<button type="button" data-q-toggle="required" data-q-index="' + idx + '" role="switch" aria-checked="' + String(!!q.required) + '" aria-label="Required" class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full ' + (q.required ? 'bg-light-primary' : 'bg-light-outline-variant') + ' p-xs transition-colors cursor-pointer">' +
                  '<span class="toggle-knob inline-block h-4 w-4 ' + (q.required ? 'translate-x-5' : 'translate-x-0') + ' rounded-full bg-light-on-primary transition-transform"></span>' +
                '</button>' +
              '</div>' +
              (restrictDupOn
                ? '<button type="button" data-q-pk="' + idx + '" class="px-sm py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ' +
                    (q.isPrimaryKey ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50') + '">' +
                    (q.isPrimaryKey ? 'Primary Key &#10003;' : 'Set as Primary Key') +
                  '</button>'
                : '') +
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
    var canManageTasks = Store.canManageTasks();
    var allTasks = Store.getTasks();
    var visibleTasks = canManageTasks ? allTasks : allTasks.filter(function (t) { return t.assigneeId === user.id; });
    var filtered = (appState.taskFilter === 'All'
      ? visibleTasks
      : visibleTasks.filter(function (t) { return t.status === appState.taskFilter; })).slice().sort(function (a, b) {
      var uA = Store.getUserById(a.assigneeId);
      var uB = Store.getUserById(b.assigneeId);
      return String(uA ? uA.name : '').localeCompare(String(uB ? uB.name : ''), undefined, { sensitivity: 'base' });
    });

    configureHeader({
      title: 'Assigned Tasks',
      subtitle: visibleTasks.length + ' total · ' + visibleTasks.filter(function (t) { return t.status === 'Pending'; }).length + ' pending',
      actionsHtml: canManageTasks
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
        '<span>' + (canManageTasks ? 'No tasks yet. Assign a form to a Store Manager to get started.' : 'No tasks match this filter.') + '</span>' +
        (Store.hasPageAccess('forms') ? '<a href="/forms" data-link class="btn btn-outline-primary btn-sm">Browse Forms</a>' : '') +
        '</div>';
      return;
    }

    container.innerHTML = filtered.map(function (task) {
      var form = Store.getFormById(task.formId);
      var assignee = Store.getUserById(task.assigneeId);
      var isDone = task.status === 'Completed';
      var badgeCls = isDone ? 'bg-light-success-container text-light-on-success-container' : 'bg-light-warning-container text-light-on-warning-container';
      var dotCls = isDone ? 'bg-light-success' : 'bg-light-warning';
      var storeName = assignee ? assignee.name : 'Unassigned';
      var formTitle = form ? form.title : 'Form Unavailable';
      var priority = (task.priority === 'P2' || (form && form.settings && form.settings.priority === 'P2')) ? 'P2' : 'P1';
      var isP2 = priority === 'P2';
      var priorityBadge = isP2
        ? '<span class="inline-flex items-center px-sm py-xs rounded-full text-label-sm shrink-0 bg-sky-50 text-sky-700 border border-sky-200">P2 Optional</span>'
        : '<span class="inline-flex items-center px-sm py-xs rounded-full text-label-sm shrink-0 bg-rose-50 text-rose-700 border border-rose-200">P1 Mandatory</span>';
      var isShareable = !form || !form.settings || form.settings.isShareable !== false;
      var taskUrl = (isShareable && task.publicToken) ? (window.location.origin + '/t/' + task.publicToken) : '';
      var shareText = taskUrl
        ? ('Hi ' + storeName + ', please complete your assigned task "' + formTitle + '" (Due: ' + formatDate(task.dueDate) + ') using your direct store link: ' + taskUrl)
        : ('Reminder: Please complete "' + formTitle + '" for ' + storeName + ' (Due: ' + formatDate(task.dueDate) + ').');
      var waUrl = 'https://wa.me/?text=' + encodeURIComponent(shareText);

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-lg sm:p-xl shadow-sm flex flex-col gap-md">' +
          '<div class="flex items-start justify-between gap-md">' +
            '<h2 class="text-title-md text-light-on-surface break-anywhere min-w-0 flex-1">' + escapeHtml(formTitle) + '</h2>' +
            '<div class="flex items-center gap-xs shrink-0">' +
              priorityBadge +
              '<span class="inline-flex items-center gap-xs px-sm py-xs rounded-full text-label-sm shrink-0 ' + badgeCls + '">' +
                '<span class="w-1.5 h-1.5 rounded-full ' + dotCls + '"></span>' +
                '<span>' + escapeHtml(task.status) + '</span>' +
              '</span>' +
            '</div>' +
          '</div>' +
          '<div class="flex flex-wrap items-center justify-between gap-sm pt-sm border-t border-light-outline-variant">' +
            '<div class="flex items-center gap-sm min-w-0">' +
              '<div class="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center shrink-0 text-label-sm font-semibold">' + escapeHtml(assignee ? assignee.initials : '??') + '</div>' +
              '<div class="flex flex-col min-w-0">' +
                '<span class="text-body-sm text-light-on-surface truncate">' + escapeHtml(storeName) + '</span>' +
                '<span class="text-label-sm text-light-on-surface-variant tabular-nums">Due ' + escapeHtml(formatDate(task.dueDate)) + '</span>' +
                (taskUrl ? '<span class="text-[11px] font-mono text-light-primary truncate">' + escapeHtml(taskUrl) + '</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="flex flex-wrap items-center gap-xs shrink-0">' +
              '<button type="button" data-open-task="' + escapeHtml(task.id) + '" class="btn btn-outline-primary btn-sm">' + (isDone ? 'Fill Again' : 'Complete Task') + '</button>' +
              (taskUrl ? '<button type="button" data-copy-task-link="' + escapeHtml(taskUrl) + '" class="btn btn-secondary btn-sm">Copy Link</button>' : '') +
              (taskUrl ? '<button type="button" data-share-task-link="' + escapeHtml(taskUrl) + '" data-share-store="' + escapeHtml(storeName) + '" data-share-form="' + escapeHtml(formTitle) + '" data-share-due="' + escapeHtml(task.dueDate || '') + '" class="btn btn-secondary btn-sm">Share</button>' : '') +
              (canManageTasks && isShareable ? '<a href="' + waUrl + '" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">WhatsApp</a>' : '') +
              (canManageTasks ? '<button type="button" data-delete-task="' + escapeHtml(task.id) + '" aria-label="Delete task" class="btn btn-sm bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100">Archive</button>' : '') +
              (Store.isAdmin() ? '<button type="button" data-hard-delete-task="' + escapeHtml(task.id) + '" class="btn btn-sm text-white hover:opacity-90" style="background:#DC2626;"><span class="material-symbols-outlined text-[15px]">delete_forever</span><span>Hard Delete</span></button>' : '') +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function openAssignTaskModal() {
    if (!Store.canManageTasks()) return;
    var forms = Store.getForms();
    var storeManagers = Store.getUsers().filter(function (u) { return u.role === 'store_manager'; });
    if (forms.length === 0) return showToast('Create a form first before assigning a task.', 'error');
    if (storeManagers.length === 0) return showToast('No Store Manager accounts available to assign.', 'error');

    var formOpts = forms.map(function (f) { return '<option value="' + escapeHtml(f.id) + '">' + escapeHtml(f.title) + '</option>'; }).join('');
    var userOpts = '<option value="__ALL__">All Store Managers (' + storeManagers.length + ' stores)</option>' +
      storeManagers.map(function (u) { return '<option value="' + escapeHtml(u.id) + '">' + escapeHtml(u.name) + '</option>'; }).join('');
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
      var assigneeId = String(fd.get('assigneeId') || '');
      var isAll = assigneeId === '__ALL__';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return showToast('Please select a valid due date.', 'error');
      var ok = await confirmActionDialog({
        title: isAll ? 'Assign to All Stores?' : 'Assign New Task?',
        message: isAll
          ? ('Assign this form task to all ' + storeManagers.length + ' Store Managers (Due ' + dueDate + ')?')
          : ('Assign this form task (Due ' + dueDate + ')?'),
        confirmText: isAll ? 'Assign to All' : 'Assign Task'
      });
      if (!ok) return;
      var btn = $('assign-task-submit');
      btn.disabled = true;
      try {
        var res = await Store.assignFormTasks({
          formId: fd.get('formId'),
          assignAll: isAll,
          assigneeIds: isAll ? [] : [assigneeId],
          dueDate: dueDate
        });
        closeModal();
        showToast(isAll ? ('Assigned to ' + (res.assigned_count || storeManagers.length) + ' store(s)!') : 'Task assigned!');
        renderTasksView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    };
  }

  function compressPhotoToBase64(file) {
    return new Promise(function (resolve, reject) {
      if (!file || ALLOWED_LOGO_TYPES.indexOf(file.type) === -1) {
        return reject(new Error('Please upload a PNG, JPG, or WebP image.'));
      }
      if (file.size > MAX_PHOTO_BYTES) {
        return reject(new Error('Photo is too large (max 10 MB before compression).'));
      }
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var maxSide = 900;
          var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          var w = Math.max(1, Math.round(img.width * scale));
          var h = Math.max(1, Math.round(img.height * scale));
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.72));
        };
        img.onerror = function () { reject(new Error('Could not process image file.')); };
        img.src = reader.result;
      };
      reader.onerror = function () { reject(new Error('Could not read image file.')); };
      reader.readAsDataURL(file);
    });
  }

  function isQuestionVisible(q, draftAnswers) {
    if (!q.condition || !q.condition.enabled || !q.condition.questionId) return true;
    var raw = draftAnswers[q.condition.questionId];
    var actual = Array.isArray(raw) ? raw.join(', ') : String(raw || '');
    var target = String(q.condition.value || '');
    var aLow = actual.trim().toLowerCase();
    var tLow = target.trim().toLowerCase();
    if (q.condition.operator === 'not_equals') return aLow !== tLow;
    if (q.condition.operator === 'contains') return aLow.indexOf(tLow) !== -1;
    return aLow === tLow;
  }

  function openFillFormModal(formId, taskId) {
    var form = Store.getFormById(formId);
    if (!form) return showToast('This form is no longer available.', 'error');
    var settings = form.settings || { isActive: true, allowMultiple: true, deadline: '' };
    if (settings.isActive === false) {
      return showToast('This form is currently closed.', 'error');
    }
    if (settings.deadline && new Date(settings.deadline).getTime() < Date.now()) {
      return showToast('The submission deadline for this form has passed.', 'error');
    }

    var user = Store.getSessionUser();
    var draftKey = 'top_form_draft_' + (user ? user.id : 'anon') + '_' + form.id;
    var draft = {};
    try { draft = JSON.parse(localStorage.getItem(draftKey) || '{}') || {}; } catch (_) { draft = {}; }

    var fieldsHtml = (form.questions || []).map(function (q) {
      var reqMark = q.required ? ' <span class="text-light-error">*</span>' : '';
      var hintHtml = q.hint ? '<span class="text-[11px] text-light-on-surface-variant">' + escapeHtml(q.hint) + '</span>' : '';
      var savedVal = draft[q.id];
      var control = '';
      if (q.type === 'Dropdown') {
        var opts = (q.options || []).map(function (o) {
          return '<option value="' + escapeHtml(o) + '"' + (savedVal === o ? ' selected' : '') + '>' + escapeHtml(o) + '</option>';
        }).join('');
        control = '<select data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"><option value="">Select an option...</option>' + opts + '</select>';
      } else if (q.type === 'Multiple Choice') {
        control = '<div class="flex flex-col gap-xs">' + (q.options || []).map(function (o) {
          return '<label class="flex items-center gap-sm text-body-sm cursor-pointer"><input type="radio" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(o) + '"' + (savedVal === o ? ' checked' : '') + ' class="text-light-primary"><span>' + escapeHtml(o) + '</span></label>';
        }).join('') + '</div>';
      } else if (q.type === 'Checkboxes') {
        var savedArr = Array.isArray(savedVal) ? savedVal : [];
        control = '<div class="flex flex-col gap-xs">' + (q.options || []).map(function (o) {
          return '<label class="flex items-center gap-sm text-body-sm cursor-pointer"><input type="checkbox" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(o) + '"' + (savedArr.indexOf(o) !== -1 ? ' checked' : '') + ' class="rounded text-light-primary"><span>' + escapeHtml(o) + '</span></label>';
        }).join('') + '</div>';
      } else if (q.type === 'Paragraph') {
        control = '<textarea rows="3" maxlength="2000" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" placeholder="Your answer..." class="w-full px-md py-sm rounded-lg border border-light-outline-variant resize-y">' + escapeHtml(savedVal || '') + '</textarea>';
      } else if (q.type === 'Number') {
        control = '<input type="number" step="any" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(savedVal || '') + '" placeholder="0" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono tabular-nums">';
      } else if (q.type === 'Mobile Number') {
        var mobDigits = String(savedVal || '').replace(/\D/g, '').slice(0, 10);
        control = '<input type="tel" inputmode="numeric" maxlength="10" pattern="[0-9]{10}" data-mobile-q="' + escapeHtml(q.id) + '" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(mobDigits) + '" placeholder="10-digit mobile number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono tabular-nums">' +
          '<span data-mobile-count="' + escapeHtml(q.id) + '" class="text-[11px] text-light-on-surface-variant tabular-nums">' + mobDigits.length + ' / 10 digits</span>';
      } else if (q.type === 'Date') {
        control = '<input type="date" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(savedVal || '') + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
      } else if (q.type === 'Time') {
        control = '<input type="time" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(savedVal || '') + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
      } else if (q.type === 'Photo Upload') {
        control = '<input type="file" accept="image/*" data-photo-q="' + escapeHtml(q.id) + '" class="w-full text-body-sm">' +
          '<img data-photo-preview="' + escapeHtml(q.id) + '"' + (savedVal ? ' src="' + savedVal + '"' : ' hidden') + ' alt="Uploaded preview" loading="lazy" decoding="async" class="mt-xs h-24 w-24 object-cover rounded-lg border border-light-outline-variant">';
      } else {
        control = '<input type="text" maxlength="1000" data-ans-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(savedVal || '') + '" placeholder="Your answer..." class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
      }
      return '<div data-q-wrap="' + escapeHtml(q.id) + '" class="flex flex-col gap-xs"><span class="text-label-md text-light-on-surface break-anywhere">' + escapeHtml(q.label) + reqMark + '</span>' + hintHtml + control + '</div>';
    }).join('');

    openModal(form.title,
      '<div class="flex flex-col gap-xs">' +
        '<p class="text-body-sm text-light-on-surface-variant break-anywhere">' + escapeHtml(form.subtitle) + '</p>' +
        '<div class="flex items-center justify-between text-[11px] text-light-on-surface-variant">' +
          '<span id="fill-progress-text">0 answered</span>' +
          '<span>Draft auto-saved</span>' +
        '</div>' +
        '<div class="w-full h-1.5 rounded-full bg-light-surface overflow-hidden"><div id="fill-progress-bar" class="h-full bg-light-primary transition-all" style="width:0%;"></div></div>' +
      '</div>' +
      '<form id="fill-form-submit" class="flex flex-col gap-md" novalidate>' +
        '<div id="fill-dup-banner" hidden class="p-sm rounded-xl bg-red-50 border border-red-300 text-red-800 text-body-sm font-semibold"></div>' +
        fieldsHtml +
        '<button type="submit" id="fill-submit-btn" class="btn btn-primary btn-lg btn-block">Submit Response</button>' +
      '</form>'
    );

    function syncDraftAndConditions() {
      var formEl = $('fill-form-submit');
      if (!formEl) return;
      var fd = new FormData(formEl);
      (form.questions || []).forEach(function (q) {
        if (q.type === 'Photo Upload') return;
        if (q.type === 'Checkboxes') {
          draft[q.id] = fd.getAll(q.id);
        } else {
          draft[q.id] = String(fd.get(q.id) || '').trim();
        }
      });
      try { localStorage.setItem(draftKey, JSON.stringify(draft)); } catch (_) {}

      var visibleCount = 0;
      var answeredCount = 0;
      (form.questions || []).forEach(function (q) {
        var wrap = formEl.querySelector('[data-q-wrap="' + q.id + '"]');
        var visible = isQuestionVisible(q, draft);
        if (wrap) wrap.hidden = !visible;
        if (visible) {
          visibleCount++;
          var v = draft[q.id];
          if ((Array.isArray(v) && v.length > 0) || (!Array.isArray(v) && String(v || '').trim().length > 0)) {
            answeredCount++;
          }
        }
      });
      var pct = visibleCount > 0 ? Math.round((answeredCount / visibleCount) * 100) : 0;
      if ($('fill-progress-text')) $('fill-progress-text').textContent = answeredCount + ' of ' + visibleCount + ' answered';
      if ($('fill-progress-bar')) $('fill-progress-bar').style.width = pct + '%';
    }

    $('fill-form-submit').addEventListener('input', function (e) {
      var mobQ = e.target.getAttribute('data-mobile-q');
      if (mobQ) {
        var cleanMob = String(e.target.value || '').replace(/\D/g, '').slice(0, 10);
        if (e.target.value !== cleanMob) e.target.value = cleanMob;
        var cntEl = $('fill-form-submit').querySelector('[data-mobile-count="' + mobQ + '"]');
        if (cntEl) cntEl.textContent = cleanMob.length + ' / 10 digits';
      }
      syncDraftAndConditions();
    });
    $('fill-form-submit').addEventListener('change', async function (e) {
      var photoQ = e.target.getAttribute('data-photo-q');
      if (photoQ && e.target.files && e.target.files[0]) {
        try {
          var b64 = await compressPhotoToBase64(e.target.files[0]);
          draft[photoQ] = b64;
          var img = $('fill-form-submit').querySelector('[data-photo-preview="' + photoQ + '"]');
          if (img) { img.src = b64; img.hidden = false; }
        } catch (_) {
          showToast('Could not process photo.', 'error');
        }
      }
      syncDraftAndConditions();
    });
    syncDraftAndConditions();

    $('fill-form-submit').onsubmit = async function (e) {
      e.preventDefault();
      syncDraftAndConditions();
      var answers = {};
      for (var i = 0; i < (form.questions || []).length; i++) {
        var q = form.questions[i];
        if (!isQuestionVisible(q, draft)) continue;
        var val = draft[q.id];
        var isEmpty = Array.isArray(val) ? val.length === 0 : !String(val || '').trim();
        if (q.required && isEmpty) return showToast('Please answer: ' + q.label, 'error');
        if (!isEmpty && q.type === 'Number' && !Number.isFinite(Number(val))) return showToast('Enter a valid number for: ' + q.label, 'error');
        if (!isEmpty && q.type === 'Mobile Number' && !/^\d{10}$/.test(String(val))) return showToast('Enter a valid 10-digit mobile number for: ' + q.label, 'error');
        answers[q.id] = val;
      }
      var ok = await confirmActionDialog({
        title: 'Submit Form Response?',
        message: 'Submit your answers for "' + form.title + '"?',
        confirmText: 'Submit'
      });
      if (!ok) return;
      var btn = $('fill-submit-btn');
      var dupBanner = $('fill-dup-banner');
      if (dupBanner) { dupBanner.hidden = true; dupBanner.textContent = ''; }
      $('fill-form-submit').querySelectorAll('.border-red-500').forEach(function (el) {
        el.classList.remove('border-red-500', 'bg-red-50');
      });
      btn.disabled = true;
      btn.classList.add('btn-progress');
      btn.textContent = 'Submitting...';
      try {
        await Store.submitForm({ formId: form.id, taskId: taskId || null, submittedBy: user.id, answers: answers });
        try { localStorage.removeItem(draftKey); } catch (_) {}
        closeModal();
        if (user && user.role === 'store_manager') {
          var blockingRemaining = Store.getMyBlockingPendingTasks().length;
          if (blockingRemaining === 0) {
            updateBottomNav('create-report');
            showToast('Task Completed! Opening Create Report...');
            navigate('create-report', { replace: true });
            return;
          }
          updateBottomNav('tasks');
          showToast('Task Completed! ' + blockingRemaining + ' mandatory P1 task(s) remaining.');
          if (appState.currentRoute === 'tasks') renderTasksView();
          return;
        }
        showToast(taskId ? 'Response saved & task completed!' : 'Response saved!');
        if (appState.currentRoute === 'tasks') renderTasksView();
        if (appState.currentRoute === 'reports') renderReportsView();
        if (appState.currentRoute === 'forms') renderFormsView();
      } catch (err) {
        if (err && (err.status === 409 || err.code === '409' || err.primaryKeyFieldId)) {
          if (dupBanner) {
            dupBanner.textContent = err.message;
            dupBanner.hidden = false;
          }
          if (err.primaryKeyFieldId) {
            var pkEl = $('fill-form-submit').querySelector('[name="' + err.primaryKeyFieldId + '"]');
            if (pkEl) {
              pkEl.classList.add('border-red-500', 'bg-red-50');
              pkEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }
        }
        showError(err);
      } finally {
        btn.disabled = false;
        btn.classList.remove('btn-progress');
        btn.textContent = 'Submit Response';
      }
    };
  }

  var reportsSubTab = 'tracker';

  function setReportsSubTab(tabKey) {
    reportsSubTab = tabKey === 'analytics' ? 'analytics' : 'tracker';
    var canManage = Store.canManageTasks();
    if ($('reports-subtabs')) {
      $('reports-subtabs').hidden = !canManage;
      $('reports-subtabs').querySelectorAll('[data-rep-tab]').forEach(function (btn) {
        var active = btn.getAttribute('data-rep-tab') === reportsSubTab;
        btn.className = active
          ? 'py-2 px-3 rounded-lg text-[13px] font-semibold text-slate-900 transition-all cursor-pointer'
          : 'py-2 px-3 rounded-lg text-[13px] font-semibold text-slate-600 hover:text-slate-900 transition-all cursor-pointer';
        if (active) btn.setAttribute('data-pill-active', '1');
        else btn.removeAttribute('data-pill-active');
      });
      syncPillGlide('reports-subtabs', '[data-rep-tab][data-pill-active="1"]', 'white');
    }
    if (!canManage) {
      if ($('slot-export-tracker-section')) $('slot-export-tracker-section').hidden = true;
      if ($('reports-analytics-pane')) $('reports-analytics-pane').hidden = false;
      return;
    }
    if ($('slot-export-tracker-section')) $('slot-export-tracker-section').hidden = reportsSubTab !== 'tracker';
    if ($('reports-analytics-pane')) $('reports-analytics-pane').hidden = reportsSubTab !== 'analytics';
  }

  // --- VIEW: REPORTS (Visible to Members by default; edit/create buttons hidden unless permitted!) ---
  function renderReportsView() {
    var forms = Store.getForms();
    var canFormat = Store.hasPageAccess('report-format');
    var canCreate = Store.hasPageAccess('create-report');

    $('reports-format-link').hidden = !canFormat;
    $('reports-create-link').hidden = !canCreate;
    $('reports-admin-actions').hidden = !canFormat && !canCreate;
    $('reports-admin-actions').classList.toggle('grid-cols-2', canFormat && canCreate);
    $('reports-admin-actions').classList.toggle('grid-cols-1', !(canFormat && canCreate));

    if (!appState.selectedReportFormId || !Store.getFormById(appState.selectedReportFormId)) {
      appState.selectedReportFormId = forms[0] ? forms[0].id : null;
    }

    var canManage = Store.canManageTasks();
    setReportsSubTab(reportsSubTab);
    if (canManage) {
      if ($('slot-tracker-date') && !$('slot-tracker-date').value) {
        $('slot-tracker-date').value = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      }
      loadSlotExportTracker();
    }

    var isAdmin = Store.isAdmin();
    configureHeader({
      title: 'Reports',
      subtitle: isAdmin ? 'Admin Analytics' : 'Team Reports',
      actionsHtml:
        '<button id="rep-download-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">download</span><span id="rep-download-label">PNG</span></button>' +
        '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () {
        $('logout-header-btn').onclick = handleLogout;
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
  async function loadSlotExportTracker() {
    var matrixEl = $('slot-tracker-matrix');
    if (!matrixEl || !Store.canManageTasks()) return;
    var dateVal = ($('slot-tracker-date') && $('slot-tracker-date').value) || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    var cacheKey = 'sc_tracker_cache_' + dateVal;
    var hadCache = false;
    try {
      var rawCached = localStorage.getItem(cacheKey);
      if (rawCached) {
        var parsedCache = JSON.parse(rawCached);
        if (parsedCache && Array.isArray(parsedCache.stores)) {
          appState.slotTrackerData = parsedCache;
          renderSlotTrackerMatrix(parsedCache);
          hadCache = true;
        }
      }
    } catch (_) {}
    if (!hadCache) {
      matrixEl.innerHTML = skeletonTableHtml(6, 6);
    }
    try {
      var token = await Store.getAuthToken();
      var res = await fetchWithTimeout('/api/scorecard/tracker?date=' + encodeURIComponent(dateVal), {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 15000);
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load slot tracker.');
      appState.slotTrackerData = data;
      try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch (_) {}
      renderSlotTrackerMatrix(data);
    } catch (err) {
      if (!hadCache) {
        matrixEl.innerHTML = '<div class="p-md text-center text-body-sm text-light-error">' + escapeHtml(err.message || 'Could not load slot tracker.') + '</div>';
      }
    }
  }

  function renderSlotBadge(cell) {
    if (!cell || cell.status === 'upcoming') {
      return '<span class="inline-block px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-medium whitespace-nowrap">Upcoming</span>';
    }
    if (cell.status === 'completed') {
      return '<span class="inline-block px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold whitespace-nowrap tabular-nums">&#10003; ' + escapeHtml(cell.time || 'Done') + '</span>';
    }
    if (cell.status === 'due') {
      return '<span class="inline-block px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-semibold whitespace-nowrap">Due Now</span>';
    }
    return '<span class="inline-block px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-semibold whitespace-nowrap">Missed</span>';
  }

  function renderSlotTrackerMatrix(data) {
    var matrixEl = $('slot-tracker-matrix');
    var stores = (data && data.stores) || [];
    var slots = (data && data.slots) || [];
    if (!stores.length) {
      matrixEl.innerHTML = '<div class="p-md text-center text-body-sm text-light-on-surface-variant">No Store Manager accounts found.</div>';
      return;
    }

    if (!slots.length) {
      matrixEl.innerHTML = '<div class="p-lg text-center text-body-sm text-light-on-surface-variant">No scorecard slots configured yet. Admin can add slots in the <strong>Alerts</strong> tab.</div>';
      return;
    }

    var targetSlot = (data && data.target_slot) || slots[0];
    var enabledCount = stores.filter(function (s) { return !!s.push_enabled; }).length;
    var summaryBar = '<div class="flex flex-wrap items-center justify-between gap-xs px-2.5 py-1.5 mb-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px]">' +
      '<span class="font-medium text-slate-700">Target: <strong class="text-blue-700">' + escapeHtml(targetSlot.label) + '</strong> &bull; Alerts: <strong class="text-slate-900 tabular-nums">' + enabledCount + '/' + stores.length + '</strong></span>' +
      '<span class="text-slate-500">Nudge targets active slot</span>' +
    '</div>';

    var ths = '<th class="sticky left-0 z-10 bg-light-surface px-2 py-1.5 text-left text-[11px] font-semibold text-light-on-surface border-b border-light-outline-variant whitespace-nowrap">Store Name</th>' +
      '<th class="px-1.5 py-1.5 text-center text-[10.5px] font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant whitespace-nowrap">Alerts</th>' +
      slots.map(function (s) {
        return '<th class="px-1.5 py-1.5 text-center text-[10.5px] font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant whitespace-nowrap">' + escapeHtml(s.label) + '</th>';
      }).join('') +
      '<th class="px-1.5 py-1.5 text-center text-[10.5px] font-semibold text-light-on-surface bg-light-surface border-b border-light-outline-variant whitespace-nowrap">Nudge</th>';

    var rowsHtml = stores.map(function (st) {
      var alertBadge = st.push_enabled
        ? '<span class="inline-block px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold whitespace-nowrap">On' + (st.push_devices > 1 ? ' (' + st.push_devices + ')' : '') + '</span>'
        : '<span class="inline-block px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-medium whitespace-nowrap">Off</span>';
      var cellsHtml = slots.map(function (s) {
        return '<td class="px-1.5 py-1.5 text-center border-b border-light-outline-variant">' + renderSlotBadge((st.slots || {})[s.id]) + '</td>';
      }).join('');

      var slotLabel = targetSlot.label || targetSlot.start_display || '';
      var isTargetDone = st.target_slot_status === 'completed';
      var cleanPhone = st.whatsapp_number || '';
      var nudgeMsg = 'Hi *' + st.store_name + '*\n\nyour Store *' + slotLabel + '* is still pending.\nPlease Share the Report Fast...';
      var nudgeBtn = '';
      if (isTargetDone) {
        nudgeBtn = '<span class="inline-block px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold whitespace-nowrap">Done &#10003;</span>';
      } else if (cleanPhone) {
        nudgeBtn = '<a href="https://wa.me/' + encodeURIComponent(cleanPhone) + '?text=' + encodeURIComponent(nudgeMsg) + '" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-semibold whitespace-nowrap transition-colors">WhatsApp</a>';
      } else {
        nudgeBtn = '<button type="button" data-add-wa-store="' + escapeHtml(st.store_id) + '" data-add-wa-name="' + escapeHtml(st.store_name) + '" class="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold whitespace-nowrap">+ WA</button>';
      }

      return '<tr>' +
        '<td class="sticky left-0 z-10 bg-light-surface-container-lowest px-2 py-1.5 text-[12px] font-medium text-light-on-surface border-b border-light-outline-variant max-w-[140px] sm:max-w-[175px] truncate">' + escapeHtml(st.store_name) + '</td>' +
        '<td class="px-1.5 py-1.5 text-center border-b border-light-outline-variant">' + alertBadge + '</td>' +
        cellsHtml +
        '<td class="px-1.5 py-1.5 text-center border-b border-light-outline-variant">' + nudgeBtn + '</td>' +
      '</tr>';
    }).join('');

    matrixEl.innerHTML = summaryBar + '<table class="w-full border-collapse"><thead><tr>' + ths + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>';

    matrixEl.querySelectorAll('[data-add-wa-store]').forEach(function (btn) {
      btn.onclick = function () {
        openInlineWhatsAppModal(btn.getAttribute('data-add-wa-store'), btn.getAttribute('data-add-wa-name'));
      };
    });
  }

  function openInlineWhatsAppModal(storeId, storeName) {
    openModal('Set Manager WhatsApp',
      '<form id="inline-wa-form" class="flex flex-col gap-md">' +
        '<div class="text-body-sm text-light-on-surface-variant">Store: <strong>' + escapeHtml(storeName || 'Store') + '</strong></div>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Manager WhatsApp Number (10-digit or with 91)</span><input name="phone" type="tel" required maxlength="15" placeholder="WhatsApp number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant tabular-nums"></label>' +
        '<button type="submit" id="inline-wa-save-btn" class="btn btn-primary btn-lg btn-block">Save WhatsApp Number</button>' +
      '</form>'
    );
    $('inline-wa-form').onsubmit = async function (e) {
      e.preventDefault();
      var phone = new FormData(e.target).get('phone');
      var btn = $('inline-wa-save-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        var token = await Store.getAuthToken();
        var res = await fetchWithTimeout('/api/scorecard/store-whatsapp', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
          body: JSON.stringify({ store_id: storeId, whatsapp_number: phone })
        }, 10000);
        var d = await res.json().catch(function () { return {}; });
        if (!res.ok) throw makeApiError(d.error || 'Could not save WhatsApp number.');
        closeModal();
        showToast('WhatsApp number saved!');
        loadSlotExportTracker();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save WhatsApp Number';
      }
    };
  }

  function renderTrackerExportBadge(cell) {
    var base = 'display:inline-block;padding:4px 10px;border-radius:9999px;font-size:11px;font-weight:700;line-height:1.2;white-space:nowrap;font-variant-numeric:tabular-nums;';
    if (!cell || cell.status === 'upcoming') {
      return '<span style="color:#64748B;font-size:13px;font-weight:600;">&#8212;</span>';
    }
    if (cell.status === 'completed') {
      return '<span style="' + base + 'background:#DCFCE7;color:#166534;border:1px solid #BBF7D0;">&#10003; ' + escapeHtml(cell.time || 'Done') + '</span>';
    }
    if (cell.status === 'due') {
      return '<span style="' + base + 'background:#FEF3C7;color:#92400E;border:1px solid #FDE68A;">Due Now</span>';
    }
    return '<span style="' + base + 'background:#FEE2E2;color:#B91C1C;border:1px solid #FECACA;">Missed</span>';
  }

  async function exportSlotTrackerPng() {
    var data = appState.slotTrackerData;
    if (!data || !Array.isArray(data.stores) || !data.stores.length) {
      return showToast('No tracker data to export.', 'error');
    }
    if (typeof window.html2canvas !== 'function') {
      return showToast('Export tool is unavailable right now. Check your internet connection.', 'error');
    }

    var btnEl = $('slot-tracker-png-btn');
    var labelEl = $('slot-tracker-png-label');
    if (btnEl) { btnEl.disabled = true; btnEl.classList.add('btn-progress'); }
    if (labelEl) labelEl.textContent = 'Generating PNG...';

    var wrap = document.createElement('div');
    try {
      var stores = data.stores || [];
      var slots = data.slots || [];
      if (!slots.length) {
        if (btnEl) { btnEl.disabled = false; btnEl.classList.remove('btn-progress'); }
        if (labelEl) labelEl.textContent = 'Save Tracker as PNG';
        return showToast('No scorecard slots configured to export.', 'error');
      }
      var totalStores = stores.length;
      var dateLabel = data.date || ($('slot-tracker-date') && $('slot-tracker-date').value) || '';
      var nowStr = new Date().toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      });

      var summaryHtml = slots.map(function (s) {
        var doneCnt = stores.filter(function (st) {
          var c = (st.slots || {})[s.id];
          return c && c.status === 'completed';
        }).length;
        var timeRange = (s.start_display && s.end_display) ? (s.start_display + ' – ' + s.end_display) : '';
        return '<div style="flex:1;min-width:0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:10px 12px;text-align:center;">' +
          '<div style="font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:0.04em;">' + escapeHtml(s.label) + '</div>' +
          (timeRange ? '<div style="font-size:10px;color:#64748B;margin-top:2px;">' + escapeHtml(timeRange) + '</div>' : '') +
          '<div style="font-size:18px;font-weight:800;color:#0F172A;margin-top:4px;font-variant-numeric:tabular-nums;">' + doneCnt + ' / ' + totalStores + '</div>' +
        '</div>';
      }).join('');

      var colW = Math.max(10, Math.floor(75 / slots.length)) + '%';
      var theadCells = '<th style="width:25%;padding:12px 14px;text-align:left;font-size:12px;font-weight:700;color:#FFFFFF;background:#1E3A8A;border-bottom:1px solid #1E3A8A;">Store Name</th>' +
        slots.map(function (s) {
          var timeRange = (s.start_display && s.end_display) ? (s.start_display + ' – ' + s.end_display) : '';
          return '<th style="width:' + colW + ';padding:10px 8px;text-align:center;font-size:11px;font-weight:700;color:#FFFFFF;background:#1E3A8A;border-bottom:1px solid #1E3A8A;">' +
            '<div>' + escapeHtml(s.label) + '</div>' +
            (timeRange ? '<div style="font-size:10px;font-weight:500;color:#CBD5E1;margin-top:2px;">' + escapeHtml(timeRange) + '</div>' : '') +
          '</th>';
        }).join('');

      var tbodyRows = stores.map(function (st, rIdx) {
        var rowBg = rIdx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
        var tds = '<td style="padding:10px 14px;text-align:left;font-size:13px;font-weight:600;color:#0F172A;border-bottom:1px solid #E2E8F0;word-break:break-word;">' + escapeHtml(st.store_name || 'Store') + '</td>' +
          slots.map(function (s) {
            return '<td style="padding:10px 8px;text-align:center;border-bottom:1px solid #E2E8F0;">' + renderTrackerExportBadge((st.slots || {})[s.id]) + '</td>';
          }).join('');
        return '<tr style="background:' + rowBg + ';">' + tds + '</tr>';
      }).join('');

      wrap.style.position = 'fixed';
      wrap.style.left = '-9999px';
      wrap.style.top = '0';
      wrap.style.width = '900px';
      wrap.style.height = 'auto';
      wrap.style.overflow = 'visible';
      wrap.style.background = '#FFFFFF';
      wrap.style.fontFamily = 'Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      wrap.innerHTML =
        '<div style="width:900px;background:#FFFFFF;padding:24px;box-sizing:border-box;overflow:visible;">' +
          '<div style="background:linear-gradient(135deg,#0F172A 0%,#1E3A8A 100%);color:#FFFFFF;border-radius:12px;padding:18px 22px;display:flex;align-items:center;justify-content:flex-start;">' +
            '<div style="text-align:left;">' +
              '<div style="font-size:20px;font-weight:800;line-height:1.2;">Hourly Report Tracker</div>' +
              '<div style="font-size:12px;font-weight:600;color:#CBD5E1;margin-top:4px;font-variant-numeric:tabular-nums;">As on ' + escapeHtml(nowStr) + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;gap:10px;margin-top:16px;">' + summaryHtml + '</div>' +
          '<div style="margin-top:16px;border:1px solid #E2E8F0;border-radius:12px;overflow:visible;">' +
            '<table style="width:100%;border-collapse:collapse;table-layout:fixed;">' +
              '<thead><tr>' + theadCells + '</tr></thead>' +
              '<tbody>' + tbodyRows + '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>';

      document.body.appendChild(wrap);
      var targetEl = wrap.firstElementChild;
      var canvas = await window.html2canvas(targetEl, {
        backgroundColor: '#FFFFFF',
        scale: 3,
        width: 900,
        windowWidth: 900,
        height: targetEl.scrollHeight,
        scrollX: 0,
        scrollY: 0,
        useCORS: true,
        logging: false
      });

      var blob = await new Promise(function (resolve, reject) {
        canvas.toBlob(function (b) {
          if (b) resolve(b);
          else reject(new Error('Failed to create tracker PNG blob.'));
        }, 'image/png');
      });

      var filename = 'Hourly-Report-Tracker_' + (dateLabel || 'today') + '.png';
      var targetSlot = data.target_slot || slots[0];
      var pendingLines = stores
        .filter(function (st) {
          var slotCell = targetSlot && st.slots ? st.slots[targetSlot.id] : null;
          var isDone = slotCell ? slotCell.status === 'completed' : st.target_slot_status === 'completed';
          return !isDone;
        })
        .map(function (st) {
          return st.store_name || 'Store';
        });
      var shareCaption = pendingLines.length
        ? ('still ' + pendingLines.length + ' stores ' + targetSlot.label + ' pending pls share fast\n\n' + pendingLines.join('\n'))
        : ('All stores ' + targetSlot.label + ' completed!');

      triggerBlobDownload(blob, filename);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(shareCaption).catch(function () {});
      }

      var shared = false;
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
        try {
          var shareFile = new File([blob], filename, { type: 'image/png' });
          if (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [shareFile] })) {
            await navigator.share({
              files: [shareFile],
              title: 'Hourly Report Tracker',
              text: shareCaption
            });
            shared = true;
          }
        } catch (shareErr) {
          if (shareErr && shareErr.name === 'AbortError') shared = true;
        }
      }
      if (!shared) {
        openModal('Tracker PNG Downloaded',
          '<div class="flex flex-col gap-md">' +
            '<p class="text-body-sm text-slate-600">Your PNG is downloaded. Copy or share the pending stores caption below:</p>' +
            '<textarea id="tracker-caption-box" readonly rows="6" class="w-full p-sm rounded-xl border border-slate-200 bg-slate-50 text-[12px] font-mono text-slate-800">' + escapeHtml(shareCaption) + '</textarea>' +
            '<div class="flex flex-wrap gap-xs justify-end">' +
              '<button type="button" id="tracker-copy-caption-btn" class="btn btn-secondary btn-md">Copy Caption</button>' +
              '<a href="https://wa.me/?text=' + encodeURIComponent(shareCaption) + '" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-md bg-emerald-600 hover:bg-emerald-700">Share on WhatsApp</a>' +
            '</div>' +
          '</div>'
        );
        if ($('tracker-copy-caption-btn')) {
          $('tracker-copy-caption-btn').onclick = function () {
            if (navigator.clipboard) navigator.clipboard.writeText(shareCaption);
            showToast('Caption copied!');
          };
        }
      }
    } catch (err) {
      showError(err);
    } finally {
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      if (btnEl) { btnEl.disabled = false; btnEl.classList.remove('btn-progress'); }
      if (labelEl) labelEl.textContent = 'Save Tracker as PNG';
    }
  }

  function exportSlotMatrixExcel() {
    var data = appState.slotTrackerData;
    if (!data || !Array.isArray(data.stores) || !data.stores.length) {
      return showToast('No tracker data to export.', 'error');
    }
    if (typeof window.XLSX !== 'object') {
      return showToast('Excel library is still loading. Try again in a moment.', 'error');
    }
    var slots = data.slots || [];
    var rows = data.stores.map(function (st) {
      var row = { 'Store Name': st.store_name, 'Date': data.date };
      slots.forEach(function (s) {
        var cell = (st.slots || {})[s.id];
        if (!cell) row[s.label] = '';
        else if (cell.status === 'completed') row[s.label] = 'Completed (' + (cell.time || 'Done') + ')';
        else if (cell.status === 'due') row[s.label] = 'Due Now';
        else if (cell.status === 'missed') row[s.label] = 'Missed';
        else row[s.label] = 'Upcoming';
      });
      return row;
    });
    var ws = window.XLSX.utils.json_to_sheet(rows);
    var wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Slot Tracker');
    var fname = 'Slot_Export_Tracker_' + (data.date || 'today') + '.xlsx';
    window.XLSX.writeFile(wb, fname);
    showToast('Exported ' + fname);
  }

  function fireScorecardPingNonBlocking(storeName) {
    try {
      var user = Store.getSessionUser();
      if (!user) return;
      Store.getAuthToken().then(function (token) {
        if (!token) return;
        fetch('/api/scorecard/ping', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token
          },
          body: JSON.stringify({
            store_id: user.id,
            store_name: storeName || user.name || 'Store'
          })
        }).catch(function () {});
      }).catch(function () {});
    } catch (_) {}
  }

  var formatSubTab = 'general';
  function setFormatSubTab(tabKey) {
    formatSubTab = (tabKey === 'design' || tabKey === 'calc') ? tabKey : 'general';
    if ($('format-subtabs')) {
      $('format-subtabs').querySelectorAll('[data-format-tab]').forEach(function (btn) {
        var active = btn.getAttribute('data-format-tab') === formatSubTab;
        btn.className = active
          ? 'py-2 px-2 sm:px-3 rounded-lg text-[12px] sm:text-[13px] font-semibold text-slate-900 transition-all cursor-pointer truncate'
          : 'py-2 px-2 sm:px-3 rounded-lg text-[12px] sm:text-[13px] font-semibold text-slate-600 hover:text-slate-900 transition-all cursor-pointer truncate';
        if (active) btn.setAttribute('data-pill-active', '1');
        else btn.removeAttribute('data-pill-active');
      });
      syncPillGlide('format-subtabs', '[data-format-tab][data-pill-active="1"]', 'white');
    }
    if ($('format-pane-general')) $('format-pane-general').hidden = formatSubTab !== 'general';
    if ($('format-pane-design')) $('format-pane-design').hidden = formatSubTab !== 'design';
    if ($('format-pane-calc')) $('format-pane-calc').hidden = formatSubTab !== 'calc';
  }

  function renderReportFormatView() {
    appState.formatDraft = Store.getReportFormat();
    var draft = appState.formatDraft;
    var isAdmin = Store.isAdmin();
    if ($('format-subtabs')) {
      $('format-subtabs').querySelectorAll('[data-format-tab]').forEach(function (btn) {
        btn.onclick = function () { setFormatSubTab(btn.getAttribute('data-format-tab')); };
      });
    }
    setFormatSubTab(formatSubTab);

    configureHeader({
      title: 'Report Format',
      subtitle: 'Reusable Export Template',
      backTo: 'reports',
      actionsHtml: isAdmin
        ? '<button id="format-save-btn" type="button" class="btn btn-primary btn-sm"><span class="material-symbols-outlined text-body-md">check</span><span>Save</span></button>'
        : '',
      onBindActions: function () {
        if ($('format-save-btn')) {
          $('format-save-btn').onclick = async function () {
            var btn = $('format-save-btn');
            draft.headerTitle = $('format-header-title').value.trim();
            if (!draft.headerTitle || draft.headerTitle.length > 120) {
              return showToast('Header title must be 1–120 characters.', 'error');
            }
            var emptyScField = (draft.scorecardFields || []).find(function (sf) { return !String(sf.label || '').trim(); });
            if (emptyScField) {
              return showToast('Please enter a label for every Scorecard Input Field.', 'error');
            }
            var emptyField = (draft.requiredFields || []).find(function (f) { return !String(f.name || '').trim(); });
            if (emptyField) {
              return showToast('Please enter a label for every Focus Parameter field.', 'error');
            }

            draft.designStyle = {
              preset: $('format-style-preset') ? $('format-style-preset').value : 'royal-blue',
              headerStart: $('format-style-header-start') ? $('format-style-header-start').value : '#0F172A',
              headerEnd: $('format-style-header-end') ? $('format-style-header-end').value : '#1E3A8A',
              tableHeaderBg: $('format-style-table-bg') ? $('format-style-table-bg').value : '#1E3A8A',
              accentColor: $('format-style-accent') ? $('format-style-accent').value : '#1E3A8A',
              fontFamily: $('format-style-font') ? $('format-style-font').value : 'serif',
              cardRadius: $('format-style-radius') ? Number($('format-style-radius').value) : 16,
              density: $('format-style-density') ? $('format-style-density').value : 'standard',
              zebraStriping: $('toggle-style-zebra') ? $('toggle-style-zebra').getAttribute('aria-checked') === 'true' : true,
              showLogoInHeader: $('toggle-style-logo') ? $('toggle-style-logo').getAttribute('aria-checked') === 'true' : false,
              showAchCallout: $('toggle-style-ach-box') ? $('toggle-style-ach-box').getAttribute('aria-checked') === 'true' : true,
              showAttachBucket: $('toggle-style-bucket') ? $('toggle-style-bucket').getAttribute('aria-checked') === 'true' : true,
              storeHeaderLabel: ($('format-style-store-label') && $('format-style-store-label').value.trim()) || 'Store',
              scoreHeaderLabel: ($('format-style-score-label') && $('format-style-score-label').value.trim()) || 'Score @',
              shareCaptionMode: $('format-style-caption-mode') ? $('format-style-caption-mode').value : 'slot',
              customShareCaption: $('format-style-custom-caption') ? $('format-style-custom-caption').value.trim() : ''
            };

            var highMin = $('format-calc-bucket-high-min') ? Number($('format-calc-bucket-high-min').value) : 10;
            var midMin = $('format-calc-bucket-mid-min') ? Number($('format-calc-bucket-mid-min').value) : 5;
            if (!Number.isFinite(highMin) || highMin < 0) highMin = 10;
            if (!Number.isFinite(midMin) || midMin < 0) midMin = 5;
            if (midMin > highMin) {
              return showToast('Mid Bucket Min % cannot exceed High Bucket Min %.', 'error');
            }

            var selectedAttachIds = [];
            if ($('format-calc-attach-fields')) {
              $('format-calc-attach-fields').querySelectorAll('input[type="checkbox"]:checked').forEach(function (cb) {
                selectedAttachIds.push(cb.value);
              });
            }

            draft.calcConfig = {
              scorecardMode: (draft.calcConfig && draft.calcConfig.scorecardMode === 'quantity') ? 'quantity' : 'value',
              achNumFieldId: $('format-calc-ach-num') ? $('format-calc-ach-num').value : '',
              achDenomFieldId: $('format-calc-ach-denom') ? $('format-calc-ach-denom').value : '',
              achDecimals: $('format-calc-ach-dec') ? Number($('format-calc-ach-dec').value) : 0,
              attachFieldIds: selectedAttachIds,
              attachDenomFieldId: $('format-calc-attach-denom') ? $('format-calc-attach-denom').value : '',
              attachDecimals: $('format-calc-attach-dec') ? Number($('format-calc-attach-dec').value) : 1,
              focusPosition: $('format-calc-focus-pos') ? $('format-calc-focus-pos').value : 'bottom',
              bucketHighMin: highMin,
              bucketHighLabel: ($('format-calc-bucket-high-lbl') && $('format-calc-bucket-high-lbl').value.trim()) || ('Above ' + highMin + '%'),
              bucketMidMin: midMin,
              bucketMidLabel: ($('format-calc-bucket-mid-lbl') && $('format-calc-bucket-mid-lbl').value.trim()) || (midMin + '-' + highMin + '%'),
              bucketLowLabel: ($('format-calc-bucket-low-lbl') && $('format-calc-bucket-low-lbl').value.trim()) || ('0-' + midMin + '%'),
              salesTitle: ($('format-calc-sales-title') && $('format-calc-sales-title').value.trim()) || 'Sales & Achievement',
              totalAttachLabel: ($('format-calc-tattach-lbl') && $('format-calc-tattach-lbl').value.trim()) || 'Total Attach'
            };

            var ok = await confirmActionDialog({
              title: 'Save Report Format?',
              message: 'Save changes to the report format, design style, and calculations for "' + draft.headerTitle + '"?',
              confirmText: 'Save Format'
            });
            if (!ok) return;
            setButtonProgress(btn, true, 'Saving...');
            try {
              await Store.saveReportFormat(draft);
              showToast('Report format & design saved!');
              navigate('reports');
            } catch (err) {
              showError(err);
            } finally {
              setButtonProgress(btn, false);
            }
          };
        }
      }
    });

    $('format-header-title').value = draft.headerTitle;
    setSwitchState($('toggle-include-kpi'), !!draft.includeKpi);
    setSwitchState($('toggle-include-signature'), !!draft.includeSignature);

    var ds = draft.designStyle || {};
    if ($('format-style-preset')) $('format-style-preset').value = ds.preset || 'royal-blue';
    if ($('format-style-font')) $('format-style-font').value = ds.fontFamily || 'serif';
    if ($('format-style-header-start')) $('format-style-header-start').value = ds.headerStart || '#0F172A';
    if ($('format-style-header-end')) $('format-style-header-end').value = ds.headerEnd || '#1E3A8A';
    if ($('format-style-table-bg')) $('format-style-table-bg').value = ds.tableHeaderBg || '#1E3A8A';
    if ($('format-style-accent')) $('format-style-accent').value = ds.accentColor || '#1E3A8A';
    if ($('format-style-radius')) $('format-style-radius').value = String(ds.cardRadius != null ? ds.cardRadius : 16);
    if ($('format-style-density')) $('format-style-density').value = ds.density || 'standard';
    if ($('format-style-store-label')) $('format-style-store-label').value = ds.storeHeaderLabel || 'Store';
    if ($('format-style-score-label')) $('format-style-score-label').value = ds.scoreHeaderLabel || 'Score @';
    if ($('format-style-caption-mode')) $('format-style-caption-mode').value = ds.shareCaptionMode || 'slot';
    if ($('format-style-custom-caption')) $('format-style-custom-caption').value = ds.customShareCaption || '';
    updateFormatCaptionPreviewUI();
    if ($('toggle-style-zebra')) setSwitchState($('toggle-style-zebra'), ds.zebraStriping !== false);
    if ($('toggle-style-logo')) setSwitchState($('toggle-style-logo'), !!ds.showLogoInHeader);
    if ($('toggle-style-ach-box')) setSwitchState($('toggle-style-ach-box'), ds.showAchCallout !== false);
    if ($('toggle-style-bucket')) setSwitchState($('toggle-style-bucket'), ds.showAttachBucket !== false);

    if (!Array.isArray(draft.scorecardFields) || !draft.scorecardFields.length) {
      draft.scorecardFields = Store.getDefaultScorecardFields();
    }
    var cc = draft.calcConfig || {};
    if ($('format-calc-ach-dec')) $('format-calc-ach-dec').value = String(cc.achDecimals != null ? cc.achDecimals : 0);
    if ($('format-calc-attach-dec')) $('format-calc-attach-dec').value = String(cc.attachDecimals != null ? cc.attachDecimals : 1);
    if ($('format-calc-focus-pos')) $('format-calc-focus-pos').value = cc.focusPosition || 'bottom';
    if ($('format-calc-bucket-high-min')) $('format-calc-bucket-high-min').value = String(cc.bucketHighMin != null ? cc.bucketHighMin : 10);
    if ($('format-calc-bucket-high-lbl')) $('format-calc-bucket-high-lbl').value = cc.bucketHighLabel || 'Above 10%';
    if ($('format-calc-bucket-mid-min')) $('format-calc-bucket-mid-min').value = String(cc.bucketMidMin != null ? cc.bucketMidMin : 5);
    if ($('format-calc-bucket-mid-lbl')) $('format-calc-bucket-mid-lbl').value = cc.bucketMidLabel || '5-10%';
    if ($('format-calc-bucket-low-lbl')) $('format-calc-bucket-low-lbl').value = cc.bucketLowLabel || '0-5%';
    if ($('format-calc-sales-title')) $('format-calc-sales-title').value = cc.salesTitle || 'Sales & Achievement';
    if ($('format-calc-tattach-lbl')) $('format-calc-tattach-lbl').value = cc.totalAttachLabel || 'Total Attach';

    updateFormatLogoUI();
    syncFormatModeUI(cc.scorecardMode === 'quantity' ? 'quantity' : 'value');
    renderFormatScorecardFields();
    refreshFormatCalcFieldSelectors();
    renderFormatFields();
  }

  function syncFormatModeUI(mode) {
    var activeMode = mode === 'quantity' ? 'quantity' : 'value';
    if ($('format-mode-badge')) {
      $('format-mode-badge').textContent = activeMode === 'quantity' ? 'Quantity-Wise Mode' : 'Value-Wise Mode';
    }
    if ($('format-mode-switcher')) {
      $('format-mode-switcher').querySelectorAll('[data-sc-preset]').forEach(function (btn) {
        var isAct = btn.getAttribute('data-sc-preset') === activeMode;
        btn.className = 'btn btn-sm w-full text-[12px] ' + (isAct ? 'btn-primary' : 'btn-secondary');
      });
    }
  }

  function applyFormatScorecardPreset(mode) {
    if (!appState.formatDraft) return;
    var preset = Store.getScorecardPreset(mode === 'quantity' ? 'quantity' : 'value');
    appState.formatDraft.scorecardFields = JSON.parse(JSON.stringify(preset.fields));
    appState.formatDraft.calcConfig = Object.assign(appState.formatDraft.calcConfig || {}, preset.calc);
    if ($('format-calc-ach-dec')) $('format-calc-ach-dec').value = String(preset.calc.achDecimals);
    if ($('format-calc-attach-dec')) $('format-calc-attach-dec').value = String(preset.calc.attachDecimals);
    syncFormatModeUI(preset.mode);
    renderFormatScorecardFields();
    refreshFormatCalcFieldSelectors();
    showToast((preset.mode === 'quantity' ? 'Quantity-Wise' : 'Value-Wise') + ' preset applied. Click Save to publish.');
  }

  function updateFormatCalcFormulaPreview() {
    var el = $('format-calc-formula-preview');
    if (!el || !appState.formatDraft) return;
    var fields = appState.formatDraft.scorecardFields || [];
    var findLabel = function (id) {
      var f = fields.find(function (x) { return x.id === id; });
      return f ? (f.label || f.id) : '(None)';
    };
    var numId = $('format-calc-ach-num') ? $('format-calc-ach-num').value : '';
    var denId = $('format-calc-ach-denom') ? $('format-calc-ach-denom').value : '';
    var attDenId = $('format-calc-attach-denom') ? $('format-calc-attach-denom').value : '';
    el.textContent = '% of ACH = (' + findLabel(numId) + ' ÷ ' + findLabel(denId) + ') × 100   |   % Attach Base = ' + findLabel(attDenId);
  }

  function updateFormatCaptionPreviewUI() {
    var modeSel = $('format-style-caption-mode');
    var customWrap = $('format-style-custom-caption-wrap');
    var customInp = $('format-style-custom-caption');
    var previewEl = $('format-style-caption-preview');
    var mode = modeSel ? modeSel.value : 'slot';
    if (customWrap) customWrap.hidden = mode !== 'custom';
    if (!previewEl) return;
    var sampleStore = 'Store Name';
    var sampleSlot = appState.currentSlotLabel || 'Current Slot';
    var preview = sampleSlot;
    if (mode === 'store') preview = sampleStore + ' Report';
    else if (mode === 'hour') {
      try {
        var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: true }).formatToParts(new Date());
        var hr = (parts.find(function (p) { return p.type === 'hour'; }) || {}).value || '12';
        var dp = (parts.find(function (p) { return p.type === 'dayPeriod'; }) || {}).value || 'PM';
        preview = hr + dp.toUpperCase() + ' Report';
      } catch (_) {
        preview = '12PM Report';
      }
    } else if (mode === 'custom') {
      var tpl = customInp ? String(customInp.value || '').trim() : '';
      preview = tpl ? tpl.replace(/\{store\}/gi, sampleStore).replace(/\{slot\}/gi, sampleSlot) : '(Enter custom caption above)';
    }
    previewEl.textContent = 'Caption Preview: ' + preview;
  }

  function renderFormatScorecardFields() {
    var fields = (appState.formatDraft && appState.formatDraft.scorecardFields) || [];
    if ($('format-sc-fields-count')) {
      $('format-sc-fields-count').textContent = fields.length === 1 ? '1 field' : fields.length + ' fields';
    }
    var listEl = $('format-sc-fields-list');
    if (!listEl) return;
    listEl.innerHTML = fields.length
      ? fields.map(function (sf, idx) {
          return (
            '<div class="flex flex-wrap items-center gap-xs sm:gap-sm px-sm py-sm rounded-lg bg-light-surface border border-light-outline-variant">' +
              '<input data-scf-index="' + idx + '" data-scf-prop="label" type="text" maxlength="60" value="' + escapeHtml(sf.label) + '" placeholder="Field label" class="flex-1 min-w-[140px] bg-white px-sm py-1.5 rounded-lg border border-slate-200 text-body-sm text-light-on-surface">' +
              '<div class="w-28 shrink-0">' +
                '<select data-scf-index="' + idx + '" data-scf-prop="section" class="w-full">' +
                  '<option value="sales"' + (sf.section !== 'attach' ? ' selected' : '') + '>Sales</option>' +
                  '<option value="attach"' + (sf.section === 'attach' ? ' selected' : '') + '>Attach</option>' +
                '</select>' +
              '</div>' +
              '<div class="w-28 shrink-0">' +
                '<select data-scf-index="' + idx + '" data-scf-prop="type" class="w-full">' +
                  '<option value="Number"' + (sf.type !== 'Text' ? ' selected' : '') + '>Number</option>' +
                  '<option value="Text"' + (sf.type === 'Text' ? ' selected' : '') + '>Text</option>' +
                '</select>' +
              '</div>' +
              '<label class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-slate-200 text-[12px] font-medium text-slate-700 cursor-pointer shrink-0">' +
                '<input type="checkbox" data-scf-index="' + idx + '" data-scf-prop="required"' + (sf.required ? ' checked' : '') + ' class="rounded text-blue-600">' +
                '<span>Req</span>' +
              '</label>' +
              '<div class="flex items-center gap-0.5 shrink-0">' +
                '<button type="button" data-scf-move="-1" data-scf-pos="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' aria-label="Move up" class="btn-icon disabled:opacity-30"><span class="material-symbols-outlined text-[18px]">arrow_upward</span></button>' +
                '<button type="button" data-scf-move="1" data-scf-pos="' + idx + '" ' + (idx === fields.length - 1 ? 'disabled' : '') + ' aria-label="Move down" class="btn-icon disabled:opacity-30"><span class="material-symbols-outlined text-[18px]">arrow_downward</span></button>' +
                '<button type="button" data-scf-remove="' + idx + '" aria-label="Remove field" class="btn-icon btn-icon-danger shrink-0"><span class="material-symbols-outlined text-title-md">close</span></button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<p class="text-body-sm text-light-on-surface-variant text-center py-md">No scorecard fields configured.</p>';
  }

  function refreshFormatCalcFieldSelectors() {
    var draft = appState.formatDraft;
    if (!draft) return;
    var fields = draft.scorecardFields || [];
    var cc = draft.calcConfig || (draft.calcConfig = {});
    var numSel = $('format-calc-ach-num');
    var denomSel = $('format-calc-ach-denom');
    var attachDenomSel = $('format-calc-attach-denom');
    var attachBox = $('format-calc-attach-fields');

    var optHtml = '<option value="">-- None --</option>' + fields.map(function (sf) {
      return '<option value="' + escapeHtml(sf.id) + '">' + escapeHtml(sf.label || sf.id) + '</option>';
    }).join('');

    if (numSel) {
      numSel.innerHTML = optHtml;
      var curNum = cc.achNumFieldId || (cc.scorecardMode === 'quantity' ? 'ach_qty' : 'total_ach_value');
      numSel.value = fields.some(function (f) { return f.id === curNum; }) ? curNum : '';
    }
    if (denomSel) {
      denomSel.innerHTML = optHtml;
      var curDen = cc.achDenomFieldId || (cc.scorecardMode === 'quantity' ? 'tgt_qty' : 'target_value');
      denomSel.value = fields.some(function (f) { return f.id === curDen; }) ? curDen : '';
    }
    if (attachDenomSel) {
      attachDenomSel.innerHTML = optHtml;
      var curADen = cc.attachDenomFieldId || (cc.scorecardMode === 'quantity' ? 'total_value' : 'total_ach_value');
      attachDenomSel.value = fields.some(function (f) { return f.id === curADen; }) ? curADen : '';
    }
    updateFormatCalcFormulaPreview();
    if (attachBox) {
      var chosenIds = Array.isArray(cc.attachFieldIds) ? cc.attachFieldIds : fields.filter(function (f) { return f.section === 'attach'; }).map(function (f) { return f.id; });
      attachBox.innerHTML = fields.length
        ? fields.map(function (sf) {
            var checked = chosenIds.indexOf(sf.id) >= 0;
            return '<label class="flex items-center gap-xs px-sm py-1.5 rounded-lg bg-white border border-slate-200 text-body-sm cursor-pointer">' +
              '<input type="checkbox" value="' + escapeHtml(sf.id) + '"' + (checked ? ' checked' : '') + ' class="rounded text-blue-600">' +
              '<span class="truncate">' + escapeHtml(sf.label || sf.id) + '</span>' +
              '<span class="ml-auto text-[11px] text-slate-400">' + escapeHtml(sf.section === 'attach' ? 'Attach' : 'Sales') + '</span>' +
            '</label>';
          }).join('')
        : '<span class="text-body-sm text-slate-400">Add Scorecard Input Fields first.</span>';
    }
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
            '<div draggable="true" data-rf-row="' + idx + '" class="flex flex-wrap sm:flex-nowrap items-center gap-xs sm:gap-sm px-sm sm:px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant transition-all">' +
              '<span class="material-symbols-outlined text-title-md text-slate-400 shrink-0 cursor-grab active:cursor-grabbing select-none" title="Drag to reorder">drag_indicator</span>' +
              '<input data-rf-index="' + idx + '" data-rf-prop="name" type="text" maxlength="80" value="' + escapeHtml(f.name) + '" placeholder="Field name" class="flex-1 min-w-[150px] bg-white px-sm py-1.5 rounded-lg border border-slate-200 text-body-sm text-light-on-surface">' +
              '<div class="w-32 shrink-0">' +
                '<select data-rf-index="' + idx + '" data-rf-prop="type" class="w-full">' +
                  '<option value="Text"' + (f.type === 'Text' ? ' selected' : '') + '>Text</option>' +
                  '<option value="Number"' + (f.type === 'Number' ? ' selected' : '') + '>Number</option>' +
                  '<option value="Long Text"' + (f.type === 'Long Text' ? ' selected' : '') + '>Long Text</option>' +
                '</select>' +
              '</div>' +
              '<div class="flex items-center gap-0.5 shrink-0">' +
                '<button type="button" data-rf-move="-1" data-rf-pos="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + ' aria-label="Move up" class="btn-icon disabled:opacity-30"><span class="material-symbols-outlined text-[18px]">arrow_upward</span></button>' +
                '<button type="button" data-rf-move="1" data-rf-pos="' + idx + '" ' + (idx === fields.length - 1 ? 'disabled' : '') + ' aria-label="Move down" class="btn-icon disabled:opacity-30"><span class="material-symbols-outlined text-[18px]">arrow_downward</span></button>' +
                '<button type="button" data-rf-remove="' + idx + '" aria-label="Remove field" class="btn-icon btn-icon-danger shrink-0"><span class="material-symbols-outlined text-title-md">close</span></button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<p class="text-body-sm text-light-on-surface-variant text-center py-md">No custom fields added yet.</p>';
  }

  // --- VIEW: CREATE & EXPORT SCORECARD (Executive Retail Scorecard + Auto-Reset) ---
  var SCORECARD_THEMES = {
    'royal-blue': { gradient: 'linear-gradient(135deg,#0F172A 0%,#1E3A8A 100%)', accent: '#1E3A8A', softBg: '#EFF6FF', softBorder: '#BFDBFE' },
    'emerald':    { gradient: 'linear-gradient(135deg,#064E3B 0%,#059669 100%)', accent: '#065F46', softBg: '#ECFDF5', softBorder: '#A7F3D0' },
    'dark-slate': { gradient: 'linear-gradient(135deg,#0F172A 0%,#334155 100%)', accent: '#0F172A', softBg: '#F1F5F9', softBorder: '#CBD5E1' },
    'purple':     { gradient: 'linear-gradient(135deg,#3B0764 0%,#6D28D9 100%)', accent: '#5B21B6', softBg: '#F5F3FF', softBorder: '#DDD6FE' }
  };

  function getAttachBucket(pct, calcCfg) {
    var cc = calcCfg || {};
    var highMin = (cc.bucketHighMin != null && Number.isFinite(Number(cc.bucketHighMin))) ? Number(cc.bucketHighMin) : 10;
    var midMin = (cc.bucketMidMin != null && Number.isFinite(Number(cc.bucketMidMin))) ? Number(cc.bucketMidMin) : 5;
    if (pct > highMin) return { label: cc.bucketHighLabel || ('Above ' + highMin + '%'), bg: '#DCFCE7', text: '#166534', border: '#86EFAC' };
    if (pct > midMin)  return { label: cc.bucketMidLabel || (midMin + '-' + highMin + '%'), bg: '#FEF3C7', text: '#92400E', border: '#FCD34D' };
    return                    { label: cc.bucketLowLabel || ('0-' + midMin + '%'), bg: '#FEE2E2', text: '#991B1B', border: '#FCA5A5' };
  }

  function getActiveScorecardStoreName() {
    var user = Store.getSessionUser();
    var fallback = (user && user.name) ? user.name : 'Store';
    if (Store.isAdmin() && $('sc-admin-store-select')) {
      var selected = String($('sc-admin-store-select').value || '').trim();
      if (selected) return selected;
    }
    return fallback;
  }

  function refreshCurrentSlotLabel() {
    Store.getAuthToken().then(function (token) {
      if (!token) return;
      fetchWithTimeout('/api/scorecard/current-slot', {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 8000).then(function (res) {
        return res.ok ? res.json() : null;
      }).then(function (data) {
        if (data && typeof data.slot_label === 'string') {
          appState.currentSlotLabel = data.slot_label;
        }
      }).catch(function () {});
    }).catch(function () {});
  }

  function renderCreateReportView() {
    refreshCurrentSlotLabel();
    configureHeader({
      title: 'Create Report',
      subtitle: 'Local Scorecard & PNG Export',
      backTo: 'reports',
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm"><span class="material-symbols-outlined text-body-md">logout</span><span>Sign Out</span></button>',
      onBindActions: function () { $('logout-header-btn').onclick = handleLogout; }
    });

    var isAdmin = Store.isAdmin();
    var storeWrap = $('sc-admin-store-wrap');
    var storeSelect = $('sc-admin-store-select');
    if (storeWrap && storeSelect) {
      storeWrap.hidden = !isAdmin;
      if (isAdmin) {
        var prevVal = storeSelect.value;
        var storeUsers = Store.getUsers().filter(function (u) { return u.role === 'store_manager'; });
        var opts = storeUsers.length
          ? storeUsers
          : Store.getUsers();
        storeSelect.innerHTML = opts.map(function (u) {
          return '<option value="' + escapeHtml(u.name) + '">' + escapeHtml(u.name) + '</option>';
        }).join('');
        if (prevVal && opts.some(function (u) { return u.name === prevVal; })) {
          storeSelect.value = prevVal;
        }
      }
    }

    var fmt = Store.getReportFormat();
    appState.scorecardTheme = (fmt && fmt.designStyle && fmt.designStyle.preset) ? fmt.designStyle.preset : 'royal-blue';
    $('sc-timestamp-label').textContent = formatDateTimeNow();
    renderScorecardDynamicInputs(fmt);
    renderCustomReportInputs(fmt);
    syncScorecard();
  }

  function resetCreateReportForm() {
    appState.scorecardValues = {};
    appState.customReportData = {};
    var fmt = Store.getReportFormat();
    renderScorecardDynamicInputs(fmt);
    renderCustomReportInputs(fmt);
    $('sc-timestamp-label').textContent = formatDateTimeNow();
    syncScorecard();
  }

  function renderScorecardDynamicInputs(format) {
    var scFields = (format && Array.isArray(format.scorecardFields) && format.scorecardFields.length)
      ? format.scorecardFields
      : Store.getDefaultScorecardFields();
    var salesFields = scFields.filter(function (f) { return f.section !== 'attach'; });
    var attachFields = scFields.filter(function (f) { return f.section === 'attach'; });

    function buildInputCard(sf, compact) {
      var val = appState.scorecardValues[sf.id] != null ? appState.scorecardValues[sf.id] : '';
      var isNum = sf.type !== 'Text';
      var reqMark = sf.required ? ' <span class="text-light-error" aria-hidden="true">*</span>' : '';
      var inputCls = compact
        ? 'w-full px-sm py-sm rounded-lg bg-light-surface border border-light-outline-variant font-mono text-body-sm tabular-nums'
        : 'w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant font-mono tabular-nums';
      return '<label class="flex flex-col gap-xs min-w-0">' +
        '<span class="text-label-sm text-light-on-surface truncate">' + escapeHtml(sf.label) + reqMark + '</span>' +
        '<input data-sc-field="' + escapeHtml(sf.id) + '" type="' + (isNum ? 'number' : 'text') + '"' +
          (isNum ? ' min="0" max="100000000000" step="any"' : ' maxlength="120"') +
          (sf.required ? ' required' : '') +
          ' value="' + escapeHtml(val) + '" placeholder="0" class="' + inputCls + '">' +
      '</label>';
    }

    if ($('sc-sales-fields-list')) {
      $('sc-sales-fields-list').hidden = salesFields.length === 0;
      $('sc-sales-fields-list').innerHTML = salesFields.map(function (sf) { return buildInputCard(sf, false); }).join('');
    }
    if ($('sc-attach-fields-list')) {
      $('sc-attach-fields-list').hidden = attachFields.length === 0;
      $('sc-attach-fields-list').innerHTML = attachFields.map(function (sf) { return buildInputCard(sf, true); }).join('');
    }
  }

  function renderCustomReportInputs(format) {
    var fields = (format && Array.isArray(format.requiredFields))
      ? format.requiredFields.filter(function (f) { return f && String(f.name || '').trim().length > 0; })
      : [];
    var wrap = $('sc-custom-fields-wrap');
    var list = $('sc-custom-fields-list');
    if (!fields.length) {
      wrap.hidden = true;
      list.innerHTML = '';
      return;
    }
    wrap.hidden = false;
    list.innerHTML = fields.map(function (f) {
      var val = appState.customReportData[f.id] || '';
      var inputType = f.type === 'Number' ? 'number' : 'text';
      var fieldHtml = f.type === 'Long Text'
        ? '<textarea rows="2" maxlength="500" required data-sc-custom="' + escapeHtml(f.id) + '" placeholder="0" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm resize-none">' + escapeHtml(val) + '</textarea>'
        : '<input type="' + inputType + '" maxlength="200" required data-sc-custom="' + escapeHtml(f.id) + '" value="' + escapeHtml(val) + '" placeholder="0" class="w-full px-md py-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm">';
      return '<label class="flex flex-col gap-xs min-w-0' + (f.type === 'Long Text' ? ' sm:col-span-2' : '') + '">' +
        '<span class="text-label-sm text-light-on-surface truncate">' + escapeHtml(f.name) + ' <span class="text-light-error" aria-hidden="true">*</span></span>' +
        fieldHtml +
        '</label>';
    }).join('');
  }

  function applyThemeToScorecard(themeKey) {
    var chosen = SCORECARD_THEMES[themeKey] ? themeKey : 'royal-blue';
    appState.scorecardTheme = chosen;
    document.querySelectorAll('.sc-theme-swatch').forEach(function (s) {
      var t = s.getAttribute('data-theme');
      var active = t === chosen;
      s.setAttribute('aria-checked', String(active));
      s.classList.toggle('ring-2', active);
      s.classList.toggle('ring-offset-2', active);
      s.classList.toggle('ring-1', !active);
      s.classList.toggle('ring-light-outline-variant', !active);
    });
    syncScorecard();
  }

  function syncScorecard() {
    var format = Store.getReportFormat();
    var ds = (format && format.designStyle) ? format.designStyle : {};
    var cc = (format && format.calcConfig) ? format.calcConfig : {};

    var baseTheme = SCORECARD_THEMES[appState.scorecardTheme] || SCORECARD_THEMES['royal-blue'];
    var hasCustomPreset = ds.preset && ds.preset !== 'royal-blue';
    var theme = {
      gradient: (ds.headerStart && ds.headerEnd)
        ? ('linear-gradient(135deg,' + ds.headerStart + ' 0%,' + ds.headerEnd + ' 100%)')
        : baseTheme.gradient,
      tableBg: ds.tableHeaderBg || baseTheme.accent,
      accent: ds.accentColor || baseTheme.accent,
      softBg: hasCustomPreset ? '#F8FAFC' : baseTheme.softBg,
      softBorder: hasCustomPreset ? '#CBD5E1' : baseTheme.softBorder
    };
    if (appState.scorecardTheme && appState.scorecardTheme !== (ds.preset || 'royal-blue')) {
      theme.gradient = baseTheme.gradient;
      theme.tableBg = baseTheme.accent;
      theme.accent = baseTheme.accent;
      theme.softBg = baseTheme.softBg;
      theme.softBorder = baseTheme.softBorder;
    }

    var storeName = getActiveScorecardStoreName();
    var nowLabel = formatDateTimeNow();
    $('sc-timestamp-label').textContent = nowLabel;
    var scoreLabel = nowLabel;

    var scFields = (format && Array.isArray(format.scorecardFields) && format.scorecardFields.length)
      ? format.scorecardFields
      : Store.getDefaultScorecardFields();
    var fieldById = {};
    var numValById = {};
    scFields.forEach(function (sf) {
      fieldById[sf.id] = sf;
      var raw = appState.scorecardValues[sf.id];
      numValById[sf.id] = safeNonNegativeNum(raw);
    });

    var achDec = Number.isFinite(Number(cc.achDecimals)) ? Math.max(0, Math.min(2, Number(cc.achDecimals))) : 0;
    var defaultMode = cc.scorecardMode === 'quantity' ? 'quantity' : 'value';
    var achNumId = cc.achNumFieldId || (defaultMode === 'quantity' ? 'ach_qty' : 'total_ach_value');
    var achDenomId = cc.achDenomFieldId || (defaultMode === 'quantity' ? 'tgt_qty' : 'target_value');
    var achNumVal = numValById[achNumId] || 0;
    var achDenomVal = numValById[achDenomId] || 0;
    var achRawPct = achDenomVal > 0 ? (achNumVal / achDenomVal) * 100 : 0;
    var achPct = achDec === 0 ? String(Math.round(achRawPct)) : achRawPct.toFixed(achDec);

    var attachDenomId = cc.attachDenomFieldId || (defaultMode === 'quantity' ? 'total_value' : 'total_ach_value');
    var attachDenom = numValById[attachDenomId] || 0;
    var attachDec = Number.isFinite(Number(cc.attachDecimals)) ? Math.max(0, Math.min(2, Number(cc.attachDecimals))) : 1;

    var attachFieldList = (Array.isArray(cc.attachFieldIds) && cc.attachFieldIds.length)
      ? cc.attachFieldIds.map(function (fid) { return fieldById[fid]; }).filter(Boolean)
      : scFields.filter(function (sf) { return sf.section === 'attach'; });
    var totalAttach = attachFieldList.reduce(function (sum, sf) { return sum + (numValById[sf.id] || 0); }, 0);
    var totalAttachPct = attachDenom > 0 ? (totalAttach / attachDenom) * 100 : 0;
    var bucket = getAttachBucket(totalAttachPct, cc);

    var fontMap = {
      serif: "'Times New Roman',Times,serif",
      sans: "'Inter',system-ui,-apple-system,sans-serif",
      georgia: "Georgia,serif",
      mono: "'Spline Sans Mono',monospace"
    };
    var fontCss = fontMap[ds.fontFamily] || fontMap.serif;
    var padCell = ds.density === 'compact' ? '8px 12px' : (ds.density === 'comfortable' ? '15px 18px' : '12px 16px');
    var padHead = ds.density === 'compact' ? '8px 12px' : (ds.density === 'comfortable' ? '13px 18px' : '11px 16px');
    var zebraOn = ds.zebraStriping !== false;
    var rowAltBg = zebraOn ? '#F8FAFC' : '#FFFFFF';
    var tdStyle = 'padding:' + padCell + ';font-size:13.5px;line-height:1.4;color:#0F172A;border-bottom:1px solid #E2E8F0;font-variant-numeric:tabular-nums;font-family:' + fontCss + ' !important;';
    var thStyle = 'padding:' + padHead + ';font-size:13px;line-height:1.3;font-weight:700;letter-spacing:0.01em;vertical-align:middle;color:#FFFFFF;background:' + theme.tableBg + ';font-family:' + fontCss + ' !important;';

    function formatProperLabel(str) {
      return String(str || '').trim().replace(/\b([a-z])([a-z]*)/g, function (_, first, rest) {
        return first.toUpperCase() + rest;
      });
    }

    var rFields = (format && Array.isArray(format.requiredFields))
      ? format.requiredFields.filter(function (f) {
          return f && String(f.name || '').trim().length > 0;
        })
      : [];

    var focusHtml = '';
    if (rFields.length > 0) {
      focusHtml =
        '<div style="border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;background:#FFFFFF;">' +
          '<table style="width:100%;border-collapse:collapse;table-layout:fixed;">' +
            '<thead><tr>' +
              '<th style="' + thStyle + 'width:70%;text-align:left;">Focus Parameters</th>' +
              '<th style="' + thStyle + 'width:30%;text-align:right;">Value</th>' +
            '</tr></thead>' +
            '<tbody>' +
              rFields.map(function (f, idx) {
                var rawVal = String(appState.customReportData[f.id] || '').trim();
                var val = rawVal.length > 0 ? rawVal : '0';
                var bg = idx % 2 === 0 ? '#FFFFFF' : rowAltBg;
                var bb = idx === rFields.length - 1 ? 'border-bottom:none;' : '';
                return '<tr style="background:' + bg + ';">' +
                  '<td style="' + tdStyle + bb + 'font-weight:600;color:#334155;">' + escapeHtml(formatProperLabel(f.name)) + '</td>' +
                  '<td style="' + tdStyle + bb + 'text-align:right;font-size:14px;font-weight:700;color:#0F172A;word-break:break-word;">' + escapeHtml(val) + '</td>' +
                '</tr>';
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    var cardEl = $('sc-preview-card');
    var cardRadius = Number.isFinite(Number(ds.cardRadius)) ? Number(ds.cardRadius) : 16;
    cardEl.style.borderRadius = cardRadius + 'px';
    cardEl.style.overflow = 'hidden';
    cardEl.style.border = '1px solid #E2E8F0';
    cardEl.style.setProperty('font-family', fontCss, 'important');
    cardEl.style.fontVariantNumeric = 'tabular-nums';

    var logoHtml = (ds.showLogoInHeader && format && format.logoDataUrl && Store.isSafeLogoUrl(format.logoDataUrl))
      ? '<img src="' + format.logoDataUrl + '" alt="Logo" style="height:34px;width:auto;object-fit:contain;border-radius:6px;background:#FFFFFF;padding:3px;flex-shrink:0;">'
      : '';

    var salesFields = scFields.filter(function (sf) { return sf.section !== 'attach'; });
    function formatFieldDisplay(sf) {
      if (sf.type === 'Text') {
        var txt = String(appState.scorecardValues[sf.id] || '').trim();
        return escapeHtml(txt || '0');
      }
      return (numValById[sf.id] || 0).toLocaleString('en-IN');
    }

    var salesRowsHtml = '';
    if (salesFields.length > 0) {
      var targetIdx = salesFields.findIndex(function (sf) { return sf.id === achDenomId; });
      var achIdx = salesFields.findIndex(function (sf) { return sf.id === achNumId; });
      var showCallout = ds.showAchCallout !== false && targetIdx >= 0 && achIdx >= 0 && targetIdx !== achIdx;

      if (showCallout) {
        var targetSf = salesFields[targetIdx];
        var achSf = salesFields[achIdx];
        var splitStart = Math.min(targetIdx, achIdx);
        var aboveFields = [];
        var belowFields = [];
        salesFields.forEach(function (sf, idx) {
          if (idx === targetIdx || idx === achIdx) return;
          if (idx < splitStart) aboveFields.push(sf);
          else belowFields.push(sf);
        });

        var aboveHtml = aboveFields.map(function (sf, i) {
          var bg = i % 2 === 0 ? '#FFFFFF' : rowAltBg;
          return '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:' + bg + ';border-bottom:1px solid #E2E8F0;">' +
            '<span style="font-size:13.5px;font-weight:600;color:#334155;">' + escapeHtml(sf.label) + '</span>' +
            '<span style="font-size:14px;font-weight:700;color:#0F172A;">' + formatFieldDisplay(sf) + '</span>' +
          '</div>';
        }).join('');

        var midHtml =
          '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:' + rowAltBg + ';border-bottom:1px solid #E2E8F0;">' +
            '<span style="font-size:13.5px;font-weight:600;color:#334155;">' + escapeHtml(targetSf.label) + '</span>' +
            '<span style="font-size:14px;font-weight:700;color:#0F172A;">' + formatFieldDisplay(targetSf) + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:#FFFFFF;">' +
            '<span style="font-size:13.5px;font-weight:600;color:#334155;">' + escapeHtml(achSf.label) + '</span>' +
            '<span style="font-size:14px;font-weight:700;color:#0F172A;">' + formatFieldDisplay(achSf) + '</span>' +
          '</div>';

        var belowHtml = belowFields.map(function (sf, i) {
          var isLast = i === belowFields.length - 1;
          var bg = isLast ? '#F1F5F9' : (i % 2 === 0 ? rowAltBg : '#FFFFFF');
          var bb = isLast ? '' : 'border-bottom:1px solid #E2E8F0;';
          return '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:' + bg + ';' + bb + '">' +
            '<span style="font-size:' + (isLast ? '14px;font-weight:700;color:#0F172A;' : '13.5px;font-weight:600;color:#334155;') + '">' + escapeHtml(sf.label) + '</span>' +
            '<span style="font-size:' + (isLast ? '15px' : '14px') + ';font-weight:700;color:#0F172A;">' + formatFieldDisplay(sf) + '</span>' +
          '</div>';
        }).join('');

        var splitBorderBottom = belowFields.length > 0 ? 'border-bottom:1px solid #E2E8F0;' : '';
        salesRowsHtml =
          aboveHtml +
          '<div style="display:flex;align-items:stretch;' + splitBorderBottom + '">' +
            '<div style="flex:1;min-width:0;">' + midHtml + '</div>' +
            '<div style="width:148px;padding:10px 14px;background:' + rowAltBg + ';border-left:1px solid #E2E8F0;display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
              '<div style="width:100%;background:' + theme.softBg + ';border:1px solid ' + theme.softBorder + ';border-radius:10px;padding:10px 12px;text-align:center;">' +
                '<div style="font-size:12px;font-weight:600;color:#475569;">% of ACH</div>' +
                '<div style="font-size:24px;font-weight:800;color:' + theme.accent + ';line-height:1.2;margin-top:2px;">' + achPct + '%</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          belowHtml;
      } else {
        salesRowsHtml = salesFields.map(function (sf, i) {
          var isLast = i === salesFields.length - 1;
          var bg = isLast ? '#F1F5F9' : (i % 2 === 0 ? '#FFFFFF' : rowAltBg);
          var bb = isLast ? '' : 'border-bottom:1px solid #E2E8F0;';
          return '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:' + bg + ';' + bb + '">' +
            '<span style="font-size:' + (isLast ? '14px;font-weight:700;color:#0F172A;' : '13.5px;font-weight:600;color:#334155;') + '">' + escapeHtml(sf.label) + '</span>' +
            '<span style="font-size:' + (isLast ? '15px' : '14px') + ';font-weight:700;color:#0F172A;">' + formatFieldDisplay(sf) + '</span>' +
          '</div>';
        }).join('');
      }
    }

    var salesHtml = salesFields.length > 0
      ? '<div style="border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;background:#FFFFFF;">' +
          '<div style="' + thStyle + 'text-align:center;">' + escapeHtml(cc.salesTitle || 'Sales & Achievement') + '</div>' +
          salesRowsHtml +
        '</div>'
      : '';

    var attachRowsHtml = attachFieldList.map(function (sf, i) {
      var val = numValById[sf.id] || 0;
      var pct = attachDenom > 0 ? (val / attachDenom) * 100 : 0;
      var bg = i % 2 === 0 ? '#FFFFFF' : rowAltBg;
      return '<tr style="background:' + bg + ';">' +
        '<td style="' + tdStyle + 'font-weight:600;color:#334155;">' + escapeHtml(sf.label) + '</td>' +
        '<td style="' + tdStyle + 'text-align:right;font-size:14px;font-weight:700;">' + val.toLocaleString('en-IN') + '</td>' +
        '<td style="' + tdStyle + 'text-align:right;font-weight:600;color:#475569;">' + pct.toFixed(attachDec) + '%</td>' +
      '</tr>';
    }).join('');

    var attachHtml = attachFieldList.length > 0
      ? '<div style="border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;background:#FFFFFF;">' +
          '<table style="width:100%;border-collapse:collapse;table-layout:fixed;">' +
            '<thead><tr>' +
              '<th style="' + thStyle + 'width:50%;text-align:left;">Parameters</th>' +
              '<th style="' + thStyle + 'width:25%;text-align:right;">Value</th>' +
              '<th style="' + thStyle + 'width:25%;text-align:right;">% Attach</th>' +
            '</tr></thead>' +
            '<tbody>' +
              attachRowsHtml +
              '<tr style="background:#F1F5F9;">' +
                '<td style="' + tdStyle + 'font-size:14px;font-weight:700;color:#0F172A;">' + escapeHtml(cc.totalAttachLabel || 'Total Attach') + '</td>' +
                '<td style="' + tdStyle + 'text-align:right;font-size:14px;font-weight:700;color:#0F172A;">' + totalAttach.toLocaleString('en-IN') + '</td>' +
                '<td style="' + tdStyle + 'text-align:right;font-size:14px;font-weight:700;color:#0F172A;">' + totalAttachPct.toFixed(attachDec) + '%</td>' +
              '</tr>' +
            '</tbody>' +
          '</table>' +
          (ds.showAttachBucket !== false
            ? '<div style="display:flex;align-items:center;justify-content:space-between;padding:' + padCell + ';background:#FFFFFF;border-top:1px solid #E2E8F0;">' +
                '<span style="font-size:13.5px;font-weight:600;color:#334155;font-family:' + fontCss + ';">% Attach Bucket</span>' +
                '<div style="padding:5px 14px;border-radius:6px;font-size:13px;font-weight:700;line-height:1.15;white-space:nowrap;text-align:center;background:' + bucket.bg + ';color:' + bucket.text + ';border:1px solid ' + bucket.border + ';font-family:Arial,Helvetica,sans-serif;">' + escapeHtml(bucket.label) + '</div>' +
              '</div>'
            : '') +
        '</div>'
      : '';

    var focusPos = cc.focusPosition || 'bottom';
    var bodySections = focusPos === 'top'
      ? (focusHtml + salesHtml + attachHtml)
      : (focusPos === 'middle' ? (salesHtml + focusHtml + attachHtml) : (salesHtml + attachHtml + focusHtml));

    cardEl.innerHTML =
      '<div id="sc-card-banner" style="background:' + theme.gradient + ';color:#FFFFFF;padding:20px 24px;" class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">' +
        '<div class="flex items-center gap-3 min-w-0">' +
          logoHtml +
          '<div class="min-w-0">' +
            '<div style="font-size:12px;font-weight:600;letter-spacing:0.02em;color:#CBD5E1;margin-bottom:4px;">' + escapeHtml(ds.storeHeaderLabel || 'Store') + '</div>' +
            '<div style="font-size:18px;font-weight:800;color:#FFFFFF;line-height:1.25;word-break:break-word;">' + escapeHtml(storeName) + '</div>' +
          '</div>' +
        '</div>' +
        '<div id="sc-card-score-wrap" class="border-t border-white/15 pt-2 sm:border-t-0 sm:pt-0 text-left sm:text-right shrink-0">' +
          '<div style="font-size:12px;font-weight:600;letter-spacing:0.02em;color:#CBD5E1;margin-bottom:4px;">' + escapeHtml(ds.scoreHeaderLabel || 'Score @') + '</div>' +
          '<div style="font-size:14px;font-weight:600;color:#E2E8F0;white-space:nowrap;">' + escapeHtml(scoreLabel) + '</div>' +
        '</div>' +
      '</div>' +
      '<div style="padding:24px;display:flex;flex-direction:column;gap:20px;">' +
        bodySections +
      '</div>';
  }

  // --- VIEW: USERS CRUD & REALTIME PAGE ACCESS ---
  function renderPageCheckboxGrid(selectedPages, disabledAll) {
    return (
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-xs p-md rounded-lg bg-light-surface border border-light-outline-variant">' +
        PAGE_LABELS.map(function (p) {
          var isChecked = disabledAll || selectedPages.indexOf(p.key) !== -1;
          return (
            '<label class="flex items-center gap-sm text-body-sm text-light-on-surface cursor-pointer">' +
              '<input type="checkbox" name="allowedPages" value="' + escapeHtml(p.key) + '"' + (isChecked ? ' checked' : '') + (disabledAll ? ' disabled' : '') + ' class="rounded border-light-outline-variant text-light-primary focus:ring-light-primary">' +
              '<span>' + escapeHtml(p.label) + '</span>' +
            '</label>'
          );
        }).join('') +
      '</div>'
    );
  }

  function renderUsersView() {
    var currentUser = Store.getSessionUser();
    var isAdmin = Store.isAdmin();
    var users = Store.getUsers();

    var memberCount = users.filter(function (u) { return u.role === 'store_manager'; }).length;
    $('create-user-btn').hidden = !isAdmin;
    $('bulk-access-btn').hidden = !isAdmin || memberCount === 0;
    if ($('bulk-whatsapp-btn')) $('bulk-whatsapp-btn').hidden = !isAdmin || memberCount === 0;
    $('users-heading').textContent = isAdmin ? 'Team Members' : 'My Profile';
    $('users-subheading').textContent = isAdmin
      ? 'Create users, assign roles, and toggle page access in real time.'
      : 'Your account details and active page permissions.';

    configureHeader({
      title: isAdmin ? 'Users' : 'Profile',
      subtitle: isAdmin ? users.length + (users.length === 1 ? ' member' : ' members') : getRoleMeta(currentUser.role).label,
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () { $('logout-header-btn').onclick = handleLogout; }
    });

    $('users-list-container').innerHTML = users.map(function (u) {
      var roleInfo = getRoleMeta(u.role);
      var roleBadge = roleInfo.badgeClass;
      var isSelf = u.id === currentUser.id;
      var accessBadges = u.role === 'admin'
        ? '<span class="px-sm py-0.5 rounded-full text-label-sm bg-light-success-container text-light-on-success-container">All Pages</span>'
        : ((u.allowedPages || []).length
            ? (u.allowedPages || []).map(function (k) {
                var found = PAGE_LABELS.find(function (p) { return p.key === k; });
                return '<span class="px-sm py-0.5 rounded-full text-[11px] bg-light-primary-container/70 text-light-on-primary-container">' + escapeHtml(found ? found.label : k) + '</span>';
              }).join('')
            : '<span class="px-sm py-0.5 rounded-full text-[11px] bg-light-warning-container text-light-on-warning-container">No Pages</span>');

      var adminActions = isAdmin
        ? '<button type="button" data-user-logs="' + escapeHtml(u.id) + '" data-user-name="' + escapeHtml(u.name) + '" class="btn btn-secondary btn-sm">Login Logs</button>' +
          '<button type="button" data-edit-user="' + escapeHtml(u.id) + '" class="btn btn-outline-primary btn-sm">Edit &amp; Access</button>' +
          (!isSelf ? '<button type="button" data-delete-user="' + escapeHtml(u.id) + '" aria-label="Delete user" class="btn-icon btn-icon-danger"><span class="material-symbols-outlined text-title-md">delete</span></button>' : '')
        : '';

      return (
        '<article class="w-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-md sm:p-lg flex flex-col gap-md shadow-sm">' +
          '<div class="flex items-center justify-between gap-sm">' +
            '<div class="flex items-center gap-sm sm:gap-md min-w-0 flex-1">' +
              '<div class="w-10 h-10 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center text-label-lg font-semibold shrink-0">' + escapeHtml(u.initials) + '</div>' +
              '<div class="min-w-0 flex-1">' +
                '<div class="text-label-lg text-light-on-surface truncate">' + escapeHtml(u.name) + (isSelf ? ' (You)' : '') + '</div>' +
                '<div class="text-body-sm text-light-on-surface-variant truncate">' + escapeHtml(u.email) + (u.whatsappNumber ? ' &bull; <span class="text-emerald-700 font-medium tabular-nums">WA: +' + escapeHtml(u.whatsappNumber) + '</span>' : '') + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="flex items-center gap-xs shrink-0">' +
              '<span data-app-badge="' + escapeHtml(u.id) + '" hidden class="px-sm py-xs rounded-full text-[11px] font-semibold bg-sky-100 text-sky-800 border border-sky-200">App Installed</span>' +
              '<span class="px-sm py-xs rounded-full text-label-sm font-medium ' + roleBadge + '">' + escapeHtml(roleInfo.label) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="pt-sm border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-sm">' +
            '<div class="flex flex-wrap items-center gap-xs min-w-0">' + accessBadges + '</div>' +
            '<div class="flex items-center gap-xs shrink-0">' + adminActions + '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    if (isAdmin) {
      Store.getAuthToken().then(function (token) {
        if (!token) return;
        fetchWithTimeout('/api/admin/app-installs', { headers: { 'Authorization': 'Bearer ' + token } }, 8000)
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            var set = {};
            ((d && d.app_user_ids) || []).forEach(function (id) { set[id] = true; });
            document.querySelectorAll('[data-app-badge]').forEach(function (el) {
              el.hidden = !set[el.getAttribute('data-app-badge')];
            });
          }).catch(function () {});
      }).catch(function () {});
    }
  }

  function openCreateUserModal() {
    if (!Store.isAdmin()) return;
    var defaultPages = ['forms', 'tasks', 'reports', 'create-report'];
    openModal('Create Store User',
      '<form id="admin-create-user-form" class="flex flex-col gap-md">' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Store Name / Name</span><input name="name" type="text" required maxlength="80" placeholder="Enter store or manager name" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Email Address</span><input name="email" type="email" required maxlength="254" placeholder="Email address" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Manager WhatsApp Number (optional)</span><input name="whatsappNumber" type="tel" maxlength="15" placeholder="WhatsApp number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant tabular-nums"></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Password (min 8 chars)</span><input name="password" type="password" required minlength="8" maxlength="128" placeholder="Temporary password" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Role</span><select id="cu-role" name="role" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"><option value="store_manager" selected>Store Manager</option><option value="asm">Area Sales Manager</option><option value="admin">Admin</option></select></label>' +
        '<div class="flex flex-col gap-xs"><span class="text-label-md">Allowed Pages</span><div id="cu-pages-wrap">' + renderPageCheckboxGrid(defaultPages, false) + '</div></div>' +
        '<label class="flex items-start gap-sm p-sm rounded-lg bg-light-surface border border-light-outline-variant text-body-sm text-light-on-surface cursor-pointer">' +
          '<input id="cu-admin-approve" name="adminApproved" type="checkbox" required class="mt-0.5 rounded border-light-outline-variant text-light-primary focus:ring-light-primary">' +
          '<span><strong>Admin Approval:</strong> I approve creating this user account.</span>' +
        '</label>' +
        '<button type="submit" id="cu-submit-btn" class="btn btn-primary btn-lg btn-block">Approve &amp; Create User</button>' +
      '</form>'
    );

    $('cu-role').onchange = function () {
      var roleVal = $('cu-role').value;
      var isAdm = roleVal === 'admin';
      $('cu-pages-wrap').innerHTML = renderPageCheckboxGrid(isAdm ? Store.ALL_PAGES : defaultPages, isAdm);
    };

    $('admin-create-user-form').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      if (!$('cu-admin-approve').checked) {
        showToast('Admin approval is required before creating a user.', 'error');
        return;
      }
      var role = fd.get('role');
      var allowedPages = role === 'admin' ? Store.ALL_PAGES.slice() : fd.getAll('allowedPages');
      var ok = await confirmActionDialog({
        title: 'Create User Account?',
        message: 'Create ' + getRoleMeta(role).label + ' account for "' + String(fd.get('name') || '').trim() + '" (' + String(fd.get('email') || '').trim() + ')?',
        confirmText: 'Create User'
      });
      if (!ok) return;
      var btn = $('cu-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Creating...';
      try {
        var result = await Store.createUser({
          name: fd.get('name'),
          email: fd.get('email'),
          password: fd.get('password'),
          role: role,
          whatsappNumber: fd.get('whatsappNumber'),
          allowedPages: allowedPages
        });
        closeModal();
        showToast(result.viaEdgeFn ? 'User created & confirmed!' : 'User created! (May need email confirmation if enabled.)');
        renderUsersView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Create User';
      }
    };
  }

  function openEditUserModal(userId) {
    if (!Store.isAdmin()) return;
    var u = Store.getUserById(userId);
    if (!u) return;
    var isSelf = u.id === Store.getSessionUser().id;

    openModal('Edit User & Page Access',
      '<form id="admin-edit-user-form" class="flex flex-col gap-md">' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Store Name / Name</span><input name="name" type="text" required maxlength="80" value="' + escapeHtml(u.name) + '" placeholder="Enter store or manager name" class="w-full px-md py-sm rounded-lg border border-light-outline-variant"></label>' +
        '<div class="text-body-sm text-light-on-surface-variant">Email: <strong>' + escapeHtml(u.email) + '</strong></div>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Manager WhatsApp Number</span><input name="whatsappNumber" type="tel" maxlength="15" value="' + escapeHtml(u.whatsappNumber || '') + '" placeholder="WhatsApp number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant tabular-nums"></label>' +
        '<label class="flex flex-col gap-xs"><span class="text-label-md">Role</span><select id="eu-role" name="role" ' + (isSelf ? 'disabled' : '') + ' class="w-full px-md py-sm rounded-lg border border-light-outline-variant"><option value="store_manager"' + (u.role === 'store_manager' ? ' selected' : '') + '>Store Manager</option><option value="asm"' + (u.role === 'asm' ? ' selected' : '') + '>Area Sales Manager</option><option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>Admin</option></select></label>' +
        '<div class="flex flex-col gap-xs"><span class="text-label-md">Allowed Pages (updates live!)</span><div id="eu-pages-wrap">' + renderPageCheckboxGrid(u.allowedPages || [], u.role === 'admin') + '</div></div>' +
        '<button type="submit" id="eu-submit-btn" class="btn btn-primary btn-lg btn-block">Save Changes</button>' +
      '</form>'
    );

    $('eu-role').onchange = function () {
      var roleVal = $('eu-role').value;
      var isAdm = roleVal === 'admin';
      var fallbackPages = ['forms', 'tasks', 'reports', 'create-report'];
      $('eu-pages-wrap').innerHTML = renderPageCheckboxGrid(isAdm ? Store.ALL_PAGES : (u.allowedPages || fallbackPages), isAdm);
    };

    $('admin-edit-user-form').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var role = isSelf ? 'admin' : fd.get('role');
      var allowedPages = role === 'admin' ? Store.ALL_PAGES.slice() : fd.getAll('allowedPages');
      var ok = await confirmActionDialog({
        title: 'Save User Changes?',
        message: 'Update account details & permissions for "' + String(fd.get('name') || '').trim() + '"?',
        confirmText: 'Save Changes'
      });
      if (!ok) return;
      var btn = $('eu-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        await Store.updateUser(u.id, {
          name: fd.get('name'),
          role: role,
          whatsappNumber: fd.get('whatsappNumber'),
          allowedPages: allowedPages
        });
        closeModal();
        showToast('Permissions saved & synced live!');
        renderUsersView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Changes';
      }
    };
  }

  function openBulkMembersAccessModal() {
    if (!Store.isAdmin()) return;
    var members = Store.getUsers().filter(function (u) { return u.role === 'store_manager'; });
    if (!members.length) {
      showToast('No Store Manager accounts found to update.', 'error');
      return;
    }

    var currentMemberPages = Array.isArray(members[0].allowedPages) ? members[0].allowedPages.slice() : ['forms', 'tasks', 'reports', 'create-report'];

    openModal('All Store Managers Access (' + members.length + ')',
      '<form id="admin-bulk-access-form" class="flex flex-col gap-md">' +
        '<p class="text-body-sm text-light-on-surface-variant">Select which pages <strong>all ' + members.length + ' Store Manager accounts</strong> can access. Admin accounts keep full access.</p>' +
        '<div class="flex flex-wrap items-center gap-xs">' +
          '<button type="button" id="bulk-preset-reports" class="btn btn-secondary btn-sm">Reports Only</button>' +
          '<button type="button" id="bulk-preset-all" class="btn btn-secondary btn-sm">Select All</button>' +
          '<button type="button" id="bulk-preset-none" class="btn btn-secondary btn-sm">Clear All</button>' +
        '</div>' +
        '<div id="bulk-pages-wrap">' + renderPageCheckboxGrid(currentMemberPages, false) + '</div>' +
        '<button type="submit" id="bulk-submit-btn" class="btn btn-primary btn-lg btn-block">Apply to All ' + members.length + ' Members</button>' +
      '</form>'
    );

    $('bulk-preset-reports').onclick = function () {
      $('bulk-pages-wrap').innerHTML = renderPageCheckboxGrid(['reports'], false);
    };
    $('bulk-preset-all').onclick = function () {
      $('bulk-pages-wrap').innerHTML = renderPageCheckboxGrid(Store.ALL_PAGES.filter(function (p) { return p !== 'users'; }), false);
    };
    $('bulk-preset-none').onclick = function () {
      $('bulk-pages-wrap').innerHTML = renderPageCheckboxGrid([], false);
    };

    $('admin-bulk-access-form').onsubmit = async function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var allowedPages = fd.getAll('allowedPages');
      var ok = await confirmActionDialog({
        title: 'Update All Store Managers?',
        message: 'Apply selected page permissions to all ' + members.length + ' Store Manager accounts?',
        confirmText: 'Apply to All'
      });
      if (!ok) return;
      var btn = $('bulk-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Updating all members...';
      try {
        var count = await Store.updateAllMembersAccess(allowedPages);
        closeModal();
        showToast('Access updated for all ' + count + ' members!');
        renderUsersView();
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Apply to All ' + members.length + ' Members';
      }
    };
  }

  function openDeleteUserModal(userId) {
    var u = Store.getUserById(userId);
    if (!u) return;
    openModal('Delete User?',
      '<p class="text-body-sm text-light-on-surface-variant">Remove <strong>' + escapeHtml(u.name) + '</strong> (' + escapeHtml(u.email) + ') from Team Operations Portal?</p>' +
      '<div class="flex items-center gap-sm pt-xs">' +
        '<button type="button" id="cancel-del-user" class="btn btn-secondary btn-md flex-1">Cancel</button>' +
        '<button type="button" id="confirm-del-user" class="btn btn-md flex-1 bg-light-error text-light-on-error hover:opacity-90">Delete</button>' +
      '</div>'
    );
    $('cancel-del-user').onclick = closeModal;
    $('confirm-del-user').onclick = async function () {
      $('confirm-del-user').disabled = true;
      try {
        await Store.deleteUser(userId);
        closeModal();
        showToast('User removed.');
        renderUsersView();
      } catch (err) {
        showError(err);
        $('confirm-del-user').disabled = false;
      }
    };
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
    document.addEventListener('click', function (e) {
      var link = e.target.closest('a[data-link]');
      if (!link) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      var href = link.getAttribute('href') || '';
      if (!href.startsWith('/')) return;
      e.preventDefault();
      navigate(PATH_TO_ROUTE[href.replace(/\/+$/, '')] || 'not-found');
    });

    window.addEventListener('popstate', function () {
      navigate(parseRouteFromLocation(), { replace: true });
    });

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
      },
      onRealtimeStatus: function (status) {
        var badge = $('live-sync-badge');
        if (badge) badge.hidden = status !== 'SUBSCRIBED';
      },
      onRealtimeChange: function () {
        // Re-evaluate access & re-render active screen live!
        if (!Store.getSessionUser()) return;
        navigate(appState.currentRoute, { replace: true, silent: true });
      }
    });

    $('modal-close-btn').addEventListener('click', closeModal);
    $('modal-backdrop').addEventListener('click', function (e) {
      if (e.target === $('modal-backdrop')) closeModal();
    });
    $('no-access-signout-btn').addEventListener('click', handleLogout);

    // Forms List + Subtabs + Tracker + Responses
    document.querySelectorAll('.forms-subtab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        appState.formsSubTab = btn.getAttribute('data-forms-subtab');
        renderFormsView();
      });
    });
    if ($('tracker-form-select')) {
      $('tracker-form-select').addEventListener('change', function (e) {
        appState.trackerFormId = e.target.value;
        refreshLiveTracker(false);
      });
    }
    if ($('tracker-assign-btn')) {
      $('tracker-assign-btn').addEventListener('click', function () {
        if (appState.trackerFormId) openAssignStoresModal(appState.trackerFormId);
      });
    }
    document.querySelectorAll('.tracker-filter-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        appState.trackerFilter = chip.getAttribute('data-tracker-filter');
        document.querySelectorAll('.tracker-filter-chip').forEach(function (c) {
          c.className = 'tracker-filter-chip chip' + (c === chip ? ' chip-active' : '');
        });
        refreshLiveTracker(true);
      });
    });
    if ($('tracker-list-container')) {
      $('tracker-list-container').addEventListener('click', async function (e) {
        var copyLinkBtn = e.target.closest('button[data-copy-task-link]');
        if (copyLinkBtn) {
          copyTextToClipboard(copyLinkBtn.getAttribute('data-copy-task-link')).then(function () {
            copyLinkBtn.textContent = 'Copied!';
            showToast('Store task link copied!');
            setTimeout(function () { copyLinkBtn.textContent = 'Copy Link'; }, 1500);
          });
          return;
        }
        var shareLinkBtn = e.target.closest('button[data-share-task-link]');
        if (shareLinkBtn) {
          shareTaskLink({
            url: shareLinkBtn.getAttribute('data-share-task-link'),
            storeName: shareLinkBtn.getAttribute('data-share-store') || 'Store',
            formTitle: shareLinkBtn.getAttribute('data-share-form') || 'Task',
            dueDate: shareLinkBtn.getAttribute('data-share-due') || ''
          });
          return;
        }
        var copyBtn = e.target.closest('button[data-copy-reminder]');
        if (copyBtn && navigator.clipboard) {
          navigator.clipboard.writeText(copyBtn.getAttribute('data-copy-reminder')).then(function () {
            showToast('Reminder copied to clipboard!');
          }).catch(function () {});
          return;
        }
        var hdBtn = e.target.closest('button[data-tracker-hard-delete]');
        if (hdBtn && Store.isAdmin()) {
          var okHd = await confirmActionDialog({
            title: 'Hard Delete Task?',
            message: 'Permanent Action: This will permanently delete this Task and ALL submitted store responses linked to it from the database. This cannot be undone.',
            confirmText: 'Yes, Permanently Delete',
            isDanger: true
          });
          if (!okHd) return;
          hdBtn.disabled = true;
          try {
            var res = await Store.hardDeleteTask(hdBtn.getAttribute('data-tracker-hard-delete'));
            showToast(res.message || 'Task permanently deleted.');
            refreshLiveTracker(false);
          } catch (err) {
            showError(err);
          } finally {
            hdBtn.disabled = false;
          }
        }
      });
    }
    if ($('resp-form-select')) {
      $('resp-form-select').addEventListener('change', function (e) {
        appState.respFormId = e.target.value;
        loadFormResponsesData();
      });
    }
    ['resp-store-filter', 'resp-from-filter', 'resp-to-filter'].forEach(function (id) {
      if ($(id)) $(id).addEventListener('input', loadFormResponsesData);
    });
    document.querySelectorAll('.resp-view-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        appState.respView = btn.getAttribute('data-resp-view');
        document.querySelectorAll('.resp-view-btn').forEach(function (b) {
          var active = b === btn;
          b.className = 'resp-view-btn btn btn-sm text-[12px] ' + (active ? 'btn-secondary shadow-xs' : 'text-light-on-surface-variant');
        });
        renderResponsesContent();
      });
    });
    if ($('resp-export-xlsx-btn')) {
      $('resp-export-xlsx-btn').addEventListener('click', exportResponsesToExcel);
    }
    window.addEventListener('focus', function () {
      if (appState.currentRoute === 'forms' && appState.formsSubTab === 'tracker' && Store.canManageTasks()) {
        refreshLiveTracker(true);
      }
    });

    $('new-form-btn').addEventListener('click', startNewForm);
    $('forms-list-container').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');
      if (action === 'fill') openFillFormModal(id, null);
      else if (action === 'assign' && Store.canManageTasks()) openAssignStoresModal(id);
      else if (action === 'edit' && Store.isAdmin()) {
        appState.editingForm = JSON.parse(JSON.stringify(Store.getFormById(id)));
        appState.editingForm.isNew = false;
        navigate('form-builder');
      } else if (action === 'hard-delete' && Store.isAdmin()) {
        var okHdForm = await confirmActionDialog({
          title: 'Hard Delete Form?',
          message: 'Permanent Action: This will permanently delete this Form, all assigned tasks, and ALL submitted store responses from the database. This cannot be undone.',
          confirmText: 'Yes, Permanently Delete',
          isDanger: true
        });
        if (!okHdForm) return;
        btn.disabled = true;
        try {
          var hdRes = await Store.hardDeleteForm(id);
          showToast(hdRes.message || 'Form permanently deleted.');
          renderFormsView();
        } catch (err) {
          showError(err);
        } finally {
          btn.disabled = false;
        }
      } else if (action === 'delete' && Store.isAdmin()) {
        var delForm = Store.getFormById(id);
        var okDelForm = await confirmActionDialog({
          title: 'Delete Form?',
          message: 'Permanently delete "' + (delForm ? delForm.title : 'this form') + '" and all its tasks/responses?',
          confirmText: 'Delete',
          isDanger: true
        });
        if (!okDelForm) return;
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
    ['builder-setting-active', 'builder-setting-multiple', 'builder-setting-shareable', 'builder-setting-restrict-dup'].forEach(function (switchId) {
      if ($(switchId)) {
        $(switchId).addEventListener('click', function () {
          var next = $(switchId).getAttribute('aria-checked') !== 'true';
          setSwitchState($(switchId), next);
          if (switchId === 'builder-setting-restrict-dup') {
            if (appState.editingForm) appState.editingForm.settings.allowDuplicates = !next;
            renderBuilderQuestions();
          }
        });
      }
    });
    if ($('builder-setting-priority')) {
      $('builder-setting-priority').addEventListener('change', function () {
        if (!appState.editingForm) return;
        appState.editingForm.settings.priority = $('builder-setting-priority').value === 'P2' ? 'P2' : 'P1';
      });
    }
    $('builder-form-title').addEventListener('input', function () {
      if (!appState.editingForm) return;
      appState.editingForm.title = $('builder-form-title').value;
      $('header-title').textContent = appState.editingForm.title.trim() || 'New Form';
    });
    $('builder-add-question-btn').addEventListener('click', function () {
      if (!appState.editingForm) return;
      if (appState.editingForm.questions.length >= 50) return showToast('Maximum 50 questions per form.', 'error');
      appState.editingForm.questions.push({ id: Store.uid('q'), label: '', type: 'Short Text', options: [], hint: '', condition: null, required: false });
      renderBuilderQuestions();
    });
    $('builder-questions-list').addEventListener('input', function (e) {
      var idx = e.target.getAttribute('data-q-index');
      var field = e.target.getAttribute('data-q-field');
      var condField = e.target.getAttribute('data-q-cond-field');
      if (idx == null) return;
      var q = appState.editingForm.questions[Number(idx)];
      if (field === 'label') q.label = e.target.value;
      else if (field === 'hint') q.hint = e.target.value;
      else if (field === 'options') {
        q.options = e.target.value.split(',').map(function (s) { return s.trim().slice(0, 80); }).filter(Boolean).slice(0, 30);
      } else if (condField === 'value' && q.condition) {
        q.condition.value = e.target.value;
      }
    });
    $('builder-questions-list').addEventListener('change', function (e) {
      var condToggleIdx = e.target.getAttribute('data-q-cond-toggle');
      if (condToggleIdx != null) {
        var cIdx = Number(condToggleIdx);
        var cq = appState.editingForm.questions[cIdx];
        var prevQ = appState.editingForm.questions[cIdx - 1];
        cq.condition = e.target.checked
          ? { enabled: true, questionId: prevQ ? prevQ.id : '', operator: 'equals', value: '' }
          : null;
        renderBuilderQuestions();
        return;
      }
      var condField = e.target.getAttribute('data-q-cond-field');
      if (condField) {
        var cfIdx = Number(e.target.getAttribute('data-q-index'));
        var cfQ = appState.editingForm.questions[cfIdx];
        if (cfQ.condition) cfQ.condition[condField] = e.target.value;
        return;
      }
      if (e.target.getAttribute('data-q-field') !== 'type') return;
      var idx = Number(e.target.getAttribute('data-q-index'));
      var q = appState.editingForm.questions[idx];
      q.type = e.target.value;
      if (['Dropdown', 'Multiple Choice', 'Checkboxes'].indexOf(q.type) >= 0 && (!q.options || q.options.length === 0)) {
        q.options = ['Yes', 'No'];
      }
      renderBuilderQuestions();
    });
    $('builder-questions-list').addEventListener('click', function (e) {
      var pkBtn = e.target.closest('button[data-q-pk]');
      if (pkBtn) {
        var pkIdx = Number(pkBtn.getAttribute('data-q-pk'));
        var wasPk = !!appState.editingForm.questions[pkIdx].isPrimaryKey;
        appState.editingForm.questions.forEach(function (qq) { qq.isPrimaryKey = false; });
        appState.editingForm.questions[pkIdx].isPrimaryKey = !wasPk;
        renderBuilderQuestions();
        return;
      }
      var dup = e.target.closest('button[data-q-duplicate]');
      if (dup) {
        var dIdx = Number(dup.getAttribute('data-q-duplicate'));
        var copy = JSON.parse(JSON.stringify(appState.editingForm.questions[dIdx]));
        copy.id = Store.uid('q');
        appState.editingForm.questions.splice(dIdx + 1, 0, copy);
        renderBuilderQuestions();
        return;
      }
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
        var target = mIdx + (mv.getAttribute('data-q-move') === 'up' ? -1 : 1);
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
      var copyLinkBtn = e.target.closest('button[data-copy-task-link]');
      if (copyLinkBtn) {
        copyTextToClipboard(copyLinkBtn.getAttribute('data-copy-task-link')).then(function () {
          copyLinkBtn.textContent = 'Copied!';
          showToast('Store task link copied!');
          setTimeout(function () { copyLinkBtn.textContent = 'Copy Link'; }, 1500);
        });
        return;
      }
      var shareLinkBtn = e.target.closest('button[data-share-task-link]');
      if (shareLinkBtn) {
        shareTaskLink({
          url: shareLinkBtn.getAttribute('data-share-task-link'),
          storeName: shareLinkBtn.getAttribute('data-share-store') || 'Store',
          formTitle: shareLinkBtn.getAttribute('data-share-form') || 'Task',
          dueDate: shareLinkBtn.getAttribute('data-share-due') || ''
        });
        return;
      }
      var openBtn = e.target.closest('button[data-open-task]');
      if (openBtn) {
        var t = Store.getTasks().find(function (x) { return x.id === openBtn.getAttribute('data-open-task'); });
        if (t) openFillFormModal(t.formId, t.id);
        return;
      }
      var hdTaskBtn = e.target.closest('button[data-hard-delete-task]');
      if (hdTaskBtn && Store.isAdmin()) {
        var okHdTask = await confirmActionDialog({
          title: 'Hard Delete Task?',
          message: 'Permanent Action: This will permanently delete this Task and ALL submitted store responses linked to it from the database. This cannot be undone.',
          confirmText: 'Yes, Permanently Delete',
          isDanger: true
        });
        if (!okHdTask) return;
        hdTaskBtn.disabled = true;
        try {
          var hdTaskRes = await Store.hardDeleteTask(hdTaskBtn.getAttribute('data-hard-delete-task'));
          showToast(hdTaskRes.message || 'Task permanently deleted.');
          renderTasksView();
        } catch (err) {
          showError(err);
        } finally {
          hdTaskBtn.disabled = false;
        }
        return;
      }
      var delBtn = e.target.closest('button[data-delete-task]');
      if (delBtn && Store.canManageTasks()) {
        var okDelTask = await confirmActionDialog({
          title: 'Delete Task?',
          message: 'Remove this assigned task from the list?',
          confirmText: 'Delete',
          isDanger: true
        });
        if (!okDelTask) return;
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

    if ($('slot-tracker-date')) {
      $('slot-tracker-date').addEventListener('change', loadSlotExportTracker);
    }
    if ($('slot-tracker-refresh-btn')) {
      $('slot-tracker-refresh-btn').addEventListener('click', loadSlotExportTracker);
    }
    if ($('slot-tracker-export-btn')) {
      $('slot-tracker-export-btn').addEventListener('click', exportSlotMatrixExcel);
    }
    if ($('slot-tracker-png-btn')) {
      $('slot-tracker-png-btn').addEventListener('click', exportSlotTrackerPng);
    }
    if ($('slot-tracker-push-btn')) {
      $('slot-tracker-push-btn').addEventListener('click', sendPushAlertToPendingStores);
    }

    // Report Format Setup
    $('format-add-field-btn').addEventListener('click', function () {
      if (appState.formatDraft.requiredFields.length >= 20) return showToast('Maximum 20 custom fields allowed.', 'error');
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
      var mv = e.target.closest('button[data-rf-move]');
      if (mv) {
        var pos = Number(mv.getAttribute('data-rf-pos'));
        var dir = Number(mv.getAttribute('data-rf-move'));
        var arr = appState.formatDraft.requiredFields;
        var next = pos + dir;
        if (next >= 0 && next < arr.length) {
          var tmp = arr[pos];
          arr[pos] = arr[next];
          arr[next] = tmp;
          renderFormatFields();
        }
        return;
      }
      var rem = e.target.closest('button[data-rf-remove]');
      if (!rem) return;
      appState.formatDraft.requiredFields.splice(Number(rem.getAttribute('data-rf-remove')), 1);
      renderFormatFields();
    });

    var rfDragFrom = null;
    $('format-fields-list').addEventListener('dragstart', function (e) {
      var row = e.target.closest('[data-rf-row]');
      if (!row) return;
      rfDragFrom = Number(row.getAttribute('data-rf-row'));
      row.classList.add('opacity-60');
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    });
    $('format-fields-list').addEventListener('dragover', function (e) {
      var row = e.target.closest('[data-rf-row]');
      if (!row || rfDragFrom === null) return;
      e.preventDefault();
      row.classList.add('border-blue-500', 'ring-2', 'ring-blue-500/20');
    });
    $('format-fields-list').addEventListener('dragleave', function (e) {
      var row = e.target.closest('[data-rf-row]');
      if (row) row.classList.remove('border-blue-500', 'ring-2', 'ring-blue-500/20');
    });
    $('format-fields-list').addEventListener('drop', function (e) {
      var row = e.target.closest('[data-rf-row]');
      if (!row || rfDragFrom === null) return;
      e.preventDefault();
      row.classList.remove('border-blue-500', 'ring-2', 'ring-blue-500/20');
      var toIdx = Number(row.getAttribute('data-rf-row'));
      if (toIdx !== rfDragFrom) {
        var arr = appState.formatDraft.requiredFields;
        var moved = arr.splice(rfDragFrom, 1)[0];
        arr.splice(toIdx, 0, moved);
        renderFormatFields();
      }
      rfDragFrom = null;
    });
    $('format-fields-list').addEventListener('dragend', function () {
      rfDragFrom = null;
      $('format-fields-list').querySelectorAll('[data-rf-row]').forEach(function (r) {
        r.classList.remove('opacity-60', 'border-blue-500', 'ring-2', 'ring-blue-500/20');
      });
    });
    $('toggle-include-kpi').addEventListener('click', function () {
      appState.formatDraft.includeKpi = !appState.formatDraft.includeKpi;
      setSwitchState($('toggle-include-kpi'), appState.formatDraft.includeKpi);
    });
    $('toggle-include-signature').addEventListener('click', function () {
      appState.formatDraft.includeSignature = !appState.formatDraft.includeSignature;
      setSwitchState($('toggle-include-signature'), appState.formatDraft.includeSignature);
    });
    ['toggle-style-zebra', 'toggle-style-logo', 'toggle-style-ach-box', 'toggle-style-bucket'].forEach(function (swId) {
      if ($(swId)) {
        $(swId).addEventListener('click', function () {
          var next = $(swId).getAttribute('aria-checked') !== 'true';
          setSwitchState($(swId), next);
        });
      }
    });
    if ($('format-style-preset')) {
      $('format-style-preset').addEventListener('change', function () {
        var presetColors = {
          'royal-blue': { start: '#0F172A', end: '#1E3A8A', accent: '#1E3A8A' },
          'emerald':    { start: '#064E3B', end: '#059669', accent: '#065F46' },
          'dark-slate': { start: '#0F172A', end: '#334155', accent: '#0F172A' },
          'purple':     { start: '#3B0764', end: '#6D28D9', accent: '#5B21B6' }
        };
        var p = presetColors[$('format-style-preset').value];
        if (p) {
          if ($('format-style-header-start')) $('format-style-header-start').value = p.start;
          if ($('format-style-header-end')) $('format-style-header-end').value = p.end;
          if ($('format-style-table-bg')) $('format-style-table-bg').value = p.accent;
          if ($('format-style-accent')) $('format-style-accent').value = p.accent;
        }
      });
    }
    if ($('format-reset-style-btn')) {
      $('format-reset-style-btn').addEventListener('click', function () {
        if ($('format-style-preset')) $('format-style-preset').value = 'royal-blue';
        if ($('format-style-font')) $('format-style-font').value = 'serif';
        if ($('format-style-header-start')) $('format-style-header-start').value = '#0F172A';
        if ($('format-style-header-end')) $('format-style-header-end').value = '#1E3A8A';
        if ($('format-style-table-bg')) $('format-style-table-bg').value = '#1E3A8A';
        if ($('format-style-accent')) $('format-style-accent').value = '#1E3A8A';
        if ($('format-style-radius')) $('format-style-radius').value = '16';
        if ($('format-style-density')) $('format-style-density').value = 'standard';
        if ($('format-style-store-label')) $('format-style-store-label').value = 'Store';
        if ($('format-style-score-label')) $('format-style-score-label').value = 'Score @';
        if ($('format-style-caption-mode')) $('format-style-caption-mode').value = 'slot';
        if ($('format-style-custom-caption')) $('format-style-custom-caption').value = '';
        updateFormatCaptionPreviewUI();
        if ($('toggle-style-zebra')) setSwitchState($('toggle-style-zebra'), true);
        if ($('toggle-style-logo')) setSwitchState($('toggle-style-logo'), false);
        if ($('toggle-style-ach-box')) setSwitchState($('toggle-style-ach-box'), true);
        if ($('toggle-style-bucket')) setSwitchState($('toggle-style-bucket'), true);
        showToast('Design style reset to defaults. Click Save to apply.');
      });
    }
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

    // Scorecard Mode Preset Switcher & Calculation Preview (Admin)
    if ($('format-mode-switcher')) {
      $('format-mode-switcher').querySelectorAll('[data-sc-preset]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          applyFormatScorecardPreset(btn.getAttribute('data-sc-preset'));
        });
      });
    }
    if ($('format-style-caption-mode')) {
      $('format-style-caption-mode').addEventListener('change', updateFormatCaptionPreviewUI);
    }
    if ($('format-style-custom-caption')) {
      $('format-style-custom-caption').addEventListener('input', updateFormatCaptionPreviewUI);
    }
    ['format-calc-ach-num', 'format-calc-ach-denom', 'format-calc-attach-denom'].forEach(function (selId) {
      if ($(selId)) $(selId).addEventListener('change', updateFormatCalcFormulaPreview);
    });

    // Scorecard Input Fields CRUD (Admin)
    if ($('format-add-sc-field-btn')) {
      $('format-add-sc-field-btn').addEventListener('click', function () {
        if (!appState.formatDraft) return;
        if (!Array.isArray(appState.formatDraft.scorecardFields)) appState.formatDraft.scorecardFields = [];
        if (appState.formatDraft.scorecardFields.length >= 25) return showToast('Maximum 25 scorecard fields.', 'error');
        appState.formatDraft.scorecardFields.push({
          id: Store.uid('sf'),
          label: '',
          type: 'Number',
          section: 'sales',
          required: false
        });
        renderFormatScorecardFields();
        refreshFormatCalcFieldSelectors();
      });
    }
    if ($('format-sc-fields-list')) {
      $('format-sc-fields-list').addEventListener('input', function (e) {
        var idx = Number(e.target.getAttribute('data-scf-index'));
        var prop = e.target.getAttribute('data-scf-prop');
        if (!appState.formatDraft || !appState.formatDraft.scorecardFields || Number.isNaN(idx) || !prop) return;
        if (prop === 'label') {
          appState.formatDraft.scorecardFields[idx].label = e.target.value;
          refreshFormatCalcFieldSelectors();
        }
      });
      $('format-sc-fields-list').addEventListener('change', function (e) {
        var idx = Number(e.target.getAttribute('data-scf-index'));
        var prop = e.target.getAttribute('data-scf-prop');
        if (!appState.formatDraft || !appState.formatDraft.scorecardFields || Number.isNaN(idx) || !prop) return;
        if (prop === 'required') {
          appState.formatDraft.scorecardFields[idx].required = !!e.target.checked;
        } else {
          appState.formatDraft.scorecardFields[idx][prop] = e.target.value;
          refreshFormatCalcFieldSelectors();
        }
      });
      $('format-sc-fields-list').addEventListener('click', function (e) {
        var moveBtn = e.target.closest('[data-scf-move]');
        if (moveBtn && appState.formatDraft && appState.formatDraft.scorecardFields) {
          var pos = Number(moveBtn.getAttribute('data-scf-pos'));
          var dir = Number(moveBtn.getAttribute('data-scf-move'));
          var list = appState.formatDraft.scorecardFields;
          var targetPos = pos + dir;
          if (targetPos >= 0 && targetPos < list.length) {
            var tmp = list[pos];
            list[pos] = list[targetPos];
            list[targetPos] = tmp;
            renderFormatScorecardFields();
            refreshFormatCalcFieldSelectors();
          }
          return;
        }
        var rmBtn = e.target.closest('[data-scf-remove]');
        if (rmBtn && appState.formatDraft && appState.formatDraft.scorecardFields) {
          var rIdx = Number(rmBtn.getAttribute('data-scf-remove'));
          appState.formatDraft.scorecardFields.splice(rIdx, 1);
          renderFormatScorecardFields();
          refreshFormatCalcFieldSelectors();
        }
      });
    }

    // Scorecard Builder (local-only state, resets immediately after PNG download)
    ['sc-sales-fields-list', 'sc-attach-fields-list'].forEach(function (listId) {
      if ($(listId)) {
        $(listId).addEventListener('input', function (e) {
          var fid = e.target && e.target.getAttribute ? e.target.getAttribute('data-sc-field') : '';
          if (!fid) return;
          appState.scorecardValues[fid] = e.target.value;
          syncScorecard();
        });
      }
    });
    $('sc-custom-fields-list').addEventListener('input', function (e) {
      var key = e.target.getAttribute('data-sc-custom');
      if (!key) return;
      appState.customReportData[key] = e.target.value;
      syncScorecard();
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

    if ($('sc-admin-store-select')) {
      $('sc-admin-store-select').addEventListener('change', function () {
        syncScorecard();
      });
    }

    document.querySelectorAll('.sc-theme-swatch').forEach(function (swatch) {
      swatch.addEventListener('click', function () {
        applyThemeToScorecard(swatch.getAttribute('data-theme'));
      });
    });
    $('sc-export-png-btn').addEventListener('click', function () {
      var curUser = Store.getSessionUser();
      if (curUser && curUser.role === 'store_manager' && ('Notification' in window) && ('PushManager' in window) && Notification.permission !== 'granted') {
        maybePromptPushNotifications(curUser);
        showToast('Please allow notifications to export your scorecard.', 'error');
        return;
      }
      var fmt = Store.getReportFormat();
      var scFields = (fmt && Array.isArray(fmt.scorecardFields) && fmt.scorecardFields.length)
        ? fmt.scorecardFields
        : Store.getDefaultScorecardFields();
      var missingField = scFields.find(function (sf) {
        return sf.required && String(appState.scorecardValues[sf.id] || '').trim() === '';
      });
      if (missingField) {
        if ($('sc-tab-enter')) $('sc-tab-enter').click();
        var missingEl = document.querySelector('[data-sc-field="' + missingField.id + '"]');
        if (missingEl) missingEl.focus();
        showToast('Please enter ' + (missingField.label || 'all required fields') + '.', 'error');
        return;
      }

      syncScorecard();
      var storeName = getActiveScorecardStoreName();
      var slug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      exportElementAsPng(
        $('sc-preview-card'),
        slug + '-Store-Report.png',
        $('sc-export-png-btn'),
        $('sc-export-png-label'),
        'Share Report',
        600,
        function () {
          fireScorecardPingNonBlocking(storeName);
          resetCreateReportForm();
          showToast('Report PNG downloaded! Form reset for next entry.');
        }
      );
    });

    if ($('sc-share-png-btn')) {
      $('sc-share-png-btn').addEventListener('click', async function () {
        if (!appState.lastExportBlob) {
          showToast('Generate a report PNG first.', 'error');
          return;
        }
        try {
          var shared = await sharePngBlob(appState.lastExportBlob, appState.lastExportFilename, appState.lastExportStoreName);
          if (!shared) {
            showToast('Sharing is not supported on this device. Use Save Report as PNG.', 'error');
          }
        } catch (err) {
          if (!err || err.name !== 'AbortError') {
            showToast('Could not open share sheet.', 'error');
          }
        }
      });
    }

    // Users CRUD
    $('create-user-btn').addEventListener('click', openCreateUserModal);
    $('bulk-access-btn').addEventListener('click', openBulkMembersAccessModal);
    if ($('bulk-whatsapp-btn')) {
      $('bulk-whatsapp-btn').addEventListener('click', function () {
        if (!Store.isAdmin()) return;
        openModal('Bulk Update Store Numbers',
          '<form id="bulk-wa-form" class="flex flex-col gap-md">' +
            '<p class="text-body-sm text-light-on-surface-variant">Paste one store per line in format <strong>Store Name, Number</strong>. 10-digit numbers automatically get <strong>91</strong> prefixed.</p>' +
            '<textarea name="rawText" rows="7" required placeholder="Store Name, Number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono text-[12px]"></textarea>' +
            '<button type="submit" id="bulk-wa-submit-btn" class="btn btn-primary btn-lg btn-block">Save All Store Numbers</button>' +
          '</form>'
        );
        $('bulk-wa-form').onsubmit = async function (e) {
          e.preventDefault();
          var rawText = new FormData(e.target).get('rawText');
          var btn = $('bulk-wa-submit-btn');
          btn.disabled = true;
          btn.textContent = 'Updating...';
          try {
            var res = await Store.bulkUpdateWhatsApp(rawText);
            closeModal();
            var msg = 'Updated ' + (res.updated_count || 0) + ' store WhatsApp number(s).';
            if (res.unmatched && res.unmatched.length) {
              msg += ' Unmatched: ' + res.unmatched.slice(0, 3).join(', ');
            }
            showToast(msg);
            renderUsersView();
          } catch (err) {
            showError(err);
          } finally {
            btn.disabled = false;
            btn.textContent = 'Save All Store Numbers';
          }
        };
      });
    }
    $('users-list-container').addEventListener('click', function (e) {
      var logsBtn = e.target.closest('button[data-user-logs]');
      if (logsBtn && Store.isAdmin()) {
        openUserLoginLogsModal(logsBtn.getAttribute('data-user-logs'), logsBtn.getAttribute('data-user-name'));
        return;
      }
      var editBtn = e.target.closest('button[data-edit-user]');
      if (editBtn && Store.isAdmin()) {
        openEditUserModal(editBtn.getAttribute('data-edit-user'));
        return;
      }
      var delBtn = e.target.closest('button[data-delete-user]');
      if (delBtn && Store.canManageTasks()) {
        openDeleteUserModal(delBtn.getAttribute('data-delete-user'));
      }
    });
    $('refresh-data-btn').addEventListener('click', async function () {
      var btn = $('refresh-data-btn');
      btn.disabled = true;
      try {
        await Store.syncAll();
        showToast('Data synced.');
        navigate(appState.currentRoute, { replace: true, silent: true });
      } catch (err) {
        showError(err);
      } finally {
        btn.disabled = false;
      }
    });
  }

  function initPwaInstall() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    }

    var isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean(window.navigator.standalone);
    if (isStandalone) return;

    var ua = window.navigator.userAgent || '';
    var isIos = /iPad|iPhone|iPod/i.test(ua) && !window.MSStream;
    var deferredPrompt = null;

    var wraps = [$('install-app-login-wrap'), $('install-app-header-wrap')].filter(Boolean);

    function setWrapsVisible(visible) {
      wraps.forEach(function (w) { w.hidden = !visible; });
    }

    if (isIos) {
      setWrapsVisible(true);
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      setWrapsVisible(true);
    });

    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      setWrapsVisible(false);
    });

    document.querySelectorAll('[data-install-app-btn]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (deferredPrompt) {
          await deferredPrompt.prompt();
          var choice = await deferredPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') {
            setWrapsVisible(false);
          }
          deferredPrompt = null;
          return;
        }
        if (isIos) {
          var tip = btn.parentElement && btn.parentElement.querySelector('[data-ios-install-tip]');
          if (tip) tip.hidden = !tip.hidden;
        }
      });
    });
  }

  async function renderPublicTaskPortal(tokenVal) {
    $('app-shell').hidden = true;
    showOnlyView('view-public-task');
    document.title = 'Store Task — Team Operations Portal';

    var bodyEl = $('public-task-body');
    var formWrap = $('public-task-form-wrap');
    var successWrap = $('public-task-success-wrap');
    formWrap.hidden = false;
    successWrap.hidden = true;

    try {
      var res = await fetchWithTimeout('/api/public/task/' + encodeURIComponent(tokenVal), {}, 15000);
      var data = await res.json();
      if (!res.ok || !data.form) {
        $('public-task-store').textContent = 'Store Task';
        $('public-task-title').textContent = 'Link Not Found';
        $('public-task-subtitle').textContent = data.error || 'This task link is invalid or expired.';
        bodyEl.innerHTML = '<p class="text-body-sm text-light-error">Unable to load task.</p>';
        return;
      }

      var form = data.form;
      var storeName = data.store_name || 'Store';
      $('public-task-store').textContent = 'Store: ' + storeName;
      $('public-task-due').textContent = data.due_date ? ('Due: ' + formatDate(data.due_date)) : '';
      $('public-task-title').textContent = form.title || 'Assigned Task';
      $('public-task-subtitle').textContent = form.subtitle || '';

      var settings = form.settings || { isActive: true, allowMultiple: true, deadline: '' };
      if (settings.isActive === false) {
        bodyEl.innerHTML = '<p class="text-body-sm text-light-error font-medium">This form is currently closed.</p>';
        return;
      }

      var draft = {};
      var fieldsHtml = (form.questions || []).map(function (q) {
        var reqMark = q.required ? ' <span class="text-light-error">*</span>' : '';
        var hintHtml = q.hint ? '<span class="text-[11px] text-light-on-surface-variant">' + escapeHtml(q.hint) + '</span>' : '';
        var control = '';
        if (q.type === 'Dropdown') {
          var opts = (q.options || []).map(function (o) {
            return '<option value="' + escapeHtml(o) + '">' + escapeHtml(o) + '</option>';
          }).join('');
          control = '<select name="' + escapeHtml(q.id) + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"><option value="">Select an option...</option>' + opts + '</select>';
        } else if (q.type === 'Multiple Choice') {
          control = '<div class="flex flex-col gap-xs">' + (q.options || []).map(function (o) {
            return '<label class="flex items-center gap-sm text-body-sm cursor-pointer"><input type="radio" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(o) + '" class="text-light-primary"><span>' + escapeHtml(o) + '</span></label>';
          }).join('') + '</div>';
        } else if (q.type === 'Checkboxes') {
          control = '<div class="flex flex-col gap-xs">' + (q.options || []).map(function (o) {
            return '<label class="flex items-center gap-sm text-body-sm cursor-pointer"><input type="checkbox" name="' + escapeHtml(q.id) + '" value="' + escapeHtml(o) + '" class="rounded text-light-primary"><span>' + escapeHtml(o) + '</span></label>';
          }).join('') + '</div>';
        } else if (q.type === 'Paragraph') {
          control = '<textarea rows="3" maxlength="2000" name="' + escapeHtml(q.id) + '" placeholder="Your answer..." class="w-full px-md py-sm rounded-lg border border-light-outline-variant resize-y"></textarea>';
        } else if (q.type === 'Number') {
          control = '<input type="number" step="any" name="' + escapeHtml(q.id) + '" placeholder="0" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono tabular-nums">';
        } else if (q.type === 'Mobile Number') {
          control = '<input type="tel" inputmode="numeric" maxlength="10" pattern="[0-9]{10}" data-pub-mobile-q="' + escapeHtml(q.id) + '" name="' + escapeHtml(q.id) + '" placeholder="10-digit mobile number" class="w-full px-md py-sm rounded-lg border border-light-outline-variant font-mono tabular-nums">' +
            '<span data-pub-mobile-count="' + escapeHtml(q.id) + '" class="text-[11px] text-light-on-surface-variant tabular-nums">0 / 10 digits</span>';
        } else if (q.type === 'Date') {
          control = '<input type="date" name="' + escapeHtml(q.id) + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
        } else if (q.type === 'Time') {
          control = '<input type="time" name="' + escapeHtml(q.id) + '" class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
        } else if (q.type === 'Photo Upload') {
          control = '<input type="file" accept="image/*" data-pub-photo-q="' + escapeHtml(q.id) + '" class="w-full text-body-sm">' +
            '<img data-pub-photo-preview="' + escapeHtml(q.id) + '" hidden alt="Uploaded preview" loading="lazy" decoding="async" class="mt-xs h-24 w-24 object-cover rounded-lg border border-light-outline-variant">';
        } else {
          control = '<input type="text" maxlength="1000" name="' + escapeHtml(q.id) + '" placeholder="Your answer..." class="w-full px-md py-sm rounded-lg border border-light-outline-variant">';
        }
        return '<div data-pub-q-wrap="' + escapeHtml(q.id) + '" class="flex flex-col gap-xs text-left"><span class="text-label-md text-light-on-surface break-anywhere">' + escapeHtml(q.label) + reqMark + '</span>' + hintHtml + control + '</div>';
      }).join('');

      bodyEl.innerHTML =
        '<form id="public-task-form" class="flex flex-col gap-md text-left" novalidate>' +
          '<div id="pub-dup-banner" hidden class="p-sm rounded-xl bg-red-50 border border-red-300 text-red-800 text-body-sm font-semibold"></div>' +
          fieldsHtml +
          '<button type="submit" id="public-task-submit-btn" class="btn btn-primary btn-lg btn-block">Submit Task</button>' +
        '</form>';

      function syncPublicConditions() {
        var formEl = $('public-task-form');
        if (!formEl) return;
        var fd = new FormData(formEl);
        (form.questions || []).forEach(function (q) {
          if (q.type === 'Photo Upload') return;
          draft[q.id] = q.type === 'Checkboxes' ? fd.getAll(q.id) : String(fd.get(q.id) || '').trim();
        });
        (form.questions || []).forEach(function (q) {
          var wrap = formEl.querySelector('[data-pub-q-wrap="' + q.id + '"]');
          if (wrap) wrap.hidden = !isQuestionVisible(q, draft);
        });
      }

      $('public-task-form').addEventListener('input', function (e) {
        var pubMob = e.target.getAttribute('data-pub-mobile-q');
        if (pubMob) {
          var cleanMob = String(e.target.value || '').replace(/\D/g, '').slice(0, 10);
          if (e.target.value !== cleanMob) e.target.value = cleanMob;
          var cntEl = $('public-task-form').querySelector('[data-pub-mobile-count="' + pubMob + '"]');
          if (cntEl) cntEl.textContent = cleanMob.length + ' / 10 digits';
        }
        syncPublicConditions();
      });
      $('public-task-form').addEventListener('change', async function (e) {
        var pq = e.target.getAttribute('data-pub-photo-q');
        if (pq && e.target.files && e.target.files[0]) {
          try {
            var b64 = await compressPhotoToBase64(e.target.files[0]);
            draft[pq] = b64;
            var img = $('public-task-form').querySelector('[data-pub-photo-preview="' + pq + '"]');
            if (img) { img.src = b64; img.hidden = false; }
          } catch (_) {
            showToast('Could not process photo.', 'error');
          }
        }
        syncPublicConditions();
      });
      syncPublicConditions();

      $('public-task-form').onsubmit = async function (e) {
        e.preventDefault();
        syncPublicConditions();
        var answers = {};
        for (var i = 0; i < (form.questions || []).length; i++) {
          var q = form.questions[i];
          if (!isQuestionVisible(q, draft)) continue;
          var val = draft[q.id];
          var isEmpty = Array.isArray(val) ? val.length === 0 : !String(val || '').trim();
          if (q.required && isEmpty) return showToast('Please answer: ' + q.label, 'error');
          if (!isEmpty && q.type === 'Mobile Number' && !/^\d{10}$/.test(String(val))) return showToast('Enter a valid 10-digit mobile number for: ' + q.label, 'error');
          answers[q.id] = val;
        }
        var btn = $('public-task-submit-btn');
        var pubBanner = $('pub-dup-banner');
        if (pubBanner) { pubBanner.hidden = true; pubBanner.textContent = ''; }
        $('public-task-form').querySelectorAll('.border-red-500').forEach(function (el) {
          el.classList.remove('border-red-500', 'bg-red-50');
        });
        btn.disabled = true;
        btn.textContent = 'Submitting...';
        try {
          var subRes = await fetchWithTimeout('/api/public/task/' + encodeURIComponent(tokenVal) + '/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ answers: answers })
          }, 15000);
          var subJson = await subRes.json().catch(function () { return {}; });
          if (!subRes.ok) {
            var errObj = new Error(subJson.error || 'Could not submit task.');
            errObj.status = subRes.status;
            errObj.primaryKeyFieldId = subJson.primary_key_field_id || '';
            throw errObj;
          }
          formWrap.hidden = true;
          successWrap.hidden = false;
          $('public-task-success-title').textContent = 'Task Submitted Successfully for ' + storeName;
          $('public-task-again-btn').hidden = settings.allowMultiple === false;
          $('public-task-again-btn').onclick = function () { renderPublicTaskPortal(tokenVal); };
        } catch (err) {
          if (err && err.status === 409) {
            if (pubBanner) {
              pubBanner.textContent = err.message;
              pubBanner.hidden = false;
            }
            if (err.primaryKeyFieldId) {
              var pkInp = $('public-task-form').querySelector('[name="' + err.primaryKeyFieldId + '"]');
              if (pkInp) {
                pkInp.classList.add('border-red-500', 'bg-red-50');
                pkInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            }
          }
          showToast(err.message || 'Submission failed.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Submit Task';
        }
      };
    } catch (err) {
      bodyEl.innerHTML = '<p class="text-body-sm text-light-error">Could not load this task link.</p>';
    }
  }

  // --- Custom Select & Calendar Date Picker Enhancer ---
  var activeCustomPortal = null;

  function closeCustomPortal() {
    if (!activeCustomPortal) return;
    if (activeCustomPortal.trigger) activeCustomPortal.trigger.classList.remove('cui-open');
    if (activeCustomPortal.backdrop && activeCustomPortal.backdrop.parentNode) {
      activeCustomPortal.backdrop.parentNode.removeChild(activeCustomPortal.backdrop);
    }
    if (activeCustomPortal.popover && activeCustomPortal.popover.parentNode) {
      activeCustomPortal.popover.parentNode.removeChild(activeCustomPortal.popover);
    }
    activeCustomPortal = null;
  }

  function formatPrettyDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
    var parts = iso.split('-');
    var dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function getIstIsoDate(offsetDays) {
    var now = new Date();
    if (offsetDays) now.setDate(now.getDate() + offsetDays);
    return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  }

  function positionPopover(popover, triggerEl, minW) {
    if (window.innerWidth < 640) {
      popover.style.transformOrigin = 'bottom center';
      popover.classList.add('cui-origin-anim');
      return;
    }
    var rect = triggerEl.getBoundingClientRect();
    var w = Math.max(rect.width, minW || 220);
    var maxW = Math.min(w, window.innerWidth - 16);
    var left = Math.min(Math.max(8, rect.left), window.innerWidth - maxW - 8);
    popover.style.width = maxW + 'px';
    popover.style.left = left + 'px';
    var originX = Math.max(12, Math.min(maxW - 12, (rect.left + rect.width / 2) - left));
    var spaceBelow = window.innerHeight - rect.bottom - 12;
    if (spaceBelow >= 240 || spaceBelow >= rect.top) {
      popover.style.top = (rect.bottom + 6) + 'px';
      popover.style.bottom = 'auto';
      popover.style.transformOrigin = originX + 'px top';
    } else {
      popover.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
      popover.style.top = 'auto';
      popover.style.transformOrigin = originX + 'px bottom';
    }
    popover.classList.add('cui-origin-anim');
  }

  function syncCustomSelect(sel) {
    if (!sel || !sel._cuiTextEl) return;
    var opt = sel.options[sel.selectedIndex];
    var label = opt ? opt.text : 'Select option';
    sel._cuiTextEl.textContent = label;
    sel._cuiTextEl.classList.toggle('cui-placeholder', !sel.value && opt && !opt.value);
    if (sel._cuiTriggerEl) sel._cuiTriggerEl.disabled = !!sel.disabled;
  }

  function syncCustomDate(inp) {
    if (!inp || !inp._cuiTextEl) return;
    var pretty = formatPrettyDate(inp.value);
    inp._cuiTextEl.textContent = pretty || 'Select date';
    inp._cuiTextEl.classList.toggle('cui-placeholder', !pretty);
    if (inp._cuiTriggerEl) inp._cuiTriggerEl.disabled = !!inp.disabled;
  }

  function openSelectPortal(sel, triggerEl) {
    if (activeCustomPortal && activeCustomPortal.source === sel) {
      closeCustomPortal();
      return;
    }
    closeCustomPortal();

    var backdrop = document.createElement('div');
    backdrop.className = 'cui-portal-backdrop';
    backdrop.onclick = closeCustomPortal;

    var popover = document.createElement('div');
    popover.className = 'cui-popover';
    popover.onclick = function (e) { e.stopPropagation(); };

    var handle = document.createElement('div');
    handle.className = 'cui-sheet-handle';
    popover.appendChild(handle);

    var opts = Array.prototype.slice.call(sel.options || []);
    var searchInput = null;
    if (opts.length >= 5) {
      var sw = document.createElement('div');
      sw.className = 'cui-search-wrap';
      sw.innerHTML = '<span class="material-symbols-outlined text-[18px] text-slate-400">search</span>';
      searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.placeholder = 'Search...';
      searchInput.className = 'cui-search-input';
      sw.appendChild(searchInput);
      popover.appendChild(sw);
    }

    var listEl = document.createElement('div');
    listEl.className = 'cui-options';
    popover.appendChild(listEl);

    function renderList(filter) {
      var q = String(filter || '').trim().toLowerCase();
      listEl.innerHTML = '';
      var shown = 0;
      opts.forEach(function (o) {
        if (q && o.text.toLowerCase().indexOf(q) === -1) return;
        shown++;
        var btn = document.createElement('button');
        btn.type = 'button';
        var isSel = o.value === sel.value;
        btn.className = 'cui-option' + (isSel ? ' cui-selected' : '');
        btn.disabled = !!o.disabled;
        btn.innerHTML = '<span class="truncate">' + escapeHtml(o.text) + '</span>' +
          (isSel ? '<span class="material-symbols-outlined text-[18px] text-blue-600">check</span>' : '');
        btn.onclick = function () {
          sel.value = o.value;
          syncCustomSelect(sel);
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          closeCustomPortal();
        };
        listEl.appendChild(btn);
      });
      if (shown === 0) {
        listEl.innerHTML = '<div class="px-3 py-4 text-center text-xs text-slate-400">No matching options</div>';
      }
    }

    renderList('');
    if (searchInput) {
      searchInput.addEventListener('input', function () { renderList(searchInput.value); });
    }

    document.body.appendChild(backdrop);
    document.body.appendChild(popover);
    positionPopover(popover, triggerEl, 220);
    triggerEl.classList.add('cui-open');
    activeCustomPortal = { source: sel, trigger: triggerEl, backdrop: backdrop, popover: popover };
    if (searchInput && window.innerWidth >= 640) {
      setTimeout(function () { searchInput.focus(); }, 20);
    }
  }

  function openDatePortal(inp, triggerEl) {
    if (activeCustomPortal && activeCustomPortal.source === inp) {
      closeCustomPortal();
      return;
    }
    closeCustomPortal();

    var backdrop = document.createElement('div');
    backdrop.className = 'cui-portal-backdrop';
    backdrop.onclick = closeCustomPortal;

    var popover = document.createElement('div');
    popover.className = 'cui-popover';
    popover.onclick = function (e) { e.stopPropagation(); };

    var handle = document.createElement('div');
    handle.className = 'cui-sheet-handle';
    popover.appendChild(handle);

    var calBox = document.createElement('div');
    calBox.className = 'cui-cal-box';
    popover.appendChild(calBox);

    var todayIso = getIstIsoDate(0);
    var yesterdayIso = getIstIsoDate(-1);
    var curIso = /^\d{4}-\d{2}-\d{2}$/.test(inp.value) ? inp.value : todayIso;
    var parts = curIso.split('-');
    var viewYear = Number(parts[0]);
    var viewMonth = Number(parts[1]) - 1;

    function selectDateIso(isoVal) {
      inp.value = isoVal;
      syncCustomDate(inp);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      closeCustomPortal();
    }

    function renderCal() {
      var monthName = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      var firstDay = new Date(viewYear, viewMonth, 1).getDay();
      var daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

      var chipsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:10px;">' +
        '<div style="display:flex;gap:6px;">' +
          '<button type="button" data-cui-chip="' + todayIso + '" class="cui-cal-chip">Today</button>' +
          '<button type="button" data-cui-chip="' + yesterdayIso + '" class="cui-cal-chip">Yesterday</button>' +
        '</div>' +
        (!inp.required ? '<button type="button" data-cui-chip="" class="cui-cal-chip">Clear</button>' : '') +
      '</div>';

      var navHtml = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
        '<button type="button" data-cui-nav="-1" class="btn-icon"><span class="material-symbols-outlined text-[18px]">chevron_left</span></button>' +
        '<span style="font-size:13.5px;font-weight:700;color:#0F172A;">' + escapeHtml(monthName) + '</span>' +
        '<button type="button" data-cui-nav="1" class="btn-icon"><span class="material-symbols-outlined text-[18px]">chevron_right</span></button>' +
      '</div>';

      var wkHtml = '<div class="cui-cal-grid" style="margin-bottom:4px;">' +
        ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(function (d) {
          return '<div style="text-align:center;font-size:11px;font-weight:600;color:#94A3B8;padding:2px 0;">' + d + '</div>';
        }).join('') +
      '</div>';

      var cellsHtml = '<div class="cui-cal-grid">';
      for (var i = 0; i < firstDay; i++) cellsHtml += '<div></div>';
      for (var day = 1; day <= daysInMonth; day++) {
        var mm = String(viewMonth + 1).padStart(2, '0');
        var dd = String(day).padStart(2, '0');
        var iso = viewYear + '-' + mm + '-' + dd;
        var cls = 'cui-cal-day' + (iso === todayIso ? ' cui-today' : '') + (iso === inp.value ? ' cui-day-selected' : '');
        cellsHtml += '<button type="button" data-cui-day="' + iso + '" class="' + cls + '">' + day + '</button>';
      }
      cellsHtml += '</div>';

      calBox.innerHTML = chipsHtml + navHtml + wkHtml + cellsHtml;

      calBox.querySelectorAll('[data-cui-chip]').forEach(function (b) {
        b.onclick = function () { selectDateIso(b.getAttribute('data-cui-chip')); };
      });
      calBox.querySelectorAll('[data-cui-nav]').forEach(function (b) {
        b.onclick = function () {
          viewMonth += Number(b.getAttribute('data-cui-nav'));
          if (viewMonth < 0) { viewMonth = 11; viewYear--; }
          if (viewMonth > 11) { viewMonth = 0; viewYear++; }
          renderCal();
        };
      });
      calBox.querySelectorAll('[data-cui-day]').forEach(function (b) {
        b.onclick = function () { selectDateIso(b.getAttribute('data-cui-day')); };
      });
    }

    renderCal();
    document.body.appendChild(backdrop);
    document.body.appendChild(popover);
    positionPopover(popover, triggerEl, 300);
    triggerEl.classList.add('cui-open');
    activeCustomPortal = { source: inp, trigger: triggerEl, backdrop: backdrop, popover: popover };
  }

  function enhanceCustomControl(el) {
    if (!el || el.dataset.cuiEnhanced === '1') return;
    if (el.tagName === 'SELECT') {
      el.dataset.cuiEnhanced = '1';
      var wrap = document.createElement('div');
      wrap.className = 'cui-wrap';
      el.parentNode.insertBefore(wrap, el);
      wrap.appendChild(el);
      el.classList.add('cui-native-hidden');

      var trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'cui-trigger';
      var textEl = document.createElement('span');
      textEl.className = 'cui-trigger-text';
      var iconEl = document.createElement('span');
      iconEl.className = 'material-symbols-outlined cui-chevron';
      iconEl.textContent = 'expand_more';
      trigger.appendChild(textEl);
      trigger.appendChild(iconEl);
      wrap.appendChild(trigger);

      el._cuiTextEl = textEl;
      el._cuiTriggerEl = trigger;
      syncCustomSelect(el);

      trigger.addEventListener('click', function () {
        if (!el.disabled) openSelectPortal(el, trigger);
      });
      el.addEventListener('change', function () { syncCustomSelect(el); });

      var optObs = new MutationObserver(function () { syncCustomSelect(el); });
      optObs.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    } else if (el.tagName === 'INPUT' && el.type === 'date') {
      el.dataset.cuiEnhanced = '1';
      var dWrap = document.createElement('div');
      dWrap.className = 'cui-wrap';
      el.parentNode.insertBefore(dWrap, el);
      dWrap.appendChild(el);
      el.classList.add('cui-native-hidden');

      var dTrigger = document.createElement('button');
      dTrigger.type = 'button';
      dTrigger.className = 'cui-trigger';
      var calIcon = document.createElement('span');
      calIcon.className = 'material-symbols-outlined text-[18px] text-blue-600';
      calIcon.textContent = 'calendar_month';
      var dText = document.createElement('span');
      dText.className = 'cui-trigger-text tabular-nums';
      var dChev = document.createElement('span');
      dChev.className = 'material-symbols-outlined cui-chevron';
      dChev.textContent = 'expand_more';
      dTrigger.appendChild(calIcon);
      dTrigger.appendChild(dText);
      dTrigger.appendChild(dChev);
      dWrap.appendChild(dTrigger);

      el._cuiTextEl = dText;
      el._cuiTriggerEl = dTrigger;
      syncCustomDate(el);

      dTrigger.addEventListener('click', function () {
        if (!el.disabled) openDatePortal(el, dTrigger);
      });
      el.addEventListener('change', function () { syncCustomDate(el); });
    }
  }

  function enhanceCustomInputs(root) {
    var scope = root || document;
    scope.querySelectorAll('select, input[type="date"]').forEach(enhanceCustomControl);
  }

  function initCustomInputs() {
    // Intercept programmatic .value updates on enhanced controls
    var selDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (selDesc && selDesc.set && !HTMLSelectElement.prototype._cuiPatched) {
      HTMLSelectElement.prototype._cuiPatched = true;
      Object.defineProperty(HTMLSelectElement.prototype, 'value', {
        configurable: true,
        get: function () { return selDesc.get.call(this); },
        set: function (v) {
          selDesc.set.call(this, v);
          if (this._cuiTextEl) syncCustomSelect(this);
        }
      });
    }
    var inpDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (inpDesc && inpDesc.set && !HTMLInputElement.prototype._cuiPatched) {
      HTMLInputElement.prototype._cuiPatched = true;
      Object.defineProperty(HTMLInputElement.prototype, 'value', {
        configurable: true,
        get: function () { return inpDesc.get.call(this); },
        set: function (v) {
          inpDesc.set.call(this, v);
          if (this._cuiTextEl) syncCustomDate(this);
        }
      });
    }

    enhanceCustomInputs(document);
    var domObs = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1) return;
          if (node.matches && node.matches('select, input[type="date"]')) {
            enhanceCustomControl(node);
          } else if (node.querySelectorAll) {
            enhanceCustomInputs(node);
          }
        });
      });
    });
    domObs.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeCustomPortal();
    });
    window.addEventListener('resize', function () {
      if (activeCustomPortal) closeCustomPortal();
    });
  }

  // --- Web Push Notifications (Lock-Screen Slot Reminders) ---
  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = window.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function subscribeDeviceToPush(silentIfDenied) {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      if (!silentIfDenied) showToast('Push alerts are not supported in this browser.', 'error');
      return;
    }
    var perm = Notification.permission;
    if (perm === 'default' && !silentIfDenied) {
      perm = await Notification.requestPermission();
    }
    if (perm !== 'granted') {
      if (!silentIfDenied) showToast('Notification permission was not granted.', 'error');
      return;
    }

    var reg = await navigator.serviceWorker.ready;
    var existingSub = await reg.pushManager.getSubscription();
    if (!existingSub) {
      var keyRes = await fetchWithTimeout('/api/push/vapid-public-key', {}, 10000);
      var keyData = await keyRes.json().catch(function () { return {}; });
      if (!keyRes.ok || !keyData.publicKey) {
        throw makeApiError(keyData.error || 'Push server key is unavailable.');
      }
      existingSub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
      });
    }

    var token = await Store.getAuthToken();
    if (!token) return;
    var subRes = await fetchWithTimeout('/api/push/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({ subscription: existingSub.toJSON() })
    }, 10000);
    var subData = await subRes.json().catch(function () { return {}; });
    if (!subRes.ok) {
      throw makeApiError(subData.error || 'Could not register push alerts.');
    }
    if (!silentIfDenied) showToast('Lock-screen alerts enabled for this device!');
  }

  function showPushPermissionModal(mode) {
    var existing = $('push-permission-modal');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    var isDenied = mode === 'denied';
    var overlay = document.createElement('div');
    overlay.id = 'push-permission-modal';
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs';
    overlay.innerHTML =
      '<div class="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 text-center animate-fade-slide">' +
        '<div class="w-12 h-12 rounded-full ' + (isDenied ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-[#1E3A8A]') + ' mx-auto flex items-center justify-center mb-4">' +
          '<span class="material-symbols-outlined text-[26px]">' + (isDenied ? 'notifications_off' : 'notifications_active') + '</span>' +
        '</div>' +
        '<h3 class="font-headline text-[18px] font-bold text-slate-900">' + (isDenied ? 'Notifications Required' : 'Enable Scorecard Reminders?') + '</h3>' +
        '<p class="text-[13px] text-slate-600 mt-2 leading-relaxed">' +
          (isDenied
            ? 'Notifications are currently blocked. Open your browser Site Settings -> Notifications -> Allow, then tap below to continue creating reports.'
            : 'Get instant WhatsApp-style lock-screen alerts when each 2-hour report slot starts. Allowing notifications is required to create reports.') +
        '</p>' +
        '<div class="mt-5 flex flex-col gap-2">' +
          '<button id="push-modal-allow-btn" type="button" class="w-full py-2.5 px-4 rounded-xl bg-[#1E3A8A] hover:bg-[#1E40AF] text-white text-[14px] font-semibold transition-colors cursor-pointer">' +
            (isDenied ? 'I Enabled Notifications — Check Again' : 'Allow Notifications') +
          '</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);

    function closePushModal() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    $('push-modal-allow-btn').onclick = async function () {
      var allowBtn = $('push-modal-allow-btn');
      allowBtn.disabled = true;
      allowBtn.textContent = 'Checking...';
      try {
        if (Notification.permission === 'denied') {
          showToast('Still blocked. Allow Notifications in browser Site Settings first.', 'error');
          allowBtn.disabled = false;
          allowBtn.textContent = 'I Enabled Notifications — Check Again';
          return;
        }
        await subscribeDeviceToPush(false);
        if (Notification.permission === 'granted') {
          closePushModal();
        } else if (Notification.permission === 'denied') {
          showPushPermissionModal('denied');
        } else {
          allowBtn.disabled = false;
          allowBtn.textContent = 'Allow Notifications';
        }
      } catch (err) {
        showError(err);
        allowBtn.disabled = false;
        allowBtn.textContent = isDenied ? 'I Enabled Notifications — Check Again' : 'Allow Notifications';
      }
    };
  }

  function maybePromptPushNotifications(user) {
    if (!user || user.role !== 'store_manager') return;
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (Notification.permission === 'granted') {
      subscribeDeviceToPush(true).catch(function () {});
      return;
    }
    if (Notification.permission === 'denied') {
      setTimeout(function () { showPushPermissionModal('denied'); }, 250);
      return;
    }
    if (Notification.permission === 'default') {
      setTimeout(function () { showPushPermissionModal('default'); }, 250);
    }
  }

  async function sendPushAlertToPendingStores() {
    var btn = $('slot-tracker-push-btn');
    var lbl = $('slot-tracker-push-label');
    if (!btn || !lbl) return;
    btn.disabled = true;
    lbl.textContent = 'Sending Alerts...';
    try {
      var token = await Store.getAuthToken();
      var res = await fetchWithTimeout('/api/push/notify-pending-slot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({})
      }, 20000);
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw makeApiError(data.error || 'Could not send push alerts.');
      if (data.message) {
        showToast(data.message);
      } else {
        showToast('Sent ' + (data.sent || 0) + ' lock-screen alert(s) to ' + (data.pending_stores || 0) + ' pending store(s).');
      }
    } catch (err) {
      showError(err);
    } finally {
      btn.disabled = false;
      lbl.textContent = 'Send Push Alert to Pending Stores';
    }
  }

  // --- ROLE-BASED NOTIFICATIONS & ADMIN ALERTS MANAGEMENT ---
  var alertEditorState = {
    editingId: null,
    style: 'info',
    isRepeatable: false,
    alerts: []
  };

  var myNotifState = {
    items: [],
    unreadCount: 0,
    pollTimer: null
  };

  var NOTIF_STYLE_META = {
    info:    { label: 'Info',    badge: 'bg-blue-100 text-blue-800 border-blue-200',     card: 'bg-blue-50/70 border-blue-200',    icon: 'info',           iconColor: 'text-blue-600' },
    warning: { label: 'Warning', badge: 'bg-amber-100 text-amber-800 border-amber-200',  card: 'bg-amber-50/70 border-amber-200',  icon: 'warning',        iconColor: 'text-amber-600' },
    urgent:  { label: 'Urgent',  badge: 'bg-red-100 text-red-800 border-red-200',        card: 'bg-red-50/70 border-red-200',      icon: 'error',          iconColor: 'text-red-600' },
    task:    { label: 'Task',    badge: 'bg-indigo-100 text-indigo-800 border-indigo-200', card: 'bg-indigo-50/70 border-indigo-200', icon: 'assignment',   iconColor: 'text-indigo-600' }
  };

  function formatRelativeTime(iso) {
    if (!iso) return '';
    var ts = new Date(iso).getTime();
    if (isNaN(ts)) return '';
    var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Just now';
    var mins = Math.floor(diffSec / 60);
    if (mins < 60) return mins + 'm ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    var days = Math.floor(hrs / 24);
    return days + 'd ago';
  }

  function setAlertStyleSelection(styleKey) {
    alertEditorState.style = NOTIF_STYLE_META[styleKey] ? styleKey : 'info';
    var pillsWrap = $('alert-style-pills');
    if (!pillsWrap) return;
    pillsWrap.querySelectorAll('[data-alert-style]').forEach(function (btn) {
      var k = btn.getAttribute('data-alert-style');
      var active = k === alertEditorState.style;
      btn.className = 'px-md py-xs rounded-full border text-[12px] font-semibold transition-all cursor-pointer';
      if (active) {
        if (k === 'info') btn.className += ' bg-blue-50 text-blue-700 border-blue-300 ring-2 ring-blue-500/20';
        else if (k === 'warning') btn.className += ' bg-amber-50 text-amber-800 border-amber-300 ring-2 ring-amber-500/20';
        else btn.className += ' bg-red-50 text-red-700 border-red-300 ring-2 ring-red-500/20';
      } else {
        btn.className += ' bg-white text-slate-600 border-slate-200 hover:bg-slate-50';
      }
    });
  }

  function setAlertFrequencySelection(isRep) {
    alertEditorState.isRepeatable = !!isRep;
    var wrap = $('alert-frequency-pills');
    if (!wrap) return;
    wrap.querySelectorAll('[data-alert-repeat]').forEach(function (btn) {
      var val = btn.getAttribute('data-alert-repeat') === 'true';
      var active = val === alertEditorState.isRepeatable;
      btn.className = 'px-md py-xs rounded-full border text-[12px] font-semibold transition-all cursor-pointer ' +
        (active
          ? 'bg-blue-50 text-blue-700 border-blue-300 ring-2 ring-blue-500/20'
          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50');
    });
  }

  function resetAlertEditor() {
    alertEditorState.editingId = null;
    if ($('alert-editor-heading')) $('alert-editor-heading').textContent = 'Alerts';
    if ($('alert-submit-btn')) $('alert-submit-btn').textContent = 'Publish Alert';
    if ($('alert-title-input')) $('alert-title-input').value = '';
    if ($('alert-message-input')) $('alert-message-input').value = '';
    if ($('alert-target-select')) $('alert-target-select').value = 'all';
    if ($('alert-user-wrap')) $('alert-user-wrap').hidden = true;
    if ($('alert-send-push-toggle')) $('alert-send-push-toggle').checked = true;
    setAlertStyleSelection('info');
    setAlertFrequencySelection(false);
    setAlertEditorOpen(false);
  }

  function populateAlertStoreDropdown() {
    var sel = $('alert-user-select');
    if (!sel) return;
    var stores = Store.getUsers().filter(function (u) { return u.role === 'store_manager' || u.role === 'asm'; });
    sel.innerHTML = stores.length
      ? stores.map(function (u) {
          return '<option value="' + escapeHtml(u.id) + '">' + escapeHtml(u.name) + ' (' + escapeHtml(getRoleMeta(u.role).label) + ')</option>';
        }).join('')
      : '<option value="">No users found</option>';
  }

  async function loadAdminAlerts() {
    var listEl = $('admin-alerts-list');
    if (!listEl || !Store.isAdmin()) return;
    listEl.innerHTML = skeletonCardsHtml(2);
    try {
      var token = await Store.getAuthToken();
      var res = await fetchWithTimeout('/api/admin/notifications', {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 15000);
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw makeApiError(data.error || 'Could not load alerts.');
      alertEditorState.alerts = data.notifications || [];
      renderAdminAlertsList();
    } catch (err) {
      listEl.innerHTML = '<div class="p-md text-center text-body-sm text-light-error">' + escapeHtml(err.message || 'Could not load alerts.') + '</div>';
    }
  }

  function renderAdminAlertsList() {
    var listEl = $('admin-alerts-list');
    if (!listEl) return;
    var items = alertEditorState.alerts || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="p-lg text-center text-body-sm text-light-on-surface-variant">No alerts created yet.</div>';
      return;
    }

    var targetLabels = {
      all: 'All Users',
      store_manager: 'All Store Managers',
      asm: 'All ASMs',
      specific_user: 'Specific Store'
    };

    listEl.innerHTML = items.map(function (n) {
      var meta = NOTIF_STYLE_META[n.style] || NOTIF_STYLE_META.info;
      var targetTxt = n.target_role === 'specific_user'
        ? (n.target_user_name || 'Specific Store')
        : (targetLabels[n.target_role] || 'All Users');
      var activeBadge = n.is_active
        ? '<span class="px-sm py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">Active</span>'
        : '<span class="px-sm py-0.5 rounded-full bg-slate-200 text-slate-600 text-[11px] font-semibold">Stopped</span>';
      var repeatBadge = n.is_repeatable
        ? '<span class="px-sm py-0.5 rounded-full bg-purple-100 text-purple-800 text-[11px] font-semibold">Repeatable</span>'
        : '<span class="px-sm py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-medium">One-Time</span>';

      return (
        '<div class="p-md rounded-xl border border-slate-200 bg-white flex flex-col gap-sm">' +
          '<div class="flex flex-wrap items-start justify-between gap-sm">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex flex-wrap items-center gap-xs">' +
                '<span class="px-sm py-0.5 rounded-full border text-[11px] font-semibold ' + meta.badge + '">' + escapeHtml(meta.label) + '</span>' +
                '<span class="px-sm py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-medium">' + escapeHtml(targetTxt) + '</span>' +
                repeatBadge +
                activeBadge +
                '<span class="text-[11px] text-slate-400 tabular-nums">' + escapeHtml(formatRelativeTime(n.created_at)) + ' &bull; ' + (n.read_count || 0) + ' read</span>' +
              '</div>' +
              '<h4 class="font-semibold text-[14px] text-slate-900 mt-1.5 break-anywhere">' + escapeHtml(n.title) + '</h4>' +
              '<p class="text-[13px] text-slate-600 mt-0.5 break-anywhere">' + escapeHtml(n.message) + '</p>' +
            '</div>' +
          '</div>' +
          '<div class="pt-xs border-t border-slate-100 flex flex-wrap items-center justify-end gap-xs">' +
            '<button type="button" data-alert-toggle="' + escapeHtml(n.id) + '" class="btn btn-secondary btn-sm">' + (n.is_active ? 'Stop Alert' : 'Resume Alert') + '</button>' +
            '<button type="button" data-alert-edit="' + escapeHtml(n.id) + '" class="btn btn-outline-primary btn-sm">Edit</button>' +
            '<button type="button" data-alert-delete="' + escapeHtml(n.id) + '" class="btn btn-sm bg-red-50 text-red-700 border border-red-200 hover:bg-red-100">Delete</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    listEl.querySelectorAll('[data-alert-toggle]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-alert-toggle');
        var item = items.find(function (x) { return x.id === id; });
        if (!item) return;
        var prevActive = !!item.is_active;
        item.is_active = !prevActive;
        renderAdminAlertsList();
        try {
          var token = await Store.getAuthToken();
          var res = await fetchWithTimeout('/api/admin/notifications/' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ is_active: item.is_active })
          }, 10000);
          var d = await res.json().catch(function () { return {}; });
          if (!res.ok) throw makeApiError(d.error || 'Could not update alert status.');
          showToast(item.is_active ? 'Alert resumed!' : 'Alert stopped!');
        } catch (err) {
          item.is_active = prevActive;
          renderAdminAlertsList();
          showError(err);
        }
      };
    });

    listEl.querySelectorAll('[data-alert-edit]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-alert-edit');
        var item = items.find(function (x) { return x.id === id; });
        if (!item) return;
        alertEditorState.editingId = id;
        $('alert-editor-heading').textContent = 'Edit Alert';
        $('alert-submit-btn').textContent = 'Update Alert';
        $('alert-title-input').value = item.title || '';
        $('alert-message-input').value = item.message || '';
        $('alert-target-select').value = item.target_role || 'all';
        $('alert-user-wrap').hidden = item.target_role !== 'specific_user';
        if (item.target_user_id && $('alert-user-select')) {
          $('alert-user-select').value = item.target_user_id;
        }
        $('alert-send-push-toggle').checked = item.send_push !== false;
        setAlertStyleSelection(item.style || 'info');
        setAlertFrequencySelection(!!item.is_repeatable);
        setAlertEditorOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });

    listEl.querySelectorAll('[data-alert-delete]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-alert-delete');
        var ok = await confirmActionDialog({
          title: 'Delete Alert?',
          message: 'This will permanently remove the alert and its read receipts.',
          confirmText: 'Delete Alert',
          danger: true
        });
        if (!ok) return;
        var prevAlerts = alertEditorState.alerts.slice();
        alertEditorState.alerts = alertEditorState.alerts.filter(function (x) { return x.id !== id; });
        if (alertEditorState.editingId === id) resetAlertEditor();
        renderAdminAlertsList();
        try {
          var token = await Store.getAuthToken();
          var res = await fetchWithTimeout('/api/admin/notifications/' + encodeURIComponent(id), {
            method: 'DELETE',
            headers: { 'Authorization': 'Bearer ' + token }
          }, 10000);
          var d = await res.json().catch(function () { return {}; });
          if (!res.ok) throw makeApiError(d.error || 'Could not delete alert.');
          showToast('Alert deleted.');
        } catch (err) {
          alertEditorState.alerts = prevAlerts;
          renderAdminAlertsList();
          showError(err);
        }
      };
    });
  }

  var slotEditorState = {
    editingId: null,
    slots: []
  };

  function init12HrTimeSelects(prefix, default24) {
    var hrEl = $(prefix + '-hr');
    var minEl = $(prefix + '-min');
    var ampmEl = $(prefix + '-ampm');
    if (!hrEl || !minEl || !ampmEl) return;
    if (!hrEl.options.length) {
      hrEl.innerHTML = ['12', '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'].map(function (h) {
        return '<option value="' + h + '">' + h + '</option>';
      }).join('');
    }
    if (!minEl.options.length) {
      var mins = [];
      for (var m = 0; m < 60; m++) {
        var mm = String(m).padStart(2, '0');
        mins.push('<option value="' + mm + '">' + mm + '</option>');
      }
      minEl.innerHTML = mins.join('');
    }
    set12HrTimeValue(prefix, default24 || '12:00');
  }

  function set12HrTimeValue(prefix, hhmm24) {
    var hrEl = $(prefix + '-hr');
    var minEl = $(prefix + '-min');
    var ampmEl = $(prefix + '-ampm');
    var hiddenEl = $(prefix + '-input');
    if (!hrEl || !minEl || !ampmEl || !hiddenEl) return;
    var parts = String(hhmm24 || '12:00').split(':');
    var h24 = parseInt(parts[0], 10);
    var m24 = parseInt(parts[1], 10);
    if (isNaN(h24) || h24 < 0 || h24 > 23) h24 = 12;
    if (isNaN(m24) || m24 < 0 || m24 > 59) m24 = 0;
    var ampm = h24 >= 12 ? 'PM' : 'AM';
    var h12 = h24 % 12;
    if (h12 === 0) h12 = 12;
    hrEl.value = String(h12).padStart(2, '0');
    minEl.value = String(m24).padStart(2, '0');
    ampmEl.value = ampm;
    hiddenEl.value = String(h24).padStart(2, '0') + ':' + String(m24).padStart(2, '0');
  }

  function get12HrTimeAs24(prefix) {
    var hrEl = $(prefix + '-hr');
    var minEl = $(prefix + '-min');
    var ampmEl = $(prefix + '-ampm');
    if (!hrEl || !minEl || !ampmEl) return '';
    var h12 = parseInt(hrEl.value, 10) || 12;
    var m = parseInt(minEl.value, 10) || 0;
    var ampm = ampmEl.value === 'PM' ? 'PM' : 'AM';
    var h24 = h12 % 12;
    if (ampm === 'PM') h24 += 12;
    var res = String(h24).padStart(2, '0') + ':' + String(m).padStart(2, '0');
    if ($(prefix + '-input')) $(prefix + '-input').value = res;
    return res;
  }

  function setAlertsSubTab(tabKey) {
    var tab = tabKey === 'slots' ? 'slots' : 'alerts';
    if ($('alerts-subtabs')) {
      $('alerts-subtabs').querySelectorAll('[data-alert-tab]').forEach(function (btn) {
        var active = btn.getAttribute('data-alert-tab') === tab;
        btn.className = active
          ? 'py-2 px-3 rounded-lg text-[13px] font-semibold text-slate-900 transition-all cursor-pointer'
          : 'py-2 px-3 rounded-lg text-[13px] font-semibold text-slate-600 hover:text-slate-900 transition-all cursor-pointer';
        if (active) btn.setAttribute('data-pill-active', '1');
        else btn.removeAttribute('data-pill-active');
      });
      syncPillGlide('alerts-subtabs', '[data-alert-tab][data-pill-active="1"]', 'white');
    }
    if ($('alerts-pane-alerts')) $('alerts-pane-alerts').hidden = tab !== 'alerts';
    if ($('alerts-pane-slots')) $('alerts-pane-slots').hidden = tab !== 'slots';
  }

  function setSlotEditorOpen(open) {
    if ($('slot-editor-form-wrap')) $('slot-editor-form-wrap').hidden = !open;
    if ($('toggle-slot-editor-btn')) $('toggle-slot-editor-btn').hidden = !!open;
    if ($('slot-cancel-edit-btn')) $('slot-cancel-edit-btn').hidden = !open;
  }

  function setAlertEditorOpen(open) {
    if ($('alert-editor-form-wrap')) $('alert-editor-form-wrap').hidden = !open;
    if ($('toggle-alert-editor-btn')) $('toggle-alert-editor-btn').hidden = !!open;
    if ($('alert-cancel-edit-btn')) $('alert-cancel-edit-btn').hidden = !open;
  }

  function resetSlotEditor() {
    slotEditorState.editingId = null;
    if ($('slot-editor-heading')) $('slot-editor-heading').textContent = 'Scorecard Slots';
    if ($('slot-submit-btn')) $('slot-submit-btn').textContent = 'Add Slot';
    if ($('slot-label-input')) $('slot-label-input').value = '';
    set12HrTimeValue('slot-start', '12:00');
    set12HrTimeValue('slot-end', '13:59');
    if ($('slot-active-toggle')) $('slot-active-toggle').checked = true;
    setSlotEditorOpen(false);
  }

  async function loadAdminSlots() {
    var listEl = $('admin-slots-list');
    if (!listEl || !Store.isAdmin()) return;
    listEl.innerHTML = skeletonCardsHtml(2);
    try {
      var token = await Store.getAuthToken();
      var res = await fetchWithTimeout('/api/admin/slots', {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 10000);
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw makeApiError(data.error || 'Could not load slots.');
      slotEditorState.slots = data.slots || [];
      renderAdminSlotsList();
    } catch (err) {
      listEl.innerHTML = '<div class="py-sm text-center text-body-sm text-light-error">' + escapeHtml(err.message || 'Could not load slots.') + '</div>';
    }
  }

  function renderAdminSlotsList() {
    var listEl = $('admin-slots-list');
    if (!listEl) return;
    var items = slotEditorState.slots || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="py-md text-center text-body-sm text-slate-500">No scorecard slots configured. Add a slot above to start tracking.</div>';
      return;
    }
    listEl.innerHTML = items.map(function (s) {
      var statusBadge = s.is_active
        ? '<span class="px-sm py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">Active</span>'
        : '<span class="px-sm py-0.5 rounded-full bg-slate-200 text-slate-600 text-[11px] font-semibold">Paused</span>';
      return (
        '<div class="p-sm rounded-xl border border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-sm">' +
          '<div class="min-w-0 flex-1">' +
            '<div class="flex flex-wrap items-center gap-xs">' +
              '<span class="font-semibold text-[13.5px] text-slate-900">' + escapeHtml(s.label) + '</span>' +
              statusBadge +
            '</div>' +
            '<div class="text-[12px] text-slate-600 tabular-nums mt-0.5">' + escapeHtml(s.start_display + ' – ' + s.end_display) + ' IST</div>' +
          '</div>' +
          '<div class="flex items-center gap-xs shrink-0">' +
            '<button type="button" data-slot-toggle="' + escapeHtml(s.id) + '" class="btn btn-secondary btn-sm">' + (s.is_active ? 'Pause' : 'Resume') + '</button>' +
            '<button type="button" data-slot-edit="' + escapeHtml(s.id) + '" class="btn btn-outline-primary btn-sm">Edit</button>' +
            '<button type="button" data-slot-delete="' + escapeHtml(s.id) + '" class="btn btn-sm bg-red-50 text-red-700 border border-red-200 hover:bg-red-100">Delete</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    listEl.querySelectorAll('[data-slot-toggle]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-slot-toggle');
        var item = items.find(function (x) { return x.id === id; });
        if (!item) return;
        btn.disabled = true;
        try {
          var token = await Store.getAuthToken();
          var res = await fetchWithTimeout('/api/admin/slots/' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ is_active: !item.is_active })
          }, 10000);
          if (!res.ok) throw makeApiError('Could not update slot.');
          showToast(!item.is_active ? 'Slot resumed!' : 'Slot paused!');
          loadAdminSlots();
        } catch (err) { showError(err); }
      };
    });

    listEl.querySelectorAll('[data-slot-edit]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-slot-edit');
        var item = items.find(function (x) { return x.id === id; });
        if (!item) return;
        slotEditorState.editingId = id;
        $('slot-editor-heading').textContent = 'Edit Scorecard Slot';
        $('slot-submit-btn').textContent = 'Update Slot';
        $('slot-label-input').value = item.label || '';
        set12HrTimeValue('slot-start', item.start_time || '12:00');
        set12HrTimeValue('slot-end', item.end_time || '13:59');
        $('slot-active-toggle').checked = item.is_active !== false;
        setSlotEditorOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });

    listEl.querySelectorAll('[data-slot-delete]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-slot-delete');
        var ok = await confirmActionDialog({
          title: 'Delete Scorecard Slot?',
          message: 'This will remove the slot from the live Reports tracker.',
          confirmText: 'Delete Slot',
          danger: true
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          var token = await Store.getAuthToken();
          var res = await fetchWithTimeout('/api/admin/slots/' + encodeURIComponent(id), {
            method: 'DELETE',
            headers: { 'Authorization': 'Bearer ' + token }
          }, 10000);
          if (!res.ok) throw makeApiError('Could not delete slot.');
          showToast('Slot deleted.');
          if (slotEditorState.editingId === id) resetSlotEditor();
          loadAdminSlots();
        } catch (err) { showError(err); }
      };
    });
  }

  function renderAlertsView() {
    if (!Store.isAdmin()) {
      navigate('no-access', { replace: true });
      return;
    }
    configureHeader({
      title: 'Alerts & Slots',
      subtitle: 'Admin Governance',
      actionsHtml: '<button id="logout-header-btn" type="button" class="btn btn-secondary btn-sm">Sign Out</button>',
      onBindActions: function () { $('logout-header-btn').onclick = handleLogout; }
    });
    populateAlertStoreDropdown();
    init12HrTimeSelects('slot-start', '12:00');
    init12HrTimeSelects('slot-end', '13:59');
    loadAdminSlots();
    loadAdminAlerts();
  }

  function updateBellBadgeUi() {
    var bellBtn = $('user-bell-btn');
    var badge = $('user-bell-badge');
    var user = Store.getSessionUser();
    var showBell = !!(user && (user.role === 'asm' || user.role === 'store_manager'));
    if (bellBtn) bellBtn.hidden = !showBell;
    if (badge) {
      var cnt = myNotifState.unreadCount || 0;
      badge.hidden = !showBell || cnt <= 0;
      badge.textContent = cnt > 99 ? '99+' : String(cnt);
    }
  }

  async function pollMyNotifications() {
    var user = Store.getSessionUser();
    if (!user || (user.role !== 'asm' && user.role !== 'store_manager')) {
      updateBellBadgeUi();
      return;
    }
    var nCacheKey = 'my_notifs_cache_' + user.id;
    if (!myNotifState.items.length) {
      try {
        var rawN = localStorage.getItem(nCacheKey);
        if (rawN) {
          var pn = JSON.parse(rawN);
          if (pn && Array.isArray(pn.notifications)) {
            myNotifState.items = pn.notifications;
            myNotifState.unreadCount = Number(pn.unread_count || 0);
            updateBellBadgeUi();
          }
        }
      } catch (_) {}
    }
    try {
      var token = await Store.getAuthToken();
      if (!token) return;
      var res = await fetchWithTimeout('/api/notifications/my', {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 10000);
      if (!res.ok) return;
      var data = await res.json().catch(function () { return {}; });
      myNotifState.items = data.notifications || [];
      myNotifState.unreadCount = Number(data.unread_count || 0);
      try { localStorage.setItem(nCacheKey, JSON.stringify({ notifications: myNotifState.items, unread_count: myNotifState.unreadCount })); } catch (_) {}
      updateBellBadgeUi();
      if (!$('notifications-drawer-backdrop').hidden) {
        renderNotificationsDrawerList();
      }
    } catch (_) {}
  }

  async function markNotificationRead(notifId) {
    try {
      var token = await Store.getAuthToken();
      if (!token) return;
      await fetchWithTimeout('/api/notifications/mark-read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ notification_id: notifId })
      }, 10000);
      if (notifId === 'all') {
        myNotifState.items.forEach(function (n) { n.is_read = true; });
        myNotifState.unreadCount = 0;
      } else {
        var found = myNotifState.items.find(function (n) { return n.id === notifId; });
        if (found && !found.is_read) {
          found.is_read = true;
          myNotifState.unreadCount = Math.max(0, myNotifState.unreadCount - 1);
        }
      }
      updateBellBadgeUi();
      renderNotificationsDrawerList();
    } catch (_) {}
  }

  function openNotificationDetailModal(n) {
    if (!n) return;
    var meta = NOTIF_STYLE_META[n.style] || NOTIF_STYLE_META.info;
    var isTask = n.style === 'task';
    openModal(n.title || 'Notification',
      '<div class="flex flex-col gap-md">' +
        '<div class="flex items-center justify-between gap-xs">' +
          '<span class="px-sm py-0.5 rounded-full border text-[11px] font-semibold ' + meta.badge + '">' + escapeHtml(meta.label) + '</span>' +
          '<span class="text-[11px] text-slate-500">' + escapeHtml(formatRelativeTime(n.created_at)) + '</span>' +
        '</div>' +
        '<div class="p-md rounded-xl border ' + meta.card + ' text-[14px] text-slate-800 leading-relaxed whitespace-pre-wrap break-anywhere">' + escapeHtml(n.message || '') + '</div>' +
        '<div class="flex items-center justify-end gap-xs pt-xs">' +
          '<button type="button" id="notif-detail-close-btn" class="btn btn-secondary btn-md">Close</button>' +
          (isTask
            ? '<button type="button" id="notif-detail-action-btn" class="btn btn-primary btn-md">Open Tasks</button>'
            : '') +
        '</div>' +
      '</div>'
    );
    if ($('notif-detail-close-btn')) $('notif-detail-close-btn').onclick = closeModal;
    if ($('notif-detail-action-btn')) {
      $('notif-detail-action-btn').onclick = function () {
        closeModal();
        navigate('tasks');
      };
    }
  }

  function openNotificationById(notifId) {
    if (!notifId) return;
    var found = myNotifState.items.find(function (x) { return x.id === notifId; });
    if (!found) {
      $('notifications-drawer-backdrop').hidden = false;
      renderNotificationsDrawerList();
      return;
    }
    markNotificationRead(found.id);
    if (found.style === 'task') {
      navigate('tasks');
    } else {
      openNotificationDetailModal(found);
    }
  }

  function renderNotificationsDrawerList() {
    var listEl = $('notifications-drawer-list');
    if (!listEl) return;
    var items = myNotifState.items || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="py-12 text-center text-body-sm text-slate-500">No active notifications right now.</div>';
      return;
    }

    listEl.innerHTML = items.map(function (n) {
      var meta = NOTIF_STYLE_META[n.style] || NOTIF_STYLE_META.info;
      var isTask = n.style === 'task';
      return (
        '<div data-drawer-notif="' + escapeHtml(n.id) + '" data-drawer-style="' + escapeHtml(n.style) + '" class="p-md rounded-xl border transition-all cursor-pointer hover:shadow-md ' + meta.card + (n.is_read ? ' opacity-75' : ' shadow-sm') + '">' +
          '<div class="flex items-start gap-sm">' +
            '<span class="material-symbols-outlined text-[20px] mt-0.5 shrink-0 ' + meta.iconColor + '">' + meta.icon + '</span>' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center justify-between gap-xs">' +
                '<span class="font-semibold text-[13.5px] text-slate-900 break-anywhere">' + escapeHtml(n.title) + '</span>' +
                (!n.is_read ? '<span class="w-2 h-2 rounded-full bg-blue-600 shrink-0" title="Unread"></span>' : '') +
              '</div>' +
              '<p class="text-[12.5px] text-slate-700 mt-1 break-anywhere">' + escapeHtml(n.message) + '</p>' +
              '<div class="flex items-center justify-between gap-xs mt-2">' +
                '<span class="text-[11px] text-slate-500">' + escapeHtml(formatRelativeTime(n.created_at)) + '</span>' +
                '<span class="text-[11px] font-semibold ' + (isTask ? 'text-indigo-700' : 'text-blue-700') + '">' + (isTask ? 'Open Tasks &rarr;' : 'View Details &rarr;') + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    listEl.querySelectorAll('[data-drawer-notif]').forEach(function (card) {
      card.onclick = async function () {
        var nid = card.getAttribute('data-drawer-notif');
        var found = items.find(function (x) { return x.id === nid; });
        $('notifications-drawer-backdrop').hidden = true;
        await markNotificationRead(nid);
        if (found && found.style === 'task') {
          navigate('tasks');
        } else if (found) {
          openNotificationDetailModal(found);
        }
      };
    });
  }

  function initNotificationsSystem() {
    if ($('reports-subtabs')) {
      $('reports-subtabs').querySelectorAll('[data-rep-tab]').forEach(function (btn) {
        btn.onclick = function () { setReportsSubTab(btn.getAttribute('data-rep-tab')); };
      });
    }
    if ($('alerts-subtabs')) {
      $('alerts-subtabs').querySelectorAll('[data-alert-tab]').forEach(function (btn) {
        btn.onclick = function () { setAlertsSubTab(btn.getAttribute('data-alert-tab')); };
      });
    }
    if ($('toggle-slot-editor-btn')) {
      $('toggle-slot-editor-btn').onclick = function () {
        resetSlotEditor();
        setSlotEditorOpen(true);
      };
    }
    if ($('toggle-alert-editor-btn')) {
      $('toggle-alert-editor-btn').onclick = function () {
        resetAlertEditor();
        setAlertEditorOpen(true);
      };
    }
    if ($('slot-cancel-edit-btn')) {
      $('slot-cancel-edit-btn').onclick = resetSlotEditor;
    }
    if ($('slot-editor-form')) {
      $('slot-editor-form').onsubmit = async function (e) {
        e.preventDefault();
        var btn = $('slot-submit-btn');
        var isEdit = !!slotEditorState.editingId;
        btn.disabled = true;
        btn.textContent = isEdit ? 'Updating...' : 'Saving...';
        try {
          var token = await Store.getAuthToken();
          var payload = {
            label: $('slot-label-input').value.trim(),
            start_time: get12HrTimeAs24('slot-start'),
            end_time: get12HrTimeAs24('slot-end'),
            is_active: $('slot-active-toggle').checked
          };
          var url = isEdit
            ? ('/api/admin/slots/' + encodeURIComponent(slotEditorState.editingId))
            : '/api/admin/slots';
          var res = await fetchWithTimeout(url, {
            method: isEdit ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify(payload)
          }, 10000);
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) throw makeApiError(data.error || 'Could not save slot.');
          resetSlotEditor();
          showToast(isEdit ? 'Slot updated!' : 'Slot added!');
          loadAdminSlots();
        } catch (err) {
          showError(err);
        } finally {
          btn.disabled = false;
          btn.textContent = slotEditorState.editingId ? 'Update Slot' : 'Add Slot';
        }
      };
    }
    if ($('alert-style-pills')) {
      $('alert-style-pills').querySelectorAll('[data-alert-style]').forEach(function (btn) {
        btn.onclick = function () { setAlertStyleSelection(btn.getAttribute('data-alert-style')); };
      });
    }
    if ($('alert-frequency-pills')) {
      $('alert-frequency-pills').querySelectorAll('[data-alert-repeat]').forEach(function (btn) {
        btn.onclick = function () { setAlertFrequencySelection(btn.getAttribute('data-alert-repeat') === 'true'); };
      });
    }
    if ($('alert-target-select')) {
      $('alert-target-select').addEventListener('change', function () {
        $('alert-user-wrap').hidden = $('alert-target-select').value !== 'specific_user';
      });
    }
    if ($('alert-cancel-edit-btn')) {
      $('alert-cancel-edit-btn').onclick = resetAlertEditor;
    }
    if ($('alert-editor-form')) {
      $('alert-editor-form').onsubmit = async function (e) {
        e.preventDefault();
        var btn = $('alert-submit-btn');
        var isEdit = !!alertEditorState.editingId;
        btn.disabled = true;
        btn.textContent = isEdit ? 'Updating...' : 'Publishing...';
        try {
          var token = await Store.getAuthToken();
          var payload = {
            title: $('alert-title-input').value.trim(),
            message: $('alert-message-input').value.trim(),
            style: alertEditorState.style,
            target_role: $('alert-target-select').value,
            target_user_id: $('alert-target-select').value === 'specific_user' ? $('alert-user-select').value : null,
            send_push: $('alert-send-push-toggle').checked,
            is_repeatable: alertEditorState.isRepeatable
          };
          var url = isEdit
            ? ('/api/admin/notifications/' + encodeURIComponent(alertEditorState.editingId))
            : '/api/admin/notifications';
          var res = await fetchWithTimeout(url, {
            method: isEdit ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify(payload)
          }, 15000);
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) throw makeApiError(data.error || 'Could not save alert.');
          resetAlertEditor();
          showToast(isEdit ? 'Alert updated!' : ('Alert published!' + (data.push_sent ? ' (' + data.push_sent + ' push sent)' : '')));
          loadAdminAlerts();
        } catch (err) {
          showError(err);
        } finally {
          btn.disabled = false;
          btn.textContent = alertEditorState.editingId ? 'Update Alert' : 'Publish Alert';
        }
      };
    }

    if ($('user-bell-btn')) {
      $('user-bell-btn').onclick = function () {
        $('notifications-drawer-backdrop').hidden = false;
        renderNotificationsDrawerList();
        pollMyNotifications();
      };
    }
    if ($('notif-drawer-close-btn')) {
      $('notif-drawer-close-btn').onclick = function () { $('notifications-drawer-backdrop').hidden = true; };
    }
    if ($('notifications-drawer-backdrop')) {
      $('notifications-drawer-backdrop').onclick = function (e) {
        if (e.target === $('notifications-drawer-backdrop')) $('notifications-drawer-backdrop').hidden = true;
      };
    }
    if ($('notif-mark-all-btn')) {
      $('notif-mark-all-btn').onclick = function () { markNotificationRead('all'); };
    }

    if (myNotifState.pollTimer) clearInterval(myNotifState.pollTimer);
    myNotifState.pollTimer = setInterval(pollMyNotifications, 30000);
    window.addEventListener('focus', pollMyNotifications);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'OPEN_NOTIFICATION') {
          pollMyNotifications().then(function () {
            if (ev.data.notification_id) {
              openNotificationById(ev.data.notification_id);
            } else {
              $('notifications-drawer-backdrop').hidden = false;
              renderNotificationsDrawerList();
            }
          });
        }
      });
    }
  }

  function isInstalledAppMode() {
    return (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      Boolean(typeof window !== 'undefined' && window.navigator && window.navigator.standalone);
  }

  function recordLoginLogNonBlocking(user, forceLog) {
    if (!user) return;
    var isPwa = isInstalledAppMode();
    try {
      var key = user.id + ':' + (isPwa ? 'pwa' : 'web');
      if (!forceLog && sessionStorage.getItem('login_logged_uid') === key) return;
      sessionStorage.setItem('login_logged_uid', key);
    } catch (_) {}
    Store.getAuthToken().then(function (token) {
      if (!token) return;
      fetch('/api/auth/login-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ is_pwa: isPwa })
      }).catch(function () {});
    }).catch(function () {});
  }

  async function openUserLoginLogsModal(userId, userName) {
    if (!Store.isAdmin()) return;
    openModal('Login Activity',
      '<div class="flex flex-col gap-md">' +
        '<div class="text-body-sm text-light-on-surface-variant">Account: <strong class="text-slate-900">' + escapeHtml(userName || 'User') + '</strong></div>' +
        '<div id="user-logs-body">' + skeletonCardsHtml(2) + '</div>' +
      '</div>'
    );
    try {
      var token = await Store.getAuthToken();
      var res = await fetchWithTimeout('/api/admin/users/' + encodeURIComponent(userId) + '/login-logs', {
        headers: { 'Authorization': 'Bearer ' + token }
      }, 12000);
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw makeApiError(data.error || 'Could not load login logs.');
      var lastStr = data.last_sign_in_ist || 'Never signed in';
      var logs = data.logs || [];
      var logsHtml = logs.length
        ? logs.map(function (l) {
            var modeBadge = l.is_pwa
              ? '<span class="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-800 text-[10px] font-semibold">App (PWA)</span>'
              : '<span class="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-medium">Browser</span>';
            return '<div class="p-sm rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-sm">' +
              '<div class="min-w-0">' +
                '<div class="flex items-center gap-xs flex-wrap">' +
                  '<span class="text-[12.5px] font-semibold text-slate-900 tabular-nums">' + escapeHtml(l.logged_in_ist) + ' IST</span>' +
                  modeBadge +
                '</div>' +
                '<div class="text-[11px] text-slate-500 mt-0.5">' + escapeHtml(l.device) + ' &bull; IP: ' + escapeHtml(l.ip_address) + '</div>' +
              '</div>' +
              '<span class="text-[11px] text-slate-500 shrink-0">' + escapeHtml(formatRelativeTime(l.logged_in_at)) + '</span>' +
            '</div>';
          }).join('')
        : '<div class="p-md text-center text-[12.5px] text-slate-500 bg-slate-50 rounded-xl border border-slate-200">No login sessions in the last 48 hours.</div>';

      $('user-logs-body').outerHTML =
        '<div class="flex flex-col gap-sm">' +
          '<div class="p-sm rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between gap-sm">' +
            '<span class="text-[12px] font-semibold text-blue-900">Last Sign-In</span>' +
            '<span class="text-[12px] font-bold text-blue-800 tabular-nums">' + escapeHtml(lastStr) + '</span>' +
          '</div>' +
          '<div class="text-[11px] text-slate-500 text-right">Session logs auto-delete after 48 hours</div>' +
          '<div class="max-h-72 overflow-y-auto flex flex-col gap-xs">' + logsHtml + '</div>' +
        '</div>';
    } catch (err) {
      if ($('user-logs-body')) {
        $('user-logs-body').innerHTML = '<span class="text-light-error">' + escapeHtml(err.message || 'Could not load login logs.') + '</span>';
      }
    }
  }

  // --- Bootstrap ---
  async function bootstrap() {
    initCustomInputs();
    initMicroInteractions();
    initLogin();
    initEvents();
    initPwaInstall();
    initNotificationsSystem();

    var path = window.location.pathname || '';
    if (path.indexOf('/t/') === 0 && path.length > 3) {
      hideBootSkeleton();
      var pubToken = path.slice(3).replace(/\/+$/, '');
      renderPublicTaskPortal(pubToken);
      return;
    }

    var requested = parseRouteFromLocation();
    try {
      var user = await Store.initSession();
      if (user) {
        recordLoginLogNonBlocking(user, false);
        if (user.role === 'store_manager') {
          await Store.refreshMyPendingTasks();
        }
        navigate(requested && requested !== 'login' ? requested : Store.getDefaultRoute(), { replace: true });
        maybePromptPushNotifications(user);
        pollMyNotifications().then(function () {
          var qs = new URLSearchParams(window.location.search || '');
          var openId = qs.get('open_notif');
          if (openId) openNotificationById(openId);
        });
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
