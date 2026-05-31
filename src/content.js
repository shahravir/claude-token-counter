// Claude Token Counter - Content Script v2
// Full cost breakdown: input + estimated output + total

(function () {
  'use strict';

  // ─── Pricing table (per million tokens) ──────────────────────────────────
  const MODELS = {
    'claude-opus-4-6':   { label: 'Opus 4.6',   input: 15.00, output: 75.00 },
    'claude-sonnet-4-6': { label: 'Sonnet 4.6', input:  3.00, output: 15.00 },
    'claude-haiku-4-5':  { label: 'Haiku 4.5',  input:  0.80, output:  4.00 },
  };
  const DEFAULT_MODEL = 'claude-sonnet-4-6';

  // ─── Output ratio estimation ──────────────────────────────────────────────
  // Analyses the prompt to predict how verbose Claude's response will be.
  // Returns a multiplier: estimated_output_tokens = input_tokens * ratio
  function estimateOutputRatio(text) {
    if (!text || text.trim().length < 5) return 0.5;

    const t = text.toLowerCase();
    const words = t.split(/\s+/).length;

    // Signals for LONG output (code, documents, structured deliverables)
    const longSignals = [
      /\b(write|create|generate|build|produce|draft|design|develop)\b/,
      /\b(code|script|program|function|class|component|module|api)\b/,
      /\b(document|report|presentation|deck|plan|proposal|spec)\b/,
      /\b(list|table|compare|breakdown|all|every|comprehensive|full|complete)\b/,
      /\b(step.by.step|walkthrough|tutorial|guide|explain in detail)\b/,
      /\b(refactor|rewrite|convert|translate|migrate)\b/,
    ];

    // Signals for SHORT output (questions, lookups, quick tasks)
    const shortSignals = [
      /^(what|who|when|where|how much|how many|is |are |does |do |can |will )/,
      /\b(summarise|summarize|tldr|briefly|quick|short|one.line|one sentence)\b/,
      /\b(yes or no|true or false)\b/,
      /\?$/, // ends with a question mark
    ];

    let score = 0;
    for (const rx of longSignals)  if (rx.test(t)) score += 1;
    for (const rx of shortSignals) if (rx.test(t)) score -= 1;

    // Base ratio by prompt length — longer prompts tend to get longer answers
    let baseRatio = words < 20 ? 1.5 : words < 60 ? 2.0 : words < 200 ? 2.5 : 3.0;

    if      (score >= 3) return baseRatio * 1.8;   // clearly a "generate X" task
    else if (score >= 1) return baseRatio * 1.3;
    else if (score <= -2) return baseRatio * 0.3;  // quick question
    else if (score <= -1) return baseRatio * 0.6;
    return baseRatio;
  }

  // ─── Token estimation ─────────────────────────────────────────────────────
  function estimateTokens(text) {
    if (!text || text.trim() === '') return 0;
    const words = text.trim().split(/\s+/).length;
    const chars = text.length;
    return Math.round((words * 1.3 + chars * 0.25) / 2);
  }

  function formatNumber(n) {
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return n.toString();
  }

  function formatCost(dollars) {
    if (dollars < 0.0001) return '<$0.0001';
    if (dollars < 0.01)   return '$' + dollars.toFixed(4);
    if (dollars < 1)      return '$' + dollars.toFixed(3);
    return '$' + dollars.toFixed(2);
  }

  // ─── State ─────────────────────────────────────────────────────────────────
  let selectedModel = DEFAULT_MODEL;
  let barInjected   = false;
  let barEl         = null;
  let modelSelectEl = null;
  let currentComposer = null;
  let domObserver   = null;

  // DOM refs for live cells
  let els = {};

  // ─── Build the bar ─────────────────────────────────────────────────────────
  function buildBar() {
    const bar = document.createElement('div');
    bar.id = 'ctc-bar';
    bar.innerHTML = `
      <div class="ctc-header">
        <span class="ctc-icon">⚡</span>
        <span class="ctc-title">Token Cost Estimator</span>
        <div class="ctc-controls">
          <select class="ctc-model-select" id="ctc-model-select">
            ${Object.entries(MODELS).map(([k, v]) =>
              `<option value="${k}" ${k === selectedModel ? 'selected' : ''}>${v.label}</option>`
            ).join('')}
          </select>
          <button class="ctc-close" id="ctc-close" title="Hide">×</button>
        </div>
      </div>

      <div class="ctc-grid">
        <!-- Input row -->
        <div class="ctc-row">
          <span class="ctc-row-icon">📥</span>
          <span class="ctc-row-label">Input (your prompt)</span>
          <span class="ctc-pill" id="ctc-in-tokens">0 tok</span>
          <span class="ctc-arrow">→</span>
          <span class="ctc-cost-cell ctc-blue" id="ctc-in-cost">$0.0000</span>
        </div>

        <!-- Output row -->
        <div class="ctc-row">
          <span class="ctc-row-icon">📤</span>
          <span class="ctc-row-label">Output <span class="ctc-est-tag">est.</span></span>
          <span class="ctc-pill" id="ctc-out-tokens">0 tok</span>
          <span class="ctc-arrow">→</span>
          <span class="ctc-cost-cell ctc-orange" id="ctc-out-cost">$0.0000</span>
        </div>

        <!-- Divider -->
        <div class="ctc-divider"></div>

        <!-- Total row -->
        <div class="ctc-row ctc-total-row">
          <span class="ctc-row-icon">💰</span>
          <span class="ctc-row-label ctc-bold">Total est. cost</span>
          <span class="ctc-pill ctc-pill-total" id="ctc-total-tokens">0 tok</span>
          <span class="ctc-arrow">→</span>
          <span class="ctc-cost-cell ctc-green ctc-bold" id="ctc-total-cost">$0.0000</span>
        </div>
      </div>

      <div class="ctc-footer-bar">
        <span class="ctc-context-bar-wrap">
          <span class="ctc-context-label">Context used</span>
          <span class="ctc-context-track">
            <span class="ctc-context-fill" id="ctc-context-fill" style="width:0%"></span>
          </span>
          <span class="ctc-context-pct" id="ctc-context-pct">0%</span>
        </span>
        <span class="ctc-hint" id="ctc-hint">Start typing…</span>
      </div>
    `;

    // Wire up refs
    els = {
      inTokens:    bar.querySelector('#ctc-in-tokens'),
      inCost:      bar.querySelector('#ctc-in-cost'),
      outTokens:   bar.querySelector('#ctc-out-tokens'),
      outCost:     bar.querySelector('#ctc-out-cost'),
      totalTokens: bar.querySelector('#ctc-total-tokens'),
      totalCost:   bar.querySelector('#ctc-total-cost'),
      contextFill: bar.querySelector('#ctc-context-fill'),
      contextPct:  bar.querySelector('#ctc-context-pct'),
      hint:        bar.querySelector('#ctc-hint'),
    };

    modelSelectEl = bar.querySelector('#ctc-model-select');
    modelSelectEl.addEventListener('change', () => {
      selectedModel = modelSelectEl.value;
      chrome.storage.local.set({ selectedModel });
      refreshDisplay();
    });

    bar.querySelector('#ctc-close').addEventListener('click', () => {
      bar.style.display = 'none';
      chrome.storage.local.set({ hidden: true });
    });

    return bar;
  }

  // ─── Update display ─────────────────────────────────────────────────────────
  let lastText = '';

  function refreshDisplay() {
    updateDisplay(lastText);
  }

  function updateDisplay(text) {
    lastText = text;
    const model = MODELS[selectedModel];

    const inputTok  = estimateTokens(text);
    const ratio     = estimateOutputRatio(text);
    const outputTok = Math.round(inputTok * ratio);
    const totalTok  = inputTok + outputTok;

    const inCost    = (inputTok  / 1_000_000) * model.input;
    const outCost   = (outputTok / 1_000_000) * model.output;
    const totalCost = inCost + outCost;

    // Context window is 200k for Sonnet/Opus, 200k for Haiku
    const CTX = 200_000;
    const pct = Math.min(100, Math.round((totalTok / CTX) * 100));

    // Update cells
    els.inTokens.textContent    = formatNumber(inputTok) + ' tok';
    els.inCost.textContent      = formatCost(inCost);
    els.outTokens.textContent   = formatNumber(outputTok) + ' tok';
    els.outCost.textContent     = formatCost(outCost);
    els.totalTokens.textContent = formatNumber(totalTok) + ' tok';
    els.totalCost.textContent   = formatCost(totalCost);

    // Context bar
    els.contextFill.style.width = pct + '%';
    els.contextFill.className   = 'ctc-context-fill' + (pct > 80 ? ' ctc-ctx-danger' : pct > 50 ? ' ctc-ctx-warn' : '');
    els.contextPct.textContent  = pct + '%';

    // Hint label
    if (!text || text.trim().length < 5) {
      els.hint.textContent = 'Start typing…';
    } else if (ratio >= 4) {
      els.hint.textContent = '📝 Looks like a generation task — long output expected';
    } else if (ratio >= 2) {
      els.hint.textContent = '💬 Conversational — moderate output expected';
    } else {
      els.hint.textContent = '❓ Short answer expected';
    }

    // Colour-code input token pill
    els.inTokens.className = 'ctc-pill';
    if (inputTok > 150000)     els.inTokens.classList.add('ctc-pill-danger');
    else if (inputTok > 80000) els.inTokens.classList.add('ctc-pill-warn');
  }

  // ─── Inject bar ────────────────────────────────────────────────────────────
  function injectBar(parent) {
    if (barInjected && document.getElementById('ctc-bar')) return;
    barEl = buildBar();
    parent.insertAdjacentElement('beforebegin', barEl);
    barInjected = true;

    chrome.storage.local.get(['selectedModel', 'hidden'], (result) => {
      if (result.selectedModel && MODELS[result.selectedModel]) {
        selectedModel = result.selectedModel;
        modelSelectEl.value = selectedModel;
      }
      if (result.hidden) barEl.style.display = 'none';
    });
  }

  // ─── Composer detection ────────────────────────────────────────────────────
  function findComposer() {
    const selectors = [
      'div[contenteditable="true"][data-testid*="composer"]',
      'div[contenteditable="true"].ProseMirror',
      'div[contenteditable="true"][class*="composer"]',
      'div[contenteditable="true"][class*="input"]',
      'div[contenteditable="true"]',
      'textarea[placeholder*="message"]',
      'textarea',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  }

  function getComposerParent(composer) {
    let el = composer;
    for (let i = 0; i < 6; i++) {
      if (!el.parentElement) break;
      el = el.parentElement;
      const tag = el.tagName.toLowerCase();
      if (tag === 'form' || tag === 'fieldset') return el;
      if (el.offsetWidth > 400) return el;
    }
    return composer.parentElement || composer;
  }

  function getText(composer) {
    return composer.innerText || composer.value || composer.textContent || '';
  }

  function attachToComposer(composer) {
    if (currentComposer === composer) return;
    currentComposer = composer;

    const handler = () => {
      setTimeout(() => updateDisplay(getText(composer)), 30);
    };

    composer.addEventListener('input', handler);
    composer.addEventListener('paste', () => setTimeout(() => updateDisplay(getText(composer)), 100));
    composer.addEventListener('keyup', handler);

    // ProseMirror mutation watch
    if (composer.contentEditable === 'true' && !composer._ctcMO) {
      const mo = new MutationObserver(() => updateDisplay(getText(composer)));
      mo.observe(composer, { childList: true, subtree: true, characterData: true });
      composer._ctcMO = mo;
    }

    updateDisplay(getText(composer));
  }

  function scan() {
    const composer = findComposer();
    if (!composer) return;
    injectBar(getComposerParent(composer));
    attachToComposer(composer);
  }

  // ─── Boot ──────────────────────────────────────────────────────────────────
  function init() {
    const iv = setInterval(() => {
      if (findComposer()) {
        clearInterval(iv);
        scan();
        domObserver = new MutationObserver(() => {
          if (!document.getElementById('ctc-bar')) {
            barInjected = false;
            scan();
          }
        });
        domObserver.observe(document.body, { childList: true, subtree: true });
      }
    }, 800);
  }

  document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', init)
    : init();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'show' && barEl) {
      barEl.style.display = '';
      chrome.storage.local.set({ hidden: false });
    }
  });

})();
