/*******************
 * app.js (GitHub Pages)
 * JSONP -> GAS Web App -> Google Sheet
 *******************/

// 1) ใส่ URL จากการ Deploy GAS Web App (ลงท้ายด้วย /exec)
const GAS_ENDPOINT = 'https://script.google.com/macros/s/AKfycbx5stD8MullEwp4YPB5eBfKdC-JpIJ_kPPwb05wnkxQeogaIPEwORMefbbzo_Us6ldf/exec';

// 2) ถ้าตั้ง API_KEY ใน Script Properties ให้ใส่ตรงนี้ด้วย
//    ถ้าไม่ใช้ ให้ปล่อยเป็น '' ได้
const API_KEY = '1t8BYQIFPxf5l5BvS_DD_Xyj7wtArYFLz-qIvHvEss-M';

/**
 * Polling for "near real-time" updates
 * ปรับความถี่ได้ เช่น 5000 = 5 วินาที
 */
const POLL_INTERVAL_MS = 15000;

let healthData = [];
let currentEditId = null;
let deleteId = null;

let systolicChart, diastolicChart, heartrateChart;
let lastSignature = '';

document.addEventListener('DOMContentLoaded', function () {
  initializeDateTime();
  loadDraft();
  loadData(false);

  // Polling
  setInterval(() => {
    // ถ้าแท็บไม่ active (user ซ่อนหน้า) ลดภาระ
    if (document.hidden) return;
    loadData(true);
  }, POLL_INTERVAL_MS);
});

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatForDateTimeLocal(ms) {
  const d = new Date(ms);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/**
 * JSONP helper: call GAS without CORS via <script src=...>
 */
function gasJsonp(action, params = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!GAS_ENDPOINT || GAS_ENDPOINT.includes('PASTE_YOUR')) {
      reject(new Error('GAS_ENDPOINT not configured'));
      return;
    }

    const cbName = 'cb_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const qs = new URLSearchParams({
      action,
      callback: cbName,
      ...(API_KEY ? { key: API_KEY } : {}),
      ...params
    }).toString();

    const url = `${GAS_ENDPOINT}?${qs}`;
    const script = document.createElement('script');

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Request timeout'));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      try { delete window[cbName]; } catch (_) {}
      if (script && script.parentNode) script.parentNode.removeChild(script);
    }

    window[cbName] = (resp) => {
      cleanup();
      resolve(resp);
    };

    script.onerror = () => {
      cleanup();
      reject(new Error('Network/Script load error'));
    };

    script.src = url;
    document.body.appendChild(script);
  });
}

function showAlert(message, type) {
  const alertContainer = document.getElementById('alert-container');
  const alertClass = type === 'success' ? 'alert-success' : 'alert-error';

  alertContainer.innerHTML = `<div class="alert ${alertClass}">${escapeHtml(message)}</div>`;
  setTimeout(() => { alertContainer.innerHTML = ''; }, 5000);
}

function showLoading(tab, show) {
  const el = document.getElementById(`${tab}-loading`);
  if (el) el.style.display = show ? 'block' : 'none';
}

function switchTab(tabName, event) {
  document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
  document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));

  document.getElementById(tabName + '-tab').classList.add('active');

  if (event && event.target) {
    event.target.classList.add('active');
  } else {
    const btn = document.querySelector(`.tab-button[onclick*="switchTab('${tabName}')"]`);
    if (btn) btn.classList.add('active');
  }

  if (tabName === 'charts') {
    loadChartsData();
  } else if (tabName === 'table') {
    loadTableData();
  }
}

function initializeDateTime() {
  const now = new Date();
  const timestamp = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  document.getElementById('timestamp').value = timestamp;
}

function validateFormData(data) {
  if (data.systolic < 50 || data.systolic > 300) {
    showAlert('ค่าความดันโลหิตตัวบนต้องอยู่ระหว่าง 50-300 mmHg', 'error');
    return false;
  }
  if (data.diastolic < 30 || data.diastolic > 200) {
    showAlert('ค่าความดันโลหิตตัวล่างต้องอยู่ระหว่าง 30-200 mmHg', 'error');
    return false;
  }
  if (data.heartrate < 40 || data.heartrate > 200) {
    showAlert('อัตราการเต้นของหัวใจต้องอยู่ระหว่าง 40-200 BPM', 'error');
    return false;
  }
  if (data.systolic <= data.diastolic) {
    showAlert('ความดันโลหิตตัวบนต้องมีค่ามากกว่าตัวล่าง', 'error');
    return false;
  }
  return true;
}

/**
 * Load all data (silent=true will avoid heavy spinners)
 */
async function loadData(silent = false) {
  try {
    if (!silent) {
      showLoading('charts', true);
      showLoading('table', true);
    }

    const resp = await gasJsonp('list');
    if (!resp || !resp.ok) throw new Error(resp?.error || 'Load failed');

    const data = Array.isArray(resp.data) ? resp.data : [];

    // signature to avoid rerender if nothing changed
    const sig = JSON.stringify({
      len: data.length,
      maxUpdated: data.reduce((m, x) => Math.max(m, x.updatedAtMs || 0), 0)
    });

    if (sig === lastSignature && silent) {
      if (!silent) {
        showLoading('charts', false);
        showLoading('table', false);
      }
      return;
    }
    lastSignature = sig;

    healthData = data.slice().sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
    populateTable();
    createCharts();

  } catch (err) {
    if (!silent) showAlert('เกิดข้อผิดพลาดในการโหลดข้อมูล: ' + (err.message || err), 'error');
  } finally {
    if (!silent) {
      showLoading('charts', false);
      showLoading('table', false);
    }
  }
}

function loadChartsData() { loadData(false); }
function loadTableData() { loadData(false); }

function prepareChartData(data) {
  const sorted = data.slice().sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
  return {
    labels: sorted.map(item => new Date(item.timestampMs).toLocaleDateString('th-TH')),
    systolic: sorted.map(item => item.systolic),
    diastolic: sorted.map(item => item.diastolic),
    heartrate: sorted.map(item => item.heartrate)
  };
}

function createCharts() {
  const chartData = prepareChartData(healthData);

  if (systolicChart) systolicChart.destroy();
  if (diastolicChart) diastolicChart.destroy();
  if (heartrateChart) heartrateChart.destroy();

  const systolicCtx = document.getElementById('systolicChart').getContext('2d');
  systolicChart = new Chart(systolicCtx, {
    type: 'line',
    data: {
      labels: chartData.labels,
      datasets: [{
        label: 'Systolic BP (mmHg)',
        data: chartData.systolic,
        borderColor: '#dc3545',
        backgroundColor: 'rgba(220, 53, 69, 0.1)',
        tension: 0.4,
        fill: true
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'top' },
        annotation: {
          annotations: {
            line1: {
              type: 'line',
              yMin: 140,
              yMax: 140,
              borderColor: '#ff6b6b',
              borderWidth: 4,
              borderDash: [6, 6],
              label: {
                content: 'Reference: 140 mmHg',
                enabled: true,
                position: 'end',
                backgroundColor: 'rgba(255, 107, 107, 0.7)',
                color: 'white'
              }
            }
          }
        }
      },
      scales: {
        y: { beginAtZero: false, max: 180, ticks: { stepSize: 10 }, grid: { color: 'rgba(0,0,0,0.1)' } },
        x: { grid: { color: 'rgba(0,0,0,0.1)' } }
      }
    }
  });

  const diastolicCtx = document.getElementById('diastolicChart').getContext('2d');
  diastolicChart = new Chart(diastolicCtx, {
    type: 'line',
    data: {
      labels: chartData.labels,
      datasets: [{
        label: 'Diastolic BP (mmHg)',
        data: chartData.diastolic,
        borderColor: '#007bff',
        backgroundColor: 'rgba(0, 123, 255, 0.1)',
        tension: 0.4,
        fill: true
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'top' },
        annotation: {
          annotations: {
            line2: {
              type: 'line',
              yMin: 90,
              yMax: 90,
              borderColor: '#ff6b6b',
              borderWidth: 4,
              borderDash: [6, 6],
              label: {
                content: 'Reference: 90 mmHg',
                enabled: true,
                position: 'end',
                backgroundColor: 'rgba(255, 107, 107, 0.7)',
                color: 'white'
              }
            }
          }
        }
      },
      scales: {
        y: { beginAtZero: false, max: 120, ticks: { stepSize: 10 }, grid: { color: 'rgba(0,0,0,0.1)' } },
        x: { grid: { color: 'rgba(0,0,0,0.1)' } }
      }
    }
  });

  const heartrateCtx = document.getElementById('heartrateChart').getContext('2d');
  heartrateChart = new Chart(heartrateCtx, {
    type: 'line',
    data: {
      labels: chartData.labels,
      datasets: [{
        label: 'Heart Rate (BPM)',
        data: chartData.heartrate,
        borderColor: '#28a745',
        backgroundColor: 'rgba(40, 167, 69, 0.1)',
        tension: 0.4,
        fill: true
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'top' },
        annotation: {
          annotations: {
            line3: {
              type: 'line',
              yMin: 90,
              yMax: 90,
              borderColor: '#ff6b6b',
              borderWidth: 4,
              borderDash: [6, 6],
              label: {
                content: 'Reference: 90 BPM',
                enabled: true,
                position: 'end',
                backgroundColor: 'rgba(255, 107, 107, 0.7)',
                color: 'white'
              }
            }
          }
        }
      },
      scales: {
        y: { beginAtZero: false, max: 120, ticks: { stepSize: 10 }, grid: { color: 'rgba(0,0,0,0.1)' } },
        x: { grid: { color: 'rgba(0,0,0,0.1)' } }
      }
    }
  });
}

function filterData(days, event) {
  document.querySelectorAll('.filter-btn').forEach(btn => btn.classList.remove('active'));
  if (event && event.target) event.target.classList.add('active');

  let filtered = healthData;
  if (days !== 'all') {
    const cutoff = Date.now() - (Number(days) * 24 * 60 * 60 * 1000);
    filtered = healthData.filter(x => (x.timestampMs || 0) >= cutoff);
  }

  const chartData = prepareChartData(filtered);
  updateCharts(chartData);
}

function updateCharts(chartData) {
  if (systolicChart) {
    systolicChart.data.labels = chartData.labels;
    systolicChart.data.datasets[0].data = chartData.systolic;
    systolicChart.update();
  }
  if (diastolicChart) {
    diastolicChart.data.labels = chartData.labels;
    diastolicChart.data.datasets[0].data = chartData.diastolic;
    diastolicChart.update();
  }
  if (heartrateChart) {
    heartrateChart.data.labels = chartData.labels;
    heartrateChart.data.datasets[0].data = chartData.heartrate;
    heartrateChart.update();
  }
}

function populateTable() {
  const tableBody = document.getElementById('table-body');
  tableBody.innerHTML = '';

  if (!healthData.length) {
    tableBody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:40px; color:#6c757d;">ไม่มีข้อมูลที่จะแสดง</td></tr>';
    return;
  }

  healthData.forEach(item => {
    const row = document.createElement('tr');

    let bpStatus = '';
    if (item.systolic >= 135 || item.diastolic >= 85) {
      bpStatus = '<span style="color:#dc3545; font-weight:bold;">⚠️ สูง</span>';
    } else {
      bpStatus = '<span style="color:#28a745; font-weight:bold;">✅ ปกติ</span>';
    }

    const hrFlag = (item.heartrate >= 90)
      ? '<span style="color:#dc3545;">⚠️</span>'
      : '<span style="color:#28a745;">✅</span>';

    const note = item.note ? escapeHtml(item.note) : '-';
    const ts = escapeHtml(item.timestampDisplay || new Date(item.timestampMs).toLocaleString('th-TH'));

    row.innerHTML = `
      <td>${ts}</td>
      <td>${Number(item.systolic)} ${bpStatus}</td>
      <td>${Number(item.diastolic)}</td>
      <td>${Number(item.heartrate)} ${hrFlag}</td>
      <td>${note}</td>
      <td>
        <button class="btn btn-edit" onclick="editRecord('${item.id}')">✏️ แก้ไข</button>
        <button class="btn btn-danger" onclick="showDeleteModal('${item.id}')">🗑️ ลบ</button>
      </td>
    `;
    tableBody.appendChild(row);
  });
}

function editRecord(id) {
  const record = healthData.find(x => x.id === id);
  if (!record) return;

  switchTab('record');

  document.getElementById('timestamp').value = formatForDateTimeLocal(record.timestampMs);
  document.getElementById('systolic').value = record.systolic;
  document.getElementById('diastolic').value = record.diastolic;
  document.getElementById('heartrate').value = record.heartrate;
  document.getElementById('note').value = record.note || '';

  currentEditId = id;
  document.getElementById('submit-btn').textContent = '💾 อัปเดต';
  showAlert('กำลังแก้ไขข้อมูล', 'success');
}

function resetForm() {
  document.getElementById('bp-form').reset();
  initializeDateTime();
  currentEditId = null;
  document.getElementById('submit-btn').textContent = '💾 บันทึก';
  clearDraft();
}

function showDeleteModal(id) {
  deleteId = id;
  document.getElementById('delete-modal').style.display = 'block';
}

function closeModal() {
  document.getElementById('delete-modal').style.display = 'none';
  deleteId = null;
}

async function confirmDelete() {
  if (!deleteId) return;

  try {
    showLoading('table', true);
    const resp = await gasJsonp('delete', { id: deleteId });
    if (!resp || !resp.ok) throw new Error(resp?.error || 'Delete failed');

    showAlert('ลบข้อมูลสำเร็จแล้ว!', 'success');
    closeModal();
    await loadData(false);
  } catch (err) {
    showAlert('เกิดข้อผิดพลาดในการลบข้อมูล: ' + (err.message || err), 'error');
  } finally {
    showLoading('table', false);
  }
}

window.onclick = function (event) {
  const modal = document.getElementById('delete-modal');
  if (event.target === modal) closeModal();
};

document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    if (document.getElementById('record-tab').classList.contains('active')) {
      document.getElementById('bp-form').dispatchEvent(new Event('submit'));
    }
  }
  if (e.key === 'Escape') closeModal();
});

document.getElementById('bp-form').addEventListener('submit', async function (e) {
  e.preventDefault();

  const tsLocal = document.getElementById('timestamp').value;
  const tsMs = new Date(tsLocal).getTime();

  const formData = {
    timestampMs: tsMs,
    systolic: parseInt(document.getElementById('systolic').value, 10),
    diastolic: parseInt(document.getElementById('diastolic').value, 10),
    heartrate: parseInt(document.getElementById('heartrate').value, 10),
    note: document.getElementById('note').value
  };

  if (!validateFormData(formData)) return;

  try {
    showLoading('record', true);

    if (currentEditId) {
      const resp = await gasJsonp('update', {
        id: currentEditId,
        payload: JSON.stringify(formData)
      });
      if (!resp || !resp.ok) throw new Error(resp?.error || 'Update failed');

      showAlert('อัปเดตข้อมูลสำเร็จแล้ว!', 'success');
      currentEditId = null;
      resetForm();
      await loadData(false);
    } else {
      const resp = await gasJsonp('save', {
        payload: JSON.stringify(formData)
      });
      if (!resp || !resp.ok) throw new Error(resp?.error || 'Save failed');

      showAlert('บันทึกข้อมูลสำเร็จแล้ว!', 'success');
      resetForm();
      await loadData(false);
    }
  } catch (err) {
    showAlert('เกิดข้อผิดพลาด: ' + (err.message || err), 'error');
  } finally {
    showLoading('record', false);
  }
});

/***************
 * Draft autosave
 ***************/
function saveDraft() {
  const formData = {
    timestamp: document.getElementById('timestamp').value,
    systolic: document.getElementById('systolic').value,
    diastolic: document.getElementById('diastolic').value,
    heartrate: document.getElementById('heartrate').value,
    note: document.getElementById('note').value
  };

  if (formData.systolic || formData.diastolic || formData.heartrate || formData.note) {
    localStorage.setItem('bpFormDraft', JSON.stringify(formData));
  }
}

function loadDraft() {
  const draft = localStorage.getItem('bpFormDraft');
  if (!draft) return;

  try {
    const formData = JSON.parse(draft);
    if (!currentEditId) {
      if (formData.timestamp) document.getElementById('timestamp').value = formData.timestamp;
      if (formData.systolic) document.getElementById('systolic').value = formData.systolic;
      if (formData.diastolic) document.getElementById('diastolic').value = formData.diastolic;
      if (formData.heartrate) document.getElementById('heartrate').value = formData.heartrate;
      if (formData.note) document.getElementById('note').value = formData.note;
    }
  } catch (_) {
    // ignore draft parse errors
  }
}

function clearDraft() {
  localStorage.removeItem('bpFormDraft');
}

['timestamp', 'systolic', 'diastolic', 'heartrate', 'note'].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('input', saveDraft);
});
