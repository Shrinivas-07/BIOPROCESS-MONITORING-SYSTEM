/**
 * Chart.js Visualization Manager
 * Redefined elapsed-time linear graphs (min / hour X-axis, zero clock timestamp clutter).
 * Smooth area gradients, adaptive Y-axis bounds to reveal rises/falls, and mobile-safe layout.
 */

const ChartsManager = {
  growthChart: null,
  derivativeChart: null,
  envChart: null,

  // Active time window in minutes ('all' or numeric string e.g. '5', '15', '30', '60', '180', '360')
  currentWindow: 'all',

  lastHistory: [],
  lastPrediction: null,
  lastBatch: null,

  /**
   * Parse ISO timestamp safely to epoch ms, handling offsetless strings as UTC.
   */
  parseTimestampMs(ts) {
    if (!ts) return NaN;
    const str = String(ts).trim();
    const hasTz = /(Z|[+-]\d{2}:\d{2}|[+-]\d{4})$/i.test(str);
    const normalized = hasTz ? str : `${str}Z`;
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? Date.parse(str) : ms;
  },

  /**
   * Format elapsed minutes into clean min/hour X-axis labels (zero clock strings).
   * Examples: 0 -> "0m", 0.5 -> "30s", 15 -> "15m", 60 -> "1h", 90 -> "1h 30m"
   */
  formatElapsedLabel(minutes) {
    if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return '';
    const clamped = Math.max(0, Number(minutes));
    if (clamped === 0) return '0m';
    if (clamped < 1) {
      const secs = Math.round(clamped * 60);
      return secs > 0 ? `${secs}s` : '0m';
    }
    const roundedMin = Math.round(clamped);
    if (roundedMin < 60) {
      return `${roundedMin}m`;
    }
    const hrs = Math.floor(roundedMin / 60);
    const mins = roundedMin % 60;
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  },

  /**
   * Detailed duration label for tooltips & banners (e.g. "42m 18s" or "2h 14m").
   */
  formatElapsedDetailed(minutes) {
    if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return '0m';
    const totalSeconds = Math.max(0, Math.round(minutes * 60));
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const totalMins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    if (totalMins < 60) {
      return secs > 0 && totalMins < 10 ? `${totalMins}m ${secs}s` : `${totalMins}m`;
    }
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  },

  formatClockTooltip(ms) {
    if (!ms || Number.isNaN(ms)) return '';
    return new Date(ms).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });
  },

  buildVerticalGradient(ctx, topColor, bottomColor) {
    const gradient = ctx.createLinearGradient(0, 0, 0, 300);
    gradient.addColorStop(0, topColor);
    gradient.addColorStop(1, bottomColor);
    return gradient;
  },

  getXTickLimit() {
    return typeof window !== 'undefined' && window.innerWidth < 640 ? 5 : 8;
  },

  initCharts() {
    if (typeof Chart !== 'undefined') {
      Chart.defaults.font.family = "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif";
      Chart.defaults.color = '#94a3b8';
    }

    const commonInteraction = {
      mode: 'nearest',
      axis: 'x',
      intersect: false
    };

    const makeLinearXAxis = () => ({
      type: 'linear',
      grid: {
        color: 'rgba(148, 163, 184, 0.11)',
        drawTicks: false
      },
      border: { display: false },
      ticks: {
        maxTicksLimit: this.getXTickLimit(),
        maxRotation: 0,
        minRotation: 0,
        padding: 8,
        font: {
          family: "'IBM Plex Mono', monospace",
          size: 10.5,
          weight: '500'
        },
        color: '#94a3b8',
        callback: (val) => this.formatElapsedLabel(val)
      }
    });

    // 1. Optical Turbidity & Logistic Forecast Chart
    const growthEl = document.getElementById('growthChartCanvas');
    if (growthEl) {
      const ctxGrowth = growthEl.getContext('2d');
      const turbidityGradient = this.buildVerticalGradient(
        ctxGrowth,
        'rgba(16, 185, 129, 0.34)',
        'rgba(16, 185, 129, 0.01)'
      );

      this.growthChart = new Chart(ctxGrowth, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Optical Turbidity (NTU)',
              data: [],
              borderColor: '#10b981',
              backgroundColor: turbidityGradient,
              borderWidth: 2.6,
              pointRadius: (ctx) => {
                const len = ctx.dataset?.data?.length || 0;
                return len <= 8 ? 3.5 : 0;
              },
              pointHoverRadius: 5,
              pointBackgroundColor: '#10b981',
              pointBorderColor: '#050a0f',
              pointBorderWidth: 1.5,
              fill: true,
              cubicInterpolationMode: 'monotone',
              tension: 0.35
            },
            {
              label: 'Logistic Projection (NTU)',
              data: [],
              borderColor: '#22d3ee',
              borderDash: [5, 4],
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 4,
              fill: false,
              cubicInterpolationMode: 'monotone',
              tension: 0.38
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 360, easing: 'easeOutQuart' },
          interaction: commonInteraction,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(8, 16, 26, 0.96)',
              titleColor: '#f8fafc',
              bodyColor: '#e2e8f0',
              borderColor: 'rgba(16, 185, 129, 0.45)',
              borderWidth: 1,
              padding: 10,
              cornerRadius: 8,
              titleFont: { family: "'IBM Plex Mono', monospace", size: 11, weight: '600' },
              bodyFont: { family: "'Plus Jakarta Sans', sans-serif", size: 12 },
              callbacks: {
                title: (items) => {
                  if (!items.length) return '';
                  const pt = items[0].raw;
                  const elapsed = `Elapsed: ${this.formatElapsedDetailed(pt.x)}`;
                  return pt.clock ? `${elapsed}  (${pt.clock})` : elapsed;
                },
                label: (ctx) => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toFixed(1)} NTU`
              }
            }
          },
          scales: {
            x: makeLinearXAxis(),
            y: {
              type: 'linear',
              grace: '12%',
              grid: { color: 'rgba(148, 163, 184, 0.11)', drawTicks: false },
              border: { display: false },
              ticks: {
                padding: 6,
                font: { family: "'IBM Plex Mono', monospace", size: 10.5 },
                color: '#94a3b8'
              },
              title: {
                display: true,
                text: 'NTU',
                color: '#94a3b8',
                font: { size: 10.5, weight: '600' }
              }
            }
          }
        }
      });
    }

    // 2. Instantaneous Growth Velocity Chart (dN/dt)
    const derivEl = document.getElementById('derivativeChartCanvas');
    if (derivEl) {
      const ctxDeriv = derivEl.getContext('2d');
      const derivGradient = this.buildVerticalGradient(
        ctxDeriv,
        'rgba(129, 140, 248, 0.28)',
        'rgba(129, 140, 248, 0.02)'
      );

      this.derivativeChart = new Chart(ctxDeriv, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Growth Rate dN/dt (NTU/hr)',
              data: [],
              borderColor: '#818cf8',
              backgroundColor: derivGradient,
              borderWidth: 2.3,
              pointRadius: (ctx) => ((ctx.dataset?.data?.length || 0) <= 8 ? 3 : 0),
              pointHoverRadius: 4.5,
              fill: { target: 'origin', above: 'rgba(129, 140, 248, 0.22)', below: 'rgba(251, 113, 133, 0.22)' },
              cubicInterpolationMode: 'monotone',
              tension: 0.36
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 360, easing: 'easeOutQuart' },
          interaction: commonInteraction,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(8, 16, 26, 0.96)',
              titleColor: '#f8fafc',
              bodyColor: '#e2e8f0',
              borderColor: 'rgba(129, 140, 248, 0.45)',
              borderWidth: 1,
              padding: 10,
              cornerRadius: 8,
              titleFont: { family: "'IBM Plex Mono', monospace", size: 11, weight: '600' },
              callbacks: {
                title: (items) => (items.length ? `Elapsed: ${this.formatElapsedDetailed(items[0].raw.x)}` : ''),
                label: (ctx) => {
                  const v = Number(ctx.parsed.y);
                  const sign = v > 0 ? '+' : '';
                  return `dN/dt: ${sign}${v.toFixed(1)} NTU/hr`;
                }
              }
            }
          },
          scales: {
            x: makeLinearXAxis(),
            y: {
              type: 'linear',
              grace: '15%',
              grid: {
                color: (ctx) => (ctx.tick && ctx.tick.value === 0 ? 'rgba(226, 232, 240, 0.34)' : 'rgba(148, 163, 184, 0.11)'),
                lineWidth: (ctx) => (ctx.tick && ctx.tick.value === 0 ? 1.4 : 1),
                drawTicks: false
              },
              border: { display: false },
              ticks: {
                padding: 6,
                font: { family: "'IBM Plex Mono', monospace", size: 10.5 },
                color: '#94a3b8'
              },
              title: {
                display: true,
                text: 'NTU / hr',
                color: '#94a3b8',
                font: { size: 10.5, weight: '600' }
              }
            }
          }
        }
      });
    }

    // 3. Multi-Sensor Physiological Trajectory Chart
    const envEl = document.getElementById('envChartCanvas');
    if (envEl) {
      const ctxEnv = envEl.getContext('2d');
      this.envChart = new Chart(ctxEnv, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Temperature (°C)',
              data: [],
              borderColor: '#fb923c',
              backgroundColor: 'rgba(251, 146, 60, 0.12)',
              borderWidth: 2.2,
              pointRadius: (ctx) => ((ctx.dataset?.data?.length || 0) <= 8 ? 3 : 0),
              pointHoverRadius: 4.5,
              fill: false,
              cubicInterpolationMode: 'monotone',
              tension: 0.35,
              yAxisID: 'yTemp'
            },
            {
              label: 'Culture pH',
              data: [],
              borderColor: '#818cf8',
              backgroundColor: 'rgba(129, 140, 248, 0.12)',
              borderWidth: 2.2,
              pointRadius: (ctx) => ((ctx.dataset?.data?.length || 0) <= 8 ? 3 : 0),
              pointHoverRadius: 4.5,
              fill: false,
              cubicInterpolationMode: 'monotone',
              tension: 0.35,
              yAxisID: 'yPH'
            },
            {
              label: 'Headspace Gas (PPM)',
              data: [],
              borderColor: '#22d3ee',
              backgroundColor: this.buildVerticalGradient(
                ctxEnv,
                'rgba(34, 211, 238, 0.22)',
                'rgba(34, 211, 238, 0.01)'
              ),
              borderWidth: 2,
              borderDash: [4, 3],
              pointRadius: 0,
              pointHoverRadius: 4.5,
              fill: true,
              cubicInterpolationMode: 'monotone',
              tension: 0.35,
              yAxisID: 'yGas'
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 360, easing: 'easeOutQuart' },
          interaction: commonInteraction,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(8, 16, 26, 0.96)',
              titleColor: '#f8fafc',
              bodyColor: '#e2e8f0',
              borderColor: 'rgba(34, 211, 238, 0.45)',
              borderWidth: 1,
              padding: 10,
              cornerRadius: 8,
              titleFont: { family: "'IBM Plex Mono', monospace", size: 11, weight: '600' },
              callbacks: {
                title: (items) => {
                  if (!items.length) return '';
                  const pt = items[0].raw;
                  const elapsed = `Elapsed: ${this.formatElapsedDetailed(pt.x)}`;
                  return pt.clock ? `${elapsed}  (${pt.clock})` : elapsed;
                },
                label: (ctx) => {
                  const label = ctx.dataset.label;
                  const y = Number(ctx.parsed.y);
                  if (label.includes('Gas')) return `Gas: ${Math.round(y)} PPM`;
                  if (label.includes('pH')) return `pH: ${y.toFixed(2)}`;
                  return `Temp: ${y.toFixed(1)} °C`;
                }
              }
            }
          },
          scales: {
            x: makeLinearXAxis(),
            yTemp: {
              type: 'linear',
              position: 'left',
              grace: '14%',
              grid: { color: 'rgba(148, 163, 184, 0.11)', drawTicks: false },
              border: { display: false },
              ticks: {
                padding: 6,
                font: { family: "'IBM Plex Mono', monospace", size: 10.5 },
                color: '#fb923c'
              },
              title: {
                display: true,
                text: 'Temp (°C)',
                color: '#fb923c',
                font: { size: 10.5, weight: '600' }
              }
            },
            yPH: {
              type: 'linear',
              position: 'left',
              display: false,
              grace: '15%'
            },
            yGas: {
              type: 'linear',
              position: 'right',
              grace: '14%',
              grid: { drawOnChartArea: false },
              border: { display: false },
              ticks: {
                padding: 6,
                font: { family: "'IBM Plex Mono', monospace", size: 10.5 },
                color: '#22d3ee'
              },
              title: {
                display: true,
                text: 'Gas (PPM)',
                color: '#22d3ee',
                font: { size: 10.5, weight: '600' }
              }
            }
          }
        }
      });
    }
  },

  setWindow(windowVal) {
    this.currentWindow = String(windowVal || 'all');
    if (this.lastHistory.length || this.lastPrediction) {
      this.updateCharts(this.lastHistory, this.lastPrediction, this.lastBatch);
    }
  },

  clearCharts() {
    this.lastHistory = [];
    this.lastPrediction = null;

    if (this.growthChart) {
      this.growthChart.data.datasets[0].data = [];
      this.growthChart.data.datasets[1].data = [];
      this.growthChart.options.scales.x.min = 0;
      this.growthChart.options.scales.x.max = 15;
      this.growthChart.update('none');
    }
    if (this.derivativeChart) {
      this.derivativeChart.data.datasets[0].data = [];
      this.derivativeChart.options.scales.x.min = 0;
      this.derivativeChart.options.scales.x.max = 15;
      this.derivativeChart.update('none');
    }
    if (this.envChart) {
      this.envChart.data.datasets[0].data = [];
      this.envChart.data.datasets[1].data = [];
      this.envChart.data.datasets[2].data = [];
      this.envChart.options.scales.x.min = 0;
      this.envChart.options.scales.x.max = 15;
      this.envChart.update('none');
    }

    const startEl = document.getElementById('chartStartTimeDisplay');
    const endEl = document.getElementById('chartEndTimeDisplay');
    const durEl = document.getElementById('chartDurationDisplay');
    if (startEl) startEl.textContent = '0m';
    if (endEl) endEl.textContent = '0m';
    if (durEl) durEl.textContent = '0m';
  },

  updateCharts(historyData = [], predictionData = null, batchMeta = null) {
    this.lastHistory = Array.isArray(historyData) ? historyData : [];
    this.lastPrediction = predictionData;
    this.lastBatch = batchMeta || predictionData?.active_batch || null;

    if (!this.lastHistory.length) {
      this.clearCharts();
      return;
    }

    // Anchor t=0 to batchMeta.started_at whenever available, else first reading timestamp
    const firstReadingMs = this.parseTimestampMs(this.lastHistory[0].created_at || this.lastHistory[0].timestamp);
    const batchStartMs = this.parseTimestampMs(this.lastBatch?.started_at);
    const anchorMs = !Number.isNaN(batchStartMs) ? batchStartMs : firstReadingMs;

    const mappedPoints = this.lastHistory
      .map((item) => {
        const ms = this.parseTimestampMs(item.created_at || item.timestamp);
        if (Number.isNaN(ms)) return null;
        const elapsedMin = Math.max(0, (ms - anchorMs) / 60000);
        return {
          x: Number(elapsedMin.toFixed(3)),
          ms,
          clock: this.formatClockTooltip(ms),
          turbidity: Number(item.turbidity ?? 0),
          temperature: Number(item.temperature ?? 0),
          ph: Number(item.ph ?? 0),
          gas: Number(item.gas ?? 0)
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.x - b.x);

    if (!mappedPoints.length) {
      this.clearCharts();
      return;
    }

    const latestElapsedMin = mappedPoints[mappedPoints.length - 1].x;

    // Also include active clock progress or stopped duration so chart axis stays faithful
    let reactionEndMin = latestElapsedMin;
    if (this.lastBatch?.status === 'completed' && this.lastBatch?.stopped_at) {
      const stopMs = this.parseTimestampMs(this.lastBatch.stopped_at);
      if (!Number.isNaN(stopMs)) {
        reactionEndMin = Math.max(reactionEndMin, (stopMs - anchorMs) / 60000);
      }
    } else if (this.lastBatch?.status === 'active' && !Number.isNaN(batchStartMs)) {
      reactionEndMin = Math.max(reactionEndMin, (Date.now() - batchStartMs) / 60000);
    }

    const parsedWindow = this.currentWindow === 'all' ? null : Number(this.currentWindow);
    const windowStartMin =
      parsedWindow && Number.isFinite(parsedWindow) && parsedWindow > 0
        ? Math.max(0, latestElapsedMin - parsedWindow)
        : 0;

    const visiblePoints = mappedPoints.filter((pt) => pt.x >= windowStartMin - 0.001);
    const activePoints = visiblePoints.length ? visiblePoints : mappedPoints;

    // Project curve (time_hr is anchored to t=0 at batch.started_at)
    const rawProjection = predictionData?.predicted_projection || [];
    const projSeries = rawProjection
      .map((p) => ({
        x: Number((Number(p.time_hr) * 60).toFixed(2)),
        y: Number(p.predicted_turbidity ?? p.projected_turbidity ?? 0)
      }))
      .filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y));

    const maxProjX = projSeries.length ? projSeries[projSeries.length - 1].x : 0;
    const xAxisMin = Number(windowStartMin.toFixed(2));
    const growthMaxX =
      this.currentWindow === 'all'
        ? Math.max(latestElapsedMin * 1.05, maxProjX, 5)
        : Math.max(latestElapsedMin * 1.02, windowStartMin + (parsedWindow || 5));

    const rateMaxX = Math.max(latestElapsedMin * 1.04, windowStartMin + (parsedWindow || 5), 5);
    const tickLimit = this.getXTickLimit();

    // Update summary bar metadata: clean clock start/latest reference + elapsed total
    const startEl = document.getElementById('chartStartTimeDisplay');
    const endLabelEl = document.getElementById('chartEndLabel');
    const endEl = document.getElementById('chartEndTimeDisplay');
    const durEl = document.getElementById('chartDurationDisplay');

    const latestReadingMs = mappedPoints[mappedPoints.length - 1].ms;
    const formatCompactClock = (ms) =>
      !ms || Number.isNaN(ms)
        ? '--'
        : new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });

    if (startEl) startEl.textContent = formatCompactClock(anchorMs);
    if (endLabelEl) endLabelEl.textContent = this.lastBatch?.status === 'completed' ? 'Stopped:' : 'Latest:';
    if (endEl) {
      const stopMs = this.parseTimestampMs(this.lastBatch?.stopped_at);
      endEl.textContent =
        this.lastBatch?.status === 'completed' && !Number.isNaN(stopMs)
          ? formatCompactClock(stopMs)
          : formatCompactClock(latestReadingMs);
    }
    if (durEl) {
      durEl.textContent =
        predictionData?.metrics?.batch_duration_formatted || this.formatElapsedDetailed(reactionEndMin);
    }

    // 1. Update Growth Chart (Adaptive bounds make small initial rises/falls vivid)
    if (this.growthChart) {
      const turbSeries = activePoints.map((p) => ({ x: p.x, y: p.turbidity, clock: p.clock }));
      const filteredProj =
        this.currentWindow === 'all'
          ? projSeries
          : projSeries.filter((p) => p.x >= xAxisMin && p.x <= growthMaxX + 5);

      const allY = turbSeries.map((p) => p.y).concat(filteredProj.map((p) => p.y));
      const minY = Math.min(...allY);
      const maxY = Math.max(...allY);
      const span = Math.max(maxY - minY, 24);
      const pad = span * 0.14;

      this.growthChart.data.datasets[0].data = turbSeries;
      this.growthChart.data.datasets[1].data = filteredProj;
      this.growthChart.options.scales.x.min = xAxisMin;
      this.growthChart.options.scales.x.max = Number(growthMaxX.toFixed(2));
      this.growthChart.options.scales.x.ticks.maxTicksLimit = tickLimit;
      this.growthChart.options.scales.y.suggestedMin = Math.max(0, Math.floor(minY - pad));
      this.growthChart.options.scales.y.suggestedMax = Math.ceil(maxY + pad);
      this.growthChart.update();
    }

    // 2. Update Derivative Chart (dN/dt)
    if (this.derivativeChart) {
      let ratePoints = (predictionData?.growth_rate_series || [])
        .map((r) => ({
          x: Number((Number(r.time_hr) * 60).toFixed(2)),
          y: Number(r.growth_rate_dndt ?? r.dN_dt ?? 0)
        }))
        .filter((r) => !Number.isNaN(r.x) && !Number.isNaN(r.y));

      // Fallback client derivative when backend returns short sparse points or live window
      if (!ratePoints.length && activePoints.length >= 2) {
        for (let i = 1; i < activePoints.length; i++) {
          const dtHr = (activePoints[i].x - activePoints[i - 1].x) / 60;
          if (dtHr > 0) {
            ratePoints.push({
              x: Number(((activePoints[i].x + activePoints[i - 1].x) / 2).toFixed(2)),
              y: Number(((activePoints[i].turbidity - activePoints[i - 1].turbidity) / dtHr).toFixed(1))
            });
          }
        }
      }

      if (this.currentWindow !== 'all') {
        ratePoints = ratePoints.filter((r) => r.x >= xAxisMin);
      }

      this.derivativeChart.data.datasets[0].data = ratePoints;
      this.derivativeChart.options.scales.x.min = xAxisMin;
      this.derivativeChart.options.scales.x.max = Number(rateMaxX.toFixed(2));
      this.derivativeChart.options.scales.x.ticks.maxTicksLimit = tickLimit;
      this.derivativeChart.update();
    }

    // 3. Update Physiological Sensor Chart (Temp, pH, Gas)
    if (this.envChart) {
      const tempSeries = activePoints.map((p) => ({ x: p.x, y: p.temperature, clock: p.clock }));
      const phSeries = activePoints.map((p) => ({ x: p.x, y: p.ph, clock: p.clock }));
      const gasSeries = activePoints.map((p) => ({ x: p.x, y: p.gas, clock: p.clock }));

      const temps = tempSeries.map((p) => p.y);
      const tMin = Math.min(...temps);
      const tMax = Math.max(...temps);
      const tPad = Math.max((tMax - tMin) * 0.25, 1.2);

      const phs = phSeries.map((p) => p.y);
      const phMin = Math.min(...phs);
      const phMax = Math.max(...phs);
      const phPad = Math.max((phMax - phMin) * 0.25, 0.35);

      const gases = gasSeries.map((p) => p.y);
      const gMin = Math.min(...gases);
      const gMax = Math.max(...gases);
      const gPad = Math.max((gMax - gMin) * 0.16, 40);

      this.envChart.data.datasets[0].data = tempSeries;
      this.envChart.data.datasets[1].data = phSeries;
      this.envChart.data.datasets[2].data = gasSeries;

      this.envChart.options.scales.x.min = xAxisMin;
      this.envChart.options.scales.x.max = Number(rateMaxX.toFixed(2));
      this.envChart.options.scales.x.ticks.maxTicksLimit = tickLimit;

      this.envChart.options.scales.yTemp.suggestedMin = Number((tMin - tPad).toFixed(1));
      this.envChart.options.scales.yTemp.suggestedMax = Number((tMax + tPad).toFixed(1));
      this.envChart.options.scales.yPH.suggestedMin = Number(Math.max(0, phMin - phPad).toFixed(2));
      this.envChart.options.scales.yPH.suggestedMax = Number(Math.min(14, phMax + phPad).toFixed(2));
      this.envChart.options.scales.yGas.suggestedMin = Math.max(0, Math.floor(gMin - gPad));
      this.envChart.options.scales.yGas.suggestedMax = Math.ceil(gMax + gPad);

      this.envChart.update();
    }
  }
};
