/**
 * Bioprocess Landing Page Controller
 * Powers mobile drawer navigation, scroll reveal animations, interactive
 * culture scrubber with derivative readout, and scrollytelling curve sync.
 */

document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  initRevealAnimations();
  initCultureScrubber();
  initScrollytelling();
  initSmoothScroll();
});

// -------------------------------------------------------------
// 1. RESPONSIVE MOBILE NAVIGATION DRAWER
// -------------------------------------------------------------
function initMobileNav() {
  const menuBtn = document.getElementById('mobileMenuBtn');
  const drawer = document.getElementById('mobileMenuDrawer');
  if (!menuBtn || !drawer) return;

  const setDrawerOpen = (isOpen) => {
    drawer.classList.toggle('hidden', !isOpen);
    menuBtn.setAttribute('aria-expanded', String(isOpen));
  };

  menuBtn.addEventListener('click', () => {
    const isCurrentlyHidden = drawer.classList.contains('hidden');
    setDrawerOpen(isCurrentlyHidden);
  });

  drawer.querySelectorAll('.mobile-nav-link').forEach((link) => {
    link.addEventListener('click', () => setDrawerOpen(false));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setDrawerOpen(false);
  });
}

// -------------------------------------------------------------
// 2. SMOOTH SCROLL REVEAL OBSERVER
// -------------------------------------------------------------
function initRevealAnimations() {
  const els = document.querySelectorAll('.reveal-up');
  if (!els.length) return;

  if (typeof IntersectionObserver === 'undefined') {
    els.forEach((el) => el.classList.add('is-visible'));
    return;
  }

  const observer = new IntersectionObserver(
    (entries, obs) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08, rootMargin: '0px 0px -30px 0px' }
  );

  els.forEach((el) => observer.observe(el));
}

// -------------------------------------------------------------
// 3. INTERACTIVE BIOPROCESS SCRUBBER SANDBOX
// -------------------------------------------------------------
function formatScrubberElapsed(tHr) {
  const totalMins = Math.round(tHr * 60);
  if (totalMins === 0) return '0m';
  if (totalMins < 60) return `${totalMins}m`;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function initCultureScrubber() {
  const slider = document.getElementById('scrubberSlider');
  const timeDisplay = document.getElementById('scrubberTimeDisplay');
  const turbDisplay = document.getElementById('scrubberTurbDisplay');
  const rateDisplay = document.getElementById('scrubberRateDisplay');
  const tempDisplay = document.getElementById('scrubberTempDisplay');
  const phDisplay = document.getElementById('scrubberPhDisplay');
  const gasDisplay = document.getElementById('scrubberGasDisplay');
  const phasePill = document.getElementById('scrubberPhasePill');
  const recoDisplay = document.getElementById('scrubberRecoDisplay');
  const flaskLiquid = document.getElementById('flaskLiquid');

  if (!slider) return;

  function updateScrubber(tHr) {
    if (timeDisplay) timeDisplay.textContent = formatScrubberElapsed(tHr);

    const K = 795.0;
    const N0 = 105.0;
    const r = 0.85;
    const t0 = 4.2;

    const expTerm = Math.exp(-r * (tHr - t0));
    const logistic = N0 + (K - N0) / (1.0 + expTerm);
    let turbidity = logistic;
    let dNdt = (r * (K - N0) * expTerm) / Math.pow(1.0 + expTerm, 2);

    if (tHr > 9.5) {
      turbidity -= (tHr - 9.5) * 35.0;
      dNdt = -35.0;
    }
    turbidity = Math.max(N0, Math.round(turbidity * 10) / 10);
    dNdt = Math.round(dNdt * 10) / 10;

    const tempBoost = tHr < 8.0 ? 0.4 * (1.0 / (1.0 + expTerm)) : 0.0;
    const temp = Math.round((30.1 + tempBoost) * 10) / 10;

    const growthFrac = Math.min(1.0, Math.max(0.0, (turbidity - N0) / (K - N0)));
    const ph = Math.round((7.10 - 1.65 * growthFrac) * 100) / 100;

    let gas = 420.0 + 2500.0 * growthFrac;
    if (tHr > 9.5) {
      gas -= (tHr - 9.5) * 200.0;
    }
    gas = Math.round(Math.max(400.0, gas));

    if (turbDisplay) turbDisplay.textContent = `${turbidity.toFixed(1)} NTU`;
    if (rateDisplay) {
      const sign = dNdt > 0 ? '+' : '';
      rateDisplay.textContent = `${sign}${dNdt.toFixed(1)}/hr`;
    }
    if (tempDisplay) tempDisplay.textContent = `${temp.toFixed(1)} °C`;
    if (phDisplay) phDisplay.textContent = `${ph.toFixed(2)}`;
    if (gasDisplay) gasDisplay.textContent = `${gas} PPM`;

    let phaseText = '';
    let phaseClass = '';
    let recoText = '';

    if (tHr < 2.0) {
      phaseText = 'Lag Phase';
      phaseClass = 'badge-lag';
      recoText = 'Cells synthesize metabolic enzymes in fresh medium while optical density and CO2 stay near baseline.';
      if (flaskLiquid) {
        flaskLiquid.style.background = 'linear-gradient(180deg, rgba(59, 130, 246, 0.25) 0%, rgba(29, 78, 216, 0.45) 100%)';
        flaskLiquid.style.filter = 'blur(0px)';
      }
    } else if (tHr < 7.5) {
      phaseText = 'Log (Exponential)';
      phaseClass = 'badge-log';
      recoText = 'Exponential cell division active. Turbidity and headspace CO2 rise sharply while medium pH declines.';
      if (flaskLiquid) {
        flaskLiquid.style.background = 'linear-gradient(180deg, rgba(16, 185, 129, 0.42) 0%, rgba(13, 148, 136, 0.72) 100%)';
        flaskLiquid.style.filter = 'blur(1px)';
      }
    } else if (tHr <= 9.3) {
      phaseText = 'Stationary (Harvest Window)';
      phaseClass = 'badge-stationary';
      recoText = 'Optimal harvest window reached. Net growth rate approaches zero (dN/dt near 0) at peak biomass.';
      if (flaskLiquid) {
        flaskLiquid.style.background = 'linear-gradient(180deg, rgba(245, 158, 11, 0.56) 0%, rgba(217, 119, 6, 0.82) 100%)';
        flaskLiquid.style.filter = 'blur(2px)';
      }
    } else {
      phaseText = 'Death / Decline';
      phaseClass = 'badge-death';
      recoText = 'Nutrient depletion and acid accumulation trigger cell lysis. Harvest earlier next batch to avoid yield loss.';
      if (flaskLiquid) {
        flaskLiquid.style.background = 'linear-gradient(180deg, rgba(244, 63, 94, 0.48) 0%, rgba(185, 28, 28, 0.78) 100%)';
        flaskLiquid.style.filter = 'blur(1.5px)';
      }
    }

    if (phasePill) {
      phasePill.textContent = phaseText;
      phasePill.className = `px-3 py-1 rounded-full text-xs font-semibold ${phaseClass}`;
    }
    if (recoDisplay) recoDisplay.textContent = recoText;
  }

  slider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    updateScrubber(Number.isNaN(val) ? 4.5 : val);
  });

  updateScrubber(parseFloat(slider.value) || 4.5);
}

// -------------------------------------------------------------
// 4. SCROLLYTELLING WITH DYNAMIC SVG CURVE MARKER
// -------------------------------------------------------------
function initScrollytelling() {
  const steps = document.querySelectorAll('.step-card');
  if (!steps || steps.length === 0) return;

  const marker = document.getElementById('svgPhaseMarker');
  const halo = document.getElementById('svgPhaseHalo');
  const phaseTag = document.getElementById('svgActivePhaseTag');

  const phaseMeta = {
    '1': { cx: 52, cy: 132, color: '#3b82f6', textClass: 'text-xs font-medium text-blue-400', label: 'Phase 1: Lag Adaptation' },
    '2': { cx: 148, cy: 84, color: '#10b981', textClass: 'text-xs font-medium text-emerald-400', label: 'Phase 2: Exponential Log Surge' },
    '3': { cx: 246, cy: 32, color: '#f59e0b', textClass: 'text-xs font-medium text-amber-400', label: 'Phase 3: Stationary Peak & Harvest Window' },
    '4': { cx: 316, cy: 48, color: '#fb7185', textClass: 'text-xs font-medium text-rose-400', label: 'Phase 4: Decline & Cell Lysis' }
  };

  const activateStep = (card) => {
    steps.forEach((s) => s.classList.remove('active-step'));
    card.classList.add('active-step');

    const stepId = card.dataset.step || '1';
    const meta = phaseMeta[stepId] || phaseMeta['1'];

    if (marker) {
      marker.setAttribute('cx', String(meta.cx));
      marker.setAttribute('cy', String(meta.cy));
      marker.setAttribute('fill', meta.color);
    }
    if (halo) {
      halo.setAttribute('cx', String(meta.cx));
      halo.setAttribute('cy', String(meta.cy));
      halo.setAttribute('stroke', meta.color);
    }
    if (phaseTag) {
      phaseTag.textContent = meta.label;
      phaseTag.className = meta.textClass;
    }
  };

  steps.forEach((step) => {
    step.addEventListener('click', () => activateStep(step));
  });

  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            activateStep(entry.target);
          }
        });
      },
      { threshold: 0.55 }
    );
    steps.forEach((step) => observer.observe(step));
  }
}

// -------------------------------------------------------------
// 5. SMOOTH SCROLL FOR IN-PAGE ANCHORS
// -------------------------------------------------------------
function initSmoothScroll() {
  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', function (e) {
      const targetId = this.getAttribute('href');
      if (targetId && targetId !== '#') {
        const el = document.querySelector(targetId);
        if (el) {
          e.preventDefault();
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  });
}
