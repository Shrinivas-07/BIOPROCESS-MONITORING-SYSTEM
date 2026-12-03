/**
 * Bioprocess API Client
 * Communicates with the Python Flask Backend and Supabase proxy.
 * Includes aligned Offline Preview Fallback matching GrowthEngine payload schemas.
 */

const DEFAULT_CLOUD_CONFIG = {
  supabaseUrl: 'https://vjwgpksftxoqolulvstg.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZqd2dwa3NmdHhvcW9sdWx2c3RnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0NzMyMTgsImV4cCI6MjEwOTA0OTIxOH0.NgJCDjesDMJgsBQWFP_xh7Ms3J67Vc5NqTd0J6xQZoY',
  supabaseTable: 'bioprocess_readings',
  backendUrl: 'https://bioprocess-ai.onrender.com'
};

function resolveApiBase() {
  if (typeof window !== 'undefined' && window.__API_URL__) {
    return String(window.__API_URL__).trim().replace(/\/+$/, '');
  }
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem('BIOPROCESS_API_BASE');
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  }
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return window.location.origin.replace(/\/+$/, '');
    }
  }
  return DEFAULT_CLOUD_CONFIG.backendUrl;
}

const PREVIEW_DURATION_HOURS = 4.2; // 4h 12m (252m)
const PREVIEW_ANCHOR_MS = Date.now() - Math.round(PREVIEW_DURATION_HOURS * 3600000);

const MockData = {
  getPreviewBatch() {
    return {
      id: 'preview-batch-live',
      batch_name: 'S. cerevisiae Aerobic Run #03 (Preview)',
      scientist_name: 'IDEA Lab Researcher',
      organism: 'Saccharomyces cerevisiae',
      broth_type: 'Standard YPD Nutrient Broth',
      started_at: new Date(PREVIEW_ANCHOR_MS).toISOString(),
      stopped_at: null,
      status: 'active',
      notes: 'Interactive preview mode active until backend server is connected.'
    };
  },

  getPreviewHistory() {
    const points = [];
    const count = 28;
    const totalMs = Math.round(PREVIEW_DURATION_HOURS * 3600000);
    const stepMs = totalMs / count;

    for (let i = 0; i <= count; i++) {
      const t = i * (PREVIEW_DURATION_HOURS / count);
      const ripple = Math.sin(i * 0.9) * 3.2;
      const turb = Number((102 + 645 / (1 + Math.exp(-1.42 * (t - 2.35))) + ripple).toFixed(1));
      const temp = Number((31.7 + 0.55 * Math.sin(t * 1.15) - 0.12 * Math.cos(t * 2.1)).toFixed(2));
      const ph = Number((7.06 - 1.48 / (1 + Math.exp(-1.32 * (t - 2.12))) + 0.02 * Math.cos(i)).toFixed(2));
      const gas = Math.round(415 + 1390 / (1 + Math.exp(-1.48 * (t - 2.48))) + Math.sin(i * 1.2) * 14);
      const iso = new Date(PREVIEW_ANCHOR_MS + Math.round(i * stepMs)).toISOString();

      points.push({
        id: `preview-pt-${i}`,
        created_at: iso,
        timestamp: iso,
        turbidity: turb,
        temperature: temp,
        ph: ph,
        gas: gas,
        time_elapsed_hours: Number(t.toFixed(3)),
        time_elapsed_hr: Number(t.toFixed(3))
      });
    }
    return points;
  },

  getPreviewPrediction() {
    const history = this.getPreviewHistory();
    const latest = history[history.length - 1];
    const peakTurb = Math.max(...history.map(p => p.turbidity));
    const peakGas = Math.max(...history.map(p => p.gas));
    const durationSec = Math.round(PREVIEW_DURATION_HOURS * 3600);
    const durationMin = Math.round(PREVIEW_DURATION_HOURS * 60);

    const projection = [];
    for (let t = 0; t <= 6.5; t += 0.35) {
      const predY = 102 + 662 / (1 + Math.exp(-1.42 * (t - 2.35)));
      projection.push({
        time_hr: Number(t.toFixed(2)),
        predicted_turbidity: Number(predY.toFixed(1))
      });
    }

    const rateSeries = [];
    for (let i = 1; i < history.length; i++) {
      const dt = history[i].time_elapsed_hr - history[i - 1].time_elapsed_hr;
      const dTurb = history[i].turbidity - history[i - 1].turbidity;
      const rate = dt > 0 ? dTurb / dt : 0;
      rateSeries.push({
        time_hr: Number(((history[i].time_elapsed_hr + history[i - 1].time_elapsed_hr) / 2).toFixed(3)),
        growth_rate_dndt: Number(rate.toFixed(1))
      });
    }

    const logIdx = 8;
    const peakIdx = history.length - 1;
    const estHarvestIso = new Date(PREVIEW_ANCHOR_MS + 6.0 * 3600000).toISOString();

    return {
      current_status: 'Log Phase (Exponential Growth)',
      phase_code: 'log',
      growth_rate_formatted: '+22.4% per hr',
      growth_trend: 'Accelerating',
      estimated_peak: '~1.8 Hours Remaining',
      recommendation: 'Rapid cellular proliferation active. Monitor headspace CO2 buildup and prepare harvest protocol near 6h.',
      environmental_alerts: [],
      data_source: 'offline_preview',
      active_batch: this.getPreviewBatch(),
      latest_reading: {
        turbidity: latest.turbidity,
        temperature: latest.temperature,
        ph: latest.ph,
        gas: latest.gas,
        timestamp: latest.created_at,
        time_elapsed_hr: latest.time_elapsed_hr
      },
      metrics: {
        peak_turbidity: Number(peakTurb.toFixed(1)),
        peak_gas: peakGas,
        predicted_carrying_capacity_K: 764.0,
        total_readings: history.length,
        batch_duration_seconds: durationSec,
        batch_duration_hours: Number(PREVIEW_DURATION_HOURS.toFixed(2)),
        batch_duration_minutes: durationMin,
        batch_duration_formatted: '4h 12m'
      },
      phase_milestones: {
        inoculation_start: {
          timestamp: history[0].created_at,
          turbidity: history[0].turbidity,
          ph: history[0].ph
        },
        log_acceleration: {
          timestamp: history[logIdx].created_at,
          time_hr: history[logIdx].time_elapsed_hr,
          turbidity: history[logIdx].turbidity,
          growth_rate: 84.2
        },
        peak_biomass: {
          timestamp: history[peakIdx].created_at,
          time_hr: history[peakIdx].time_elapsed_hr,
          turbidity: peakTurb,
          gas: peakGas
        },
        harvest_window: {
          timestamp: estHarvestIso,
          time_hr: 6.0,
          projected_time_hr: 6.0,
          estimated_turbidity: 758.0,
          recommendation: 'Harvest when dN/dt falls below 15 NTU/h'
        },
        decline_death: null
      },
      predicted_projection: projection,
      growth_rate_series: rateSeries
    };
  },

  getPreviewBatches() {
    return [
      {
        id: 'batch-past-001',
        batch_name: 'Yeast Kinetics Calibration Batch #01',
        scientist_name: 'Dr. A. Sharma',
        organism: 'S. cerevisiae (Standard Strain)',
        broth_type: 'YPD Nutrient Broth',
        started_at: new Date(PREVIEW_ANCHOR_MS - 44 * 3600000).toISOString(),
        stopped_at: new Date(PREVIEW_ANCHOR_MS - 36 * 3600000).toISOString(),
        status: 'completed',
        peak_turbidity: 792.0,
        peak_gas: 2450.0,
        harvest_delay_minutes: 0,
        notes: 'Clean stationary inflection captured before acid drift.'
      },
      {
        id: 'batch-past-002',
        batch_name: 'High Carbon Substrate Run #02',
        scientist_name: 'Research Team A',
        organism: 'S. cerevisiae (High Osmotolerant)',
        broth_type: 'Glucose-Enriched Broth (4% w/v)',
        started_at: new Date(PREVIEW_ANCHOR_MS - 20 * 3600000).toISOString(),
        stopped_at: new Date(PREVIEW_ANCHOR_MS - 13 * 3600000).toISOString(),
        status: 'completed',
        peak_turbidity: 845.0,
        peak_gas: 2910.0,
        harvest_delay_minutes: 12,
        notes: 'Substrate depleted at 6.8h. Peak headspace gas 2910 PPM.'
      }
    ];
  }
};

const Api = {
  isOffline: false,

  get apiBase() {
    return resolveApiBase();
  },

  async getStatus() {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/status`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.isOffline = false;
      return data;
    } catch (err) {
      console.warn('Backend server offline or unreachable. Using interactive preview mode.', err);
      this.isOffline = true;
      return {
        status: 'offline_preview',
        app_name: 'Bioprocess Monitoring & Prediction (Preview Mode)',
        supabase: { status: 'unconfigured', message: 'Connect Flask/Render backend to link Supabase' },
        is_supabase_configured: false,
        error: err.message
      };
    }
  },

  async getLatestTelemetry(batchId = null) {
    const base = resolveApiBase();
    try {
      const url = batchId
        ? `${base}/api/telemetry/latest?batch_id=${encodeURIComponent(batchId)}`
        : `${base}/api/telemetry/latest`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      const hist = MockData.getPreviewHistory();
      return { data: hist[hist.length - 1], source: 'offline_preview' };
    }
  },

  async getHistory(limit = 1000, batchId = null) {
    const base = resolveApiBase();
    try {
      const url = batchId
        ? `${base}/api/telemetry/history?limit=${limit}&batch_id=${encodeURIComponent(batchId)}`
        : `${base}/api/telemetry/history?limit=${limit}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      const pts = MockData.getPreviewHistory();
      return { count: pts.length, data: pts, source: 'offline_preview' };
    }
  },

  async getPrediction(limit = 1000, batchId = null) {
    const base = resolveApiBase();
    try {
      const url = batchId
        ? `${base}/api/analytics/predict?limit=${limit}&batch_id=${encodeURIComponent(batchId)}`
        : `${base}/api/analytics/predict?limit=${limit}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return MockData.getPreviewPrediction();
    }
  },

  async getBatches(limit = 12) {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/batches?limit=${limit}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      const batches = MockData.getPreviewBatches();
      return { count: batches.length, data: batches };
    }
  },

  async getActiveBatch() {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/batches/active`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return { active: true, data: MockData.getPreviewBatch() };
    }
  },

  async startBatch(batchData) {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/batches/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batchData)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return {
        success: true,
        batch: {
          id: `preview-batch-${Date.now().toString(36)}`,
          batch_name: batchData.batch_name || 'New Reaction Run',
          scientist_name: batchData.scientist_name || 'Lead Researcher',
          organism: batchData.organism || 'S. cerevisiae',
          broth_type: batchData.broth_type || 'YPD Broth',
          started_at: new Date().toISOString(),
          status: 'active'
        }
      };
    }
  },

  async stopBatch(payload = {}) {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/batches/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return {
        success: true,
        batch: {
          batch_name: 'Current Bioprocess Run',
          stopped_at: new Date().toISOString(),
          harvest_delay_minutes: 0
        }
      };
    }
  },

  async getBatchDetails(batchId) {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/batches/${encodeURIComponent(batchId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      const batches = MockData.getPreviewBatches();
      const match = batches.find(b => b.id === batchId) || batches[0];
      const hist = MockData.getPreviewHistory();
      return {
        batch: match,
        readings_count: hist.length,
        readings: hist,
        analysis: MockData.getPreviewPrediction()
      };
    }
  },

  async resetSimulation(phase = 'stationary') {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/simulation/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return { message: `Preview phase set to ${phase}` };
    }
  },

  async tickSimulation() {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/simulation/tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.isOffline = false;
      return await res.json();
    } catch (err) {
      return { message: 'Tick generated in preview' };
    }
  },

  async saveSupabaseConfig(url, key, table) {
    const base = resolveApiBase();
    try {
      const res = await fetch(`${base}/api/config/supabase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supabase_url: url,
          supabase_key: key,
          supabase_table: table
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      return { error: 'Backend server offline. Connect Flask/Render backend first.' };
    }
  },

  setBackendUrl(url) {
    if (url && url.trim()) {
      const cleanUrl = url.trim().replace(/\/+$/, '');
      localStorage.setItem('BIOPROCESS_API_BASE', cleanUrl);
    } else {
      localStorage.removeItem('BIOPROCESS_API_BASE');
    }
  },

  getBackendUrl() {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('BIOPROCESS_API_BASE');
      if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '');
    }
    return resolveApiBase();
  },

  getCloudConfig() {
    const storageAvailable = typeof localStorage !== 'undefined';
    return {
      supabaseUrl: (storageAvailable && localStorage.getItem('BIOPROCESS_SUPABASE_URL')) || DEFAULT_CLOUD_CONFIG.supabaseUrl,
      supabaseAnonKey: (storageAvailable && localStorage.getItem('BIOPROCESS_SUPABASE_KEY')) || DEFAULT_CLOUD_CONFIG.supabaseAnonKey,
      supabaseTable: (storageAvailable && localStorage.getItem('BIOPROCESS_SUPABASE_TABLE')) || DEFAULT_CLOUD_CONFIG.supabaseTable,
      backendUrl: this.getBackendUrl()
    };
  },

  saveCloudSettings({ supabaseUrl, supabaseAnonKey, supabaseTable, backendUrl }) {
    if (typeof localStorage !== 'undefined') {
      if (supabaseUrl && supabaseUrl.trim()) {
        localStorage.setItem('BIOPROCESS_SUPABASE_URL', supabaseUrl.trim().replace(/\/+$/, ''));
      } else {
        localStorage.removeItem('BIOPROCESS_SUPABASE_URL');
      }
      if (supabaseAnonKey && supabaseAnonKey.trim()) {
        localStorage.setItem('BIOPROCESS_SUPABASE_KEY', supabaseAnonKey.trim());
      } else {
        localStorage.removeItem('BIOPROCESS_SUPABASE_KEY');
      }
      if (supabaseTable && supabaseTable.trim()) {
        localStorage.setItem('BIOPROCESS_SUPABASE_TABLE', supabaseTable.trim());
      } else {
        localStorage.removeItem('BIOPROCESS_SUPABASE_TABLE');
      }
    }
    this.setBackendUrl(backendUrl);
  }
};
