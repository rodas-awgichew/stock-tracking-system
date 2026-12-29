const $ = (selector, parent = document) => parent.querySelector(selector);
const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const state = { user: null, view: 'dashboard', itemPage: 1, movementPage: 1, itemQuery: '', itemStatus: '', includeInactive: false, activeItems: [], importPreviewId: null, editingItem: null, csrf: null };
const titles = { dashboard: ['STORE SNAPSHOT', 'Overview'], items: ['CATALOGUE', 'Items'], movements: ['AUDIT TRAIL', 'Stock log'], reports: ['REPORTING', 'Reports'] };
let toastTimer;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function dateText(value, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(undefined, options).format(date);
}

function localIsoDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function readCookie(name) {
  const key = `${name}=`;
  return document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith(key))?.slice(key.length) || '';
}

async function ensureCsrf() {
  if (readCookie('csrftoken')) return readCookie('csrftoken');
  const response = await fetch('/api/auth/csrf/', { credentials: 'same-origin' });
  const data = await response.json();
  state.csrf = data.csrfToken;
  return state.csrf;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData) && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json');
    options.body = JSON.stringify(options.body);
  }
  if (options.body && (options.method || 'GET').toUpperCase() !== 'GET') {
    const csrf = readCookie('csrftoken') || state.csrf || await ensureCsrf();
    headers.set('X-CSRFToken', csrf);
  }
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  if (response.status === 204) return null;
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json() : await response.blob();
  if (!response.ok) {
    const error = new Error(data?.detail || data?.error || `Request failed (${response.status})`);
    error.data = data;
    error.status = response.status;
    if (state.user && response.status === 403 && data?.detail === 'Authentication credentials were not provided.') {
      showLoggedOut();
    }
    throw error;
  }
  return data;
}

function showToast(message, bad = false) {
  const node = $('#toast');
  node.textContent = message;
  node.style.background = bad ? '#863f37' : '#173b36';
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3500);
}

function showNotice(message) {
  const node = $('#notice');
  node.textContent = message;
  node.hidden = !message;
}

function showSignedIn(user) {
  state.user = user;
  $('#login-screen').hidden = true;
  $('#app-shell').hidden = false;
  const manager = user.role === 'admin' || user.is_superuser;
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username;
  $('#user-name').textContent = name;
  $('#user-role').textContent = manager ? 'Admin' : 'Staff';
  $('#user-avatar').textContent = name.slice(0, 1).toUpperCase();
  $('#today-label').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'long', day: 'numeric' }).format(new Date());
  $('#new-item-button').hidden = !manager;
  $('#item-visibility').hidden = !manager;
  $('#quick-receive').hidden = false;
  $('#admin-tools').hidden = !manager;
  $('#import-controls').hidden = !manager;
  $('#export-button').hidden = !manager;
  $$('.admin-only-option').forEach(option => { option.disabled = !manager; });
  setView('dashboard');
}

function showLoggedOut() {
  state.user = null;
  $('#app-shell').hidden = true;
  $('#login-screen').hidden = false;
  $('#login-form').reset();
}

async function boot() {
  await ensureCsrf();
  try {
    const result = await api('/api/auth/me/');
    showSignedIn(result.user);
  } catch {
    showLoggedOut();
  }
}

async function login(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const errorNode = $('#login-error');
  errorNode.textContent = '';
  try {
    const result = await api('/api/auth/login/', { method: 'POST', body: { username: form.get('username'), password: form.get('password') } });
    $('#login-form').reset();
    showSignedIn(result.user);
  } catch (error) {
    errorNode.textContent = error.data?.detail || 'Could not sign in. Check your username and password.';
  }
}

async function logout() {
  try { await api('/api/auth/logout/', { method: 'POST', body: {} }); } catch { /* A timed out session is already signed out. */ }
  showLoggedOut();
}

function setView(name) {
  if (!titles[name]) return;
  state.view = name;
  $$('.view-section').forEach(section => { section.hidden = section.id !== `view-${name}`; });
  $$('.nav-link').forEach(link => link.classList.toggle('active', link.dataset.view === name));
  $('#page-kicker').textContent = titles[name][0];
  $('#page-title').textContent = titles[name][1];
  if (name === 'dashboard') loadDashboard();
  if (name === 'items') loadItems();
  if (name === 'movements') loadMovements();
  if (name === 'reports') loadReports();
}

function statusLabel(status) {
  const names = { ok: 'In range', low: 'Low stock', expired: 'Expired', expiring: 'Expiring soon' };
  return `<span class="status-pill ${escapeHtml(status)}">${escapeHtml(names[status] || status)}</span>`;
}

function activityRow(movement) {
  const incoming = movement.quantity_delta > 0;
  const delta = `${incoming ? '+' : ''}${movement.quantity_delta}`;
  const typeNames = { received: 'Stock received', sold: 'Stock sold', damaged: 'Stock damaged', expired: 'Stock expired', correction: 'Stock correction' };
  return `<div class="activity-row"><span class="activity-mark ${incoming ? 'in' : 'out'}">${incoming ? '↓' : '↑'}</span><div class="activity-copy"><strong>${escapeHtml(movement.item_name)} <span class="mono">${escapeHtml(movement.item_code)}</span></strong><span>${escapeHtml(typeNames[movement.type] || movement.type)} · ${escapeHtml(movement.actor_name)} · ${dateText(movement.stock_date)}</span></div><span class="activity-quantity ${incoming ? 'positive' : 'negative'}">${delta}</span></div>`;
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard/');
    const metrics = [
      ['Active items', data.item_count, 'Items in the catalogue', '▦', '#e7f3ef', '#176b5e'],
      ['Units on hand', data.total_units, 'Across all current batches', '◌', '#edf1f6', '#57748d'],
      ['Low stock', data.low_stock_count, 'At or below their alert level', '⌁', '#fff4df', '#a06b18'],
      ['Expiry watch', data.expiring_batch_count + data.expired_batch_count, `${data.expired_batch_count} expired · ${data.expiring_batch_count} due soon`, '✳', '#fcefed', '#ad554b'],
    ];
    $('#dashboard-metrics').innerHTML = metrics.map(([label, value, detail, icon, wash, accent]) => `<article class="metric-card" style="--wash:${wash};--accent:${accent}"><div class="metric-top"><span class="metric-label">${label}</span><span class="metric-icon">${icon}</span></div><div class="metric-number">${Number(value || 0).toLocaleString()}</div><div class="metric-detail">${escapeHtml(detail)}</div></article>`).join('');
    $('#dashboard-movements').innerHTML = data.recent_movements.length ? data.recent_movements.map(activityRow).join('') : '<div class="empty-state"><strong>No movements logged today</strong><p>Your recent stock activity will show here.</p></div>';
    const alertRows = [
      [data.low_stock_count, 'Low-stock items', 'Sellable stock is at or below the item’s threshold.', 'low', 'amber'],
      [data.expiring_batch_count, 'Batches expiring soon', `Within the next ${data.expiry_warning_days} days.`, 'expiring', 'amber'],
      [data.expired_batch_count, 'Expired batches', 'Record an expired movement when stock is removed.', 'expired', 'red'],
    ].filter(row => row[0]);
    $('#dashboard-alerts').innerHTML = alertRows.length ? alertRows.map(([count, title, detail, filter, color]) => `<div class="alert-row"><button data-alert-filter="${filter}"><span class="alert-symbol ${color}"></span><span class="alert-copy"><strong>${title}</strong><span>${detail}</span></span><span class="alert-count">${count}</span></button></div>`).join('') : '<div class="empty-state"><strong>Everything looks in range</strong><p>No low-stock or expiry alerts right now.</p></div>';
    $('#item-nav-count').textContent = Number(data.item_count || 0).toLocaleString();
  } catch (error) { showToast(error.message, true); }
}

async function loadItems(page = state.itemPage) {
  state.itemPage = page;
  const params = new URLSearchParams({ page: String(page), search: state.itemQuery, status: state.itemStatus });
  if (state.includeInactive) params.set('includeInactive', 'true');
  try {
    const data = await api(`/api/items/?${params}`);
    state.activeItems = data.results;
    $('#items-table').innerHTML = data.results.map(item => `<tr><td><div class="item-name">${escapeHtml(item.name)}</div><div class="item-category">${escapeHtml(item.category)}</div></td><td><strong class="mono">${escapeHtml(item.code)}</strong><div class="table-subtle">${escapeHtml(item.barcode || 'No barcode')}</div></td><td>${escapeHtml(item.shelf_location || '—')}</td><td><strong>${Number(item.sellable_quantity).toLocaleString()}</strong><span class="table-subtle"> / ${Number(item.on_hand_quantity).toLocaleString()} total</span></td><td>${Number(item.price).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td>${statusLabel(item.status)}</td><td><div class="row-actions"><button class="row-action" data-batches-item="${item.id}">Batches</button><button class="row-action" data-move-item="${item.id}">Log</button>${state.user.role === 'admin' || state.user.is_superuser ? `<button class="row-action" data-edit-item="${item.id}">Edit</button>` : ''}</div></td></tr>`).join('');
    $('#items-empty').hidden = data.results.length > 0;
    renderPagination('#items-pagination', data, next => loadItems(next), page);
    $('#item-nav-count').textContent = Number(data.count).toLocaleString();
  } catch (error) { showToast(error.message, true); }
}

function renderPagination(selector, data, callback, current) {
  const links = data.next || data.previous;
  const pageSize = links ? Number(new URL(links, window.location.href).searchParams.get('page_size')) || 25 : 25;
  const totalPages = Math.max(1, Math.ceil(data.count / pageSize));
  const holder = $(selector);
  holder.innerHTML = data.count > 0 ? `<span>${data.count.toLocaleString()} records · Page ${current} of ${totalPages}</span><button data-page="prev" ${!data.previous ? 'disabled' : ''}>←</button><button data-page="next" ${!data.next ? 'disabled' : ''}>→</button>` : '';
  holder.onclick = event => {
    const direction = event.target.closest('[data-page]')?.dataset.page;
    if (direction === 'prev' && data.previous) callback(current - 1);
    if (direction === 'next' && data.next) callback(current + 1);
  };
}

async function loadMovements(page = state.movementPage) {
  state.movementPage = page;
  const params = new URLSearchParams({ page: String(page) });
  if ($('#movement-type').value) params.set('type', $('#movement-type').value);
  if ($('#movement-from').value) params.set('from', $('#movement-from').value);
  if ($('#movement-to').value) params.set('to', $('#movement-to').value);
  if ($('#movement-search').value.trim()) params.set('search', $('#movement-search').value.trim());
  try {
    const data = await api(`/api/movements/?${params}`);
    const rows = data.results;
    $('#movements-table').innerHTML = rows.map(m => `<tr><td>${dateText(m.stock_date)}</td><td><div class="item-name">${escapeHtml(m.item_name)}</div><div class="mono">${escapeHtml(m.item_code)}</div></td><td><span class="type-pill ${escapeHtml(m.type)}">${escapeHtml(m.type)}</span></td><td class="${m.quantity_delta > 0 ? 'activity-quantity positive' : 'activity-quantity negative'}">${m.quantity_delta > 0 ? '+' : ''}${m.quantity_delta}</td><td>${m.batch_id ? `${escapeHtml(m.batch_id.slice(0, 8))}${m.import_file_name ? `<div class="table-subtle">${escapeHtml(m.import_file_name)}</div>` : ''}` : '—'}</td><td>${escapeHtml(m.actor_name)}</td><td>${escapeHtml(m.reason || '—')}</td></tr>`).join('');
    $('#movements-empty').hidden = rows.length > 0;
    renderPagination('#movements-pagination', data, next => loadMovements(next), page);
  } catch (error) { showToast(error.message, true); }
}

function loadReports() {
  if (state.user.role !== 'admin' && !state.user.is_superuser) return;
  api('/api/alerts/settings/').then(data => { $('#alert-settings-form').elements.expiry_warning_days.value = data.expiry_warning_days; }).catch(() => {});
  api('/api/imports/').then(data => {
    $('#import-history').innerHTML = data.length ? data.map(row => `<div class="import-history-row"><span><strong>${escapeHtml(row.file_name)}</strong> · ${row.row_count} rows · ${escapeHtml(row.uploaded_by)}</span><span>${dateText(row.uploaded_at)}</span></div>`).join('') : '<p class="muted">No workbooks imported yet.</p>';
  }).catch(error => showToast(error.message, true));
}

function openItemDialog(item = null) {
  state.editingItem = item;
  const dialog = $('#item-dialog');
  const form = $('#item-form');
  form.reset();
  $('#item-dialog-title').textContent = item ? 'Edit item' : 'Add an item';
  if (item) {
    for (const key of ['code', 'name', 'barcode', 'category', 'price', 'shelf_location', 'low_stock_level']) form.elements[key].value = item[key] ?? '';
    form.elements.is_active.checked = item.is_active;
  } else {
    form.elements.category.value = 'General';
    form.elements.is_active.checked = true;
  }
  $('[data-error]', form).textContent = '';
  dialog.showModal();
}

async function submitItem(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  values.is_active = form.elements.is_active.checked;
  values.price = Number(values.price || 0);
  values.low_stock_level = Number(values.low_stock_level || 0);
  const editing = state.editingItem;
  try {
    await api(editing ? `/api/items/${editing.id}/` : '/api/items/', { method: editing ? 'PATCH' : 'POST', body: values });
    $('#item-dialog').close();
    showToast(editing ? 'Item details updated.' : 'Item added to the catalogue.');
    loadItems();
  } catch (error) { $('[data-error]', form).textContent = error.data?.detail || JSON.stringify(error.data || error.message); }
}

async function openMovementDialog(itemId = null) {
  const form = $('#movement-form');
  form.reset();
  form.elements.stock_date.value = localIsoDate();
  form.elements.type.value = 'received';
  $('[data-error]', form).textContent = '';
  $('#movement-item-search').value = '';
  $('#movement-dialog').showModal();
  await loadMovementOptions('', itemId);
}

async function loadMovementOptions(query = '', selectedId = '') {
  const form = $('#movement-form');
  try {
    const params = new URLSearchParams({ page_size: '200' });
    if (query) params.set('search', query);
    const items = await api(`/api/items/?${params}`);
    const options = items.results.map(item => `<option value="${item.id}">${escapeHtml(item.code)} · ${escapeHtml(item.name)}</option>`);
    if (selectedId && !items.results.some(item => item.id === selectedId)) {
      const item = await api(`/api/items/${selectedId}/`);
      options.unshift(`<option value="${item.id}">${escapeHtml(item.code)} · ${escapeHtml(item.name)}</option>`);
    }
    form.elements.item.innerHTML = `<option value="">Choose an item…</option>${options.join('')}`;
    if (selectedId) form.elements.item.value = selectedId;
  } catch (error) { showToast(error.message, true); }
}

function openBatchesDialog(itemId) {
  const item = state.activeItems.find(row => row.id === itemId);
  if (!item) return;
  $('#batches-title').textContent = `${item.name} · ${item.code}`;
  const batches = [...item.batches].sort((a, b) => (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31'));
  $('#batches-content').innerHTML = batches.length ? `<table><thead><tr><th>STOCK DATE</th><th>EXPIRY DATE</th><th>RECEIVED</th><th>REMAINING</th></tr></thead><tbody>${batches.map(batch => `<tr><td>${dateText(batch.stock_date)}</td><td>${dateText(batch.expiry_date)}</td><td>${batch.received_quantity}</td><td><strong>${batch.quantity_remaining}</strong></td></tr>`).join('')}</tbody></table>` : '<div class="empty-state"><strong>No stock batches</strong><p>Receive stock to add the first batch.</p></div>';
  $('#batches-dialog').showModal();
}

function syncMovementFields() {
  const type = $('#movement-form').elements.type.value;
  $('.expiry-field').hidden = !['received', 'correction'].includes(type);
  const reason = $('#movement-form').elements.reason;
  reason.required = ['damaged', 'expired', 'correction'].includes(type);
  $('#movement-form').elements.quantity.placeholder = type === 'correction' ? 'Use − to remove' : 'Whole units';
}

async function submitMovement(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const body = { type: values.type, quantity: Number(values.quantity), stock_date: values.stock_date, reason: values.reason || '' };
  if (values.expiry_date) body.expiry_date = values.expiry_date;
  try {
    await api(`/api/items/${values.item}/movements/`, { method: 'POST', body });
    $('#movement-dialog').close();
    showToast('Stock movement recorded.');
    loadDashboard();
    if (state.view === 'items') loadItems();
    if (state.view === 'movements') loadMovements();
  } catch (error) { $('[data-error]', form).textContent = error.data?.detail || JSON.stringify(error.data || error.message); }
}

async function exportWorkbook() {
  const params = new URLSearchParams({ period: $('#export-period').value });
  if (params.get('period') === 'custom') {
    params.set('from', $('#export-from').value);
    params.set('to', $('#export-to').value);
  }
  try {
    const blob = await api(`/api/exports/xlsx/?${params}`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `stock-report-${localIsoDate()}.xlsx`;
    link.click();
    URL.revokeObjectURL(url);
    showToast('Excel report downloaded.');
  } catch (error) { showToast(error.data?.detail || error.message, true); }
}

async function previewImport() {
  const file = $('#import-file').files[0];
  if (!file) return;
  const body = new FormData();
  body.append('file', file);
  $('#preview-import-button').disabled = true;
  $('#import-feedback').textContent = 'Checking each row…';
  let data;
  try {
    data = await api('/api/imports/preview/', { method: 'POST', body });
  } catch (error) {
    data = error.data;
    if (data?.duplicate) {
      $('#import-feedback').textContent = `${data.message} Imported ${data.row_count} rows on ${dateText(data.imported_at)}.`;
      $('#preview-import-button').disabled = false;
      return;
    }
    if (!data?.rows) {
      $('#import-feedback').textContent = data?.file?.[0] || data?.detail || error.message;
      $('#preview-import-button').disabled = false;
      return;
    }
  }
  state.importPreviewId = data.preview_id || null;
  $('#import-preview-content').innerHTML = `<div class="preview-summary"><span class="preview-chip">${data.row_count} rows read</span><span class="preview-chip ${data.valid ? '' : 'error'}">${data.valid ? 'Ready to import' : `${data.errors.length} issue(s)`}</span></div>${data.errors.length ? `<div class="preview-errors">${data.errors.map(escapeHtml).join('<br>')}</div>` : ''}<div class="preview-table"><table><thead><tr><th>CODE</th><th>ITEM</th><th>QTY</th><th>STOCK DATE</th><th>EXPIRY</th></tr></thead><tbody>${data.rows.map(row => `<tr><td>${escapeHtml(row.code)}</td><td>${escapeHtml(row.name)}</td><td>${row.quantity}</td><td>${escapeHtml(row.stock_date)}</td><td>${escapeHtml(row.expiry_date || '—')}</td></tr>`).join('')}</tbody></table></div>${data.rows_truncated ? '<p class="muted small-note">Showing the first 50 rows. All rows were checked.</p>' : ''}`;
  $('#commit-import-button').disabled = !data.valid || !state.importPreviewId;
  $('#import-dialog').showModal();
  $('#import-feedback').textContent = data.valid ? 'Review the rows before confirming.' : 'Nothing was saved. Fix the listed rows and upload again.';
  $('#preview-import-button').disabled = false;
}

async function commitImport() {
  if (!state.importPreviewId) return;
  $('#commit-import-button').disabled = true;
  try {
    const result = await api(`/api/imports/${state.importPreviewId}/commit/`, { method: 'POST', body: {} });
    $('#import-dialog').close();
    $('#import-file').value = '';
    $('#import-feedback').textContent = '';
    showToast(`${result.rows_imported} rows imported · ${result.batches_received} batches received.`);
    state.importPreviewId = null;
    loadReports();
    loadDashboard();
  } catch (error) {
    $('#import-dialog').close();
    showToast(error.data?.detail || 'Import could not be committed.', true);
  } finally { $('#commit-import-button').disabled = false; }
}

async function createUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form));
  try {
    await api('/api/users/', { method: 'POST', body });
    form.reset();
    showToast('Account created.');
  } catch (error) { showToast(JSON.stringify(error.data || error.message), true); }
}

async function saveAlertSettings(event) {
  event.preventDefault();
  const days = Number(new FormData(event.currentTarget).get('expiry_warning_days'));
  try {
    await api('/api/alerts/settings/', { method: 'PATCH', body: { expiry_warning_days: days } });
    showToast('Expiry warning period saved.');
    loadDashboard();
  } catch (error) { showToast(JSON.stringify(error.data || error.message), true); }
}

let searchTimer;
let movementItemTimer;
document.addEventListener('click', event => {
  const nav = event.target.closest('[data-view]');
  if (nav) setView(nav.dataset.view);
  const close = event.target.closest('.close-dialog');
  if (close) close.closest('dialog').close();
  const edit = event.target.closest('[data-edit-item]');
  if (edit) {
    const item = state.activeItems.find(row => row.id === edit.dataset.editItem);
    if (item) openItemDialog(item);
  }
  const move = event.target.closest('[data-move-item]');
  if (move) openMovementDialog(move.dataset.moveItem);
  const batches = event.target.closest('[data-batches-item]');
  if (batches) openBatchesDialog(batches.dataset.batchesItem);
  const alert = event.target.closest('[data-alert-filter]');
  if (alert) {
    state.itemStatus = alert.dataset.alertFilter;
    $('#item-status').value = state.itemStatus;
    setView('items');
  }
});

$('#login-form').addEventListener('submit', login);
$('#logout-button').addEventListener('click', logout);
$('#new-item-button').addEventListener('click', () => openItemDialog());
$('#item-form').addEventListener('submit', submitItem);
$('#movement-form').addEventListener('submit', submitMovement);
$('#movement-form').elements.type.addEventListener('change', syncMovementFields);
$('#movement-item-search').addEventListener('input', () => {
  clearTimeout(movementItemTimer);
  const selected = $('#movement-form').elements.item.value;
  movementItemTimer = setTimeout(() => loadMovementOptions($('#movement-item-search').value.trim(), selected), 170);
});
$('#quick-receive').addEventListener('click', () => openMovementDialog());
$('#log-movement-button').addEventListener('click', () => openMovementDialog());
$('#item-search').addEventListener('input', () => {
  state.itemQuery = $('#item-search').value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadItems(1), 180);
});
$('#item-status').addEventListener('change', () => { state.itemStatus = $('#item-status').value; loadItems(1); });
$('#item-visibility').addEventListener('change', () => { state.includeInactive = $('#item-visibility').value === 'all'; loadItems(1); });
$('#clear-item-filter').addEventListener('click', () => { $('#item-search').value = ''; $('#item-status').value = ''; $('#item-visibility').value = ''; state.itemQuery = ''; state.itemStatus = ''; state.includeInactive = false; loadItems(1); });
$('#movement-type').addEventListener('change', () => loadMovements(1));
$('#movement-from').addEventListener('change', () => loadMovements(1));
$('#movement-to').addEventListener('change', () => loadMovements(1));
$('#movement-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => loadMovements(1), 180); });
$('#export-period').addEventListener('change', () => { $('#custom-range').hidden = $('#export-period').value !== 'custom'; });
$('#export-button').addEventListener('click', exportWorkbook);
$('#import-file').addEventListener('change', () => { $('#preview-import-button').disabled = !$('#import-file').files.length; });
$('#preview-import-button').addEventListener('click', previewImport);
$('#commit-import-button').addEventListener('click', commitImport);
$('#user-create-form').addEventListener('submit', createUser);
$('#alert-settings-form').addEventListener('submit', saveAlertSettings);

boot();
