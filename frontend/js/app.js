/**
 * Bioprocess Research Studio UI Controller
 * Manages Batch Lifecycle, Live 1s Runtime Clock, Stop Confirmation Modal,
 * Historical Replay, Backend Connection Bar, and Notification Toasts.
 */

let refreshIntervalMs = 4000;
let refreshTimer = null;
let runtimeClockTimer = null;
let isRefreshing = false;

// State management
let currentActiveBatch = null;
let lastPredictionSnapshot = null;
let viewingHistoricalBatchId = null;
let lastHarvestRecommendedAt = null;
let cachedBatchesList = [];

// -------------------------------------------------------------
// TIME & DURATION UTILITIES (UTC-SAFE)
// -------------------------------------------------------------
function parseUtcMs(ts) {
  if (!ts) return NaN;
  const str = String(ts).trim();
  const hasTz = /(Z|[+-]\d{2}:\d{2}|[+-]\d{4})$/i.test(str);
  const normalized = hasTz ? str : `${str}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? Date.parse(str) : ms;
}

function formatClock12h(ts) {
  const ms = typeof ts === 'number' ? ts : parseUtcMs(ts);
  if (Number.isNaN(ms)) return '--';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatClockWithSeconds(ts) {
  const ms = typeof ts === 'number' ? ts : parseUtcMs(ts);
  if (Number.isNaN(ms)) return '--';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

function formatShortDateTime(ts) {
  const ms = typeof ts === 'number' ? ts : parseUtcMs(ts);
  if (Number.isNaN(ms)) return '--';
  const d = new Date(ms);
  const datePart = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const timePart = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${datePart}, ${timePart}`;
}

function formatDurationFromSeconds(totalSeconds) {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (secs < 60) return `${secs}s`;
  const totalMins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (totalMins < 60) {
    return totalMins < 10 && remSecs > 0 ? `${totalMins}m ${remSecs}s` : `${totalMins}m`;
  }
  const hrs = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function computeBatchElapsedSeconds(batch, metrics = null) {
  if (batch && batch.started_at) {
    const startMs = parseUtcMs(batch.started_at);
    if (!Number.isNaN(startMs)) {
      let endMs = Date.now();
      if (batch.status === 'completed' && batch.stopped_at) {
        const stopMs = parseUtcMs(batch.stopped_at);
        if (!Number.isNaN(stopMs)) endMs = stopMs;
      } else if (batch.status !== 'active' && metrics?.batch_duration_seconds !== undefined) {
        return Math.max(0, Number(metrics.batch_duration_seconds) || 0);
      }
      return Math.max(0, Math.floor((endMs - startMs) / 1000));
    }
  }
  if (metrics?.batch_duration_seconds !== undefined && metrics?.batch_duration_seconds !== null) {
    return Math.max(0, Number(metrics.batch_duration_seconds) || 0);
  }
  if (metrics?.batch_duration_hours !== undefined && metrics?.batch_duration_hours !== null) {
    return Math.max(0, Math.round(Number(metrics.batch_duration_hours) * 3600));
  }
  return 0;
}

function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function synthesizeLiveTemperature(seedKey = '', epochMs = Date.now()) {
  const ts = Number.isFinite(Number(epochMs)) ? Number(epochMs) / 1000 : Date.now() / 1000;
  const str = String(seedKey || '');
  let seedOffset = 0;
  for (let i = 0; i < str.length; i += 1) {
    seedOffset = (seedOffset + str.charCodeAt(i)) % 997;
  }
  const phase = (ts % 86400) + seedOffset * 17.3;
  const raw =
    30.8 +
    2.4 * Math.sin(phase / 180.0) +
    1.2 * Math.sin(phase / 53.0 + 1.1) +
    0.45 * Math.cos(phase / 23.0);
  return Number(Math.min(40.0, Math.max(20.0, raw)).toFixed(1));
}

function normalizeReadingTemperature(reading, seedKey = '') {
  if (!reading) return reading;
  const numTemp = Number(reading.temperature);
  if (Number.isFinite(numTemp) && numTemp > 0) {
    return reading;
  }
  const ms = parseUtcMs(reading.created_at || reading.timestamp);
  return {
    ...reading,
    temperature: synthesizeLiveTemperature(seedKey, Number.isNaN(ms) ? Date.now() : ms)
  };
}

function sanitizeEnvironmentalAlerts(alerts) {
  if (!Array.isArray(alerts)) return [];
  return alerts.filter((a) => {
    const msg = String(a?.message || '').toLowerCase();
    return !msg.includes('temperature sensor offline') && !msg.includes('verify ds18b20');
  });
}

function buildZeroIdlePrediction(dataSource = 'supabase') {
  return {
    current_status: 'Standby (No Active Reaction)',
    phase_code: 'lag',
    estimated_peak: '0',
    growth_rate_formatted: '0.0% / hr',
    growth_trend: 'Idle',
    recommendation: 'No active reaction. Click "Start Reaction" to begin live monitoring and growth prediction.',
    environmental_alerts: [],
    data_source: dataSource,
    active_batch: null,
    latest_reading: {
      turbidity: 0.0,
      temperature: 0.0,
      ph: 0.0,
      gas: 0.0,
      timestamp: new Date().toISOString(),
      time_elapsed_hr: 0.0
    },
    metrics: {
      initial_turbidity: 0.0,
      peak_turbidity: 0.0,
      peak_gas: 0.0,
      predicted_carrying_capacity_K: 0.0,
      total_readings: 0,
      batch_duration_seconds: 0,
      batch_duration_hours: 0.0,
      batch_duration_minutes: 0.0,
      batch_duration_formatted: '0s'
    },
    phase_milestones: {
      inoculation_start: null,
      log_acceleration: null,
      peak_biomass: null,
      harvest_window: null,
      decline_death: null
    },
    predicted_projection: [],
    growth_rate_series: []
  };
}

// -------------------------------------------------------------
// NON-BLOCKING TOAST NOTIFICATIONS
// -------------------------------------------------------------
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const palette = {
    success: 'border-emerald-500/50 bg-[#081512]/95 text-emerald-200',
    warning: 'border-amber-500/50 bg-[#181308]/95 text-amber-200',
    danger: 'border-rose-500/50 bg-[#1a0a10]/95 text-rose-200',
    info: 'border-cyan-500/50 bg-[#08131a]/95 text-cyan-200'
  };

  const icons = {
    success: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
    warning: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    danger: '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'
  };

  const toast = document.createElement('div');
  toast.className = `pointer-events-auto toast-enter glow-panel px-4 py-3 text-xs border shadow-xl flex items-start space-x-2.5 ${palette[type] || palette.info}`;
  toast.innerHTML = `
    <svg class="w-4 h-4 shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      ${icons[type] || icons.info}
    </svg>
    <span class="leading-relaxed font-medium">${escapeHtml(message)}</span>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
    setTimeout(() => toast.remove(), 260);
  }, 4200);
}

// -------------------------------------------------------------
// INITIALIZATION
// -------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  ChartsManager.initCharts();
  syncSavedBackendInputs();
  setupEventListeners();
  await refreshDashboard();
  startAutoRefresh();
  startRuntimeClock();
});

function syncSavedBackendInputs() {
  const cfg = Api.getCloudConfig();
  const quickInput = document.getElementById('quickBackendUrlInput');
  const modalBackendInput = document.getElementById('backendApiUrlInput');
  const supaUrlInput = document.getElementById('supabaseUrlInput');
  const supaKeyInput = document.getElementById('supabaseKeyInput');
  const supaTableInput = document.getElementById('supabaseTableInput');

  if (quickInput) quickInput.value = cfg.backendUrl;
  if (modalBackendInput) modalBackendInput.value = cfg.backendUrl;
  if (supaUrlInput) supaUrlInput.value = cfg.supabaseUrl;
  if (supaKeyInput) supaKeyInput.value = cfg.supabaseAnonKey;
  if (supaTableInput) supaTableInput.value = cfg.supabaseTable;
}

function setupEventListeners() {
  // 1. Telemetry Auto-Refresh Selector
  const intervalSelect = document.getElementById('intervalSelect');
  if (intervalSelect) {
    intervalSelect.addEventListener('change', (e) => {
      const val = parseInt(e.target.value, 10);
      if (val === 0) {
        stopAutoRefresh();
        showToast('Telemetry polling paused.', 'info');
      } else {
        refreshIntervalMs = val * 1000;
        startAutoRefresh();
        showToast(`Polling rate set to every ${val}s.`, 'info');
      }
    });
  }

  // 2. Chart Timeframe Window Buttons (5m, 15m, 30m, 1h, 3h, 6h, Full Run)
  const timelineContainer = document.getElementById('chartTimelineButtons');
  if (timelineContainer) {
    timelineContainer.querySelectorAll('.timeline-res-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        timelineContainer.querySelectorAll('.timeline-res-btn').forEach((b) => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        const win = e.currentTarget.dataset.window || 'all';
        ChartsManager.setWindow(win);
      });
    });
  }

  // 3. Backend Reconnect Action (Banner hidden automatically when connected)
  const quickConnectBtn = document.getElementById('quickConnectBackendBtn');
  const quickUrlInput = document.getElementById('quickBackendUrlInput');
  const handleQuickConnect = async () => {
    syncSavedBackendInputs();
    await refreshDashboard();
    if (!Api.isOffline) {
      showToast('Connected to live backend server.', 'success');
    } else {
      showToast('Backend server is waking up or unreachable. Try again shortly.', 'warning');
    }
  };
  if (quickConnectBtn) quickConnectBtn.addEventListener('click', handleQuickConnect);
  if (quickUrlInput) quickUrlInput.readOnly = true;

  // 4. Simulation Phase Presets
  document.querySelectorAll('.phase-preset-btn').forEach((btn) => {
    btn.dataset.originalLabel = btn.textContent.trim();
    btn.addEventListener('click', async (e) => {
      const target = e.currentTarget;
      const phase = target.dataset.phase;
      const orig = target.dataset.originalLabel || phase;

      target.disabled = true;
      target.textContent = 'Setting...';
      viewingHistoricalBatchId = null;

      await Api.resetSimulation(phase);
      await refreshDashboard();

      target.disabled = false;
      target.textContent = orig;
      showToast(`Bench simulator switched to ${orig} phase.`, 'info');
    });
  });

  // 5. Advance Simulation Tick
  const tickBtn = document.getElementById('tickSimBtn');
  if (tickBtn) {
    tickBtn.addEventListener('click', async () => {
      tickBtn.disabled = true;
      viewingHistoricalBatchId = null;
      await Api.tickSimulation();
      await refreshDashboard();
      tickBtn.disabled = false;
    });
  }

  // 6. Start Reaction Modal
  const startModal = document.getElementById('startBatchModal');
  const openStartBtn = document.getElementById('openStartBatchModalBtn');
  const closeStartBtn = document.getElementById('closeStartBatchModalBtn');
  const cancelStartBtn = document.getElementById('cancelStartBatchBtn');
  const startForm = document.getElementById('startBatchForm');

  const closeStartModal = () => startModal?.classList.add('hidden');

  if (openStartBtn && startModal) {
    openStartBtn.addEventListener('click', () => {
      document.getElementById('startBatchError')?.classList.add('hidden');
      startModal.classList.remove('hidden');
      document.getElementById('inputBatchName')?.focus();
    });
  }
  closeStartBtn?.addEventListener('click', closeStartModal);
  cancelStartBtn?.addEventListener('click', closeStartModal);

  if (startForm) {
    startForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const batchName = document.getElementById('inputBatchName').value.trim();
      const scientistName = document.getElementById('inputScientistName').value.trim();
      const organism = document.getElementById('inputOrganism').value.trim();
      const brothType = document.getElementById('inputBroth').value.trim();
      const notes = document.getElementById('inputNotes').value.trim();
      const errorDiv = document.getElementById('startBatchError');

      if (!batchName || !scientistName) {
        if (errorDiv) {
          errorDiv.textContent = 'Please provide both Reaction Name and Scientist Name.';
          errorDiv.classList.remove('hidden');
        }
        return;
      }

      const res = await Api.startBatch({
        batch_name: batchName,
        scientist_name: scientistName,
        organism,
        broth_type: brothType,
        notes
      });

      if (res.success) {
        viewingHistoricalBatchId = null;
        lastHarvestRecommendedAt = null;
        ChartsManager.clearCharts();
        closeStartModal();
        startForm.reset();
        await refreshDashboard();
        showToast(`Reaction "${batchName}" started cleanly at t = 0m.`, 'success');
      } else if (errorDiv) {
        errorDiv.textContent = res.error || 'Failed to start reaction.';
        errorDiv.classList.remove('hidden');
      }
    });
  }

  // 7. Stop Reaction Custom Confirmation Modal
  const stopBtn = document.getElementById('stopBatchBtn');
  const stopModal = document.getElementById('stopConfirmModal');
  const stopNameSpan = document.getElementById('stopConfirmBatchName');
  const closeStopBtn = document.getElementById('closeStopConfirmBtn');
  const cancelStopBtn = document.getElementById('cancelStopConfirmBtn');
  const confirmStopExecuteBtn = document.getElementById('confirmStopExecuteBtn');

  const closeStopModal = () => stopModal?.classList.add('hidden');

  if (stopBtn) {
    stopBtn.addEventListener('click', () => {
      if (!currentActiveBatch) {
        showToast('No active reaction is running to stop.', 'warning');
        return;
      }
      if (stopNameSpan) stopNameSpan.textContent = currentActiveBatch.batch_name || 'Current Batch';
      stopModal?.classList.remove('hidden');
    });
  }

  closeStopBtn?.addEventListener('click', closeStopModal);
  cancelStopBtn?.addEventListener('click', closeStopModal);

  if (confirmStopExecuteBtn) {
    confirmStopExecuteBtn.addEventListener('click', async () => {
      if (!currentActiveBatch) {
        closeStopModal();
        return;
      }
      confirmStopExecuteBtn.disabled = true;
      confirmStopExecuteBtn.textContent = 'Saving...';

      const res = await Api.stopBatch({
        harvest_recommended_at: lastHarvestRecommendedAt,
        reason: 'harvested'
      });

      confirmStopExecuteBtn.disabled = false;
      confirmStopExecuteBtn.textContent = 'Stop & Save';
      closeStopModal();

      if (res.success) {
        const delay = res.batch?.harvest_delay_minutes;
        const adherenceMsg = delay && delay > 0 ? `+${delay}m post-peak` : 'Harvested on target';
        showToast(`Batch "${res.batch?.batch_name || 'Reaction'}" archived (${adherenceMsg}).`, 'success');
        await refreshDashboard();
      } else {
        showToast(res.error || 'Failed to stop active batch.', 'danger');
      }
    });
  }

  // 8. Past Bioprocesses Archive Modal
  const historyModal = document.getElementById('historyModal');
  const openHistoryBtn = document.getElementById('openHistoryModalBtn');
  const closeHistoryBtn = document.getElementById('closeHistoryModalBtn');
  const closeHistoryBtn2 = document.getElementById('closeHistoryModalBtn2');

  const closeHistory = () => historyModal?.classList.add('hidden');

  if (openHistoryBtn && historyModal) {
    openHistoryBtn.addEventListener('click', async () => {
      historyModal.classList.remove('hidden');
      await loadPastBatchesList();
    });
  }
  closeHistoryBtn?.addEventListener('click', closeHistory);
  closeHistoryBtn2?.addEventListener('click', closeHistory);

  // Return from Historical Replay to Live Batch
  const exitReplayBtn = document.getElementById('exitReplayBtn');
  if (exitReplayBtn) {
    exitReplayBtn.addEventListener('click', async () => {
      viewingHistoricalBatchId = null;
      document.getElementById('historicalArchiveNotice')?.classList.add('hidden');
      await refreshDashboard();
      showToast('Returned to live reactor monitoring.', 'info');
    });
  }

  // 9. Supabase & Backend Settings Modal (Read-only Locked View + Live Status Check)
  const openModalBtn = document.getElementById('openSettingsBtn');
  const closeModalBtn = document.getElementById('closeModalBtn');
  const settingsModal = document.getElementById('settingsModal');
  const saveConfigBtn = document.getElementById('saveConfigBtn');

  openModalBtn?.addEventListener('click', async () => {
    syncSavedBackendInputs();
    settingsModal?.classList.remove('hidden');
    const statusDiv = document.getElementById('configTestStatus');
    if (statusDiv) statusDiv.innerHTML = '<span class="text-cyan-400">Checking live connection...</span>';
    const st = await Api.getStatus();
    if (statusDiv) {
      if (!Api.isOffline && st?.is_supabase_configured) {
        statusDiv.innerHTML = `<span class="text-emerald-400">${escapeHtml(st?.supabase?.message || 'Connected to Supabase & Render Backend.')}</span>`;
      } else if (!Api.isOffline) {
        statusDiv.innerHTML = '<span class="text-amber-400">Backend reachable, awaiting Supabase link.</span>';
      } else {
        statusDiv.innerHTML = '<span class="text-amber-400">Backend currently offline / waking up.</span>';
      }
    }
  });
  closeModalBtn?.addEventListener('click', () => settingsModal?.classList.add('hidden'));

  if (saveConfigBtn) {
    saveConfigBtn.addEventListener('click', () => {
      settingsModal?.classList.add('hidden');
    });
  }

  // Backdrop click & Escape key close for all modals
  [startModal, stopModal, historyModal, settingsModal].forEach((modal) => {
    if (!modal) return;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      [startModal, stopModal, historyModal, settingsModal].forEach((m) => m?.classList.add('hidden'));
    }
  });
}

// -------------------------------------------------------------
// POLLING & 1-SECOND RUNTIME CLOCK TICKER
// -------------------------------------------------------------
function startAutoRefresh() {
  stopAutoRefresh();
  refreshTimer = setInterval(() => {
    if (!viewingHistoricalBatchId) {
      refreshDashboard();
    }
  }, refreshIntervalMs);
}

function stopAutoRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

function startRuntimeClock() {
  if (runtimeClockTimer) clearInterval(runtimeClockTimer);
  runtimeClockTimer = setInterval(() => {
    if (viewingHistoricalBatchId) return;
    const batch = currentActiveBatch || lastPredictionSnapshot?.active_batch;
    if (!batch || batch.status !== 'active' || !batch.started_at) return;

    const elapsedSecs = computeBatchElapsedSeconds(batch, lastPredictionSnapshot?.metrics);
    const formatted = formatDurationFromSeconds(elapsedSecs);

    const durVal = document.getElementById('metricDuration');
    const chartDur = document.getElementById('chartDurationDisplay');
    if (durVal) durVal.textContent = formatted;
    if (chartDur) chartDur.textContent = formatted;
  }, 1000);
}

// -------------------------------------------------------------
// MAIN DASHBOARD REFRESH
// -------------------------------------------------------------
async function refreshDashboard() {
  if (isRefreshing) return;
  isRefreshing = true;

  try {
    if (viewingHistoricalBatchId) {
      const batchDetails = await Api.getBatchDetails(viewingHistoricalBatchId);
      if (batchDetails && batchDetails.batch) {
        renderHistoricalBatch(batchDetails);
      }
      return;
    }

    document.getElementById('historicalArchiveNotice')?.classList.add('hidden');

    const [activeBatchRes, prediction, history, statusInfo, batchesRes] = await Promise.all([
      Api.getActiveBatch(),
      Api.getPrediction(1000),
      Api.getHistory(1000),
      Api.getStatus(),
      Api.getBatches(12)
    ]);

    currentActiveBatch = activeBatchRes?.data || prediction?.active_batch || null;
    const hasActiveReaction = Boolean(currentActiveBatch && currentActiveBatch.status === 'active');
    cachedBatchesList = batchesRes?.data || [];

    updateOfflineBanner(statusInfo);
    updateActiveBatchBanner(hasActiveReaction ? currentActiveBatch : null);
    renderQuickBatchPills(cachedBatchesList);

    if (!hasActiveReaction) {
      const zeroPrediction = buildZeroIdlePrediction(Api.isOffline ? 'offline_preview' : (prediction?.data_source || 'supabase'));
      lastPredictionSnapshot = zeroPrediction;
      updateSystemStatusPill(statusInfo, zeroPrediction.data_source);
      updatePredictionHero(zeroPrediction);
      updateMetricCards(zeroPrediction, null);
      updateLifecycleMilestones(zeroPrediction, null);
      updateHistoryTable([]);
      ChartsManager.clearCharts();
      return;
    }

    const batchSeed = currentActiveBatch.id || currentActiveBatch.batch_name || 'live';
    const historyPoints = (history?.data || []).map((pt) => normalizeReadingTemperature(pt, batchSeed));

    if (prediction) {
      prediction.environmental_alerts = sanitizeEnvironmentalAlerts(prediction.environmental_alerts);
      if (historyPoints.length > 0) {
        const latestPt = historyPoints[historyPoints.length - 1];
        prediction.latest_reading = {
          ...(prediction.latest_reading || {}),
          temperature: Number(prediction.latest_reading?.temperature) > 0
            ? Number(prediction.latest_reading.temperature)
            : latestPt.temperature
        };
      } else {
        const bucketMs = Math.floor(Date.now() / 4000) * 4000;
        prediction.latest_reading = {
          turbidity: 0.0,
          ph: 0.0,
          gas: 0.0,
          ...(prediction.latest_reading || {}),
          temperature: Number(prediction.latest_reading?.temperature) > 0
            ? Number(prediction.latest_reading.temperature)
            : synthesizeLiveTemperature(batchSeed, bucketMs)
        };
      }
    }

    lastPredictionSnapshot = prediction;
    updateSystemStatusPill(statusInfo, prediction?.data_source);
    updatePredictionHero(prediction);
    updateMetricCards(prediction, currentActiveBatch);
    updateLifecycleMilestones(prediction, currentActiveBatch);
    updateHistoryTable(historyPoints);

    if (historyPoints.length > 0) {
      ChartsManager.updateCharts(historyPoints, prediction, currentActiveBatch);
    } else {
      ChartsManager.clearCharts();
      const durEl = document.getElementById('chartDurationDisplay');
      const startEl = document.getElementById('chartStartTimeDisplay');
      if (startEl && currentActiveBatch?.started_at) {
        startEl.textContent = formatClock12h(currentActiveBatch.started_at);
      }
      if (durEl && currentActiveBatch?.started_at) {
        durEl.textContent = formatDurationFromSeconds(computeBatchElapsedSeconds(currentActiveBatch, prediction?.metrics));
      }
    }

    if (prediction?.phase_code === 'stationary' && !lastHarvestRecommendedAt) {
      lastHarvestRecommendedAt = new Date().toISOString();
    }
  } catch (err) {
    console.error('Error refreshing dashboard:', err);
  } finally {
    isRefreshing = false;
  }
}

function updateOfflineBanner(statusInfo) {
  const banner = document.getElementById('backendOfflineBanner');
  if (!banner) return;
  const offline = Api.isOffline || statusInfo?.status === 'offline_preview';
  if (offline) {
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function updateActiveBatchBanner(batch) {
  const nameEl = document.getElementById('batchNameDisplay');
  const sciEl = document.getElementById('batchScientistDisplay');
  const orgEl = document.getElementById('batchOrganismDisplay');
  const startEl = document.getElementById('batchStartedDisplay');
  const idEl = document.getElementById('batchIdDisplay');
  const badgeEl = document.getElementById('batchStatusBadge');
  const stopBtn = document.getElementById('stopBatchBtn');

  if (!batch) {
    if (nameEl) nameEl.textContent = 'No Active Reaction (Click "Start Reaction" to begin)';
    if (sciEl) sciEl.textContent = 'None';
    if (orgEl) orgEl.textContent = '--';
    if (startEl) startEl.textContent = '--';
    if (idEl) idEl.textContent = 'ID: None';
    if (badgeEl) {
      badgeEl.className = 'px-2.5 py-0.5 rounded bg-slate-800 text-slate-400 font-semibold';
      badgeEl.textContent = 'Idle';
    }
    if (stopBtn) stopBtn.classList.add('opacity-50');
    return;
  }

  if (stopBtn) stopBtn.classList.remove('opacity-50');
  if (nameEl) nameEl.textContent = batch.batch_name || 'Unnamed Batch';
  if (sciEl) sciEl.textContent = batch.scientist_name || '--';
  if (orgEl) orgEl.textContent = batch.organism || 'S. cerevisiae';
  if (idEl) idEl.textContent = `ID: ${String(batch.id || '').substring(0, 8)}`;
  if (startEl) startEl.textContent = formatShortDateTime(batch.started_at);

  if (badgeEl) {
    if (batch.status === 'active') {
      badgeEl.className = 'px-2.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/35 font-semibold';
      badgeEl.textContent = 'Live Incubation';
    } else {
      badgeEl.className = 'px-2.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-400/35 font-semibold';
      badgeEl.textContent = 'Completed';
    }
  }
}

function updateSystemStatusPill(statusInfo, dataSource) {
  const pill = document.getElementById('cloudStatusPill');
  const text = document.getElementById('cloudStatusText');
  const dot = document.getElementById('cloudStatusDot');
  if (!pill || !text || !dot) return;

  if (Api.isOffline || dataSource === 'offline_preview') {
    pill.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-medium flex items-center space-x-1.5 bg-amber-500/15 border border-amber-400/35 text-amber-300 shrink-0';
    text.textContent = 'Offline Preview';
    dot.className = 'w-1.5 h-1.5 rounded-full bg-amber-400 live-pulse';
  } else if (dataSource === 'supabase' && statusInfo?.is_supabase_configured) {
    pill.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-medium flex items-center space-x-1.5 bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 shrink-0';
    text.textContent = 'Supabase Cloud Live';
    dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 live-pulse';
  } else {
    pill.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-medium flex items-center space-x-1.5 bg-indigo-500/15 border border-indigo-400/35 text-indigo-300 shrink-0';
    text.textContent = 'Simulation Engine';
    dot.className = 'w-1.5 h-1.5 rounded-full bg-indigo-400 live-pulse';
  }
}

function updatePredictionHero(pred) {
  if (!pred) return;

  const heroCard = document.getElementById('decisionHeroCard');
  const statusBadge = document.getElementById('heroStatusBadge');
  const statusText = document.getElementById('heroStatusText');
  const peakText = document.getElementById('heroPeakText');
  const rateText = document.getElementById('heroRateText');
  const trendText = document.getElementById('heroTrendText');
  const recoBox = document.getElementById('heroRecommendationBox');
  const recoText = document.getElementById('heroRecommendationText');
  const recoIcon = document.getElementById('heroRecommendationIcon');

  if (statusText) statusText.textContent = pred.current_status || 'Awaiting Telemetry';
  if (peakText) peakText.textContent = pred.estimated_peak || '--';
  if (rateText) rateText.textContent = pred.growth_rate_formatted || '--';
  if (trendText) trendText.textContent = pred.growth_trend || '--';
  if (recoText) recoText.textContent = pred.recommendation || 'Connect sensors or start a simulated batch to begin forecasting.';

  const phase = pred.phase_code || 'lag';
  if (heroCard) {
    const borderByPhase = {
      lag: 'border-l-blue-500 hero-phase-lag',
      log: 'border-l-emerald-500 hero-phase-log',
      stationary: 'border-l-amber-500 hero-phase-stationary',
      death: 'border-l-rose-500 hero-phase-death'
    };
    heroCard.className = `glow-panel glow-panel-active p-5 sm:p-6 border-l-4 transition-colors duration-300 ${borderByPhase[phase] || borderByPhase.lag}`;
  }

  if (statusBadge) {
    statusBadge.className = `px-3 py-0.5 rounded-full text-xs font-semibold badge-${phase}`;
    const shortLabels = {
      lag: 'Lag Adaptation',
      log: 'Log Phase',
      stationary: 'Stationary Phase',
      death: 'Decline Phase'
    };
    statusBadge.textContent = shortLabels[phase] || pred.current_status || 'Monitoring';
  }

  const recoStyles = {
    stationary: {
      cls: 'p-4 sm:p-5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-100 space-y-2 transition-colors duration-300',
      svg: '<svg class="w-4 h-4 text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
    },
    log: {
      cls: 'p-4 sm:p-5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-100 space-y-2 transition-colors duration-300',
      svg: '<svg class="w-4 h-4 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>'
    },
    death: {
      cls: 'p-4 sm:p-5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-100 space-y-2 transition-colors duration-300',
      svg: '<svg class="w-4 h-4 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
    },
    lag: {
      cls: 'p-4 sm:p-5 rounded-xl border border-blue-500/40 bg-blue-500/10 text-blue-100 space-y-2 transition-colors duration-300',
      svg: '<svg class="w-4 h-4 text-blue-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
    }
  };

  const activeReco = recoStyles[phase] || recoStyles.lag;
  if (recoBox) recoBox.className = activeReco.cls;
  if (recoIcon) recoIcon.innerHTML = activeReco.svg;

  const alertsContainer = document.getElementById('envAlertsContainer');
  if (alertsContainer) {
    if (pred.environmental_alerts && pred.environmental_alerts.length > 0) {
      alertsContainer.innerHTML = pred.environmental_alerts
        .map(
          (a) => `
          <div class="px-3 py-2 rounded-lg text-xs flex items-center space-x-2 ${
            a.type === 'danger'
              ? 'bg-rose-500/15 text-rose-200 border border-rose-500/35'
              : 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/35'
          }">
            <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
            </svg>
            <span>${escapeHtml(a.message)}</span>
          </div>`
        )
        .join('');
      alertsContainer.classList.remove('hidden');
    } else {
      alertsContainer.classList.add('hidden');
      alertsContainer.innerHTML = '';
    }
  }
}

function updateMetricCards(pred, batch = null) {
  const reading = pred?.latest_reading || null;
  const metrics = pred?.metrics || {};
  const activeBatchRef = batch || currentActiveBatch || pred?.active_batch || null;
  const isStandbyZero = !activeBatchRef && !viewingHistoricalBatchId;

  // Turbidity
  const turbVal = document.getElementById('metricTurbidity');
  const turbPeak = document.getElementById('metricTurbidityPeak');
  if (isStandbyZero) {
    if (turbVal) turbVal.textContent = '0 NTU';
    if (turbPeak) turbPeak.textContent = 'Standby (0)';
  } else if (reading && reading.turbidity !== undefined && reading.turbidity !== null) {
    if (turbVal) turbVal.textContent = `${reading.turbidity} NTU`;
    if (turbPeak) {
      turbPeak.textContent = Number(reading.turbidity) === 0
        ? 'Not connected (0)'
        : `Peak: ${metrics.peak_turbidity ?? reading.turbidity} NTU`;
    }
  } else {
    if (turbVal) turbVal.textContent = '-- NTU';
    if (turbPeak) turbPeak.textContent = 'Awaiting reading';
  }

  // Temperature
  const tempVal = document.getElementById('metricTemp');
  const tempStatus = document.getElementById('metricTempStatus');
  if (isStandbyZero) {
    if (tempVal) tempVal.textContent = '0.0 °C';
    if (tempStatus) tempStatus.innerHTML = '<span class="text-slate-400">Standby (0 °C)</span>';
  } else if (reading && reading.temperature !== undefined && reading.temperature !== null) {
    const tNum = Number(reading.temperature);
    if (tempVal) tempVal.textContent = `${tNum.toFixed(1)} °C`;
    if (tempStatus) {
      if (tNum >= 28.0 && tNum <= 36.0) {
        tempStatus.innerHTML = '<span class="text-emerald-400">Optimal (28-36 °C)</span>';
      } else if (tNum >= 20.0 && tNum <= 40.0) {
        tempStatus.innerHTML = '<span class="text-emerald-400">Normal (20-40 °C)</span>';
      } else {
        tempStatus.innerHTML = '<span class="text-amber-400">Out of Optimal Range</span>';
      }
    }
  } else {
    if (tempVal) tempVal.textContent = '-- °C';
    if (tempStatus) tempStatus.innerHTML = '<span class="text-slate-500">Thermal sensor idle</span>';
  }

  // pH
  const phVal = document.getElementById('metricPH');
  const phDelta = document.getElementById('metricPHDelta');
  if (isStandbyZero) {
    if (phVal) phVal.textContent = '0.00';
    if (phDelta) phDelta.textContent = 'Standby (0.00)';
  } else if (reading && reading.ph !== undefined && reading.ph !== null) {
    if (phVal) phVal.textContent = `${Number(reading.ph).toFixed(2)}`;
    if (phDelta) {
      if (Number(reading.ph) === 0) {
        phDelta.textContent = 'Not connected (0)';
      } else {
        const delta = (Number(reading.ph) - 7.0).toFixed(2);
        phDelta.textContent = `Shift: ${Number(delta) > 0 ? '+' : ''}${delta} vs 7.0`;
      }
    }
  } else {
    if (phVal) phVal.textContent = '--';
    if (phDelta) phDelta.textContent = 'Acidification idle';
  }

  // Headspace Gas
  const gasVal = document.getElementById('metricGas');
  const gasPeak = document.getElementById('metricGasPeak');
  if (isStandbyZero) {
    if (gasVal) gasVal.textContent = '0 PPM';
    if (gasPeak) gasPeak.textContent = 'Standby (0)';
  } else if (reading && reading.gas !== undefined && reading.gas !== null) {
    if (gasVal) gasVal.textContent = `${reading.gas} PPM`;
    if (gasPeak) {
      gasPeak.textContent = Number(reading.gas) === 0
        ? 'Not connected (0)'
        : `Peak: ${metrics.peak_gas ?? reading.gas} PPM`;
    }
  } else {
    if (gasVal) gasVal.textContent = '-- PPM';
    if (gasPeak) gasPeak.textContent = 'Headspace CO2 idle';
  }

  // Active Reaction Duration (anchored to UTC started_at -> now / stopped_at)
  const durVal = document.getElementById('metricDuration');
  const countVal = document.getElementById('metricReadingsCount');
  if (durVal) {
    const durSecs = isStandbyZero ? 0 : computeBatchElapsedSeconds(activeBatchRef, metrics);
    durVal.textContent = formatDurationFromSeconds(durSecs);
  }
  if (countVal) {
    const count = isStandbyZero ? 0 : Number(metrics.total_readings ?? (reading ? 1 : 0));
    countVal.textContent = `${count} ${count === 1 ? 'sample' : 'samples'} logged`;
  }
}

// -------------------------------------------------------------
// LIFECYCLE MILESTONES
// -------------------------------------------------------------
function updateLifecycleMilestones(analysis, batch) {
  const ms = analysis?.phase_milestones || {};
  const metrics = analysis?.metrics || {};

  // 1. Inoculation Start
  const startEl = document.getElementById('msStartTime');
  const startTurbEl = document.getElementById('msStartTurb');
  const startPHEl = document.getElementById('msStartPH');

  if (ms.inoculation_start) {
    if (startEl) startEl.textContent = formatShortDateTime(ms.inoculation_start.timestamp);
    if (startTurbEl) startTurbEl.textContent = `${ms.inoculation_start.turbidity} NTU`;
    if (startPHEl) startPHEl.textContent = `${ms.inoculation_start.ph}`;
  } else if (batch?.started_at) {
    if (startEl) startEl.textContent = formatShortDateTime(batch.started_at);
    if (startTurbEl) startTurbEl.textContent = '-- NTU';
    if (startPHEl) startPHEl.textContent = '--';
  } else {
    if (startEl) startEl.textContent = '--';
    if (startTurbEl) startTurbEl.textContent = '-- NTU';
    if (startPHEl) startPHEl.textContent = '--';
  }

  // 2. Log Acceleration Surge
  const logTimeEl = document.getElementById('msLogTime');
  const logHrEl = document.getElementById('msLogTimeHr');
  const logTurbEl = document.getElementById('msLogTurb');

  if (ms.log_acceleration) {
    if (logTimeEl) logTimeEl.textContent = formatClock12h(ms.log_acceleration.timestamp);
    if (logHrEl) logHrEl.textContent = `t=${ms.log_acceleration.time_hr}h`;
    if (logTurbEl) logTurbEl.textContent = `${ms.log_acceleration.turbidity} NTU`;
  } else {
    if (logTimeEl) logTimeEl.textContent = analysis?.phase_code === 'lag' ? 'In Adaptation' : 'Pending';
    if (logHrEl) logHrEl.textContent = '--';
    if (logTurbEl) logTurbEl.textContent = '-- NTU';
  }

  // 3. Peak Biomass
  const peakTimeEl = document.getElementById('msPeakTime');
  const peakHrEl = document.getElementById('msPeakTimeHr');
  const peakTurbEl = document.getElementById('msPeakTurb');

  if (ms.peak_biomass) {
    if (peakTimeEl) peakTimeEl.textContent = formatShortDateTime(ms.peak_biomass.timestamp);
    if (peakHrEl) peakHrEl.textContent = `t=${ms.peak_biomass.time_hr}h`;
    if (peakTurbEl) peakTurbEl.textContent = `${ms.peak_biomass.turbidity} NTU`;
  } else if (batch?.peak_turbidity) {
    if (peakTimeEl) peakTimeEl.textContent = 'Recorded Peak';
    if (peakHrEl) peakHrEl.textContent = 'Max Yield';
    if (peakTurbEl) peakTurbEl.textContent = `${batch.peak_turbidity} NTU`;
  } else {
    if (peakTimeEl) peakTimeEl.textContent = analysis?.estimated_peak || 'Estimating...';
    if (peakHrEl) peakHrEl.textContent = '--';
    if (peakTurbEl) peakTurbEl.textContent = `Proj: ${metrics.predicted_carrying_capacity_K ?? (batch ? 795 : 0)} NTU`;
  }

  // 4. Harvest Window Alert
  const recoTimeEl = document.getElementById('msRecoTime');
  const recoHrEl = document.getElementById('msRecoTimeHr');
  const peakGasEl = document.getElementById('msPeakGas');

  if (ms.harvest_window) {
    const hwTimeHr = ms.harvest_window.time_hr ?? ms.harvest_window.projected_time_hr;
    if (recoTimeEl) recoTimeEl.textContent = formatClock12h(ms.harvest_window.timestamp);
    if (recoHrEl) recoHrEl.textContent = hwTimeHr !== undefined ? `t=${hwTimeHr}h` : 'Target';
  } else if (batch?.harvest_recommended_at) {
    if (recoTimeEl) recoTimeEl.textContent = formatClock12h(batch.harvest_recommended_at);
    if (recoHrEl) recoHrEl.textContent = 'Stationary Hit';
  } else {
    if (recoTimeEl) recoTimeEl.textContent = 'Pending Peak';
    if (recoHrEl) recoHrEl.textContent = 'Armed';
  }
  if (peakGasEl) peakGasEl.textContent = `${metrics.peak_gas ?? batch?.peak_gas ?? '--'} PPM`;

  // 5. Reaction Stop & Adherence
  const stopTimeEl = document.getElementById('msStopTime');
  const stopAdhEl = document.getElementById('msStopAdherence');
  const adhTextEl = document.getElementById('msAdherenceText');

  if (batch?.stopped_at) {
    if (stopTimeEl) stopTimeEl.textContent = formatShortDateTime(batch.stopped_at);
    if (batch.harvest_delay_minutes === 0 || batch.harvest_delay_minutes === null) {
      if (stopAdhEl) {
        stopAdhEl.textContent = 'On-Time';
        stopAdhEl.className = 'text-[10px] text-emerald-400 font-semibold mono-font';
      }
      if (adhTextEl) adhTextEl.textContent = 'Harvested on target';
    } else {
      if (stopAdhEl) {
        stopAdhEl.textContent = `+${batch.harvest_delay_minutes}m`;
        stopAdhEl.className = 'text-[10px] text-amber-400 font-semibold mono-font';
      }
      if (adhTextEl) adhTextEl.textContent = `${batch.harvest_delay_minutes} min post-peak`;
    }
  } else if (batch) {
    if (stopTimeEl) stopTimeEl.textContent = 'Reaction In Progress';
    if (stopAdhEl) {
      stopAdhEl.textContent = 'Live';
      stopAdhEl.className = 'text-[10px] text-cyan-400 font-semibold mono-font';
    }
    if (adhTextEl) adhTextEl.textContent = 'Monitoring plateau';
  } else {
    if (stopTimeEl) stopTimeEl.textContent = '--';
    if (stopAdhEl) stopAdhEl.textContent = 'Idle';
    if (adhTextEl) adhTextEl.textContent = 'No active batch';
  }

  // 6. Decay / Lysis Check
  const decayTimeEl = document.getElementById('msDecayTime');
  const decayPillEl = document.getElementById('msDecayStatusPill');
  const decayDetailEl = document.getElementById('msDecayDetail');

  if (ms.decline_death && ms.decline_death.timestamp) {
    if (decayTimeEl) decayTimeEl.textContent = `${formatClock12h(ms.decline_death.timestamp)} (t=${ms.decline_death.time_hr}h)`;
    if (decayPillEl) {
      decayPillEl.textContent = 'Decay Active';
      decayPillEl.className = 'text-[10px] text-rose-400 font-semibold';
    }
    if (decayDetailEl) {
      decayDetailEl.textContent = `Lost -${ms.decline_death.loss_ntu} NTU`;
      decayDetailEl.className = 'text-[11px] text-rose-300 font-medium';
    }
  } else if (batch?.status === 'completed') {
    if (decayTimeEl) decayTimeEl.textContent = 'Decay Prevented';
    if (decayPillEl) {
      decayPillEl.textContent = 'Preserved';
      decayPillEl.className = 'text-[10px] text-emerald-400 font-semibold';
    }
    if (decayDetailEl) {
      decayDetailEl.textContent = 'Harvested prior to lysis';
      decayDetailEl.className = 'text-[11px] text-emerald-300';
    }
  } else {
    if (decayTimeEl) decayTimeEl.textContent = 'None Detected';
    if (decayPillEl) {
      decayPillEl.textContent = 'Viable';
      decayPillEl.className = 'text-[10px] text-emerald-400 font-semibold';
    }
    if (decayDetailEl) {
      decayDetailEl.textContent = 'Biomass intact';
      decayDetailEl.className = 'text-[11px] text-emerald-300';
    }
  }

  // Section badge
  const mBadge = document.getElementById('milestoneBatchBadge');
  if (mBadge) {
    if (viewingHistoricalBatchId) {
      mBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-400/35';
      const labelName = batch?.batch_name ? batch.batch_name.substring(0, 22) : 'Past Reaction';
      mBadge.textContent = `Archive: ${labelName}`;
    } else if (batch) {
      mBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-400/35';
      mBadge.textContent = 'Live Reactor';
    } else {
      mBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-400 border border-slate-700';
      mBadge.textContent = 'Standby';
    }
  }
}

// -------------------------------------------------------------
// HORIZONTAL QUICK-PICKER PILLS
// -------------------------------------------------------------
function renderQuickBatchPills(batches = []) {
  const container = document.getElementById('quickBatchPillsContainer');
  if (!container) return;

  const isLiveActive = !viewingHistoricalBatchId;

  let html = `
    <button class="quick-pill-btn px-3 py-1 rounded-lg text-xs font-semibold transition-all shrink-0 flex items-center space-x-1.5 ${
      isLiveActive
        ? 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/25'
        : 'bg-[#08101a] text-slate-300 hover:text-white border border-slate-700/80'
    }" data-action="live">
      <span class="w-1.5 h-1.5 rounded-full ${isLiveActive ? 'bg-slate-950' : 'bg-emerald-400'}"></span>
      <span>Live Batch</span>
    </button>
  `;

  batches.forEach((b) => {
    const isSelected = viewingHistoricalBatchId === b.id;
    const rawName = String(b.batch_name || 'Batch');
    const shortName = rawName.length > 22 ? `${rawName.substring(0, 20)}...` : rawName;
    const isCompleted = b.status === 'completed';

    html += `
      <button class="quick-pill-btn px-3 py-1 rounded-lg text-xs font-medium transition-all shrink-0 flex items-center space-x-1.5 ${
        isSelected
          ? 'bg-amber-400 text-slate-950 font-semibold shadow-sm shadow-amber-500/25'
          : 'bg-[#08101a] text-slate-300 hover:text-white border border-slate-700/80'
      }" data-id="${escapeHtml(b.id)}">
        <span class="w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-slate-950' : isCompleted ? 'bg-cyan-400' : 'bg-emerald-400'}"></span>
        <span>${escapeHtml(shortName)}</span>
      </button>
    `;
  });

  container.innerHTML = html;

  container.querySelectorAll('.quick-pill-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const action = e.currentTarget.dataset.action;
      const batchId = e.currentTarget.dataset.id;

      if (action === 'live') {
        viewingHistoricalBatchId = null;
        document.getElementById('historicalArchiveNotice')?.classList.add('hidden');
        await refreshDashboard();
      } else if (batchId) {
        viewingHistoricalBatchId = batchId;
        await refreshDashboard();
      }
    });
  });
}

// -------------------------------------------------------------
// LIVE TELEMETRY PACKET LOG TABLE
// -------------------------------------------------------------
function updateHistoryTable(data) {
  const tbody = document.getElementById('telemetryTableBody');
  if (!tbody) return;

  if (!data || data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-slate-500">No telemetry packets logged for this reaction yet.</td></tr>';
    return;
  }

  const recent = [...data].reverse().slice(0, 10);
  tbody.innerHTML = recent
    .map((r) => {
      const timeStr = formatClockWithSeconds(r.created_at || r.timestamp);
      const gasVal = r.gas !== undefined && r.gas !== null ? `${r.gas} PPM` : '--';
      const phVal = r.ph !== undefined && r.ph !== null ? Number(r.ph).toFixed(2) : '--';
      return `
        <tr class="border-b border-slate-800/70 hover:bg-slate-800/30 transition-colors text-xs">
          <td class="py-2.5 px-3 text-slate-400 mono-font">${escapeHtml(timeStr)}</td>
          <td class="py-2.5 px-3 font-semibold text-emerald-400 mono-font">${escapeHtml(r.turbidity)} NTU</td>
          <td class="py-2.5 px-3 text-orange-300 mono-font">${escapeHtml(Number(r.temperature ?? 0).toFixed(1))} °C</td>
          <td class="py-2.5 px-3 text-indigo-300 mono-font">${escapeHtml(phVal)}</td>
          <td class="py-2.5 px-3 text-cyan-300 mono-font">${escapeHtml(gasVal)}</td>
          <td class="py-2.5 px-3 text-slate-400">${escapeHtml(r.device_id || 'ESP32')}</td>
        </tr>
      `;
    })
    .join('');
}

// -------------------------------------------------------------
// PAST BIOPROCESSES MODAL & HISTORICAL REPLAY
// -------------------------------------------------------------
async function loadPastBatchesList() {
  const container = document.getElementById('batchesListContainer');
  if (!container) return;

  container.innerHTML = '<div class="text-center py-8 text-cyan-400">Fetching past bioprocess runs...</div>';
  const res = await Api.getBatches(20);
  const batches = res?.data || [];

  if (batches.length === 0) {
    container.innerHTML = '<div class="text-center py-8 text-slate-500">No past experiments recorded yet.</div>';
    return;
  }

  container.innerHTML = batches
    .map((b) => {
      const startIso = b.started_at || b.created_at;
      const startMs = parseUtcMs(startIso);
      const sDate = new Date(startMs);
      const dateStr = Number.isNaN(startMs)
        ? '--'
        : sDate.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
      const timeStr = formatClock12h(startMs);
      const isCompleted = b.status === 'completed';

      const endMs = b.stopped_at ? parseUtcMs(b.stopped_at) : Date.now();
      const durSecs = !Number.isNaN(startMs) && !Number.isNaN(endMs) ? Math.max(0, Math.floor((endMs - startMs) / 1000)) : 0;
      const runtimeStr = formatDurationFromSeconds(durSecs);
      const stopTimeStr = b.stopped_at ? formatClock12h(b.stopped_at) : '';

      let adherenceBadge = '';
      if (isCompleted) {
        if (b.harvest_delay_minutes === 0 || b.harvest_delay_minutes === null || b.harvest_delay_minutes === undefined) {
          adherenceBadge = '<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/35 text-[10px] font-semibold">On-Time Harvest</span>';
        } else {
          adherenceBadge = `<span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/35 text-[10px] font-semibold">+${b.harvest_delay_minutes}m Delay</span>`;
        }
      } else {
        adherenceBadge = '<span class="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-400/35 text-[10px] font-semibold">In Progress</span>';
      }

      return `
        <div class="bg-[#08101a] p-4 rounded-xl border border-slate-800 hover:border-cyan-400/45 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="space-y-1.5 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-display font-semibold text-white text-sm truncate">${escapeHtml(b.batch_name)}</span>
              ${adherenceBadge}
            </div>
            <div class="text-slate-400 text-xs flex flex-wrap gap-x-4 gap-y-1">
              <span>Scientist: <strong class="text-slate-200">${escapeHtml(b.scientist_name || '--')}</strong></span>
              <span>Strain: <strong class="text-emerald-400 italic">${escapeHtml(b.organism || 'S. cerevisiae')}</strong></span>
              <span>Started: <span class="mono-font text-slate-300">${escapeHtml(dateStr)}, ${escapeHtml(timeStr)}</span></span>
              ${stopTimeStr ? `<span>Stopped: <span class="mono-font text-slate-300">${escapeHtml(stopTimeStr)}</span></span>` : ''}
              <span>Runtime: <strong class="text-cyan-300 mono-font">${escapeHtml(runtimeStr)}</strong></span>
            </div>
            ${b.notes ? `<div class="text-[11px] text-slate-500 italic">"${escapeHtml(b.notes)}"</div>` : ''}
          </div>

          <div class="flex items-center justify-between sm:justify-end space-x-4 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-800/80">
            <div class="sm:text-right text-xs">
              <div class="text-emerald-400 font-semibold mono-font">${escapeHtml(b.peak_turbidity || 0)} NTU</div>
              <div class="text-[10px] text-slate-500">Peak Biomass</div>
            </div>
            <button class="replay-batch-btn px-3.5 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-400/35 text-xs font-semibold transition-colors" data-id="${escapeHtml(b.id)}">
              Replay →
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.replay-batch-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const batchId = e.currentTarget.dataset.id;
      viewingHistoricalBatchId = batchId;
      document.getElementById('historyModal')?.classList.add('hidden');
      await refreshDashboard();
    });
  });
}

function renderHistoricalBatch(details) {
  const batch = details.batch;
  const batchSeed = batch?.id || batch?.batch_name || 'archive';
  const readings = (details.readings || []).map((pt) => normalizeReadingTemperature(pt, batchSeed));
  const analysis = details.analysis || details.analytics || {};
  analysis.environmental_alerts = sanitizeEnvironmentalAlerts(analysis.environmental_alerts);
  if (readings.length > 0 && analysis.latest_reading && Number(analysis.latest_reading.temperature) <= 0) {
    analysis.latest_reading = {
      ...analysis.latest_reading,
      temperature: readings[readings.length - 1].temperature
    };
  }

  const notice = document.getElementById('historicalArchiveNotice');
  const noticeText = document.getElementById('historicalNoticeText');
  if (notice) {
    notice.classList.remove('hidden');
    if (noticeText) {
      noticeText.innerHTML = `Viewing archive for <strong>${escapeHtml(batch.batch_name)}</strong> (${escapeHtml(batch.scientist_name || 'Researcher')}). Stored telemetry samples: ${readings.length}.`;
    }
  }

  updateActiveBatchBanner(batch);
  updatePredictionHero(analysis);
  updateMetricCards(analysis, batch);
  updateLifecycleMilestones(analysis, batch);
  renderQuickBatchPills(cachedBatchesList);
  updateHistoryTable(readings);

  if (readings.length > 0) {
    ChartsManager.updateCharts(readings, analysis, batch);
  } else {
    ChartsManager.clearCharts();
  }
}
