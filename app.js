/**
 * Sheets Task Tracker — app.js
 *
 * Architecture:
 *   - Config: persisted to localStorage
 *   - GoogleAuth: OAuth 2.0 via Google Identity Services (GIS)
 *   - SheetsAPI: wrapper around Google Sheets REST API v4
 *   - App: UI orchestration, state, event handling
 */

// ─────────────────────────────────────────────
// 1. CONFIGURATION
// ─────────────────────────────────────────────

/**
 * IMPORTANT: Replace this with your own Google OAuth 2.0 Client ID.
 * See README.md for step-by-step instructions.
 * Format: XXXXXXXXXXXX-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com
 */
const GOOGLE_CLIENT_ID = window.GOOGLE_CLIENT_ID || '';

const SCOPES = 'https://www.googleapis.com/auth/spreadsheets';

const DEFAULT_CONFIG = {
  spreadsheetId: '',
  clientsSheet:  'Clients',
  tasksSheet:    'Tasks',
};

// Column names we try to auto-detect (case-insensitive)
const COL_ALIASES = {
  // Client sheet
  clientName:    ['name', 'client name', 'full name', 'company', 'client'],
  clientEmail:   ['email', 'e-mail', 'email address'],
  clientPhone:   ['phone', 'mobile', 'phone number', 'tel', 'contact'],
  clientStatus:  ['status', 'client status', 'account status'],
  clientCompany: ['company', 'organisation', 'organization', 'business'],
  clientNotes:   ['notes', 'note', 'comments', 'remarks'],
  // Task sheet
  taskName:      ['task', 'task name', 'description', 'title', 'subject', 'task description'],
  taskClient:    ['client', 'client name', 'customer', 'account'],
  taskDueDate:   ['due date', 'due', 'deadline', 'date', 'end date'],
  taskPriority:  ['priority', 'urgency', 'importance'],
  taskStatus:    ['status', 'task status', 'state', 'progress'],
  taskAssigned:  ['assigned to', 'assigned', 'owner', 'responsible', 'person'],
  taskNotes:     ['notes', 'note', 'comments', 'details', 'description'],
};

// ─────────────────────────────────────────────
// 2. STATE
// ─────────────────────────────────────────────

const State = {
  token:       null,
  userEmail:   '',
  userName:    '',
  config:      { ...DEFAULT_CONFIG },
  clients:     [],   // raw rows from Clients sheet
  tasks:       [],   // raw rows from Tasks sheet
  clientCols:  {},   // { clientName: 0, clientEmail: 1, … } — column indices
  taskCols:    {},   // { taskName: 0, taskClient: 1, … }
  clientHeaders: [],
  taskHeaders:   [],
  lastUpdated:   null,
  isLoading:     false,

  load() {
    try {
      const saved = JSON.parse(localStorage.getItem('sheetTrackerConfig') || '{}');
      this.config = { ...DEFAULT_CONFIG, ...saved };
    } catch { /* ignore */ }
  },

  save() {
    localStorage.setItem('sheetTrackerConfig', JSON.stringify(this.config));
  },
};

// ─────────────────────────────────────────────
// 3. GOOGLE AUTH
// ─────────────────────────────────────────────

const GoogleAuth = {
  tokenClient: null,

  init() {
    if (!GOOGLE_CLIENT_ID) {
      console.warn('No GOOGLE_CLIENT_ID set. Auth will not work.');
      return;
    }
    // Wait for GIS to load
    const ready = () => {
      this.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope:     SCOPES,
        callback:  (response) => {
          if (response.error) {
            App.showToast('Sign-in failed: ' + response.error, 'error');
            return;
          }
          State.token = response.access_token;
          App.onSignedIn();
        },
      });
    };
    if (typeof google !== 'undefined') ready();
    else window.addEventListener('load', ready);
  },

  requestToken() {
    if (!this.tokenClient) {
      App.showToast('Google auth not ready. Check your Client ID.', 'error');
      return;
    }
    this.tokenClient.requestAccessToken();
  },

  revoke() {
    if (State.token) {
      google.accounts.oauth2.revoke(State.token);
      State.token = null;
    }
  },
};

// ─────────────────────────────────────────────
// 4. GOOGLE SHEETS API
// ─────────────────────────────────────────────

const SheetsAPI = {
  BASE: 'https://sheets.googleapis.com/v4/spreadsheets',

  headers() {
    return { Authorization: `Bearer ${State.token}` };
  },

  async getRange(spreadsheetId, range) {
    const url = `${this.BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
    const res = await fetch(url, { headers: this.headers() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    return data.values || [];
  },

  async appendRow(spreadsheetId, sheet, values) {
    const range = `'${sheet}'!A1`;
    const url = `${this.BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
    const res = await fetch(url, {
      method:  'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ values: [values] }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `HTTP ${res.status}`);
    }
    return res.json();
  },

  /** Load all data from a sheet (returns [headers, ...rows]) */
  async loadSheet(spreadsheetId, sheetName) {
    const range = `'${sheetName}'`;
    return this.getRange(spreadsheetId, range);
  },
};

// ─────────────────────────────────────────────
// 5. COLUMN DETECTION
// ─────────────────────────────────────────────

function detectColumns(headers, aliasMap) {
  const map = {};
  const normalized = headers.map(h => (h || '').trim().toLowerCase());
  for (const [field, aliases] of Object.entries(aliasMap)) {
    for (const alias of aliases) {
      const idx = normalized.indexOf(alias.toLowerCase());
      if (idx !== -1) { map[field] = idx; break; }
    }
  }
  return map;
}

function getCell(row, colIdx, fallback = '') {
  if (colIdx === undefined || colIdx === null) return fallback;
  return (row[colIdx] || '').trim();
}

// ─────────────────────────────────────────────
// 6. UTILITIES
// ─────────────────────────────────────────────

function avatarColor(name) {
  const colors = ['#4f46e5','#0891b2','#059669','#d97706','#dc2626','#7c3aed','#db2777'];
  let h = 0;
  for (const c of (name || '?')) h = (h * 31 + c.charCodeAt(0)) & 0xffffffff;
  return colors[Math.abs(h) % colors.length];
}

function initials(name) {
  return (name || '?').split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 2);
}

function statusBadge(status) {
  const s = (status || '').toLowerCase();
  if (s.includes('complet') || s.includes('done') || s.includes('closed')) return 'badge-green';
  if (s.includes('progress') || s.includes('active') || s.includes('started')) return 'badge-blue';
  if (s.includes('hold') || s.includes('block') || s.includes('wait')) return 'badge-orange';
  if (s.includes('cancel') || s.includes('overdue') || s.includes('fail')) return 'badge-red';
  if (s.includes('pend') || s.includes('new') || s.includes('open')) return 'badge-orange';
  return 'badge-gray';
}

function priorityClass(priority) {
  const p = (priority || '').toLowerCase();
  if (p.includes('high') || p === 'h') return 'priority-high';
  if (p.includes('low')  || p === 'l') return 'priority-low';
  return 'priority-medium';
}

function isOverdue(dueDateStr) {
  if (!dueDateStr) return false;
  const d = new Date(dueDateStr);
  if (isNaN(d)) return false;
  return d < new Date(new Date().toDateString());
}

function formatDate(str) {
  if (!str) return '';
  const d = new Date(str);
  if (isNaN(d)) return str;
  return d.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' });
}

function escapeHtml(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─────────────────────────────────────────────
// 7. MAIN APP
// ─────────────────────────────────────────────

const App = {
  activeTab: 'dashboard',

  // ── Init ──────────────────────────────────
  init() {
    State.load();
    GoogleAuth.init();
    this.showAuthScreen();
    this.populateSettingsInputs();
  },

  // ── Auth flow ─────────────────────────────
  signIn() {
    if (!GOOGLE_CLIENT_ID) {
      // Dev/demo mode: skip auth and go straight to setup
      this.showToast('No Client ID set. Opening setup screen.', 'error');
      this.showSetupScreen();
      return;
    }
    GoogleAuth.requestToken();
  },

  onSignedIn() {
    // Fetch user info
    fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${State.token}` }
    }).then(r => r.json()).then(info => {
      State.userEmail = info.email || '';
      State.userName  = info.name  || info.email || 'User';
      document.getElementById('settings-user').textContent = State.userEmail;
    });

    this.hideAuthScreen();

    if (!State.config.spreadsheetId) {
      this.showSetupScreen();
    } else {
      this.showApp();
      this.loadAllData();
    }
  },

  signOut() {
    GoogleAuth.revoke();
    State.token     = null;
    State.userEmail = '';
    State.clients   = [];
    State.tasks     = [];
    this.showAuthScreen();
    this.showToast('Signed out.');
  },

  // ── Setup ─────────────────────────────────
  async saveSetup() {
    const id      = document.getElementById('setup-sheet-id').value.trim();
    const clients = document.getElementById('setup-clients-sheet').value.trim() || 'Clients';
    const tasks   = document.getElementById('setup-tasks-sheet').value.trim()   || 'Tasks';
    const errEl   = document.getElementById('setup-error');

    if (!id) {
      errEl.textContent = 'Please enter a Spreadsheet ID.';
      errEl.style.display = 'block';
      return;
    }

    errEl.style.display = 'none';
    State.config.spreadsheetId = id;
    State.config.clientsSheet  = clients;
    State.config.tasksSheet    = tasks;
    State.save();

    this.hideSetupScreen();
    this.showApp();
    await this.loadAllData();
  },

  // ── Settings ──────────────────────────────
  populateSettingsInputs() {
    document.getElementById('settings-sheet-id').value     = State.config.spreadsheetId;
    document.getElementById('settings-clients-sheet').value = State.config.clientsSheet;
    document.getElementById('settings-tasks-sheet').value   = State.config.tasksSheet;
  },

  async saveSettings() {
    const id      = document.getElementById('settings-sheet-id').value.trim();
    const clients = document.getElementById('settings-clients-sheet').value.trim() || 'Clients';
    const tasks   = document.getElementById('settings-tasks-sheet').value.trim()   || 'Tasks';

    if (!id) { this.showToast('Spreadsheet ID is required.', 'error'); return; }

    State.config.spreadsheetId = id;
    State.config.clientsSheet  = clients;
    State.config.tasksSheet    = tasks;
    State.save();
    this.showToast('Settings saved. Reloading…', 'success');
    await this.loadAllData();
  },

  // ── Data loading ──────────────────────────
  async loadAllData() {
    if (State.isLoading) return;
    State.isLoading = true;

    document.getElementById('last-updated-label').textContent = 'Loading…';
    document.getElementById('recent-tasks-list').innerHTML =
      '<div class="loading-card"><div class="spinner"></div>Loading…</div>';
    document.getElementById('clients-list').innerHTML =
      '<div class="loading-card"><div class="spinner"></div>Loading…</div>';

    const { spreadsheetId, clientsSheet, tasksSheet } = State.config;

    try {
      const [clientData, taskData] = await Promise.all([
        SheetsAPI.loadSheet(spreadsheetId, clientsSheet).catch(() => []),
        SheetsAPI.loadSheet(spreadsheetId, tasksSheet).catch(() => []),
      ]);

      // Parse clients
      if (clientData.length > 0) {
        State.clientHeaders = clientData[0] || [];
        State.clientCols    = detectColumns(State.clientHeaders, COL_ALIASES);
        State.clients       = clientData.slice(1).filter(r => r.some(c => c));
      }

      // Parse tasks
      if (taskData.length > 0) {
        State.taskHeaders = taskData[0] || [];
        State.taskCols    = detectColumns(State.taskHeaders, COL_ALIASES);
        State.tasks       = taskData.slice(1).filter(r => r.some(c => c));
      }

      State.lastUpdated = new Date();
      document.getElementById('last-updated-label').textContent =
        'Updated ' + State.lastUpdated.toLocaleTimeString();

      this.renderDashboard();
      this.renderClientsList();
      this.renderClientDropdown();
      this.renderColumnMap();

    } catch (err) {
      console.error(err);
      this.showToast('Error loading data: ' + err.message, 'error');
      document.getElementById('last-updated-label').textContent = 'Failed to load';
    } finally {
      State.isLoading = false;
    }
  },

  refresh() {
    this.loadAllData();
  },

  // ── Dashboard ─────────────────────────────
  renderDashboard() {
    const tasks   = State.tasks;
    const cols    = State.taskCols;
    const today   = new Date(new Date().toDateString());

    const total     = tasks.length;
    const pending   = tasks.filter(r => {
      const s = getCell(r, cols.taskStatus).toLowerCase();
      return s.includes('pend') || s === '' || s.includes('new') || s.includes('open');
    }).length;
    const completed = tasks.filter(r => {
      const s = getCell(r, cols.taskStatus).toLowerCase();
      return s.includes('complet') || s.includes('done') || s.includes('closed');
    }).length;
    const inProg = tasks.filter(r => {
      const s = getCell(r, cols.taskStatus).toLowerCase();
      return s.includes('progress') || s.includes('active') || s.includes('started');
    }).length;
    const overdue = tasks.filter(r => {
      const s = getCell(r, cols.taskStatus).toLowerCase();
      const done = s.includes('complet') || s.includes('done') || s.includes('closed');
      return !done && isOverdue(getCell(r, cols.taskDueDate));
    }).length;

    document.getElementById('kpi-clients').textContent = State.clients.length;
    document.getElementById('kpi-tasks').textContent   = total;
    document.getElementById('kpi-pending').textContent = pending;
    document.getElementById('kpi-done').textContent    = completed;
    document.getElementById('kpi-overdue').textContent = overdue;
    document.getElementById('kpi-inprog').textContent  = inProg;

    // Recent tasks (last 10)
    const recent = [...tasks].reverse().slice(0, 10);
    const el = document.getElementById('recent-tasks-list');

    if (recent.length === 0) {
      el.innerHTML = `<div class="empty-state">
        <div class="empty-icon">📭</div>
        <h3>No tasks yet</h3>
        <p>Use the Add Task tab to create your first task.</p>
      </div>`;
      return;
    }

    el.innerHTML = recent.map(row => {
      const name     = getCell(row, cols.taskName)    || '(No title)';
      const client   = getCell(row, cols.taskClient);
      const dueDate  = getCell(row, cols.taskDueDate);
      const status   = getCell(row, cols.taskStatus)  || 'Pending';
      const priority = getCell(row, cols.taskPriority);
      const over     = isOverdue(dueDate) && !status.toLowerCase().includes('complet');
      return `
        <div class="list-item">
          <div class="list-item-icon" style="background:${over ? '#fee2e2' : 'var(--primary-lt)'}">
            ${over ? '🚨' : '📋'}
          </div>
          <div class="list-item-body">
            <div class="list-item-title">${escapeHtml(name)}</div>
            <div class="list-item-sub">${escapeHtml(client)}${dueDate ? ' · ' + formatDate(dueDate) : ''}</div>
          </div>
          <div class="list-item-right">
            <span class="badge ${statusBadge(status)}">${escapeHtml(status)}</span>
            ${priority ? `<br><small class="${priorityClass(priority)}">${escapeHtml(priority)}</small>` : ''}
          </div>
        </div>`;
    }).join('');
  },

  // ── Clients list ──────────────────────────
  renderClientsList(filter = '') {
    const cols    = State.clientCols;
    const query   = filter.toLowerCase().trim();
    const clients = State.clients.filter(row => {
      if (!query) return true;
      return row.some(cell => (cell || '').toLowerCase().includes(query));
    });

    const el = document.getElementById('clients-list');

    if (State.clients.length === 0) {
      el.innerHTML = `<div class="empty-state">
        <div class="empty-icon">👥</div>
        <h3>No clients found</h3>
        <p>Check that your sheet name matches the "Clients Sheet" setting.</p>
      </div>`;
      return;
    }

    if (clients.length === 0) {
      el.innerHTML = `<div class="empty-state">
        <div class="empty-icon">🔍</div>
        <h3>No matches</h3>
        <p>Try a different search term.</p>
      </div>`;
      return;
    }

    el.innerHTML = clients.map((row, i) => {
      const name    = getCell(row, cols.clientName)    || row[0] || `Client ${i+1}`;
      const email   = getCell(row, cols.clientEmail);
      const status  = getCell(row, cols.clientStatus);
      const company = getCell(row, cols.clientCompany);

      // Find original index for detail view
      const origIdx = State.clients.indexOf(row);

      const color = avatarColor(name);
      const ini   = initials(name);
      const sub   = email || company || status || '';

      return `
        <div class="list-item" onclick="App.showClientDetail(${origIdx})">
          <div class="avatar" style="background:${color}">${escapeHtml(ini)}</div>
          <div class="list-item-body">
            <div class="list-item-title">${escapeHtml(name)}</div>
            ${sub ? `<div class="list-item-sub">${escapeHtml(sub)}</div>` : ''}
          </div>
          <div class="list-item-right">
            ${status ? `<span class="badge ${statusBadge(status)}">${escapeHtml(status)}</span>` : ''}
            <span class="list-item-chevron">›</span>
          </div>
        </div>`;
    }).join('');
  },

  filterClients(value) {
    this.renderClientsList(value);
  },

  // ── Client detail ─────────────────────────
  showClientDetail(idx) {
    const row     = State.clients[idx];
    const cols    = State.clientCols;
    const headers = State.clientHeaders;

    if (!row) return;

    const name  = getCell(row, cols.clientName)  || row[0] || 'Client';
    const email = getCell(row, cols.clientEmail);
    const phone = getCell(row, cols.clientPhone);

    // Build detail rows from ALL columns
    const detailRows = headers.map((header, i) => {
      const value = (row[i] || '').trim();
      if (!header || !value) return '';
      const isStatus = header.toLowerCase().includes('status');
      return `<div class="detail-row">
        <div class="detail-row-label">${escapeHtml(header)}</div>
        <div class="detail-row-value">
          ${isStatus
            ? `<span class="badge ${statusBadge(value)}">${escapeHtml(value)}</span>`
            : escapeHtml(value)}
        </div>
      </div>`;
    }).filter(Boolean).join('');

    // Tasks for this client
    const clientTaskCols = State.taskCols;
    const clientTasks = State.tasks.filter(r => {
      const tc = getCell(r, clientTaskCols.taskClient);
      return tc.toLowerCase() === name.toLowerCase() ||
             (email && tc.toLowerCase() === email.toLowerCase());
    });

    document.getElementById('client-detail-card').innerHTML = `
      <div class="detail-header">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
          <div class="avatar" style="background:${avatarColor(name)};width:48px;height:48px;font-size:18px;">${escapeHtml(initials(name))}</div>
          <div>
            <h2>${escapeHtml(name)}</h2>
            ${email ? `<div class="detail-sub">${escapeHtml(email)}</div>` : ''}
          </div>
        </div>
      </div>
      <div class="card-body">
        ${detailRows || '<p style="color:var(--text-muted);font-size:14px;">No details available.</p>'}
      </div>`;

    document.getElementById('client-tasks-list').innerHTML = clientTasks.length === 0
      ? `<div class="empty-state"><div class="empty-icon">📭</div><h3>No tasks</h3><p>No tasks linked to this client.</p></div>`
      : clientTasks.map(r => {
          const tname   = getCell(r, clientTaskCols.taskName)    || '(No title)';
          const due     = getCell(r, clientTaskCols.taskDueDate);
          const status  = getCell(r, clientTaskCols.taskStatus)  || 'Pending';
          const priority = getCell(r, clientTaskCols.taskPriority);
          const over    = isOverdue(due) && !status.toLowerCase().includes('complet');
          return `<div class="list-item">
            <div class="list-item-icon" style="background:${over ? '#fee2e2' : 'var(--primary-lt)'}">
              ${over ? '🚨' : '✓'}
            </div>
            <div class="list-item-body">
              <div class="list-item-title">${escapeHtml(tname)}</div>
              ${due ? `<div class="list-item-sub">${formatDate(due)}</div>` : ''}
            </div>
            <div class="list-item-right">
              <span class="badge ${statusBadge(status)}">${escapeHtml(status)}</span>
              ${priority ? `<br><small class="${priorityClass(priority)}">${escapeHtml(priority)}</small>` : ''}
            </div>
          </div>`;
        }).join('');

    this.showTab('client-detail');
  },

  // ── Add Task ──────────────────────────────
  renderClientDropdown() {
    const cols = State.clientCols;
    const sel  = document.getElementById('task-client');
    const current = sel.value;
    sel.innerHTML = '<option value="">— Select client —</option>';
    State.clients.forEach((row, i) => {
      const name = getCell(row, cols.clientName) || row[0] || `Client ${i+1}`;
      const opt  = document.createElement('option');
      opt.value  = name;
      opt.textContent = name;
      sel.appendChild(opt);
    });
    if (current) sel.value = current;
  },

  async addTask() {
    const name     = document.getElementById('task-name').value.trim();
    const client   = document.getElementById('task-client').value;
    const dueDate  = document.getElementById('task-due-date').value;
    const priority = document.getElementById('task-priority').value;
    const status   = document.getElementById('task-status').value;
    const assigned = document.getElementById('task-assigned').value.trim();
    const notes    = document.getElementById('task-notes').value.trim();

    if (!name) { this.showToast('Please enter a task name.', 'error'); return; }

    const btn = document.getElementById('add-task-btn');
    btn.disabled = true;
    btn.textContent = 'Saving…';

    try {
      const headers  = State.taskHeaders;
      const cols     = State.taskCols;

      // Build row matching the existing column order
      let row;
      if (headers.length > 0) {
        // Map to existing columns
        row = headers.map((_, i) => {
          if (i === cols.taskName)     return name;
          if (i === cols.taskClient)   return client;
          if (i === cols.taskDueDate)  return dueDate;
          if (i === cols.taskPriority) return priority;
          if (i === cols.taskStatus)   return status;
          if (i === cols.taskAssigned) return assigned;
          if (i === cols.taskNotes)    return notes;
          return '';
        });
      } else {
        // No headers detected — append in default order
        row = [name, client, dueDate, priority, status, assigned, notes];
      }

      await SheetsAPI.appendRow(
        State.config.spreadsheetId,
        State.config.tasksSheet,
        row
      );

      this.showToast('Task added! ✓', 'success');

      // Clear form
      document.getElementById('task-name').value     = '';
      document.getElementById('task-client').value   = '';
      document.getElementById('task-due-date').value = '';
      document.getElementById('task-priority').value = 'Medium';
      document.getElementById('task-status').value   = 'Pending';
      document.getElementById('task-assigned').value = '';
      document.getElementById('task-notes').value    = '';

      // Reload data in background
      setTimeout(() => this.loadAllData(), 1000);
      this.showTab('dashboard');

    } catch (err) {
      console.error(err);
      this.showToast('Failed to add task: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Task';
    }
  },

  // ── Column map display ────────────────────
  renderColumnMap() {
    const el = document.getElementById('column-map-display');
    const sections = [
      { title: 'Clients Sheet', headers: State.clientHeaders, cols: State.clientCols,
        fields: ['clientName','clientEmail','clientPhone','clientCompany','clientStatus','clientNotes'] },
      { title: 'Tasks Sheet',   headers: State.taskHeaders,   cols: State.taskCols,
        fields: ['taskName','taskClient','taskDueDate','taskPriority','taskStatus','taskAssigned','taskNotes'] },
    ];

    el.innerHTML = sections.map(s => {
      const rows = s.fields.map(f => {
        const idx  = s.cols[f];
        const head = idx !== undefined ? s.headers[idx] : null;
        return `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border);">
          <span style="color:var(--text-muted);">${f.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase())}</span>
          <strong style="color:${head ? 'var(--text)' : 'var(--danger)'};">${head ? escapeHtml(head) : '—'}</strong>
        </div>`;
      }).join('');
      return `<p style="font-weight:600;margin-bottom:8px;">${s.title}</p>${rows}`;
    }).join('<div style="height:16px;"></div>');
  },

  // ── Navigation ────────────────────────────
  showTab(tab) {
    // Hide all views
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));

    // Show selected view
    const view = document.getElementById(`view-${tab}`);
    if (view) view.classList.add('active');

    // Highlight tab button (don't show client-detail as a tab)
    const mainTab = (tab === 'client-detail') ? 'clients' : tab;
    const btn = document.querySelector(`.tab-btn[data-tab="${mainTab}"]`);
    if (btn) btn.classList.add('active');

    this.activeTab = tab;
    document.getElementById('view-content').scrollTop = 0;

    // Update header title
    const titles = {
      dashboard:     'Dashboard',
      clients:       'Clients',
      'client-detail': 'Client Detail',
      'add-task':    'Add Task',
      settings:      'Settings',
    };
    document.getElementById('header-title').textContent = titles[tab] || 'Task Tracker';

    // Refresh settings inputs when opening settings tab
    if (tab === 'settings') {
      this.populateSettingsInputs();
      document.getElementById('settings-user').textContent = State.userEmail || '—';
    }
  },

  // ── Screen visibility ─────────────────────
  showAuthScreen() {
    document.getElementById('auth-screen').classList.add('visible');
    document.getElementById('app').style.visibility = 'hidden';
  },

  hideAuthScreen() {
    document.getElementById('auth-screen').classList.remove('visible');
    document.getElementById('app').style.visibility = '';
  },

  showSetupScreen() {
    document.getElementById('setup-screen').classList.add('visible');
    document.getElementById('setup-sheet-id').value =
      State.config.spreadsheetId || '';
    document.getElementById('setup-clients-sheet').value =
      State.config.clientsSheet || 'Clients';
    document.getElementById('setup-tasks-sheet').value =
      State.config.tasksSheet || 'Tasks';
  },

  hideSetupScreen() {
    document.getElementById('setup-screen').classList.remove('visible');
  },

  showApp() {
    document.getElementById('app').style.visibility = '';
    document.getElementById('app').style.display    = '';
  },

  // ── Toast ─────────────────────────────────
  showToast(msg, type = '') {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className   = 'show' + (type ? ' ' + type : '');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { el.className = ''; }, 3000);
  },
};

// ─────────────────────────────────────────────
// 8. BOOTSTRAP
// ─────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  App.init();

  // Set today's date as default due date
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('task-due-date').value = today;
});
