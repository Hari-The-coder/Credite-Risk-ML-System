/* ==========================================================
   RiskLens – front-end logic
   Talks to the FastAPI service:  GET /   and   POST /predict
   ========================================================== */
(() => {
  "use strict";

  /* ---------------------------------------------------------
     CONFIG
     --------------------------------------------------------- */
  const CONFIG = {
    // Leave "" when this UI is served by the same FastAPI app (same origin).
    // If the API is a separate Render service, put its URL here, e.g.
    // "https://credit-risk-api.onrender.com". It can also be set from the
    // gear icon on the page (saved in this browser only).
    API_BASE_URL: "",
    REQUEST_TIMEOUT_MS: 70000,   // free Render instances can take ~50s to wake up
    HEALTH_TIMEOUT_MS: 10000,
    HEALTH_MAX_RETRIES: 6,
    STORAGE_KEY: "risklens_api_base",
  };

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------
     Helpers
     --------------------------------------------------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function getApiBase() {
    let stored = "";
    try { stored = localStorage.getItem(CONFIG.STORAGE_KEY) || ""; } catch (_) { /* storage blocked */ }
    return (stored || CONFIG.API_BASE_URL || "").trim().replace(/\/+$/, "");
  }

  function saveApiBase(value) {
    try {
      if (value) localStorage.setItem(CONFIG.STORAGE_KEY, value);
      else localStorage.removeItem(CONFIG.STORAGE_KEY);
    } catch (_) { /* storage blocked */ }
  }

  async function fetchWithTimeout(url, options, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, { ...options, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  /* ---------------------------------------------------------
     Elements
     --------------------------------------------------------- */
  const form = $("#loanForm");
  const submitBtn = $("#submitBtn");
  const instrument = $("#instrument");
  const statusBtn = $("#apiStatus");
  const statusText = $("#apiStatusText");

  const gFill = $("#gFill");
  const gNeedle = $("#gNeedle");
  const gThr = $("#gThr");
  const readoutNum = $("#readoutNum");
  const readoutPct = $("#readoutPct");

  const views = {
    idle: $('[data-view="idle"]'),
    loading: $('[data-view="loading"]'),
    result: $('[data-view="result"]'),
    error: $('[data-view="error"]'),
  };

  /* ---------------------------------------------------------
     Gauge (needle + arc driven by one spring animation)
     --------------------------------------------------------- */
  const CX = 100, CY = 100;

  function polar(fraction, radius) {
    const a = Math.PI * fraction;           // 0 -> left end, 1 -> right end
    return [CX - radius * Math.cos(a), CY - radius * Math.sin(a)];
  }

  const needle = {
    pos: 0,            // 0..100 (percent)
    vel: 0,
    mode: "rest",      // idle | scan | settle | rest
    finalPct: 0,
    running: false,
    last: 0,
    onSettled: null,
    settleStarted: 0,
  };

  function drawGauge(pct) {
    const f = clamp(pct, 0, 100) / 100;
    gFill.style.strokeDashoffset = String(100 - clamp(pct, 0, 100));
    const [x, y] = polar(f, 62);
    gNeedle.setAttribute("x2", x.toFixed(2));
    gNeedle.setAttribute("y2", y.toFixed(2));
  }

  function placeThreshold(thresholdPct) {
    const f = clamp(thresholdPct, 0, 100) / 100;
    const [x1, y1] = polar(f, 68);
    const [x2, y2] = polar(f, 94);
    gThr.setAttribute("x1", x1.toFixed(2));
    gThr.setAttribute("y1", y1.toFixed(2));
    gThr.setAttribute("x2", x2.toFixed(2));
    gThr.setAttribute("y2", y2.toFixed(2));
  }

  function setReadout(text, showPct) {
    readoutNum.textContent = text;
    readoutPct.hidden = !showPct;
  }

  function finishSettle() {
    needle.pos = needle.finalPct;
    needle.vel = 0;
    drawGauge(needle.pos);
    setReadout(needle.finalPct.toFixed(2), true);
    needle.running = false;
    const cb = needle.onSettled;
    needle.onSettled = null;
    if (cb) cb();
  }

  function frame(ts) {
    if (!needle.running) return;
    const dt = clamp((ts - (needle.last || ts)) / 16.67, 0.2, 2.5);
    needle.last = ts;

    let target, k, damp;
    switch (needle.mode) {
      case "idle":   target = 50 + 34 * Math.sin(ts / 1700); k = 0.045; damp = 0.86; break;
      case "scan":   target = 50 + 46 * Math.sin(ts / 380);  k = 0.12;  damp = 0.86; break;
      case "settle": target = needle.finalPct;               k = 0.06;  damp = 0.82; break;
      default:       target = 0;                             k = 0.07;  damp = 0.84; break;
    }

    needle.vel += (target - needle.pos) * k * dt;
    needle.vel *= Math.pow(damp, dt);
    needle.pos += needle.vel * dt;

    if (needle.pos < 0) { needle.pos = 0; needle.vel = 0; }
    if (needle.pos > 100) { needle.pos = 100; needle.vel = 0; }

    drawGauge(needle.pos);

    if (needle.mode === "settle") {
      setReadout(needle.pos.toFixed(2), true);
      const converged = Math.abs(target - needle.pos) < 0.04 && Math.abs(needle.vel) < 0.03;
      const timedOut = ts - needle.settleStarted > 4500;
      if (converged || timedOut) { finishSettle(); return; }
    } else if (needle.mode === "rest") {
      if (needle.pos < 0.05 && Math.abs(needle.vel) < 0.03) {
        needle.pos = 0; needle.vel = 0; drawGauge(0);
        needle.running = false;
        return;
      }
    }

    requestAnimationFrame(frame);
  }

  function startLoop() {
    if (needle.running) return;
    needle.running = true;
    needle.last = 0;
    requestAnimationFrame(frame);
  }

  function setNeedleMode(mode, opts = {}) {
    needle.mode = mode;

    if (reduceMotion) {
      // No continuous motion: jump straight to the end state.
      needle.running = false;
      if (mode === "settle") {
        needle.finalPct = opts.finalPct;
        needle.onSettled = opts.onSettled || null;
        finishSettle();
      } else {
        needle.pos = 0; needle.vel = 0; drawGauge(0);
      }
      return;
    }

    if (mode === "settle") {
      needle.finalPct = opts.finalPct;
      needle.onSettled = opts.onSettled || null;
      needle.settleStarted = performance.now();
    }
    startLoop();
  }

  /* ---------------------------------------------------------
     View switching
     --------------------------------------------------------- */
  function showView(name) {
    Object.entries(views).forEach(([key, el]) => { el.hidden = key !== name; });
    instrument.dataset.mode = name;
  }

  function setBusy(isBusy) {
    submitBtn.disabled = isBusy;
    submitBtn.classList.toggle("is-busy", isBusy);
    $(".btn-label", submitBtn).textContent = isBusy ? "Checking" : "Check risk";
  }

  /* ---------------------------------------------------------
     API status pill
     --------------------------------------------------------- */
  let healthTimer = null;
  let healthTries = 0;

  function setStatus(state, text) {
    statusBtn.dataset.state = state;
    statusText.textContent = text;
  }

  async function checkHealth() {
    clearTimeout(healthTimer);
    setStatus("checking", "Checking API");
    try {
      const res = await fetchWithTimeout(getApiBase() + "/", { method: "GET" }, CONFIG.HEALTH_TIMEOUT_MS);
      if (!res.ok) throw new Error("Unexpected status " + res.status);
      healthTries = 0;
      setStatus("online", "API online");
    } catch (_) {
      healthTries += 1;
      if (healthTries <= CONFIG.HEALTH_MAX_RETRIES) {
        setStatus("offline", "Waking up server");
        healthTimer = setTimeout(checkHealth, 6000);
      } else {
        setStatus("offline", "API unreachable");
      }
    }
  }

  statusBtn.addEventListener("click", () => { healthTries = 0; checkHealth(); });

  /* ---------------------------------------------------------
     Form: loan ÷ income, default switch hint
     --------------------------------------------------------- */
  const ltiInput = form.elements.loan_percent_income;
  const ltiHint = $("#ltiHint");

  function computeLti() {
    const income = parseFloat(form.elements.person_income.value);
    const amount = parseFloat(form.elements.loan_amnt.value);
    if (Number.isFinite(income) && Number.isFinite(amount) && income > 0 && amount > 0) {
      return Math.round((amount / income) * 100) / 100;
    }
    return null;
  }

  function updateLti() {
    const ratio = computeLti();
    if (ratio === null) {
      ltiInput.value = "";
      ltiHint.textContent = "Filled in from amount and income";
    } else {
      ltiInput.value = ratio.toFixed(2);
      ltiHint.textContent = Math.round(ratio * 100) + "% of annual income";
    }
  }

  form.elements.person_income.addEventListener("input", updateLti);
  form.elements.loan_amnt.addEventListener("input", updateLti);

  const defaultSwitch = form.elements.cb_person_default_on_file;
  const defaultHint = $("#defaultHint");
  defaultSwitch.addEventListener("change", () => {
    defaultHint.textContent = defaultSwitch.checked ? "A past default is recorded" : "No default recorded";
  });

  /* ---------------------------------------------------------
     Validation
     --------------------------------------------------------- */
  const NUMERIC_FIELDS = [
    { name: "person_age",                 label: "Age",                  int: true, min: 18 },
    { name: "person_income",              label: "Annual income",        gt: 0 },
    { name: "person_emp_length",          label: "Employment length",    int: true, min: 0 },
    { name: "cb_person_cred_hist_length", label: "Credit history length", int: true, min: 0 },
    { name: "loan_amnt",                  label: "Loan amount",          gt: 0 },
    { name: "loan_int_rate",              label: "Interest rate",        min: 0, max: 100 },
  ];

  function fieldWrap(name) { return form.elements[name].closest(".field"); }

  function setFieldError(name, message) {
    const wrap = fieldWrap(name);
    wrap.classList.toggle("has-error", Boolean(message));
    $(".error", wrap).textContent = message || "";
    form.elements[name].setAttribute("aria-invalid", message ? "true" : "false");
  }

  function clearErrors() {
    NUMERIC_FIELDS.forEach((f) => setFieldError(f.name, ""));
  }

  NUMERIC_FIELDS.forEach((f) => {
    form.elements[f.name].addEventListener("input", () => setFieldError(f.name, ""));
  });

  function validateField(spec) {
    const el = form.elements[spec.name];
    const raw = el.value.trim();
    if (raw === "") return "Required";
    const n = Number(raw);
    if (!Number.isFinite(n)) return "Enter a valid number";
    if (spec.int && !Number.isInteger(n)) return "Use a whole number";
    if (spec.gt !== undefined && !(n > spec.gt)) return "Must be greater than " + spec.gt;
    if (spec.min !== undefined && n < spec.min) return "Must be " + spec.min + " or more";
    if (spec.max !== undefined && n > spec.max) return "Must be " + spec.max + " or less";
    return "";
  }

  // Returns the payload, or null when something is invalid.
  function buildPayload() {
    let firstInvalid = null;
    NUMERIC_FIELDS.forEach((spec) => {
      const msg = validateField(spec);
      setFieldError(spec.name, msg);
      if (msg && !firstInvalid) firstInvalid = form.elements[spec.name];
    });

    if (firstInvalid) {
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
      return null;
    }

    const ratio = computeLti();
    if (ratio === null) return null; // cannot happen once income and amount are valid

    return {
      person_age: Number(form.elements.person_age.value),
      person_income: Number(form.elements.person_income.value),
      person_home_ownership: form.elements.person_home_ownership.value,
      person_emp_length: Number(form.elements.person_emp_length.value),
      loan_intent: form.elements.loan_intent.value,
      loan_grade: form.elements.loan_grade.value,
      loan_amnt: Number(form.elements.loan_amnt.value),
      loan_int_rate: Number(form.elements.loan_int_rate.value),
      loan_percent_income: ratio,
      cb_person_default_on_file: Boolean(defaultSwitch.checked),
      cb_person_cred_hist_length: Number(form.elements.cb_person_cred_hist_length.value),
    };
  }

  /* ---------------------------------------------------------
     Prediction flow
     --------------------------------------------------------- */
  let busy = false;
  let lastPayload = null;
  let loadingTimer = null;

  const LOADING_STEPS = [
    "Reading the application details.",
    "Preparing the features for the model.",
    "Scoring the application.",
  ];

  function startLoadingCopy() {
    const title = $("#loadingTitle");
    const note = $("#loadingNote");
    title.textContent = "Sending application";
    note.textContent = LOADING_STEPS[0];
    let i = 0;
    const started = Date.now();
    clearInterval(loadingTimer);
    loadingTimer = setInterval(() => {
      if (Date.now() - started > 8000) {
        title.textContent = "Still working";
        note.textContent = "The server may be waking up after being idle. This can take up to a minute.";
        return;
      }
      i = Math.min(i + 1, LOADING_STEPS.length - 1);
      note.textContent = LOADING_STEPS[i];
    }, 1500);
  }

  function stopLoadingCopy() { clearInterval(loadingTimer); loadingTimer = null; }

  function describeApiProblem(status, body) {
    const detail = body && body.detail;
    if (Array.isArray(detail)) {
      return detail
        .map((d) => {
          const where = Array.isArray(d.loc) ? d.loc.filter((p) => p !== "body").join(".") : "";
          return (where ? where + ": " : "") + (d.msg || "invalid value");
        })
        .join("; ");
    }
    if (typeof detail === "string") return detail;
    if (status >= 500) return "The server hit an error while scoring (HTTP " + status + "). Check the API logs on Render.";
    return "The server answered with HTTP " + status + ".";
  }

  function friendlyError(err) {
    if (err && err.name === "AbortError") {
      return {
        title: "The server took too long",
        text: "No answer arrived in time. If the service was idle it may still be starting. Wait a moment and try again.",
      };
    }
    if (err instanceof ApiError) {
      return { title: "The API rejected the request", text: err.message };
    }
    return {
      title: "Couldn't reach the API",
      text: "Check that the service is running and the API address is right (gear icon). If the UI and API are on different domains, the API must allow CORS.",
    };
  }

  function showError(err) {
    stopLoadingCopy();
    const { title, text } = friendlyError(err);
    $("#errorTitle").textContent = title;
    $("#errorText").textContent = text;
    setNeedleMode("rest");
    setReadout("–", false);
    showView("error");
    delete instrument.dataset.outcome;
  }

  function showResult(data, payload) {
    stopLoadingCopy();

    const prob = clamp(Number(data.default_probability), 0, 1);
    const thr = Number(data.threshold);
    const thrValid = Number.isFinite(thr);
    const high = Number(data.default_prediction) === 1;
    const pct = prob * 100;

    instrument.dataset.outcome = high ? "high" : "low";
    $("#verdictText").textContent = high ? "High risk" : "Low risk";
    $("#verdictNote").textContent = high
      ? "The estimated chance of default is at or above the decision threshold, so the model flags this application."
      : "The estimated chance of default is below the decision threshold, so the model does not flag this application.";

    if (thrValid) {
      const thrPct = thr * 100;
      placeThreshold(thrPct);
      $("#factThr").textContent = thrPct.toFixed(1) + "%";
      const gap = pct - thrPct;
      $("#factGap").textContent = (gap >= 0 ? "+" : "−") + Math.abs(gap).toFixed(1) + " points";
    } else {
      $("#factThr").textContent = "–";
      $("#factGap").textContent = "–";
    }
    $("#factLti").textContent = Math.round(payload.loan_percent_income * 100) + "%";

    showView("result");
  }

  async function runPrediction(payload) {
    if (busy) return;
    busy = true;
    lastPayload = payload;
    setBusy(true);
    delete instrument.dataset.outcome;
    setReadout("–", false);
    showView("loading");
    startLoadingCopy();
    setNeedleMode("scan");

    if (window.matchMedia("(max-width: 980px)").matches) {
      instrument.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }

    const started = performance.now();

    try {
      const res = await fetchWithTimeout(
        getApiBase() + "/predict",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify(payload),
        },
        CONFIG.REQUEST_TIMEOUT_MS
      );

      let body = null;
      try { body = await res.json(); } catch (_) { /* non-JSON body */ }

      if (!res.ok) throw new ApiError(describeApiProblem(res.status, body), res.status);

      const prob = Number(body && body.default_probability);
      if (!Number.isFinite(prob)) {
        throw new ApiError("The API replied, but the response had no default probability.", res.status);
      }

      setStatus("online", "API online");
      stopLoadingCopy();

      // Keep the scan visible for a moment so quick responses still feel deliberate.
      const elapsed = performance.now() - started;
      if (elapsed < 1000) await sleep(1000 - elapsed);

      $("#loadingTitle").textContent = "Reading the score";
      $("#loadingNote").textContent = "Almost there.";

      // Needle returns to zero, then rises to the result.
      setNeedleMode("rest");
      await sleep(reduceMotion ? 0 : 450);

      const finalPct = clamp(prob * 100, 0, 100);
      setNeedleMode("settle", {
        finalPct,
        onSettled: () => {
          showResult(body, payload);
          busy = false;
          setBusy(false);
        },
      });
    } catch (err) {
      showError(err);
      busy = false;
      setBusy(false);
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return;
    const payload = buildPayload();
    if (payload) runPrediction(payload);
  });

  /* ---------------------------------------------------------
     Result panel actions
     --------------------------------------------------------- */
  function backToIdle() {
    stopLoadingCopy();
    delete instrument.dataset.outcome;
    setReadout("–", false);
    showView("idle");
    setNeedleMode("idle");
  }

  $("#againBtn").addEventListener("click", () => {
    backToIdle();
    const first = form.elements.person_age;
    first.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    first.focus({ preventScroll: true });
  });

  $("#retryBtn").addEventListener("click", () => {
    if (busy) return;
    if (lastPayload) runPrediction(lastPayload);
    else backToIdle();
  });

  /* ---------------------------------------------------------
     Examples and reset
     --------------------------------------------------------- */
  function fillForm(v) {
    form.elements.person_age.value = v.person_age;
    form.elements.person_income.value = v.person_income;
    form.elements.person_home_ownership.value = v.person_home_ownership;
    form.elements.person_emp_length.value = v.person_emp_length;
    form.elements.loan_intent.value = v.loan_intent;
    form.elements.loan_grade.value = v.loan_grade;
    form.elements.loan_amnt.value = v.loan_amnt;
    form.elements.loan_int_rate.value = v.loan_int_rate;
    form.elements.cb_person_cred_hist_length.value = v.cb_person_cred_hist_length;
    defaultSwitch.checked = v.cb_person_default_on_file;
    defaultSwitch.dispatchEvent(new Event("change"));
    clearErrors();
    updateLti();
  }

  $("#lowSample").addEventListener("click", () => fillForm({
    person_age: 35, person_income: 85000, person_home_ownership: "MORTGAGE",
    person_emp_length: 8, loan_intent: "PERSONAL", loan_grade: "A",
    loan_amnt: 8000, loan_int_rate: 7.5, cb_person_cred_hist_length: 10,
    cb_person_default_on_file: false,
  }));

  $("#highSample").addEventListener("click", () => fillForm({
    person_age: 22, person_income: 28000, person_home_ownership: "RENT",
    person_emp_length: 1, loan_intent: "MEDICAL", loan_grade: "E",
    loan_amnt: 15000, loan_int_rate: 17.5, cb_person_cred_hist_length: 2,
    cb_person_default_on_file: true,
  }));

  $("#resetBtn").addEventListener("click", () => {
    form.reset();
    clearErrors();
    updateLti();
    defaultHint.textContent = "No default recorded";
    lastPayload = null;
    if (!busy) backToIdle();
  });

  /* ---------------------------------------------------------
     API settings dialog
     --------------------------------------------------------- */
  const dialog = $("#settingsDialog");
  const apiInput = $("#apiBaseInput");

  $("#settingsBtn").addEventListener("click", () => {
    apiInput.value = getApiBase();
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    apiInput.focus();
  });

  function closeDialog() {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  $("#settingsCancel").addEventListener("click", closeDialog);

  $("#settingsClear").addEventListener("click", () => {
    saveApiBase("");
    closeDialog();
    healthTries = 0;
    checkHealth();
  });

  $("#settingsSave").addEventListener("click", () => {
    let value = apiInput.value.trim().replace(/\/+$/, "");
    if (value && !/^https?:\/\//i.test(value)) value = "https://" + value;
    saveApiBase(value);
    closeDialog();
    healthTries = 0;
    checkHealth();
  });

  $("#settingsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    $("#settingsSave").click();
  });

  dialog.addEventListener("click", (e) => { if (e.target === dialog) closeDialog(); });

  /* ---------------------------------------------------------
     Init
     --------------------------------------------------------- */
  updateLti();
  showView("idle");
  setNeedleMode("idle");
  checkHealth();
})();
