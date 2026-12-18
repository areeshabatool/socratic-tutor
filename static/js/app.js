// Socratic Tutor frontend. No libraries, nothing loaded from outside the app. The only things
// kept between visits are the display preferences in Settings (theme, accent, text size,
// intro animation), which intro tour version was seen and whether to play it every time, the
// focus timer's settings and today's stats, and the shuffled order of the motivational
// quotes (indices only).
// Accounts are optional: a logged-in student's progress numbers live on the server (the
// login cookie holds only the user id); guests save nothing. Chats are never saved.
// Model text is only ever rendered with textContent.
// Animations are CSS only (transform and opacity); this file just adds and removes classes,
// and skips them all under prefers-reduced-motion.
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var MSG_503 = "The tutor model is not reachable. Start Ollama with: ollama serve";
  var MSG_NET = "Can't reach the tutor server. Is the app still running?";

  var state = {
    audience: "senior",     // "junior" | "senior": mirrored on <body data-audience>
    mode: "socratic",
    language: "en",         // language chosen in the setup panel
    sessionLanguage: "en",  // language of the running session (used for read-aloud)
    sessionId: null,
    stage: 1,
    maxStage: 4,
    stageName: "",
    solved: false,
    busy: false
  };
  var revealTimer = null;
  // the logged-in student ({username, audience}) or null for a guest
  var account = { user: null, tab: "login", audience: "senior" };

  // ---------- audience labels (all set with textContent)
  var LABELS = {
    senior: {
      unit: { socratic: "Stage", memorize: "Step" },
      solved: "✓ Solved",
      setupTitle: "Set up your session",
      problemLabel: "Problem",
      materialLabel: "Study material",
      start: "Start",
      newSession: "New session",
      send: "Send",
      placeholder: "Type your answer or question… (Enter to send, Shift+Enter for a new line)",
      hint: { socratic: "Ask for a hint", memorize: "Explain it another way", teach: "" },
      hintMessage: { socratic: "Can I have a hint?", memorize: "Can you explain that another way?", teach: "" },
      teachSend: "Teach me",
      teachPlaceholder: "Type or say any topic or question… (Enter to start the lesson)",
      teachEmpty: "What would you like to learn? Type a topic below, or press 🎤 and say it.",
      teachLoading: "Getting your lesson ready…",
      teachTitle: "Teach me",
      thinking: "Thinking…",
      tutorName: "Tutor",
      emptySetup: "Choose a mode, fill in the setup and press Start to begin.",
      emptySocratic: "Tell the tutor what you've tried so far, or say where you're stuck.",
      emptyMemorize: "Say hi or ask a question to get your first explanation.",
      finalNudge: "Final check: give one clear answer, then check it in the original problem."
    },
    junior: {
      unit: { socratic: "Level", memorize: "Level" },
      solved: "🎉 You did it!",
      setupTitle: "What are we learning today?",
      problemLabel: "Your question",
      materialLabel: "What do you want to learn?",
      start: "Let's go!",
      newSession: "Start over",
      send: "Send",
      placeholder: "Type your idea here…",
      hint: { socratic: "Need a hint?", memorize: "Explain it again?", teach: "" },
      hintMessage: { socratic: "I need a hint, please.", memorize: "Can you explain it again in a simpler way?", teach: "" },
      teachSend: "Teach me!",
      teachPlaceholder: "What do you want to learn? Type it or press 🎤",
      teachEmpty: "Hi! I'm Professor Hoot. What shall we learn today? Type it below or press 🎤 and tell me! 🦉",
      teachLoading: "Professor Hoot is getting ready…",
      teachTitle: "Professor Hoot's class 🦉",
      thinking: "Hoot is thinking…",
      tutorName: "Hoot the owl",
      emptySetup: "Pick a mode, type your question and press \"Let's go!\" 🚀",
      emptySocratic: "Tell Hoot what you tried, or where you got stuck. Every idea counts!",
      emptyMemorize: "Say hi to Hoot to get your first explanation!",
      finalNudge: "You're close, try again!"
    }
  };

  function L() { return LABELS[state.audience] || LABELS.senior; }

  // ---------- read aloud (Web Speech API, on-device voices ONLY)
  // Only tutor replies from /api/chat, Visual Story captions from /api/visualize and Teach me
  // lessons from /api/lesson are ever spoken: all were checked by the server. The Tutor-only reveal panel is never spoken.
  // If no voice has localService === true, nothing is spoken and the controls stay hidden.
  var synth = ("speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function")
    ? window.speechSynthesis : null;
  var tts = { on: false, rate: 1, ready: false };

  function localVoices() {
    if (!synth) return [];
    return (synth.getVoices() || []).filter(function (v) { return v.localService === true; });
  }

  function voiceLang(v) { return (v.lang || "").toLowerCase().replace("_", "-"); }

  function pickVoice() {
    var local = localVoices();
    if (!local.length) return null;
    // Roman Urdu reads best with an Indian English voice; use one only if it is on-device.
    if (state.sessionLanguage === "roman_ur") {
      var enIn = local.filter(function (v) { return voiceLang(v) === "en-in"; })[0];
      if (enIn) return enIn;
    }
    var lang = (document.documentElement.lang || "en").toLowerCase();
    function match(v) { return voiceLang(v).indexOf(lang) === 0; }
    return local.filter(function (v) { return match(v) && v.default; })[0]
      || local.filter(match)[0] || local[0];
  }

  function stopSpeaking() {
    if (synth) synth.cancel();
  }

  // onDone (optional) runs once when the last part has been spoken (or speech was cancelled).
  // Returns true if anything was queued; false means nothing will be spoken.
  function speak(text, onDone) {
    if (!synth || !text || !tts.ready) return false;
    stopSpeaking();
    var voice = pickVoice();
    if (!voice) return false;  // never fall back to a possibly online voice
    // Speak sentence by sentence: some browsers cut off long utterances.
    var parts = (String(text).match(/[^.!?\n]+[.!?]*|[.!?]+/g) || [String(text)])
      .map(function (part) { return part.trim(); })
      .filter(function (part) { return part; });
    if (!parts.length) return false;
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      if (onDone) onDone();
    }
    parts.forEach(function (part, i) {
      var u = new SpeechSynthesisUtterance(part);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = tts.rate;
      if (i === parts.length - 1) { u.onend = finish; u.onerror = finish; }
      synth.speak(u);
    });
    return true;
  }

  function setTtsOn(on) {
    tts.on = on;
    $("tts-toggle").setAttribute("aria-pressed", on ? "true" : "false");
    if (!on) stopSpeaking();
  }

  // Voices can load after the page does, so this runs again on voiceschanged.
  // finalCheck: show the "No offline voice found" note (not before voices had a chance to load).
  function refreshVoices(finalCheck) {
    var ready = localVoices().length > 0;
    tts.ready = ready;
    $("tts-controls").hidden = !ready;
    document.body.classList.toggle("tts-ready", ready);
    if (ready) {
      $("tts-note").hidden = true;
    } else {
      if (tts.on) setTtsOn(false);
      stopSpeaking();
      if (finalCheck) $("tts-note").hidden = false;
    }
  }

  function initTts() {
    if (!synth) { $("tts-note").hidden = false; return; }  // controls stay hidden
    if (typeof synth.addEventListener === "function") {
      synth.addEventListener("voiceschanged", function () {
        refreshVoices((synth.getVoices() || []).length > 0);
      });
    }
    refreshVoices(false);
    setTimeout(function () { refreshVoices(true); }, 2000);
    $("tts-toggle").addEventListener("click", function () { setTtsOn(!tts.on); });
    $("tts-rate").addEventListener("input", function () {
      var r = parseFloat(this.value);
      tts.rate = isFinite(r) ? Math.min(1.2, Math.max(0.8, r)) : 1;
      $("tts-rate-value").textContent = tts.rate.toFixed(1) + "x";
    });
    window.addEventListener("pagehide", stopSpeaking);
  }

  // ---------- motion helpers
  var reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  function motionOK() { return !(reduceMotion && reduceMotion.matches); }

  // Restart a one-shot CSS animation class on an element.
  function replay(el, cls) {
    if (!el || !motionOK()) return;
    el.classList.remove(cls);
    void el.offsetWidth;  // reflow, so the animation runs again
    el.classList.add(cls);
  }

  // A quick cross-fade after switching mode, audience or theme.
  function crossFade() {
    for (var i = 0; i < arguments.length; i++) replay(arguments[i], "xfade");
  }

  // ---------- helpers
  // Every request that changes something sends JSON (the server refuses anything else).
  // When fetch itself fails (no connection, server down) the promise rejects with an Error
  // marked network: true; with options.timeout (ms) a slow answer is cancelled and the
  // Error is marked timeout: true. Every other problem (a bug in our own code) has neither
  // mark, so failText() never blames the connection for it.
  function api(method, path, body, options) {
    var opts = { method: method, headers: {} };
    if (body === undefined && method !== "GET") body = {};
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    var request = method + " " + String(path).split("?")[0];  // for error logs (no query)
    var wait = options && options.timeout, timedOut = false, timeoutId = null;
    if (wait && typeof AbortController === "function") {
      var ctrl = new AbortController();
      opts.signal = ctrl.signal;
      timeoutId = setTimeout(function () { timedOut = true; ctrl.abort(); }, wait);
    }
    function failed(cause) {
      clearTimeout(timeoutId);
      var err = new Error(timedOut ? request + " took longer than " + wait / 1000 + " s"
                                   : request + " could not reach the server");
      err.network = !timedOut;
      err.timeout = timedOut;
      err.request = request;
      err.cause = cause;
      throw err;
    }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function (cause) {
        if (timedOut) failed(cause);  // cancelled while the body was still arriving
        return {};
      }).then(function (data) {
        clearTimeout(timeoutId);
        return { ok: res.ok, status: res.status, data: data || {}, request: request };
      });
    }, failed);
  }

  // The text to show after a request's promise was rejected, and a console.error saying what
  // really happened (which section, which request, which status). "Can't reach the tutor
  // server" ONLY when fetch itself failed; anything else is our own bug, shown as fallback.
  var MSG_SECTION = "Something went wrong loading this section.";
  var MSG_ACTION = "Something went wrong. Please try again.";
  var MSG_SLOW = "The tutor server is taking too long to answer. Please try again in a moment.";
  function failText(where, err, fallback, res) {
    var parts = ["[tutor] " + where + " failed"];
    if (err && err.request) parts.push("request: " + err.request);
    else if (res && res.request) parts.push("request: " + res.request);
    if (res && res.status) parts.push("status: " + res.status);
    console.error(parts.join(" | "), err);
    if (err && err.timeout) return MSG_SLOW;
    if (err && err.network) return MSG_NET;
    return fallback || MSG_ACTION;
  }

  // Errors show as a toast at the top that hides itself after 6 seconds (or on a click).
  var bannerTimer = null;
  function showBanner(text) {
    var b = $("banner");
    clearTimeout(bannerTimer);
    b.textContent = text;
    b.classList.remove("out");
    b.hidden = true;
    void b.offsetWidth;  // reflow, so the slide-in runs again for a new error
    b.hidden = false;
    bannerTimer = setTimeout(hideBanner, 6000);
  }
  function hideBanner() {
    var b = $("banner");
    clearTimeout(bannerTimer);
    bannerTimer = null;
    if (b.hidden) return;
    if (!motionOK()) { b.hidden = true; return; }
    b.classList.add("out");
    bannerTimer = setTimeout(function () {
      b.hidden = true;
      b.classList.remove("out");
      bannerTimer = null;
    }, 200);
  }

  function errorText(res, fallback) {
    return (res.data && typeof res.data.error === "string" && res.data.error) || fallback;
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  // ---------- health
  function setStatus(kind, text) {
    var chip = $("status-chip");
    chip.className = "chip " + kind;
    chip.textContent = text;
  }
  function checkHealth() {
    api("GET", "/api/health").then(function (res) {
      var d = res.data;
      if (!res.ok) { setStatus("bad", "Ollama offline"); return; }
      $("demo-section").hidden = !d.mock_mode;  // "Load demo data" exists only in mock mode
      if (d.mock_mode) setStatus("warn", "Mock mode");
      else if (d.provider === "groq") setStatus("ok", "Online tutor ready");
      else if (d.ollama === "up") setStatus("ok", (d.model || "Model") + " ready");
      else setStatus("bad", "Ollama offline");
    }).catch(function (err) { failText("checkHealth", err); setStatus("bad", "Ollama offline"); });
  }

  // ---------- chat rendering
  function chatWindow() { return $("chat-window"); }

  function scrollToBottom() {
    var w = chatWindow();
    w.scrollTop = w.scrollHeight;
  }

  function addMessage(role, text, opts) {
    opts = opts || {};
    var empty = $("empty-state");
    if (empty) empty.remove();

    var wrap = document.createElement("div");
    wrap.className = "msg " + role + (opts.thinking ? " thinking" : "");

    if (role === "tutor") {
      // The owl mascot; shown by CSS for the junior audience only.
      var avatar = document.createElement("span");
      avatar.className = "avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = "🦉";
      wrap.appendChild(avatar);
    }

    var body = document.createElement("div");
    body.className = "msg-body";

    var bubble = document.createElement("div");
    bubble.className = "bubble";
    if (opts.thinking) {
      // Three bouncing dots; screen readers get the words instead.
      var said = document.createElement("span");
      said.className = "sr-only";
      said.textContent = text;
      var dots = document.createElement("span");
      dots.className = "dots";
      dots.setAttribute("aria-hidden", "true");
      for (var d = 0; d < 3; d++) dots.appendChild(document.createElement("span"));
      bubble.appendChild(said);
      bubble.appendChild(dots);
    } else {
      bubble.textContent = text;
    }

    var meta = document.createElement("div");
    meta.className = "meta";
    var who = document.createElement("span");
    who.textContent = role === "student" ? "You" : L().tutorName;
    meta.appendChild(who);
    if (opts.stageLabel) {
      var st = document.createElement("span");
      st.textContent = "· " + opts.stageLabel;
      meta.appendChild(st);
    }
    if (opts.blocked) {
      var tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "🛡 Answer guard";
      tag.title = "The tutor's reply gave away too much or was not in the chosen language, so a safe hint was shown instead.";
      meta.appendChild(tag);
    }
    if (opts.speakable && synth) {
      var speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "speak-btn";
      speakBtn.textContent = "🔊";
      speakBtn.title = "Read this reply aloud";
      speakBtn.setAttribute("aria-label", "Read this reply aloud");
      speakBtn.addEventListener("click", function () { speak(text); });
      meta.appendChild(speakBtn);
    }

    body.appendChild(meta);
    body.appendChild(bubble);
    wrap.appendChild(body);
    chatWindow().appendChild(wrap);
    scrollToBottom();
    return wrap;
  }

  function resetChat(text) {
    var w = chatWindow();
    clearChildren(w);
    var p = document.createElement("p");
    p.className = "empty";
    p.id = "empty-state";
    p.textContent = text || L().emptySetup;
    w.appendChild(p);
  }

  // A short line from the app itself (not the tutor), such as "Solved in 4:32 🎉".
  function addNote(text) {
    var note = document.createElement("p");
    note.className = "chat-note";
    note.setAttribute("role", "status");
    note.textContent = text;
    chatWindow().appendChild(note);
    scrollToBottom();
  }

  // ---------- stage badge (senior: "Stage 2 of 4" + bar; junior: "Level 2 of 4" + stars)
  function unitWord() { return L().unit[state.mode] || "Stage"; }

  // The step elements are kept between renders, so the CSS can fill the line smoothly to the
  // new stage and pulse the current one once. They are rebuilt only for a new length/audience.
  function renderBadge() {
    var text = $("stage-text");
    var stepper = $("stepper");
    var junior = state.audience === "junior";
    text.className = "";
    if (state.solved) {
      text.textContent = L().solved;
      text.className = "solved";
    } else {
      text.textContent = unitWord() + " " + state.stage + " of " + state.maxStage + " · " + state.stageName;
    }
    $("solved-check").hidden = !state.solved || junior;
    var key = state.maxStage + (junior ? "j" : "s");
    if (stepper.getAttribute("data-key") !== key) {
      clearChildren(stepper);
      for (var n = 0; n < state.maxStage; n++) {
        var star = document.createElement("span");
        if (junior) star.textContent = "⭐";
        stepper.appendChild(star);
      }
      stepper.setAttribute("data-key", key);
    }
    var steps = stepper.children;
    for (var i = 1; i <= steps.length; i++) {
      var status = state.solved || i < state.stage ? "done" : (i === state.stage ? "current" : "upcoming");
      steps[i - 1].className = "step " + status;
    }
    stepper.setAttribute("aria-label", state.solved ? "All " + unitWord().toLowerCase() + "s done"
      : unitWord() + " " + state.stage + " of " + state.maxStage);
  }

  // Solved for the first time: senior gets the drawn check (renderBadge); junior gets a short
  // confetti burst, a hopping owl and "You did it! 🎉". Everything is removed after 2 seconds.
  function celebrate() {
    if (state.audience !== "junior" || !motionOK()) return;
    var layer = document.createElement("div");
    layer.className = "celebrate";
    layer.setAttribute("aria-hidden", "true");
    for (var i = 0; i < 40; i++) {
      var piece = document.createElement("span");
      var angle = Math.random() * Math.PI * 2;
      var dist = 120 + Math.random() * 260;
      piece.className = "confetti-piece c" + (i % 4);
      piece.style.setProperty("--x", Math.round(Math.cos(angle) * dist) + "px");
      piece.style.setProperty("--y", Math.round(Math.sin(angle) * dist * 0.8 + 140) + "px");
      piece.style.setProperty("--r", Math.round(Math.random() * 720 - 360) + "deg");
      piece.style.setProperty("--d", Math.round(Math.random() * 200) + "ms");
      layer.appendChild(piece);
    }
    var msg = document.createElement("span");
    msg.className = "celebrate-msg";
    msg.textContent = "You did it! 🎉";
    layer.appendChild(msg);
    document.body.appendChild(layer);
    setTimeout(function () { layer.remove(); }, 2000);
    owlHop();
  }

  // The owl hops once: in the top bar and, in a chat, next to the latest tutor reply.
  function owlHop() {
    var marks = [document.querySelector(".brand-mark")];
    var avatars = chatWindow().querySelectorAll(".avatar");
    if (avatars.length) marks.push(avatars[avatars.length - 1]);
    marks.forEach(function (el) {
      replay(el, "hop");
      setTimeout(function () { el.classList.remove("hop"); }, 500);
    });
  }

  function setNudge(text) {
    var n = $("nudge");
    n.textContent = text || "";
    n.hidden = !text;
  }

  // ---------- audience
  function applyLabels() {
    var l = L();
    $("setup-title").textContent = l.setupTitle;
    $("problem-label").textContent = l.problemLabel;
    $("material-label").textContent = l.materialLabel;
    $("start-btn").textContent = l.start;
    $("new-session").textContent = l.newSession;
    var teach = state.mode === "teach";
    $("send-btn").textContent = teach ? l.teachSend : l.send;
    $("message").placeholder = teach ? l.teachPlaceholder : l.placeholder;
    $("hint-btn").textContent = l.hint[state.mode] || "";
    $("hint-btn").hidden = teach;
    var empty = $("empty-state");
    if (empty) {
      empty.textContent = !state.sessionId ? l.emptySetup
        : (state.mode === "socratic" ? l.emptySocratic : l.emptyMemorize);
    }
    if (state.sessionId && !teach) renderBadge();
    if (teach) renderTeacher();
  }

  function setAudience(audience) {
    state.audience = audience === "junior" ? "junior" : "senior";
    document.body.setAttribute("data-audience", state.audience);
    var buttons = $("audience-switch").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed",
        buttons[i].getAttribute("data-audience-choice") === state.audience ? "true" : "false");
    }
    applyLabels();
    timerAudienceChanged();
  }

  function focusSetup() {
    var box = state.mode === "teach" ? $("topic") : $("problem").offsetParent ? $("problem") : $("material");
    box.focus();
  }

  // Welcome card: choose the audience and open the tutor.
  function chooseAudience(audience) {
    setAudience(audience);
    hideJournal();
    $("progress").hidden = true;
    $("welcome").hidden = true;
    $("today-view").hidden = true;
    setViewSwitch("tutor");
    $("app-view").hidden = false;
    $("audience-switch").hidden = false;
    $("new-session").hidden = false;
    crossFade($("app-view"));
    if (state.audience === "junior") owlHop();  // Hoot says hello
    focusSetup();
  }

  // Header switch: a different audience always starts a new session.
  function switchAudience(audience) {
    if (audience === state.audience) return;
    setAudience(audience);
    resetSession(!!state.sessionId);
    crossFade(document.querySelector(".topbar"), $("main"));
  }

  // ---------- mode / session lifecycle
  function setComposerEnabled(on) {
    $("message").disabled = !on;
    $("send-btn").disabled = !on;
    $("hint-btn").disabled = !on;
    renderMic();
  }

  function hideReveal() {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    $("reveal-answer").textContent = "";
    $("reveal-answer").hidden = true;
    $("reveal-msg").hidden = true;
    $("pin").value = "";
  }

  function resetSession(clearInputs) {
    stopRecording(true);
    mic.used = false;
    setMicStatus("");
    stopwatchProblemEnded();
    closeStory();
    $("story-btn").hidden = true;
    resetLesson();
    stopSpeaking();
    state.sessionId = null;
    state.solved = false;
    state.stage = 1;
    state.busy = false;
    $("stepper").removeAttribute("data-key");  // the next session starts with a fresh bar
    resetChat();
    hideBanner();
    hideReveal();
    setNudge("");
    $("tutor-reveal").open = false;
    $("session-summary").hidden = true;
    $("setup-panel").hidden = false;
    $("setup-error").hidden = true;
    $("start-btn").disabled = false;
    if (clearInputs) {
      // problem and secret answer are cleared together, so a kept problem never loses its guard
      $("secret-answer").value = "";
      $("problem").value = "";
      $("material").value = "";
      $("topic").value = "";
    }
    updateSecretTip();
    $("message").value = "";
    setComposerEnabled(false);
  }

  // The tip sits inside the Socratic fields, so it only shows in Socratic mode.
  function updateSecretTip() {
    $("secret-tip").hidden = $("secret-answer").value.trim() !== "";
  }

  function setMode(mode) {
    state.mode = mode;
    var buttons = $("mode-select").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", buttons[i].getAttribute("data-mode") === mode ? "true" : "false");
    }
    $("socratic-fields").hidden = mode !== "socratic";
    $("memorize-fields").hidden = mode !== "memorize";
    $("teach-fields").hidden = mode !== "teach";
    $("tutor-reveal").hidden = mode !== "socratic";
    $("chat-window").hidden = mode === "teach";
    // After a session the secret field is already empty: clear the problem too.
    resetSession(!!state.sessionId);
    applyLabels();
  }

  function setLanguage(lang) {
    state.language = lang === "roman_ur" ? "roman_ur" : "en";
    var buttons = $("language-select").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed",
        buttons[i].getAttribute("data-lang") === state.language ? "true" : "false");
    }
  }

  function startSession(evt) {
    evt.preventDefault();
    var errEl = $("setup-error");
    errEl.hidden = true;
    var body = { mode: state.mode, language: state.language, audience: state.audience };
    if (state.mode === "socratic") {
      body.problem = $("problem").value.trim();
      body.secret_answer = $("secret-answer").value.trim();
      if (!body.problem) { errEl.textContent = "Please type the problem first."; errEl.hidden = false; $("problem").focus(); return; }
    } else if (state.mode === "teach") {
      body.topic = $("topic").value.trim();  // optional: it can be typed or said afterwards
    } else {
      body.material = $("material").value.trim();
      if (!body.material) { errEl.textContent = "Please paste some study material first."; errEl.hidden = false; $("material").focus(); return; }
    }

    $("start-btn").disabled = true;
    api("POST", "/api/session", body).then(function (res) {
      if (!res.ok) {
        errEl.textContent = errorText(res, "Could not start the session.");
        errEl.hidden = false;
        return;
      }
      // The audience may have been switched while the request was on its way.
      if (body.audience !== state.audience) return;
      var d = res.data;
      $("secret-answer").value = "";
      updateSecretTip();
      hideBanner();
      setNudge("");
      state.sessionId = d.session_id;
      state.sessionLanguage = d.language === "roman_ur" ? "roman_ur" : "en";
      state.stage = d.stage;
      state.maxStage = d.max_stage;
      state.stageName = d.stage_name;
      state.solved = false;

      var chip = $("guard-chip");
      chip.hidden = state.mode !== "socratic";
      chip.className = "chip guard" + (d.guard_active ? "" : " off");
      chip.textContent = d.guard_active
        ? (d.guard_auto ? "🔒 Answer guard on (auto)" : "🔒 Answer guard on")
        : "🔓 No secret answer: guard off";
      $("setup-panel").hidden = true;
      $("session-summary").hidden = false;
      if (state.mode === "teach") {
        $("session-summary").hidden = true;  // no stages in a lesson
        openTeachView(body.topic);
        return;
      }
      var source = state.mode === "socratic" ? body.problem : body.material;
      $("summary-line").textContent = (state.mode === "socratic" ? "Problem: " : "Material: ")
        + (source.length > 160 ? source.slice(0, 160) + "…" : source);
      renderBadge();

      resetChat(state.mode === "socratic" ? L().emptySocratic : L().emptyMemorize);
      if (state.mode === "socratic") stopwatchProblemStarted(d.session_id);
      setComposerEnabled(true);
      $("message").focus();
    }).catch(function (err) {
      errEl.textContent = failText("startSession", err);
      errEl.hidden = false;
    }).then(function () {
      $("start-btn").disabled = false;
    });
  }

  // ---------- voice input
  // Recorded in the browser and turned into text by local Whisper on this laptop
  // (/api/transcribe): the student's voice never goes to an online speech service.
  // The text goes into the message box for the student to check; it is never sent by itself.
  // The planner's 🎤 buttons (logged-in students) work the same way: the words go into the
  // planner's text box, never sent by themselves.
  var MIC_MAX_MS = 30000;
  var MIC_TARGETS = {
    chat: { btn: "mic-btn", input: "message" },
    plan: { btn: "plan-mic", input: "plan-text" },
    wizard: { btn: "wiz-mic", input: "wiz-text" },
    exam: { btn: "exam-mic", input: "exam-text" }
  };
  var MIC_MAX_BYTES = 5 * 1024 * 1024;
  var mic = {
    recorder: null, stream: null, chunks: [], sid: null,
    target: "chat",  // which box gets the words: a key of MIC_TARGETS
    audioCtx: null, analyser: null, samples: null,
    timer: null, startedAt: 0,
    cancelled: false,
    busy: false,   // asking for permission or transcribing
    used: false    // the text in the box came from the mic: read the reply aloud
  };

  function micSupported() {
    return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function"
      && typeof window.MediaRecorder === "function");
  }
  function micRecording() { return !!mic.recorder; }
  function micClock(ms) {
    var secs = Math.min(MIC_MAX_MS / 1000, Math.floor(ms / 1000));
    return Math.floor(secs / 60) + ":" + pad2(secs % 60);
  }
  function setMicStatus(text) {
    if (mic.target === "exam") { plannerMsg("exam-msg", text, true); return; }
    if (mic.target !== "chat") { plannerMsg("plan-msg", text, true); return; }
    $("mic-status").textContent = text;
    $("mic-status").hidden = !text;
  }
  function micSay(text) { $("mic-live").textContent = text; }

  var MIC_LABELS = { chat: "Speak your answer", plan: "Speak your tasks", wizard: "Speak your answer",
                     exam: "Speak your exams" };

  function renderMic() {
    Object.keys(MIC_TARGETS).forEach(function (key) {
      var btn = $(MIC_TARGETS[key].btn);
      var recording = micRecording() && mic.target === key;
      btn.classList.toggle("recording", recording);
      btn.setAttribute("aria-pressed", recording ? "true" : "false");
      btn.setAttribute("aria-label", recording ? "Stop recording" : MIC_LABELS[key]);
      // a running recording can always be stopped; only one recording at a time
      var other = (micRecording() || mic.busy) && mic.target !== key;
      btn.disabled = !recording && (other || mic.busy || (key === "chat"
        ? (!state.sessionId || state.busy) : !account.user));
    });
  }

  function micErrorText(err) {
    var name = err && err.name;
    if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
      return "Microphone permission was denied. Allow the microphone for this page in your browser's site settings, then try again.";
    }
    if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
      return "No microphone was found. Plug one in or switch it on, then try again.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "The microphone is busy in another app. Close that app, then try again.";
    }
    return "Couldn't start the microphone. Please type your answer instead.";
  }

  // Voice level: an AnalyserNode read every 80 ms, only while recording (no animation loop).
  function startLevelMeter(stream) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !motionOK()) return;
    try {
      mic.audioCtx = new Ctx();
      mic.analyser = mic.audioCtx.createAnalyser();
      mic.analyser.fftSize = 512;
      mic.samples = new Uint8Array(mic.analyser.fftSize);
      mic.audioCtx.createMediaStreamSource(stream).connect(mic.analyser);
    } catch (e) {
      mic.analyser = null;
    }
  }

  function showLevel() {
    if (!mic.analyser || mic.target !== "chat") return;
    mic.analyser.getByteTimeDomainData(mic.samples);
    var sum = 0;
    for (var i = 0; i < mic.samples.length; i++) {
      var v = (mic.samples[i] - 128) / 128;
      sum += v * v;
    }
    var level = Math.min(1, Math.sqrt(sum / mic.samples.length) * 5);
    $("mic-ring").style.transform = "scale(" + (1 + level * 0.5).toFixed(3) + ")";
  }

  function tickMic() {
    var elapsed = Date.now() - mic.startedAt;
    setMicStatus("● Recording " + micClock(elapsed) + " / " + micClock(MIC_MAX_MS)
      + " · press 🎤 to stop, Esc to cancel");
    showLevel();
    if (elapsed >= MIC_MAX_MS) stopRecording(false);  // stops by itself at 30 seconds
  }

  function startRecording(target) {
    target = target || "chat";
    if (mic.busy || micRecording()) return;
    if (target === "chat" ? (!state.sessionId || state.busy) : !account.user) return;
    if (!micSupported()) {
      showBanner("Voice input doesn't work in this browser. Please type your answer.");
      return;
    }
    stopSpeaking();
    mic.target = target;
    mic.busy = true;
    renderMic();
    var sid = target === "chat" ? state.sessionId : null;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      mic.busy = false;
      if (target === "chat" ? sid !== state.sessionId : !account.user) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        renderMic();
        return;
      }
      var recorder;
      try {
        recorder = new MediaRecorder(stream);
      } catch (e) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        showBanner("Couldn't start recording in this browser. Please type your answer.");
        renderMic();
        return;
      }
      mic.stream = stream;
      mic.recorder = recorder;
      mic.chunks = [];
      mic.sid = sid;
      mic.cancelled = false;
      recorder.ondataavailable = function (e) { if (e.data && e.data.size) mic.chunks.push(e.data); };
      recorder.onstop = onRecordingStop;
      recorder.start();
      mic.startedAt = Date.now();
      startLevelMeter(stream);
      mic.timer = setInterval(tickMic, 80);
      tickMic();
      renderMic();
      micSay("Recording. Press the microphone button again to stop, or Escape to cancel.");
    }).catch(function (err) {
      mic.busy = false;
      renderMic();
      showBanner(micErrorText(err));
    });
  }

  // cancel: throw the recording away (Esc, New session).
  function stopRecording(cancel) {
    if (!micRecording()) return;
    mic.cancelled = mic.cancelled || !!cancel;
    clearInterval(mic.timer);
    mic.timer = null;
    if (mic.recorder.state !== "inactive") mic.recorder.stop();  // fires onstop
    else onRecordingStop();
  }

  // Turn the microphone off and forget the recorder (the browser's mic light goes out).
  function releaseMic() {
    clearInterval(mic.timer);
    mic.timer = null;
    if (mic.stream) mic.stream.getTracks().forEach(function (t) { t.stop(); });
    if (mic.audioCtx) mic.audioCtx.close().catch(function () {});
    mic.stream = null;
    mic.recorder = null;
    mic.audioCtx = null;
    mic.analyser = null;
    mic.samples = null;
    $("mic-ring").style.transform = "";
    renderMic();
  }

  function onRecordingStop() {
    if (!mic.recorder) return;
    var type = mic.recorder.mimeType || "audio/webm";
    var blob = new Blob(mic.chunks, { type: type });
    var cancelled = mic.cancelled;
    var sid = mic.sid;
    var target = mic.target;
    mic.chunks = [];
    releaseMic();
    setMicStatus("");
    if (cancelled) { micSay("Recording cancelled."); return; }
    if (!blob.size) { showBanner("Nothing was recorded. Please try again."); return; }
    if (blob.size > MIC_MAX_BYTES) { showBanner("That recording is too large. Please keep it under 30 seconds."); return; }
    uploadRecording(blob, sid, target);
  }

  // Is the recording still wanted? (the chat session or the login may have changed)
  function micStillWanted(sid, target) {
    return target === "chat" ? sid === state.sessionId : !!account.user;
  }

  function uploadRecording(blob, sid, target) {
    mic.busy = true;
    renderMic();
    setMicStatus("Transcribing…");
    micSay("Transcribing…");
    var form = new FormData();
    if (target === "chat") {
      form.append("session_id", sid);
    } else {  // the planner: no tutor session, only the logged-in student
      form.append("purpose", "planner");
      form.append("language", target === "exam" ? examLanguage() : planLanguage());
    }
    form.append("audio", blob, /ogg/.test(blob.type) ? "voice.ogg" : /mp4/.test(blob.type) ? "voice.m4a" : "voice.webm");
    fetch("/api/transcribe", { method: "POST", body: form, headers: { "X-Tutor-Client": "1" } }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    }, function (cause) {
      var err = new Error("POST /api/transcribe could not reach the server");
      err.network = true;
      err.request = "POST /api/transcribe";
      err.cause = cause;
      throw err;
    }).then(function (res) {
      if (!micStillWanted(sid, target)) return;
      if (!res.ok) {
        if (target === "chat" && res.status === 404) showBanner("This session has expired. Press \"" + L().newSession + "\" to start again.");
        else showBanner(errorText(res, "Couldn't turn your voice into text. Please try again, or type your answer."));
        return;
      }
      var text = typeof res.data.text === "string" ? res.data.text.trim() : "";
      if (!text) { showBanner("I didn't catch any words. Please try again a little closer to the mic."); return; }
      if (target === "chat") putVoiceText(text);
      else putPlanText(MIC_TARGETS[target].input, text);
    }).catch(function (err) {
      if (micStillWanted(sid, target)) showBanner(failText("uploadRecording", err));
    }).then(function () {
      mic.busy = false;
      setMicStatus("");
      renderMic();
    });
  }

  // The words go into the message box, highlighted for a moment, for the student to check.
  var voiceFlashTimer = null;
  function putVoiceText(text) {
    var input = $("message");
    var before = input.value.trim();
    input.value = (before ? before + " " + text : text).slice(0, 2000);
    mic.used = true;
    input.classList.add("voice-filled");
    clearTimeout(voiceFlashTimer);
    voiceFlashTimer = setTimeout(function () { input.classList.remove("voice-filled"); }, 1600);
    if (!input.disabled) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    micSay("Your words are in the message box. Check them, then press Send.");
  }

  // The planner's words go into its own box, highlighted, for the student to check.
  function putPlanText(id, text) {
    var input = $(id);
    var before = input.value.trim();
    input.value = (before ? before + " " + text : text).slice(0, Number(input.maxLength) || 300);
    input.classList.add("voice-filled");
    clearTimeout(voiceFlashTimer);
    voiceFlashTimer = setTimeout(function () { input.classList.remove("voice-filled"); }, 1600);
    if (!input.disabled && !input.closest("[hidden]")) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    micSay("Your words are in the box. Check them, then carry on.");
  }

  function toggleRecording(target) {
    if (micRecording()) stopRecording(false);
    else startRecording(target);
  }

  function initMic() {
    Object.keys(MIC_TARGETS).forEach(function (key) {
      var btn = $(MIC_TARGETS[key].btn);
      btn.hidden = !micSupported();
      btn.addEventListener("click", function () { toggleRecording(key); });
    });
    window.addEventListener("pagehide", function () { stopRecording(true); });
  }

  // ---------- sending
  function sendMessage(evt, preset) {
    if (evt) evt.preventDefault();
    var input = $("message");
    var typed = input.value;
    var text = (preset || typed).trim();
    if (!text || state.busy || !state.sessionId) return;
    if (state.mode === "teach") { teachFromComposer(text); return; }

    stopSpeaking();
    state.busy = true;
    setComposerEnabled(false);
    addMessage("student", text);
    if (!preset) input.value = "";
    var thinking = addMessage("tutor", L().thinking, { thinking: true });
    var sid = state.sessionId;

    api("POST", "/api/chat", { session_id: sid, message: text }).then(function (res) {
      thinking.remove();
      if (sid !== state.sessionId) return;
      if (!res.ok) {
        if (res.status === 503) {
          showBanner(errorText(res, MSG_503));
        } else if (res.status === 404) {
          showBanner("This session has expired. Press \"" + L().newSession + "\" to start again.");
        } else {
          showBanner(errorText(res, "Something went wrong. Please try again."));
        }
        if (!preset) input.value = text;
        return;
      }
      hideBanner();
      var d = res.data;
      state.stage = d.stage;
      state.maxStage = d.max_stage;
      state.stageName = d.stage_name;
      var newlySolved = !state.solved && !!d.solved;
      state.solved = state.solved || !!d.solved;  // once solved, stays solved
      var reply = typeof d.reply === "string" ? d.reply : "";
      addMessage("tutor", reply, {
        blocked: !!d.blocked,
        stageLabel: d.stage_name,
        speakable: true
      });
      renderBadge();
      if (newlySolved) {
        celebrate();
        stopwatchProblemSolved(sid);
      }
      // An answer at the last stage that was not confirmed: encourage another go.
      setNudge(state.mode === "socratic" && !state.solved && d.stage === d.max_stage
        ? L().finalNudge : "");
      // Visual Story becomes available once step 1 (the plain-language breakdown) is done.
      if (state.mode === "memorize") $("story-btn").hidden = false;
      // The student spoke: answer out loud too (only if an on-device voice is available).
      var voiced = !preset && mic.used;
      if (!preset) mic.used = false;
      if (tts.on || voiced) speak(reply);
    }).catch(function (err) {
      thinking.remove();
      if (sid !== state.sessionId) return;
      showBanner(failText("sendMessage", err));
      if (!preset) input.value = text;
    }).then(function () {
      if (sid !== state.sessionId) return;
      state.busy = false;
      setComposerEnabled(true);
      input.focus();
      scrollToBottom();
    });
  }

  function askForHint() {
    sendMessage(null, L().hintMessage[state.mode]);
  }

  function onKeyDown(evt) {
    if (evt.key === "Enter" && !evt.shiftKey && !evt.isComposing) {
      evt.preventDefault();
      sendMessage();
    }
  }

  // ---------- Teach me (an animated lesson)
  // The lesson comes from /api/lesson, already checked by the server (its JSON shape, Urdu
  // script, arithmetic and, for a homework problem, that its answer never appears). It is
  // built with createElement + textContent only and never saved. The teacher's moves are CSS
  // classes and a data-pose attribute; under prefers-reduced-motion the teacher stays still
  // while the spoken words, captions and board work exactly the same.
  // Lip-sync: the mouth moves on each speechSynthesis utterance.onboundary word event. If a
  // voice sends no word events (or there is no sound), a simple timer moves the captions on.
  var LESSON_WORD_MS = 380;            // timed captions: one word per 380 ms at 1.0x
  var LESSON_BOUNDARY_WAIT_MS = 900;   // no word event by then: use the timed captions
  var LESSON_SCENE_GAP_MS = 1200;      // a short pause between scenes while playing
  var LESSON_LETTERS = "ABCD";
  var lesson = {
    data: null, topic: "", index: 0, playing: true, sound: true, rate: 1,
    token: 0, timers: [], words: [], wordAt: -1, shown: 0, sceneDone: false,
    loading: false, quiz: null, missed: []
  };

  function teachKeysActive() {
    return state.mode === "teach" && !$("app-view").hidden && !$("teach-view").hidden;
  }

  function teacherEl() { return $("teacher-character"); }
  function setPose(pose) { teacherEl().setAttribute("data-pose", pose); }

  // Restart a one-shot animation class on an SVG part (no offsetWidth on SVG elements).
  function restartClass(el, cls) {
    if (!el || !motionOK()) return;
    el.classList.remove(cls);
    void el.getBoundingClientRect();
    el.classList.add(cls);
  }

  function moveMouth() {
    var mouths = teacherEl().querySelectorAll(".t-mouth");
    for (var i = 0; i < mouths.length; i++) restartClass(mouths[i], "say");
  }

  function teacherJump() {
    restartClass(teacherEl(), "jump");
    setTimeout(function () { teacherEl().classList.remove("jump"); }, 800);
  }

  function lessonLater(fn, ms) {
    lesson.timers.push(setTimeout(fn, ms));
  }

  // Stop talking: speech and word timers end, and the token makes late speech events harmless.
  function hushLesson() {
    lesson.token++;
    lesson.timers.forEach(clearTimeout);
    lesson.timers = [];
    stopSpeaking();
    teacherEl().classList.remove("speaking");
  }

  function setPlaying(on) {
    lesson.playing = on;
    $("lesson-play").textContent = on ? "⏸ Pause" : "▶ Play";
    $("lesson-play").setAttribute("aria-label", (on ? "Pause" : "Play") + " (Space)");
  }

  function boardMessage(title, text, emoji) {
    $("board-title").textContent = title || "";
    $("board-emoji").textContent = emoji || "";
    var list = $("board-points");
    clearChildren(list);
    list.hidden = false;
    if (text) {
      var li = document.createElement("li");
      li.className = "board-point board-note";
      li.textContent = text;
      list.appendChild(li);
    }
    $("lesson-quiz").hidden = true;
    $("quiz-end").hidden = true;
    clearChildren($("lesson-caption"));
    lesson.words = [];
    lesson.wordAt = -1;
  }

  // The welcome board, before the first lesson.
  function renderTeacher() {
    if (lesson.data || lesson.loading) return;
    boardMessage(L().teachTitle, L().teachEmpty, "");
    renderLessonBar();
  }

  function renderLessonBar() {
    var n = lesson.data ? lesson.data.scenes.length : 0;
    var pct = !n ? 0 : lesson.quiz ? 100 : Math.round((lesson.index + 1) / (n + 1) * 100);
    $("lesson-progress-bar").style.transform = "scaleX(" + (pct / 100) + ")";
    $("lesson-progress").setAttribute("aria-valuenow", String(pct));
    $("lesson-step").textContent = !n ? "" : lesson.quiz ? "Quiz" : "Scene " + (lesson.index + 1) + " of " + n;
    var off = !n || lesson.loading;
    $("lesson-prev").disabled = off || (!lesson.quiz && lesson.index === 0);
    $("lesson-next").disabled = off || !!lesson.quiz;
    $("lesson-play").disabled = off || !!lesson.quiz;
    $("lesson-replay").disabled = off || !!lesson.quiz;
    $("quiz-start").disabled = off || !!lesson.quiz;
    var follow = $("lesson-followups").querySelectorAll("button");
    for (var i = 0; i < follow.length; i++) follow[i].disabled = off || !!lesson.quiz;
  }

  // ----- captions: one span per word, the spoken one highlighted
  function buildCaption(text) {
    var cap = $("lesson-caption");
    clearChildren(cap);
    lesson.words = [];
    lesson.wordAt = -1;
    var re = /\S+/g, m;
    while ((m = re.exec(text))) {
      var span = document.createElement("span");
      span.className = "cap-word";
      span.textContent = m[0];
      cap.appendChild(span);
      cap.appendChild(document.createTextNode(" "));
      lesson.words.push({ start: m.index, el: span });
    }
  }

  function wordIndexAt(charIndex) {
    var w = lesson.words, i = 0;
    while (i + 1 < w.length && w[i + 1].start <= charIndex) i++;
    return i;
  }

  function markWord(i) {
    if (i < 0 || i >= lesson.words.length || i === lesson.wordAt) return;
    if (lesson.wordAt >= 0) lesson.words[lesson.wordAt].el.classList.remove("now");
    lesson.wordAt = i;
    lesson.words[i].el.classList.add("now");
    moveMouth();
    // Point k of n appears once the teacher is k/n of the way through the narration.
    var n = $("board-points").children.length;
    showPoints(1 + Math.floor((i + 1) * n / lesson.words.length), true);
  }

  function showPoints(count, point) {
    var points = $("board-points").children;
    var grew = false;
    for (var i = lesson.shown; i < Math.min(count, points.length); i++) {
      points[i].hidden = false;
      grew = true;
    }
    lesson.shown = Math.max(lesson.shown, Math.min(count, points.length));
    if (grew && point) {
      setPose("point");  // the teacher points at the new line on the board
      lessonLater(function () {
        if (teacherEl().getAttribute("data-pose") === "point") setPose("talk");
      }, 1200);
    }
  }

  // ----- scenes
  function showLessonScene(i, play) {
    if (!lesson.data) return;
    var scenes = lesson.data.scenes;
    i = Math.max(0, Math.min(scenes.length - 1, i));
    hushLesson();
    lesson.quiz = null;
    lesson.index = i;
    lesson.sceneDone = false;
    var scene = scenes[i];
    $("lesson-quiz").hidden = true;
    $("quiz-end").hidden = true;
    $("board-title").textContent = scene.title;
    $("board-emoji").textContent = scene.emoji || "";
    var list = $("board-points");
    clearChildren(list);
    list.hidden = false;
    scene.board.forEach(function (text) {
      var li = document.createElement("li");
      li.className = "board-point";
      li.textContent = text;
      li.hidden = true;
      list.appendChild(li);
    });
    lesson.shown = 0;
    buildCaption(scene.narration);
    replay($("lesson-board"), "board-in");
    if (play !== undefined) setPlaying(play);
    renderLessonBar();
    if (lesson.playing) {
      narrate(0);
    } else {
      showPoints(scene.board.length, false);
      setPose("idle");
    }
  }

  function narrate(fromWord) {
    if (!lesson.data || !lesson.words.length) return;
    hushLesson();
    var token = lesson.token;
    fromWord = Math.max(0, Math.min(lesson.words.length - 1, fromWord));
    var narration = lesson.data.scenes[lesson.index].narration;
    var base = lesson.words[fromWord].start;
    setPose("talk");
    teacherEl().classList.add("speaking");
    lesson.wordAt = -1;
    var cap = $("lesson-caption").querySelectorAll(".now");
    for (var c = 0; c < cap.length; c++) cap[c].classList.remove("now");
    markWord(fromWord);
    showPoints(1, true);
    if (!(lesson.sound && speakLesson(narration.slice(base), base, token))) {
      walkWords(fromWord + 1, token, true);  // no sound: the captions move on a timer
    }
  }

  function wordDelay(i) {
    var before = lesson.words[i - 1];
    var pause = before && /[.!?;:]$/.test(before.el.textContent) ? 250 : 0;
    return (LESSON_WORD_MS + pause) / lesson.rate;
  }

  // Timed captions. ends: nothing is being spoken, so this walker also ends the scene.
  function walkWords(i, token, ends) {
    if (token !== lesson.token) return;
    if (i >= lesson.words.length) {
      if (ends) lessonLater(function () { sceneDone(token); }, 500 / lesson.rate);
      return;
    }
    lessonLater(function () {
      if (token !== lesson.token) return;
      markWord(i);
      walkWords(i + 1, token, ends);
    }, wordDelay(i));
  }

  // Speak with an on-device voice (same rule as read-aloud: never an online voice). Each
  // sentence is one utterance (some browsers cut long ones off); word events move the mouth
  // and the captions. Returns false if nothing will be spoken.
  function speakLesson(text, base, token) {
    if (!synth || !tts.ready) return false;
    var voice = pickVoice();
    if (!voice) return false;
    stopSpeaking();
    var parts = [], re = /[^.!?\n]+[.!?]*|[.!?]+/g, m;
    while ((m = re.exec(text))) if (m[0].trim()) parts.push({ text: m[0], at: m.index });
    if (!parts.length) return false;
    var heard = false, timed = false;
    function useTimer() {
      if (token !== lesson.token || heard || timed) return;
      timed = true;  // this voice sends no word events: move the captions on a timer
      walkWords(lesson.wordAt + 1, token, false);
    }
    parts.forEach(function (part, i) {
      var u = new SpeechSynthesisUtterance(part.text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = lesson.rate;
      u.onboundary = function (e) {
        if (token !== lesson.token || timed) return;
        if (e.name && e.name !== "word") return;
        heard = true;
        markWord(wordIndexAt(base + part.at + (e.charIndex || 0)));
      };
      if (i === 0) u.onstart = function () { lessonLater(useTimer, LESSON_BOUNDARY_WAIT_MS); };
      if (i === parts.length - 1) {
        u.onend = function () { sceneDone(token); };
        u.onerror = u.onend;
      }
      synth.speak(u);
    });
    lessonLater(useTimer, LESSON_BOUNDARY_WAIT_MS + 2000);  // in case onstart never fires
    // Some browsers never report the end of speech: don't let the lesson hang.
    lessonLater(function () { sceneDone(token); },
      lesson.words.length * LESSON_WORD_MS * 2.5 / lesson.rate + 8000);
    return true;
  }

  function sceneDone(token) {
    if (token !== lesson.token || !lesson.data || lesson.quiz) return;
    hushLesson();
    if (lesson.wordAt >= 0) lesson.words[lesson.wordAt].el.classList.remove("now");
    lesson.wordAt = -1;
    lesson.sceneDone = true;
    showPoints(Infinity, false);
    setPose("idle");
    if (!lesson.playing) return;
    var next = lesson.token;
    lessonLater(function () {
      if (next !== lesson.token || !lesson.playing) return;
      advanceLesson();
    }, LESSON_SCENE_GAP_MS);
  }

  function advanceLesson() {
    if (!lesson.data || lesson.quiz) return;
    if (lesson.index < lesson.data.scenes.length - 1) showLessonScene(lesson.index + 1);
    else startQuiz();
  }

  function prevLesson() {
    if (!lesson.data || lesson.loading) return;
    if (lesson.quiz) showLessonScene(lesson.data.scenes.length - 1);
    else if (lesson.index > 0) showLessonScene(lesson.index - 1);
  }

  function toggleLessonPlay() {
    if (!lesson.data || lesson.loading || lesson.quiz) return;
    if (lesson.playing) {
      hushLesson();
      setPlaying(false);
      setPose("idle");
      return;
    }
    setPlaying(true);
    if (lesson.sceneDone) advanceLesson();
    else narrate(lesson.wordAt >= 0 ? lesson.wordAt : 0);
  }

  function pauseLesson() {
    if (!lesson.data || lesson.quiz) { hushLesson(); return; }
    if (lesson.playing) toggleLessonPlay();
  }

  // A new speed or sound setting takes effect from the word being spoken.
  function restartNarration() {
    if (lesson.data && lesson.playing && !lesson.quiz && !lesson.loading && !lesson.sceneDone) {
      narrate(lesson.wordAt >= 0 ? lesson.wordAt : 0);
    }
  }

  function setLessonSound(on) {
    lesson.sound = on;
    $("lesson-sound").setAttribute("aria-pressed", on ? "true" : "false");
    $("lesson-sound").textContent = on ? "🔊 Sound on" : "🔇 Sound off";
    $("lesson-sound").title = on && !tts.ready ? "No on-device voice found: captions only" : "";
    if (!on) stopSpeaking();
    restartNarration();
  }

  // ----- the quiz: one question at a time, instant feedback, a score
  function startQuiz() {
    if (!lesson.data || !lesson.data.quiz.length || lesson.loading) return;
    hushLesson();
    setPose("idle");
    lesson.quiz = { i: 0, score: 0, missed: [], answered: false };
    $("board-points").hidden = true;
    clearChildren($("lesson-caption"));
    lesson.words = [];
    lesson.wordAt = -1;
    $("board-title").textContent = state.audience === "junior" ? "Quiz time! 🌟" : "Check your understanding";
    $("board-emoji").textContent = "✏️";
    $("quiz-end").hidden = true;
    $("lesson-quiz").hidden = false;
    renderLessonBar();
    showQuestion();
  }

  function showQuestion() {
    var quiz = lesson.quiz;
    var q = lesson.data.quiz[quiz.i];
    quiz.answered = false;
    $("quiz-count").textContent = "Question " + (quiz.i + 1) + " of " + lesson.data.quiz.length;
    $("quiz-question").textContent = q.question;
    var box = $("quiz-options");
    clearChildren(box);
    q.options.forEach(function (text, k) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "quiz-option";
      var letter = document.createElement("span");
      letter.className = "quiz-letter";
      letter.setAttribute("aria-hidden", "true");
      letter.textContent = LESSON_LETTERS.charAt(k);
      var label = document.createElement("span");
      label.textContent = text;
      b.appendChild(letter);
      b.appendChild(label);
      b.addEventListener("click", function () { answerQuestion(k); });
      box.appendChild(b);
    });
    $("quiz-feedback").textContent = "";
    $("quiz-feedback").className = "quiz-feedback";
    $("quiz-next").hidden = true;
    replay($("lesson-quiz"), "board-in");
    if (box.firstChild) box.firstChild.focus();
  }

  function answerQuestion(k) {
    var quiz = lesson.quiz;
    if (!quiz || quiz.answered) return;
    quiz.answered = true;
    var q = lesson.data.quiz[quiz.i];
    var right = k === q.answer;
    var buttons = $("quiz-options").children;
    for (var j = 0; j < buttons.length; j++) {
      buttons[j].disabled = true;
      if (j === q.answer || j === k) {
        buttons[j].classList.add(j === q.answer ? "correct" : "wrong");
        var mark = document.createElement("span");
        mark.className = "quiz-mark";
        mark.textContent = j === q.answer ? " ✓ right answer" : " ✗ your answer";
        buttons[j].appendChild(mark);
      }
    }
    var junior = state.audience === "junior";
    var fb = $("quiz-feedback");
    if (right) {
      quiz.score++;
      fb.textContent = (junior ? "Yes! Great job! 🎉 " : "Correct! ") + q.explanation;
      fb.className = "quiz-feedback ok";
      teacherJump();
    } else {
      quiz.missed.push(quiz.i);
      fb.textContent = (junior ? "Good try! " : "Not quite. ") + "The answer is "
        + LESSON_LETTERS.charAt(q.answer) + ": " + q.options[q.answer] + ". " + q.explanation;
      fb.className = "quiz-feedback bad";
    }
    var last = quiz.i >= lesson.data.quiz.length - 1;
    $("quiz-next").textContent = last ? "See my score ▶" : "Next question ▶";
    $("quiz-next").hidden = false;
    $("quiz-next").focus();
    if (lesson.sound) speak(fb.textContent);
  }

  function nextQuestion() {
    var quiz = lesson.quiz;
    if (!quiz || !quiz.answered) return;
    stopSpeaking();
    if (quiz.i < lesson.data.quiz.length - 1) {
      quiz.i++;
      showQuestion();
    } else {
      finishQuiz();
    }
  }

  function finishQuiz() {
    var quiz = lesson.quiz, total = lesson.data.quiz.length;
    var junior = state.audience === "junior";
    $("lesson-quiz").hidden = true;
    $("quiz-end").hidden = false;
    var text = "You got " + quiz.score + " of " + total + "!";
    if (quiz.score === total) {
      text += junior ? " Perfect! You're a star! ⭐" : " A perfect score.";
      teacherJump();
    } else {
      text += junior ? " Great try! Let's learn the tricky ones again."
        : " Press \"Teach me again\" to go over the ideas you missed.";
    }
    $("quiz-score").textContent = text;
    lesson.missed = quiz.missed.slice();
    $("teach-again").hidden = !lesson.missed.length;
    replay($("quiz-end"), "board-in");
    ($("teach-again").hidden ? $("lesson-restart") : $("teach-again")).focus();
    if (lesson.sound) speak(text);
  }

  // ----- asking for a lesson
  function lessonFailed(res) {
    if (res.status === 404) showBanner("This session has expired. Press \"" + L().newSession + "\" to start again.");
    else showBanner(errorText(res, res.status === 503 ? MSG_503 : "Something went wrong. Please try again."));
  }

  function validLesson(d) {
    return Array.isArray(d.scenes) && d.scenes.length > 0 && Array.isArray(d.quiz)
      && d.scenes.every(function (s) {
        return s && typeof s.title === "string" && typeof s.narration === "string" && Array.isArray(s.board);
      });
  }

  function lessonBusy(on) {
    lesson.loading = on;
    state.busy = on;
    setComposerEnabled(!on);
    renderLessonBar();
  }

  function requestLesson(topic, missed) {
    if (!topic || lesson.loading || !state.sessionId || state.mode !== "teach") return;
    var sid = state.sessionId;
    var before = lesson.data;
    hushLesson();
    lesson.quiz = null;
    lessonBusy(true);
    setPose("think");
    boardMessage(L().teachLoading, "", "");
    $("lesson-homework").hidden = true;
    var body = { session_id: sid, topic: topic };
    if (missed && missed.length) body.missed = missed;
    api("POST", "/api/lesson", body).then(function (res) {
      if (sid !== state.sessionId) return;
      var d = res.data;
      if (!res.ok || (!d.refused && !validLesson(d))) {
        setPose("idle");
        lessonFailed(res.ok ? { status: 502, data: {} } : res);
        if (!$("message").value) $("message").value = topic;
        lesson.loading = false;
        if (before) showLessonScene(lesson.index, false);
        else renderTeacher();
        return;
      }
      lesson.loading = false;
      if (d.refused) {
        lesson.data = null;
        lesson.topic = "";
        setPose("idle");
        boardMessage(state.audience === "junior" ? "Let's pick another topic 🦉" : "Let's choose another topic",
          d.message, "💬");
        buildCaption(d.message);
        if (lesson.sound) speak(d.message);
        return;
      }
      lesson.data = { scenes: d.scenes, quiz: d.quiz };
      lesson.topic = d.topic || topic;
      lesson.missed = [];
      $("lesson-homework").hidden = !d.homework;
      showLessonScene(0, true);
      $("lesson-play").focus();  // so Space and the arrow keys work straight away
    }).catch(function (err) {
      if (sid !== state.sessionId) return;
      setPose("idle");
      showBanner(failText("requestLesson", err));
      lesson.loading = false;
      if (before) showLessonScene(lesson.index, false);
      else renderTeacher();
    }).then(function () {
      if (sid === state.sessionId) lessonBusy(false);
    });
  }

  function teachFromComposer(text) {
    if (text.length > 300) {
      showBanner("Please keep the topic or question under 300 characters.");
      return;
    }
    $("message").value = "";
    mic.used = false;
    requestLesson(text, null);
  }

  // "Explain it differently", "Give me another example", "Why does this work?"
  function askFollowup(kind) {
    if (!lesson.data || lesson.loading || lesson.quiz || !state.sessionId) return;
    var sid = state.sessionId, index = lesson.index, data = lesson.data;
    hushLesson();
    lessonBusy(true);
    setPose("think");
    $("lesson-step").textContent = L().teachLoading;
    api("POST", "/api/lesson/followup", { session_id: sid, scene: index, kind: kind }).then(function (res) {
      if (sid !== state.sessionId || data !== lesson.data) return;
      var scene = res.data.scene;
      if (!res.ok || !scene || typeof scene.narration !== "string" || !Array.isArray(scene.board)) {
        setPose("idle");
        lessonFailed(res.ok ? { status: 502, data: {} } : res);
        renderLessonBar();
        return;
      }
      data.scenes[index] = scene;
      showLessonScene(index, true);
    }).catch(function (err) {
      if (sid !== state.sessionId) return;
      setPose("idle");
      showBanner(failText("askFollowup", err));
    }).then(function () {
      if (sid === state.sessionId) lessonBusy(false);
    });
  }

  // Homework: open Socratic Hints with the student's own problem.
  function solveMine() {
    var topic = lesson.topic;
    if (!topic) return;
    setMode("socratic");
    $("problem").value = topic;
    startSession({ preventDefault: function () {} });
  }

  function openTeachView(topic) {
    $("teach-view").hidden = false;
    setPlaying(true);
    renderTeacher();
    setComposerEnabled(true);
    crossFade($("teach-view"));
    if (topic) requestLesson(topic, null);
    else $("message").focus();
  }

  function resetLesson() {
    hushLesson();
    lesson.data = null;
    lesson.quiz = null;
    lesson.loading = false;
    lesson.topic = "";
    lesson.missed = [];
    lesson.index = 0;
    lesson.shown = 0;
    lesson.sceneDone = false;
    setPlaying(true);
    setPose("idle");
    boardMessage("", "", "");
    $("teach-view").hidden = true;
    $("lesson-homework").hidden = true;
    renderLessonBar();
  }

  function onLessonKey(evt) {
    if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.defaultPrevented) return;
    if (!teachKeysActive() || !lesson.data || isTextBox(evt.target)) return;
    if (settingsOpen() || accountOpen() || timerOpen()) return;
    if (evt.key === " " || evt.key === "Spacebar") {
      if (usesSpace(evt.target) || evt.repeat) return;
      evt.preventDefault();
      toggleLessonPlay();
    } else if (evt.key === "ArrowLeft" || evt.key === "ArrowRight") {
      if (evt.target && evt.target.closest && evt.target.closest("input, select, [role=group] .quiz-option")) return;
      evt.preventDefault();
      if (evt.key === "ArrowLeft") prevLesson();
      else if (!lesson.quiz) advanceLesson();
    }
  }

  function initLesson() {
    $("lesson-play").addEventListener("click", toggleLessonPlay);
    $("lesson-prev").addEventListener("click", prevLesson);
    $("lesson-next").addEventListener("click", advanceLesson);
    $("lesson-replay").addEventListener("click", function () {
      if (lesson.data) showLessonScene(lesson.index, true);
    });
    $("lesson-rate").addEventListener("input", function () {
      var r = parseFloat(this.value);
      lesson.rate = isFinite(r) ? Math.min(1.2, Math.max(0.8, r)) : 1;
      $("lesson-rate-value").textContent = lesson.rate.toFixed(1) + "x";
      restartNarration();
    });
    $("lesson-sound").addEventListener("click", function () { setLessonSound(!lesson.sound); });
    $("quiz-start").addEventListener("click", startQuiz);
    $("quiz-next").addEventListener("click", nextQuestion);
    $("teach-again").addEventListener("click", function () { requestLesson(lesson.topic, lesson.missed); });
    $("lesson-restart").addEventListener("click", function () {
      if (lesson.data) showLessonScene(0, true);
    });
    $("solve-mine").addEventListener("click", solveMine);
    onEach("#lesson-followups button", function () { askFollowup(this.getAttribute("data-followup")); });
    document.addEventListener("keydown", onLessonKey);
    window.addEventListener("pagehide", hushLesson);
  }

  // ---------- visual story (Memorize mode)
  // Scenes come from /api/visualize, already validated by the server. Everything is built
  // with textContent; the animation is CSS only and is switched off for reduced motion.
  // Manual by default (Back / Next). With Auto-play on, a scene moves on only when BOTH:
  //   - it has been on screen for at least minMs, and
  //   - if read-aloud is on, its caption has finished being spoken, plus padMs.
  var STORY_SPEEDS = {
    normal: { minMs: 7000, padMs: 2000 },
    slow: { minMs: 12000, padMs: 4000 }
  };
  // Some browsers never fire the end of speech; don't let auto-play hang forever.
  var STORY_SPEECH_MAX_MS = 30000;
  var story = {
    scenes: [], index: 0, loading: false,
    auto: false, speed: "normal",
    token: 0,          // bumped on every scene change, so stale timers/callbacks do nothing
    minTimer: null, speechTimer: null, capTimer: null,
    minDone: false, speechDone: true
  };

  function storySpeed() { return STORY_SPEEDS[story.speed] || STORY_SPEEDS.normal; }

  function restartAnimation(el) {
    el.classList.remove("story-enter");
    void el.offsetWidth;  // reflow, so the CSS animation runs again
    el.classList.add("story-enter");
  }

  function clearStoryTimers() {
    ["minTimer", "speechTimer", "capTimer"].forEach(function (k) {
      if (story[k]) { clearTimeout(story[k]); story[k] = null; }
    });
  }

  function maybeAdvance(token) {
    if (token !== story.token || !story.auto || !story.minDone || !story.speechDone) return;
    if (story.index < story.scenes.length - 1) showScene(story.index + 1);
  }

  // Start the minimum on-screen time for the current scene (auto-play only).
  function startMinTimer() {
    var token = story.token;
    if (story.minTimer) clearTimeout(story.minTimer);
    story.minDone = false;
    story.minTimer = setTimeout(function () {
      if (token !== story.token) return;
      story.minDone = true;
      maybeAdvance(token);
    }, storySpeed().minMs);
  }

  function speechFinished(token) {
    if (token !== story.token || story.speechDone || story.speechTimer) return;
    if (story.capTimer) { clearTimeout(story.capTimer); story.capTimer = null; }
    story.speechTimer = setTimeout(function () {
      if (token !== story.token) return;
      story.speechDone = true;
      maybeAdvance(token);
    }, storySpeed().padMs);
  }

  function showScene(i) {
    var n = story.scenes.length;
    if (!n) return;
    clearStoryTimers();
    story.token++;
    var token = story.token;
    story.index = Math.max(0, Math.min(i, n - 1));
    var scene = story.scenes[story.index];
    var last = story.index === n - 1;
    $("story-emoji").textContent = scene.emoji;
    $("story-caption").textContent = scene.caption;
    $("story-back").disabled = story.index === 0;
    $("story-next").disabled = last;
    $("story-progress").textContent = "Scene " + (story.index + 1) + " of " + n;
    restartAnimation($("story-scene"));
    story.speechDone = true;
    if (tts.on) {
      story.speechDone = false;
      var queued = speak(scene.caption, function () { speechFinished(token); });
      if (!queued) story.speechDone = true;
      else story.capTimer = setTimeout(function () { speechFinished(token); }, STORY_SPEECH_MAX_MS);
    }
    if (story.auto && !last) startMinTimer();
  }

  function setStoryAuto(on) {
    story.auto = on;
    $("story-auto").checked = on;
    $("story-speed").disabled = !on;
    if (story.minTimer) { clearTimeout(story.minTimer); story.minTimer = null; }
    // The scene's full minimum time starts when auto-play is switched on.
    if (on && story.scenes.length && story.index < story.scenes.length - 1) startMinTimer();
  }

  function setStorySpeed(speed) {
    story.speed = STORY_SPEEDS[speed] ? speed : "normal";
    if (story.auto && story.scenes.length && story.index < story.scenes.length - 1) startMinTimer();
  }

  function stopStory() {
    clearStoryTimers();
    story.token++;
    stopSpeaking();
  }

  function closeStory() {
    stopStory();
    story.scenes = [];
    $("story-panel").hidden = true;
  }

  function loadStory() {
    if (!state.sessionId || story.loading) return;
    var sid = state.sessionId;
    var btn = $("story-btn");
    story.loading = true;
    btn.disabled = true;
    btn.textContent = "🎬 Making your story…";
    api("POST", "/api/visualize", { session_id: sid }).then(function (res) {
      if (sid !== state.sessionId) return;
      if (!res.ok) {
        if (res.status === 404) showBanner("This session has expired. Press \"" + L().newSession + "\" to start again.");
        else showBanner(errorText(res, "Couldn't make a visual story. Please try again."));
        return;
      }
      var scenes = (res.data.scenes || []).filter(function (s) {
        return s && typeof s.emoji === "string" && typeof s.caption === "string";
      });
      if (!scenes.length) { showBanner("Couldn't make a visual story. Please try again."); return; }
      hideBanner();
      story.scenes = scenes;
      $("story-panel").hidden = false;
      showScene(0);
      $("story-panel").scrollIntoView({ block: "nearest" });
    }).catch(function (err) {
      if (sid === state.sessionId) showBanner(failText("loadStory", err));
    }).then(function () {
      story.loading = false;
      btn.disabled = false;
      btn.textContent = "🎬 Visual Story";
    });
  }

  // ---------- reveal
  function reveal() {
    var msg = $("reveal-msg");
    var out = $("reveal-answer");
    msg.hidden = true;
    if (!state.sessionId) {
      msg.textContent = "Start a session first.";
      msg.hidden = false;
      return;
    }
    var pin = $("pin").value;
    $("reveal-btn").disabled = true;
    api("POST", "/api/reveal", { session_id: state.sessionId, pin: pin }).then(function (res) {
      if (res.ok) {
        out.textContent = "Answer: " + res.data.secret_answer;
        out.hidden = false;
        if (revealTimer) clearTimeout(revealTimer);
        revealTimer = setTimeout(hideReveal, 10000);
        return;
      }
      $("pin").value = "";
      var text;
      if (res.status === 429) {
        text = res.data.error === "Too many wrong PIN attempts for this session"
          ? "Locked: too many wrong PIN attempts for this session. Start a new session to try again."
          : errorText(res, "Locked: too many wrong PIN attempts. Please try again later.");
      } else if (res.status === 403) {
        text = res.data.error === "Tutor PIN not configured"
          ? "No tutor PIN is configured. Set TUTOR_PIN before starting the app."
          : "Wrong PIN. Please try again.";
      } else if (res.status === 404) {
        text = errorText(res, "No answer is available for this session.");
      } else {
        text = errorText(res, "Could not reveal the answer.");
      }
      msg.textContent = text;
      msg.hidden = false;
    }).catch(function (err) {
      msg.textContent = failText("reveal", err);
      msg.hidden = false;
    }).then(function () {
      $("reveal-btn").disabled = false;
    });
  }

  // ---------- display settings (UI preferences only: never answers, PINs, problems or chats)
  // The script in <head> applies the saved values before the first paint; this keeps the
  // buttons in step and saves new choices.
  var SETTINGS = {
    theme: { attr: "data-theme", choice: "data-theme-choice", group: "#theme-select button",
             values: ["light", "dark", "system"], fallback: "system" },
    accent: { attr: "data-accent", choice: "data-accent-choice", group: "#accent-select button",
              values: ["lavender", "mint", "peach", "sky"], fallback: "lavender" },
    size: { attr: "data-text-size", choice: "data-size-choice", group: "#size-select button",
            values: ["normal", "large"], fallback: "normal" },
    intro: { attr: "data-intro", choice: "data-intro-choice", group: "#intro-select button",
             values: ["on", "off"], fallback: "on" }
  };

  function savePreference(kind, value) {
    try {
      if (kind === "theme") localStorage.setItem("tutor.theme", value);
      else if (kind === "accent") localStorage.setItem("tutor.accent", value);
      else if (kind === "size") localStorage.setItem("tutor.textSize", value);
      else if (kind === "intro") localStorage.setItem("tutor.intro", value);
    } catch (e) { /* saving is blocked: the choice still applies until the page is closed */ }
  }

  function applySetting(kind, value, save) {
    var s = SETTINGS[kind];
    if (s.values.indexOf(value) < 0) value = s.fallback;
    var changed = document.documentElement.getAttribute(s.attr) !== value;
    document.documentElement.setAttribute(s.attr, value);
    if (save && changed && kind === "theme") crossFade(document.querySelector(".topbar"), $("main"));
    var buttons = document.querySelectorAll(s.group);
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute(s.choice) === value));
    }
    if (save) savePreference(kind, value);
  }

  function initSettings() {
    Object.keys(SETTINGS).forEach(function (kind) {
      var s = SETTINGS[kind];
      applySetting(kind, document.documentElement.getAttribute(s.attr), false);
      onEach(s.group, function () { applySetting(kind, this.getAttribute(s.choice), true); });
    });
  }

  function settingsOpen() { return !$("settings-panel").hidden; }

  function setSettingsOpen(open, returnFocus) {
    $("settings-panel").hidden = !open;
    if (open && account.user) loadStudyStyle();
    $("settings-btn").setAttribute("aria-expanded", String(open));
    if (open) {
      var pressed = $("settings-panel").querySelector('[aria-pressed="true"]');
      if (pressed) pressed.focus();
    } else if (returnFocus) {
      $("settings-btn").focus();
    }
  }

  // ---------- focus timer (Pomodoro style)
  // Accurate in background tabs: the end time is stored and the time left is worked out from
  // Date.now() on every tick, so a throttled or late interval never makes the timer drift.
  var TIMER_PRESETS = {
    senior: { choices: [15, 25, 45, 60], custom: true, short: 5, long: 15 },
    junior: { choices: [10, 15, 20], custom: false, short: 5, long: 10 }
  };
  var TIMER_STAGES = { focus: "Focus", short: "Short break", long: "Long break" };
  var TIMER_CYCLE = 4;            // a long break after every 4 focus sessions
  var RING_LENGTH = 326.73;       // circumference of the ring (r = 52), also in app.css
  var BREAK_TIPS = [
    "Stand up and stretch your arms, neck and back.",
    "Drink a glass of water.",
    "Look at something 20 feet (6 metres) away for 20 seconds."
  ];
  var BASE_TITLE = document.title;
  var timer = {
    ready: false,
    stage: "focus",
    running: false,
    endAt: 0,          // Date.now() value at which the running stage ends
    remainingMs: 0,    // time left while paused
    totalMs: 0,        // length of the current stage
    done: 0,           // focus sessions finished in this cycle of 4
    interval: null,
    tipIndex: -1,
    customOpen: false,
    toastTimer: null,
    audio: null,
    // settings and today's stats, saved together under one key
    server: null,      // today's stats from the server while logged in
    task: null,        // {id, title, minutes}: "Start focus" on a planned session (logged in)
    data: { seniorFocus: 25, juniorFocus: 15, sound: true, swAuto: false, day: "", sessions: 0, minutes: 0 }
  };

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-"
      + String(d.getDate()).padStart(2, "0");
  }

  function clampMinutes(value) {
    var n = Math.round(Number(value));
    return isFinite(n) ? Math.min(120, Math.max(1, n)) : null;
  }

  function loadTimerData() {
    var saved = null;
    try {
      saved = JSON.parse(localStorage.getItem("tutor.timer") || "null");
    } catch (e) { saved = null; /* unreadable or blocked: use the defaults */ }
    var d = timer.data;
    if (saved && typeof saved === "object") {
      d.seniorFocus = clampMinutes(saved.seniorFocus) || d.seniorFocus;
      if (TIMER_PRESETS.junior.choices.indexOf(saved.juniorFocus) >= 0) d.juniorFocus = saved.juniorFocus;
      d.sound = saved.sound !== false;
      d.swAuto = saved.swAuto === true;
      if (saved.day === todayKey()) {  // stats start again each new day
        d.sessions = Math.max(0, Math.floor(Number(saved.sessions) || 0));
        d.minutes = Math.max(0, Math.floor(Number(saved.minutes) || 0));
      }
    }
    d.day = todayKey();
  }

  function saveTimerData() {
    try {
      localStorage.setItem("tutor.timer", JSON.stringify(timer.data));
    } catch (e) { /* saving is blocked: settings and stats last until the page is closed */ }
  }

  // Today's focus stats: from the server when logged in, else this browser's own.
  function todayStats() { return (account.user && timer.server) || timer.data; }

  function loadServerStats() {
    api("GET", "/api/activity/today").then(function (res) {
      if (!res.ok || !account.user) return;
      timer.server = { sessions: res.data.focus_sessions || 0, minutes: res.data.focus_minutes || 0 };
      renderTimer();
    }).catch(function (err) { failText("loadServerStats", err); });
  }

  function recordFocus(minutes) {
    if (!timer.server) timer.server = { sessions: 0, minutes: 0 };
    timer.server.sessions += 1;
    timer.server.minutes += minutes;
    var body = { minutes: Math.min(120, Math.max(1, minutes)) };
    if (timer.task) body.task_id = timer.task.id;  // the minutes also count against the task
    api("POST", "/api/activity/focus", body).then(function (res) {
      if (!res.ok || !account.user) return;
      timer.server = { sessions: res.data.focus_sessions || 0, minutes: res.data.focus_minutes || 0 };
      renderTimer();
      if (res.data.task) loadPlanner();  // less time left on the task: plan again
    }).catch(function (err) { failText("recordFocus", err); });
  }

  function rollDay() {
    if (timer.data.day === todayKey()) return;
    timer.data.day = todayKey();
    timer.data.sessions = 0;
    timer.data.minutes = 0;
  }

  function timerPreset() { return TIMER_PRESETS[state.audience] || TIMER_PRESETS.senior; }
  function focusMinutes() {
    return state.audience === "junior" ? timer.data.juniorFocus : timer.data.seniorFocus;
  }
  function stageMinutes(stage) {
    if (stage === "focus") return timer.task ? timer.task.minutes : focusMinutes();
    return timerPreset()[stage];
  }

  function formatTime(ms) {
    var secs = Math.max(0, Math.ceil(ms / 1000));
    return String(Math.floor(secs / 60)).padStart(2, "0") + ":" + String(secs % 60).padStart(2, "0");
  }

  function timeLeft() {
    return timer.running ? Math.max(0, timer.endAt - Date.now()) : timer.remainingMs;
  }

  function stageStarted() { return timer.running || timer.remainingMs < timer.totalMs; }

  function stopInterval() {
    if (timer.interval) clearInterval(timer.interval);
    timer.interval = null;
  }

  function loadStage(stage) {
    stopInterval();
    timer.running = false;
    timer.stage = stage;
    timer.totalMs = stageMinutes(stage) * 60000;
    timer.remainingMs = timer.totalMs;
    if (stage !== "focus") {
      timer.tipIndex = (timer.tipIndex + 1) % BREAK_TIPS.length;
      showQuote("break");
    }
    renderTimer();
  }

  // The side panel and toast sit just below the header, which can wrap to two rows.
  function placeTimer() {
    var bottom = document.querySelector(".topbar").getBoundingClientRect().bottom;
    document.documentElement.style.setProperty("--timer-top", Math.max(0, Math.round(bottom)) + 12 + "px");
  }

  function renderTimer() {
    var left = timeLeft();
    placeTimer();
    var name = TIMER_STAGES[timer.stage];
    var text = formatTime(left);
    var fraction = timer.totalMs ? Math.min(1, Math.max(0, left / timer.totalMs)) : 1;
    var junior = state.audience === "junior";

    $("focus-timer").setAttribute("data-stage", timer.stage);
    $("timer-time").textContent = text;
    $("timer-stage").textContent = name;
    var ring = $("timer-ring");
    ring.setAttribute("aria-valuenow", String(Math.round((1 - fraction) * 100)));
    ring.setAttribute("aria-valuetext", text + " left in " + name);
    $("ring-bar").style.strokeDashoffset = String(RING_LENGTH * (1 - fraction));

    var start = $("timer-start");
    start.textContent = timer.running ? "Pause" : (stageStarted() ? "Resume" : "Start");
    start.setAttribute("aria-label", (timer.running ? "Pause" : stageStarted() ? "Resume" : "Start")
      + " the timer (Space)");

    var pill = $("timer-pill");
    pill.hidden = !timer.running;
    pill.textContent = text;
    pill.setAttribute("data-stage", timer.stage);
    pill.setAttribute("aria-label", name + ": " + text + " left. Open the focus timer.");
    document.title = timer.running ? text + " · " + name : BASE_TITLE;

    var dots = $("timer-dots").children;
    for (var i = 0; i < dots.length; i++) {
      dots[i].className = "timer-dot" + (i < timer.done ? " done" : "")
        + (timer.stage === "focus" && i === timer.done ? " current" : "");
    }
    $("timer-task").hidden = !timer.task;
    $("timer-task-text").textContent = timer.task ? "Working on: " + timer.task.title : "";
    $("timer-count").textContent = timer.stage === "focus"
      ? "Session " + Math.min(timer.done + 1, TIMER_CYCLE) + " of " + TIMER_CYCLE
      : timer.done + " of " + TIMER_CYCLE + " sessions done";

    var tip = $("timer-tip");
    tip.hidden = timer.stage === "focus";
    tip.textContent = timer.stage === "focus" ? "" : "Break tip: " + BREAK_TIPS[Math.max(0, timer.tipIndex)];
    $("break-quote").hidden = timer.stage === "focus" || !$("break-quote-text").textContent;

    var stats = todayStats();
    var n = stats.sessions;
    var stars = $("timer-stars");
    stars.hidden = !junior;
    stars.textContent = n ? "Stars today: " + "⭐".repeat(Math.min(n, 12)) + (n > 12 ? " +" + (n - 12) : "")
      : "Finish a focus session to earn a ⭐!";
    $("timer-today").textContent = "Today: " + n + " focus session" + (n === 1 ? "" : "s")
      + " · " + stats.minutes + " min";
  }

  function startTimer() {
    if (timer.running) return;
    unlockAudio();  // browsers only allow sound after a click or key press
    timer.endAt = Date.now() + timer.remainingMs;
    timer.running = true;
    stopInterval();
    timer.interval = setInterval(tickTimer, 1000);
    renderTimer();
  }

  function pauseTimer() {
    if (!timer.running) return;
    timer.remainingMs = Math.max(0, timer.endAt - Date.now());
    timer.running = false;
    stopInterval();
    renderTimer();
  }

  function toggleTimer() {
    if (timer.running) pauseTimer(); else startTimer();
  }

  function resetTimer() {
    stopInterval();
    timer.running = false;
    timer.remainingMs = timer.totalMs;
    renderTimer();
  }

  function tickTimer() {
    if (timer.running && timer.endAt - Date.now() <= 0) finishStage();
    else renderTimer();
  }

  // Skip: go to the next stage at once, without a chime and without counting a focus session.
  function skipStage() {
    if (timer.stage === "focus") {
      timer.task = null;  // a skipped focus never counts, not even for the task
      loadStage("short");
    } else {
      if (timer.stage === "long") timer.done = 0;
      loadStage("focus");
    }
  }

  function finishStage() {
    var ended = timer.stage;
    var junior = state.audience === "junior";
    var shown, spoken;
    stopInterval();
    timer.running = false;
    if (ended === "focus") {
      var minutes = Math.round(timer.totalMs / 60000);
      if (account.user) {
        recordFocus(minutes);  // logged in: today's stats live on the server
      } else {
        rollDay();
        timer.data.sessions += 1;
        timer.data.minutes += minutes;
        saveTimerData();
      }
      timer.task = null;  // the task's session is over; the next focus uses the usual length
      timer.done += 1;
      var next = timer.done >= TIMER_CYCLE ? "long" : "short";
      var breakText = stageMinutes(next) + " minute " + (next === "long" ? "long break" : "break");
      spoken = junior ? "Hoot hoot! You earned a star! Time for a " + breakText + "."
        : "Great focus! Time for a " + breakText + ".";
      shown = junior ? "🦉 Hoot hoot! You earned a ⭐! Time for a " + breakText + "." : spoken;
      loadStage(next);
      if (junior) cheerOwl();
    } else {
      if (ended === "long") timer.done = 0;
      spoken = junior ? "Break's over! Ready for " + focusMinutes() + " more minutes of focus?"
        : "Break over. Ready for " + focusMinutes() + " minutes of focus?";
      shown = junior ? "🦉 " + spoken : spoken;
      loadStage("focus");
    }
    chime();
    announce(shown, spoken);
  }

  // ---------- timer feedback: chime, toast, aria-live, read-aloud, owl
  function unlockAudio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !timer.data.sound) return null;
    try {
      if (!timer.audio) timer.audio = new Ctx();
      if (timer.audio.state === "suspended") timer.audio.resume();
    } catch (e) {
      timer.audio = null;
    }
    return timer.audio;
  }

  // A short, soft two-note chime (E5 then A5), made on the device with the Web Audio API.
  function chime() {
    if (!timer.data.sound) return;
    var ctx = unlockAudio();
    if (!ctx) return;
    try {
      var now = ctx.currentTime;
      [[659.25, 0], [880, 0.3]].forEach(function (note) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        var t = now + note[1];
        osc.type = "sine";
        osc.frequency.value = note[0];
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 1);
      });
    } catch (e) { /* no sound available: the toast and announcement still show */ }
  }

  function announce(shown, spoken) {
    var live = $("timer-live");
    live.textContent = "";
    setTimeout(function () { live.textContent = shown; }, 50);  // announced even if repeated
    var toast = $("timer-toast");
    toast.textContent = shown;
    toast.hidden = true;
    void toast.offsetWidth;  // reflow, so the slide-in animation runs again
    toast.hidden = false;
    clearTimeout(timer.toastTimer);
    timer.toastTimer = setTimeout(function () { toast.hidden = true; }, 7000);
    if (tts.on) speak(spoken);
  }

  function cheerOwl() {
    var owl = document.querySelector(".brand-mark");
    owl.classList.remove("cheer");
    void owl.offsetWidth;
    owl.classList.add("cheer");
    setTimeout(function () { owl.classList.remove("cheer"); }, 2000);
  }

  // ---------- timer settings and panel
  function setFocusMinutes(minutes) {
    if (state.audience === "junior") timer.data.juniorFocus = minutes;
    else timer.data.seniorFocus = minutes;
    saveTimerData();
    if (timer.stage === "focus" && !stageStarted()) loadStage("focus");  // otherwise from the next focus
    renderPresets();
  }

  function renderPresets() {
    var box = $("timer-presets");
    var preset = timerPreset();
    var current = focusMinutes();
    var custom = preset.custom && (timer.customOpen || preset.choices.indexOf(current) < 0);
    clearChildren(box);
    preset.choices.forEach(function (minutes) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = String(minutes);
      b.setAttribute("aria-label", minutes + " minutes");
      b.setAttribute("aria-pressed", String(!custom && minutes === current));
      b.addEventListener("click", function () {
        timer.customOpen = false;
        setFocusMinutes(minutes);
      });
      box.appendChild(b);
    });
    if (preset.custom) {
      var c = document.createElement("button");
      c.type = "button";
      c.textContent = "Custom";
      c.setAttribute("aria-label", "Custom length");
      c.setAttribute("aria-pressed", String(custom));
      c.addEventListener("click", function () {
        timer.customOpen = true;
        renderPresets();
        $("timer-custom").focus();
      });
      box.appendChild(c);
    }
    $("timer-custom-row").hidden = !custom;
    $("timer-custom").value = String(current);
  }

  function timerOpen() { return !$("focus-timer").hidden; }

  function setTimerOpen(open, returnFocus) {
    $("focus-timer").hidden = !open;
    $("focus-btn").setAttribute("aria-expanded", String(open));
    if (open) placeTimer();
    if (open) $(timerTab === "stopwatch" ? "sw-start" : "timer-start").focus();
    else if (returnFocus) $("focus-btn").focus();
  }

  function isTextBox(el) {
    if (!el || !el.tagName) return false;
    if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
    return el.tagName === "INPUT"
      && !/^(button|checkbox|radio|range|submit|reset|color)$/i.test(el.type || "");
  }

  // Space already presses a focused button, checkbox or summary, so it is left to them.
  function usesSpace(el) {
    return !!el && !!el.closest && !!el.closest("button, a, summary, input, select, [role=switch]");
  }

  function onTimerKey(evt) {
    if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.defaultPrevented || evt.repeat) return;
    if (isTextBox(evt.target)) return;
    if (!timerOpen() && teachKeysActive()) return;  // Space and arrows go to the lesson
    // With the panel open, keys go to the open tab only. The stopwatch keys need it open.
    if (timerOpen() && timerTab === "stopwatch") {
      onStopwatchKey(evt);
      return;
    }
    if (!timerOpen() && !stageStarted()) return;  // only once the timer is open or in use
    if (evt.key === " " || evt.key === "Spacebar") {
      if (usesSpace(evt.target)) return;
      evt.preventDefault();
      toggleTimer();
    } else if (evt.key === "r" || evt.key === "R") {
      evt.preventDefault();
      resetTimer();
    }
  }

  // Stop counting the timer towards a task (the focus length goes back to the usual one).
  function clearTimerTask() {
    timer.task = null;
    if (timer.stage === "focus" && !stageStarted()) loadStage("focus");
    else renderTimer();
    $("timer-start").focus();
  }

  // Called by setAudience: the presets differ for junior and senior.
  function timerAudienceChanged() {
    if (!timer.ready) return;
    timer.customOpen = false;
    renderPresets();
    if (!stageStarted()) loadStage(timer.stage);
    else renderTimer();
  }

  function initTimer() {
    loadTimerData();
    for (var i = 0; i < TIMER_CYCLE; i++) {
      var dot = document.createElement("span");
      dot.className = "timer-dot";
      $("timer-dots").appendChild(dot);
    }
    $("timer-sound").checked = timer.data.sound;
    $("timer-sound").addEventListener("change", function () {
      timer.data.sound = this.checked;
      saveTimerData();
    });
    $("timer-custom").addEventListener("change", function () {
      var minutes = clampMinutes(this.value);
      if (minutes === null) { this.value = String(focusMinutes()); return; }
      timer.customOpen = true;
      setFocusMinutes(minutes);
    });
    $("focus-btn").addEventListener("click", function () { setTimerOpen(!timerOpen(), false); });
    $("timer-pill").addEventListener("click", function () {
      setTimerTab("focus", false);
      setTimerOpen(true, false);
    });
    $("timer-close").addEventListener("click", function () { setTimerOpen(false, true); });
    $("timer-start").addEventListener("click", toggleTimer);
    $("timer-reset").addEventListener("click", resetTimer);
    $("timer-skip").addEventListener("click", skipStage);
    $("timer-task-clear").addEventListener("click", clearTimerTask);
    document.addEventListener("keydown", onTimerKey);
    window.addEventListener("resize", placeTimer);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && timer.running) tickTimer();  // catch up at once when back
      syncStopwatchTicks();
      if (!document.hidden) renderStopwatch();
    });
    initStopwatch();
    timer.ready = true;
    renderPresets();
    loadStage("focus");
  }

  // ---------- timer tabs: Focus timer | Stopwatch
  var timerTab = "focus";

  function setTimerTab(tab, focusTab) {
    timerTab = tab === "stopwatch" ? "stopwatch" : "focus";
    var tabs = $("timer-tabs").querySelectorAll("[role=tab]");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-timer-tab") === timerTab;
      tabs[i].setAttribute("aria-selected", String(on));
      tabs[i].tabIndex = on ? 0 : -1;
      if (on && focusTab) tabs[i].focus();
    }
    $("timer-panel").hidden = timerTab !== "focus";
    $("stopwatch").hidden = timerTab !== "stopwatch";
    renderStopwatch();
  }

  // Left/Right (and Home/End) move between the two tabs, as in any tab list.
  function onTabKey(evt) {
    var keys = { ArrowLeft: "focus", Home: "focus", ArrowRight: "stopwatch", End: "stopwatch" };
    if (!keys[evt.key]) return;
    evt.preventDefault();
    setTimerTab(keys[evt.key], true);
  }

  // ---------- stopwatch
  // Like the focus timer it is worked out from Date.now(), never by counting ticks. The display
  // is updated every 100 ms, only while it runs and the page is visible.
  var SW_TICK_MS = 100;
  var SW_MAX_LAPS = 50;
  var sw = {
    running: false,
    startedAt: 0,      // Date.now() when it last started
    banked: 0,         // time from earlier runs, before the last pause
    interval: null,
    laps: [],          // newest first: { n, lap, total }
    lapCount: 0,
    lastLapTotal: 0,
    problemSid: null   // the session being timed by "Time this problem"
  };

  function swElapsed() { return sw.banked + (sw.running ? Math.max(0, Date.now() - sw.startedAt) : 0); }

  function pad2(n) { return String(n).padStart(2, "0"); }

  // mm:ss.t (minutes keep counting past 59)
  function formatStopwatch(ms) {
    var tenths = Math.floor(Math.max(0, ms) / 100);
    var secs = Math.floor(tenths / 10);
    return pad2(Math.floor(secs / 60)) + ":" + pad2(secs % 60) + "." + (tenths % 10);
  }

  // m:ss, for "Solved in 4:32"
  function formatShort(ms) {
    var secs = Math.floor(Math.max(0, ms) / 1000);
    return Math.floor(secs / 60) + ":" + pad2(secs % 60);
  }

  function syncStopwatchTicks() {
    var tick = sw.running && !document.hidden;
    if (tick && !sw.interval) sw.interval = setInterval(renderStopwatch, SW_TICK_MS);
    else if (!tick && sw.interval) { clearInterval(sw.interval); sw.interval = null; }
  }

  function renderStopwatch() {
    var elapsed = swElapsed();
    var text = formatStopwatch(elapsed);
    $("sw-time").textContent = text;
    var label = sw.running ? "Pause" : (elapsed > 0 ? "Resume" : "Start");
    $("sw-start").textContent = label;
    $("sw-start").setAttribute("aria-label", label + " the stopwatch (Space)");
    $("sw-lap").disabled = !sw.running;
    $("sw-reset").disabled = !sw.running && elapsed === 0 && !sw.laps.length;
    var pill = $("sw-pill");
    pill.hidden = !sw.running;
    pill.textContent = text.slice(0, -2);
    pill.setAttribute("aria-label", "Stopwatch: " + text.slice(0, -2) + ". Open the stopwatch.");
  }

  function renderLaps() {
    var list = $("sw-laps");
    clearChildren(list);
    $("sw-laps-head").hidden = !sw.laps.length;
    var fastest = -1, slowest = -1;
    if (sw.laps.length > 1) {
      var times = sw.laps.map(function (l) { return l.lap; });
      var min = Math.min.apply(null, times), max = Math.max.apply(null, times);
      if (min < max) { fastest = min; slowest = max; }
    }
    sw.laps.forEach(function (l) {
      var li = document.createElement("li");
      var kind = l.lap === fastest ? "fastest" : (l.lap === slowest ? "slowest" : "");
      li.className = "sw-lap" + (kind ? " " + kind : "");
      var name = document.createElement("span");
      name.className = "sw-lap-name";
      name.textContent = "Lap " + l.n;
      if (kind) {
        var tag = document.createElement("span");
        tag.className = "sw-lap-tag";
        tag.textContent = kind === "fastest" ? "Fastest" : "Slowest";
        name.appendChild(tag);
      }
      var lap = document.createElement("span");
      lap.textContent = formatStopwatch(l.lap);
      var total = document.createElement("span");
      total.textContent = formatStopwatch(l.total);
      li.appendChild(name);
      li.appendChild(lap);
      li.appendChild(total);
      list.appendChild(li);
    });
  }

  function startStopwatch() {
    if (sw.running) return;
    sw.startedAt = Date.now();
    sw.running = true;
    syncStopwatchTicks();
    renderStopwatch();
  }

  function pauseStopwatch() {
    if (!sw.running) return;
    sw.banked += Math.max(0, Date.now() - sw.startedAt);
    sw.running = false;
    syncStopwatchTicks();
    renderStopwatch();
  }

  function toggleStopwatch() {
    if (sw.running) pauseStopwatch(); else startStopwatch();
  }

  function resetStopwatch() {
    sw.running = false;
    sw.banked = 0;
    sw.laps = [];
    sw.lapCount = 0;
    sw.lastLapTotal = 0;
    sw.problemSid = null;
    syncStopwatchTicks();
    renderLaps();
    renderStopwatch();
  }

  function lapStopwatch() {
    if (!sw.running) return;
    var total = swElapsed();
    sw.lapCount += 1;
    sw.laps.unshift({ n: sw.lapCount, lap: total - sw.lastLapTotal, total: total });
    sw.lastLapTotal = total;
    if (sw.laps.length > SW_MAX_LAPS) sw.laps.length = SW_MAX_LAPS;
    renderLaps();
  }

  function onStopwatchKey(evt) {
    if (evt.key === " " || evt.key === "Spacebar") {
      if (usesSpace(evt.target)) return;
      evt.preventDefault();
      toggleStopwatch();
    } else if (evt.key === "l" || evt.key === "L") {
      evt.preventDefault();
      lapStopwatch();
    } else if (evt.key === "r" || evt.key === "R") {
      evt.preventDefault();
      resetStopwatch();
    }
  }

  // "Time this problem": starts with each Socratic problem, stops when it's solved.
  function stopwatchProblemStarted(sid) {
    if (!timer.data.swAuto) return;
    resetStopwatch();
    sw.problemSid = sid;
    startStopwatch();
  }

  function stopwatchProblemSolved(sid) {
    if (!sid || sw.problemSid !== sid) return;
    pauseStopwatch();
    sw.problemSid = null;
    addNote("Solved in " + formatShort(swElapsed()) + " 🎉");
  }

  // A new session or mode: stop timing the problem that was left.
  function stopwatchProblemEnded() {
    if (sw.problemSid === null) return;
    sw.problemSid = null;
    pauseStopwatch();
  }

  function initStopwatch() {
    onEach("#timer-tabs [role=tab]", function () { setTimerTab(this.getAttribute("data-timer-tab"), false); });
    $("timer-tabs").addEventListener("keydown", onTabKey);
    $("sw-start").addEventListener("click", toggleStopwatch);
    $("sw-lap").addEventListener("click", lapStopwatch);
    $("sw-reset").addEventListener("click", resetStopwatch);
    $("sw-pill").addEventListener("click", function () {
      setTimerTab("stopwatch", false);
      setTimerOpen(true, false);
    });
    $("sw-auto").checked = timer.data.swAuto;
    $("sw-auto").addEventListener("change", function () {
      timer.data.swAuto = this.checked;
      saveTimerData();
    });
    setTimerTab("focus", false);
    renderLaps();
  }

  // ---------- motivational quotes
  // Original lines in static/data/quotes.json: one list each for senior, junior and Roman Urdu.
  // A shuffled order and the position in it are kept (indices only), so no quote repeats until
  // every quote in that list has been shown.
  var QUOTE_LISTS = ["senior", "junior", "roman_ur"];
  var quotes = { lists: null };

  function quoteListName() {
    var lang = state.sessionId ? state.sessionLanguage : state.language;
    if (lang === "roman_ur") return "roman_ur";
    return state.audience === "junior" ? "junior" : "senior";
  }

  function shuffledIndices(n) {
    var order = [];
    for (var i = 0; i < n; i++) order.push(i);
    for (var j = n - 1; j > 0; j--) {
      var k = Math.floor(Math.random() * (j + 1));
      var tmp = order[j]; order[j] = order[k]; order[k] = tmp;
    }
    return order;
  }

  function isOrder(order, n) {
    if (!Array.isArray(order) || order.length !== n) return false;
    var seen = {};
    return order.every(function (i) {
      if (!Number.isInteger(i) || i < 0 || i >= n || seen[i]) return false;
      seen[i] = true;
      return true;
    });
  }

  function loadQuoteOrders() {
    var saved = null;
    try {
      saved = JSON.parse(localStorage.getItem("tutor.quotes") || "null");
    } catch (e) { saved = null; /* unreadable or blocked: start a new order */ }
    return saved && typeof saved === "object" ? saved : {};
  }

  function saveQuoteOrders(orders) {
    try {
      localStorage.setItem("tutor.quotes", JSON.stringify(orders));
    } catch (e) { /* saving is blocked: quotes may repeat after the page is closed */ }
  }

  function nextQuote() {
    var name = quoteListName();
    var list = quotes.lists && quotes.lists[name];
    if (!list || !list.length) return "";
    var n = list.length;
    var saved = loadQuoteOrders();
    var orders = {};
    QUOTE_LISTS.forEach(function (key) {  // keep only well-formed entries: indices and positions
      var e = saved[key];
      if (e && typeof e === "object" && Array.isArray(e.order) && Number.isInteger(e.pos)) {
        orders[key] = { order: e.order, pos: e.pos };
      }
    });
    var entry = orders[name];
    if (!entry || !isOrder(entry.order, n) || entry.pos < 0 || entry.pos >= n) {
      entry = { order: shuffledIndices(n), pos: 0 };
    }
    var index = entry.order[entry.pos];
    entry.pos += 1;
    if (entry.pos >= n) {  // every quote shown: a new order that doesn't start with this one
      entry.order = shuffledIndices(n);
      if (n > 1 && entry.order[0] === index) {
        entry.order[0] = entry.order[1];
        entry.order[1] = index;
      }
      entry.pos = 0;
    }
    orders[name] = entry;
    saveQuoteOrders(orders);
    return list[index];
  }

  // where: "welcome", "today" or "break"
  function showQuote(where) {
    var text = nextQuote();
    var box = $(where + "-quote");
    var p = $(where + "-quote-text");
    p.textContent = text;
    if (where === "break") box.hidden = !text || timer.stage === "focus";
    else box.hidden = !text;
    if (text) replay(p, "quote-in");
  }

  function validQuotes(data) {
    if (!data || typeof data !== "object") return null;
    var lists = {};
    QUOTE_LISTS.forEach(function (key) {
      lists[key] = Array.isArray(data[key])
        ? data[key].filter(function (q) { return typeof q === "string" && q; }) : [];
    });
    return lists;
  }

  function initQuotes() {
    $("welcome-quote-next").addEventListener("click", function () { showQuote("welcome"); });
    $("break-quote-next").addEventListener("click", function () { showQuote("break"); });
    $("today-quote-next").addEventListener("click", function () { showQuote("today"); });
    fetch("/static/data/quotes.json").then(function (res) {
      return res.ok ? res.json() : null;
    }).then(function (data) {
      quotes.lists = validQuotes(data);
      if (!quotes.lists) return;
      showQuote("welcome");
      if (!$("today-view").hidden) showQuote("today");
      if (timer.stage !== "focus") showQuote("break");
    }).catch(function (err) { failText("loadQuotes", err); });  // no quotes: their boxes stay hidden
  }

  // ---------- opening animation
  // The splash (#intro-splash) is decorative and aria-hidden. It plays once per page load
  // (about 1.95 s, all CSS), any click, tap or key skips it, and it is then removed from the
  // page. It is skipped at once when switched off in Settings or under reduced motion.
  function welcomeIn(delayMs) {
    var w = $("welcome");
    w.classList.remove("welcome-in");
    w.style.setProperty("--intro-delay", delayMs + "ms");
    void w.offsetWidth;
    w.classList.add("welcome-in");
  }

  // then (optional) runs once the splash is over: ended, skipped or not shown at all.
  function initIntro(then) {
    var splash = $("intro-splash");
    if (!splash) { if (then) then(); return; }
    var done = false;
    var fallback = null;
    function finish(skipped) {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onClick, true);
      splash.removeEventListener("animationend", onEnd);
      splash.remove();
      if (skipped) welcomeIn(0);
      if (then) then();
    }
    function onKey() { finish(true); }
    function onClick(evt) {
      // A click on the splash only skips it; it never presses what is underneath.
      evt.preventDefault();
      evt.stopPropagation();
      finish(true);
    }
    function onEnd(evt) {
      if (evt.target === splash && evt.animationName === "intro-out") finish(false);
    }
    if (!motionOK() || document.documentElement.getAttribute("data-intro") === "off") {
      finish(false);
      welcomeIn(0);
      return;
    }
    welcomeIn(1500);  // the welcome cards fade up as the splash slides away
    splash.addEventListener("animationend", onEnd);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onClick, true);
    fallback = setTimeout(function () { finish(false); }, 2100);
  }

  // ---------- intro tour (#intro-tour): Socra, the guide, presents the app
  // The scenes are ONE list, TOUR_SCENES in static/js/tour.js (window.TUTOR_TOUR); a scene whose
  // feature isn't in the page is skipped. The guide is a copy of the Teach me teacher (the owl
  // for Junior, the teacher with glasses for Senior). Plays by itself the first time the app
  // opens (after the splash, once the start screen is known): the full tour. If the version
  // seen is older than TOUR_VERSION: a short "What's new" tour with only the newer scenes. Or
  // every time if "Play intro every time" is on; Settings has "Watch the intro" (full tour).
  // Started by itself it waits on a start screen ("▶ Meet Socra"): browsers only allow sound
  // after a tap. Each scene stays TOUR_STEP_MS and until its narration is over: spoken with an
  // on-device voice (pickVoice(), never an online one) whose word events (onboundary) move the
  // mouth, else a timer moves the mouth word by word. Captions always show. Under reduced
  // motion the scenes are still pictures that move only with Next / Back. Closing stops every
  // timer, the speech and the key listener and hides the dialog, so no animation keeps running.
  // Everything is built with createElement / createElementNS + textContent.
  var TOUR_DATA = window.TUTOR_TOUR || { version: 1, scenes: [] };
  var TOUR_VERSION = TOUR_DATA.version;
  var TOUR_STEP_MS = 3500;
  var TOUR_WORD_MS = 300;             // timed mouth / reading time: one word per 300 ms
  var TOUR_BOUNDARY_WAIT_MS = 900;    // no word event by then: the timer moves the mouth
  var TOUR_SPEECH_MAX_MS = 15000;     // some browsers never report the end of speech
  var tour = {
    open: false, started: false, list: [], news: false, index: 0, auto: false, paused: false,
    token: 0,          // bumped on every scene change: a stale clock does nothing
    talkGen: 0,        // bumped whenever the narration is stopped: stale callbacks do nothing
    clock: null, startedAt: 0, leftMs: 0, timers: [],
    timeUp: false, talkDone: true, sound: true,
    returnTo: null, inert: [],
    gate: { splash: false, screen: false }, autoChecked: false
  };

  function tourSet() {
    var junior = document.body.getAttribute("data-audience") === "junior";  // as the CSS sees it
    if (state.language === "roman_ur") return junior ? "roman_ur_junior" : "roman_ur";
    return junior ? "junior" : "senior";
  }

  function tourWords(texts) { return (texts && (texts[tourSet()] || texts.senior)) || ""; }

  // A scene is shown only if every feature it needs is in the page.
  function tourHasFeature(scene) {
    return (scene.needs || []).every(function (sel) { return !!document.querySelector(sel); });
  }

  // full: every scene the app has. news: only those added after the version seen, between
  // the welcome (with "I learned some new tricks!") and the goodbye. Empty: nothing new.
  function tourPlaylist(news, seen) {
    var all = TOUR_DATA.scenes.filter(tourHasFeature);
    if (!news) return all;
    var first = all[0], last = all[all.length - 1];
    var fresh = all.filter(function (s) { return s !== first && s !== last && s.since > seen; });
    return fresh.length ? [first].concat(fresh, [last]) : [];
  }

  // The version seen and "play every time": two UI flags, nothing else.
  function readTourPrefs() {
    var prefs = { version: 0, always: false };
    try {
      var v = parseInt(localStorage.getItem("tutor.tourVersion") || "", 10);
      if (v > 0) prefs.version = v;
      else if (localStorage.getItem("tutor.tourSeen") === "1") prefs.version = 1;  // the first tour
      prefs.always = localStorage.getItem("tutor.tourAlways") === "on";
    } catch (e) { prefs.version = TOUR_VERSION; }  // storage blocked: don't replay it on every visit
    return prefs;
  }

  function saveTourVersion() {
    try { localStorage.setItem("tutor.tourVersion", String(TOUR_VERSION)); } catch (e) { /* blocked: fine */ }
  }

  function saveTourAlways(on) {
    try { localStorage.setItem("tutor.tourAlways", on ? "on" : "off"); } catch (e) { /* blocked: fine */ }
  }

  // One scene picture from its description in tour.js ([tag, className, content, attrs]).
  function tourArt(node, i) {
    var svg = node[0].indexOf("svg:") === 0;
    var el = svg ? document.createElementNS(SVG_NS, node[0].slice(4)) : document.createElement(node[0]);
    if (node[1]) el.setAttribute("class", node[1]);
    el.style.setProperty("--i", String(i || 0));
    var attrs = node[3] || {};
    Object.keys(attrs).forEach(function (name) {
      if (name.indexOf("--") === 0) el.style.setProperty(name, attrs[name]);
      else el.setAttribute(name, attrs[name]);
    });
    if (typeof node[2] === "string") el.textContent = node[2];
    else (node[2] || []).forEach(function (child, k) {
      el.appendChild(typeof child === "string" ? document.createTextNode(child) : tourArt(child, k));
    });
    return el;
  }

  function tourLater(fn, ms) { tour.timers.push(setTimeout(fn, ms)); }

  function clearTourTimers() {
    if (tour.clock) { clearTimeout(tour.clock); tour.clock = null; }
    tour.timers.forEach(clearTimeout);
    tour.timers = [];
  }

  function stopTourTalk() {
    tour.talkGen++;
    if (!tour.talkDone) stopSpeaking();
  }

  function tourMaybeAdvance() {
    if (!tour.open || !tour.started || !tour.auto || tour.paused || !tour.timeUp || !tour.talkDone) return;
    if (tour.index < tour.list.length - 1) showTourScene(tour.index + 1);
  }

  function startTourClock(ms) {
    var token = tour.token;
    tour.leftMs = ms;
    tour.startedAt = Date.now();
    tour.clock = setTimeout(function () {
      tour.clock = null;
      if (token !== tour.token) return;
      tour.timeUp = true;
      tourMaybeAdvance();
    }, ms);
  }

  // Lip-sync: one quick mouth movement per word.
  function tourMouth() {
    var mouths = $("tour-guide").querySelectorAll(".t-mouth");
    for (var i = 0; i < mouths.length; i++) restartClass(mouths[i], "say");
  }

  // Say the caption: an on-device voice when sound is on, else a word timer (which is also
  // the reading time). ends=false: the voice ends the scene, the timer only moves the mouth.
  function tourTalk(text) {
    var gen = ++tour.talkGen;
    var words = text.split(/\s+/).filter(Boolean);
    tour.talkDone = false;
    function done() {
      if (gen !== tour.talkGen || tour.talkDone) return;
      tour.talkDone = true;
      tourMaybeAdvance();
    }
    function walk(i, ends) {
      if (gen !== tour.talkGen) return;
      if (i >= words.length) { if (ends) tourLater(done, 300); return; }
      tourMouth();
      tourLater(function () { walk(i + 1, ends); }, TOUR_WORD_MS);
    }
    if (!tour.sound || !speakTour(text, gen, done, function () { walk(0, false); })) walk(0, true);
  }

  // Same rule as read-aloud: on-device voices only. Each sentence is one utterance.
  function speakTour(text, gen, done, useTimer) {
    if (!synth || !tts.ready) return false;
    var voice = pickVoice();
    if (!voice) return false;
    stopSpeaking();
    var parts = (text.match(/[^.!?\n]+[.!?]*|[.!?]+/g) || [text]).filter(function (p) { return p.trim(); });
    var heard = false, timed = false;
    function noWords() {
      if (gen !== tour.talkGen || heard || timed) return;
      timed = true;  // this voice sends no word events: a timer moves the mouth
      useTimer();
    }
    parts.forEach(function (part, i) {
      var u = new SpeechSynthesisUtterance(part);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = tts.rate;
      u.onboundary = function (e) {
        if (gen !== tour.talkGen || timed) return;
        if (e.name && e.name !== "word") return;
        heard = true;
        tourMouth();
      };
      if (i === 0) u.onstart = function () { tourLater(noWords, TOUR_BOUNDARY_WAIT_MS); };
      if (i === parts.length - 1) { u.onend = done; u.onerror = done; }
      synth.speak(u);
    });
    tourLater(noWords, TOUR_BOUNDARY_WAIT_MS + 2000);  // in case onstart never fires
    tourLater(done, TOUR_SPEECH_MAX_MS);
    return true;
  }

  function setTourPose(pose) {
    var guide = $("tour-guide");
    guide.setAttribute("data-pose", pose);
    restartClass(guide, "pose-in");
  }

  function renderTourDots() {
    var dots = $("tour-dots");
    while (dots.firstChild) dots.removeChild(dots.firstChild);
    tour.list.forEach(function () { dots.appendChild(document.createElement("span")); });
  }

  // The start screen: Socra pops in and waves, "▶ Meet Socra" starts the scenes.
  function showTourHello() {
    clearTourTimers();
    tour.token++;
    tour.started = false;
    var stage = $("tour-stage");
    while (stage.firstChild) stage.removeChild(stage.firstChild);
    stage.classList.add("is-empty");
    var welcome = tour.list[0];
    $("tour-count").textContent = "";
    $("tour-caption").textContent = tourWords(tour.news ? welcome.news : welcome.hello);
    setTourPose("wave");
    $("tour-meet").hidden = false;
    $("tour-start").hidden = true;
    $("tour-controls").hidden = true;
  }

  function showTourScene(i) {
    var n = tour.list.length;
    if (!n) return;
    clearTourTimers();
    stopTourTalk();
    tour.token++;
    tour.started = true;
    tour.index = Math.max(0, Math.min(i, n - 1));
    var last = tour.index === n - 1;
    var scene = tour.list[tour.index];
    var stage = $("tour-stage");
    while (stage.firstChild) stage.removeChild(stage.firstChild);
    stage.classList.remove("is-empty");
    var art = document.createElement("div");
    art.className = "tour-art art-" + scene.id;
    (scene.art || []).forEach(function (node, k) { art.appendChild(tourArt(node, k)); });
    stage.appendChild(art);
    var text = tourWords(tour.news && tour.index === 0 ? scene.news : scene.say);
    $("tour-count").textContent = "Scene " + (tour.index + 1) + " of " + n + ": ";
    $("tour-caption").textContent = text;
    setTourPose(scene.pose || "point");
    var dots = $("tour-dots").children;
    for (var d = 0; d < dots.length; d++) dots[d].classList.toggle("on", d === tour.index);
    var focused = document.activeElement;
    $("tour-meet").hidden = true;
    $("tour-controls").hidden = false;
    $("tour-back").disabled = tour.index === 0;
    $("tour-next").disabled = last;
    $("tour-start").hidden = !last;
    // a button that was just hidden or disabled can't keep the focus
    if ((focused === $("tour-next") || focused === $("tour-meet")) && last) $("tour-start").focus();
    else if ((focused === $("tour-start") || focused === $("tour-meet")) && !last) $("tour-next").focus();
    else if (focused === $("tour-back") && tour.index === 0) $("tour-next").focus();
    tour.timeUp = false;
    tourTalk(text);
    if (tour.auto && !last) startTourClock(TOUR_STEP_MS);
  }

  function renderTourPause() {
    $("intro-tour").classList.toggle("paused", tour.paused);
    $("tour-pause").setAttribute("aria-pressed", String(tour.paused));
    $("tour-pause").textContent = tour.paused ? "Play" : "Pause";
  }

  function setTourPaused(paused) {
    if (!tour.open || !tour.started || !tour.auto || paused === tour.paused) return;
    tour.paused = paused;
    renderTourPause();
    if (paused) {
      if (tour.clock) {
        clearTimeout(tour.clock);
        tour.clock = null;
        tour.leftMs = Math.max(0, tour.leftMs - (Date.now() - tour.startedAt));
      }
      tour.timers.forEach(clearTimeout);
      tour.timers = [];
      stopTourTalk();
    } else {
      if (!tour.talkDone) tourTalk($("tour-caption").textContent);  // the caption again, from the start
      var last = tour.index === tour.list.length - 1;
      if (!tour.timeUp && !last) startTourClock(tour.leftMs);
      else tourMaybeAdvance();
    }
  }

  function renderTourSound() {
    $("tour-sound").hidden = !tts.ready;  // no on-device voice: captions only
    $("tour-sound").setAttribute("aria-pressed", String(tour.sound));
    $("tour-sound").textContent = tour.sound ? "Sound on" : "Sound off";
  }

  function setTourSound(on) {
    tour.sound = on;
    renderTourSound();
    if (!on && !tour.talkDone) {  // stop the voice; the scene moves on after its clock
      stopTourTalk();
      tour.talkDone = true;
      tourMaybeAdvance();
    }
  }

  function tourGo(i) {
    if (tour.paused) { tour.paused = false; renderTourPause(); }
    showTourScene(i);
  }

  function tourButtons() {
    return Array.prototype.filter.call($("intro-tour").querySelectorAll("button"), function (b) {
      return !b.disabled && !b.hidden && b.offsetParent !== null;
    });
  }

  // Esc skips, ←/→ move, Tab stays inside the dialog. Other key handlers never see the keys.
  function onTourKey(evt) {
    if (!tour.open) return;
    evt.stopPropagation();
    if (evt.key === "Escape" || evt.key === "Esc") {
      evt.preventDefault();
      closeTour();
    } else if (evt.key === "ArrowLeft" || evt.key === "ArrowRight") {
      evt.preventDefault();
      if (!tour.started) { if (evt.key === "ArrowRight") tourGo(0); }
      else if (evt.key === "ArrowLeft") { if (tour.index > 0) tourGo(tour.index - 1); }
      else if (tour.index < tour.list.length - 1) tourGo(tour.index + 1);
    } else if (evt.key === "Tab") {
      var buttons = tourButtons();
      if (!buttons.length) return;
      var first = buttons[0];
      var lastBtn = buttons[buttons.length - 1];
      var inside = $("intro-tour").contains(document.activeElement);
      if (evt.shiftKey && (!inside || document.activeElement === first)) {
        evt.preventDefault();
        lastBtn.focus();
      } else if (!evt.shiftKey && (!inside || document.activeElement === lastBtn)) {
        evt.preventDefault();
        first.focus();
      }
    }
  }

  // Where focus goes when the tour closes and there is nothing to return to: the start screen.
  function focusStartScreen() {
    if (!$("auth").hidden) $("auth-username").focus();
    else if (!$("welcome").hidden && document.querySelector(".audience-card")) document.querySelector(".audience-card").focus();
    else $("main").focus();
  }

  // news: the short "What's new" tour. now: opened by a tap (Settings), so it plays at once;
  // otherwise the start screen waits for "▶ Meet Socra".
  function openTour(returnTo, news, now) {
    if (tour.open) return;
    var list = tourPlaylist(news, readTourPrefs().version);
    saveTourVersion();
    if (!list.length) return;  // nothing new to show
    var el = $("intro-tour");
    tour.open = true;
    tour.list = list;
    tour.news = !!news;
    tour.auto = motionOK();
    tour.paused = false;
    tour.talkDone = true;
    tour.returnTo = returnTo || document.activeElement;
    renderTourPause();
    renderTourSound();
    renderTourDots();
    $("tour-pause").hidden = !tour.auto;
    // everything else on the page is out of reach while the dialog is open
    Array.prototype.forEach.call(document.body.children, function (child) {
      if (child !== el && child.tagName !== "SCRIPT" && !child.inert) {
        child.inert = true;
        tour.inert.push(child);
      }
    });
    document.body.classList.add("tour-open");
    el.hidden = false;
    document.addEventListener("keydown", onTourKey, true);
    if (now) {
      showTourScene(0);
      $("tour-next").focus();
    } else {
      showTourHello();
      $("tour-meet").focus();
    }
  }

  function closeTour() {
    if (!tour.open) return;
    tour.open = false;
    tour.started = false;
    tour.paused = false;
    clearTourTimers();
    tour.token++;
    stopTourTalk();
    stopSpeaking();
    tour.talkDone = true;
    document.removeEventListener("keydown", onTourKey, true);
    var el = $("intro-tour");
    el.hidden = true;
    renderTourPause();
    var stage = $("tour-stage");
    while (stage.firstChild) stage.removeChild(stage.firstChild);  // its animations go with it
    tour.inert.forEach(function (child) { child.inert = false; });
    tour.inert = [];
    document.body.classList.remove("tour-open");
    var back = tour.returnTo;
    tour.returnTo = null;
    if (back && back !== document.body && document.contains(back) && back.offsetParent !== null) back.focus();
    else focusStartScreen();
  }

  // The tour starts by itself only when both the splash is over and the start screen is shown.
  function tourGate(part) {
    tour.gate[part] = true;
    if (!tour.gate.splash || !tour.gate.screen || tour.autoChecked) return;
    tour.autoChecked = true;
    var prefs = readTourPrefs();
    if (!prefs.version || prefs.always) openTour(null, false, false);
    else if (prefs.version < TOUR_VERSION) openTour(null, true, false);
  }

  function initTour() {
    // the guide: a copy of the Teach me teacher (both figures; the CSS shows the audience's)
    var teacher = document.querySelector("#teacher-character svg");
    if (teacher) $("tour-guide").insertBefore(teacher.cloneNode(true), $("tour-guide").firstChild);
    $("tour-always").checked = readTourPrefs().always;
    $("tour-always").addEventListener("change", function () { saveTourAlways(this.checked); });
    $("tour-replay").addEventListener("click", function () {
      setSettingsOpen(false, false);
      openTour($("settings-btn"), false, true);
    });
    $("tour-skip").addEventListener("click", closeTour);
    $("tour-start").addEventListener("click", closeTour);
    $("tour-meet").addEventListener("click", function () { tourGo(0); });
    $("tour-back").addEventListener("click", function () { tourGo(tour.index - 1); });
    $("tour-next").addEventListener("click", function () { tourGo(tour.index + 1); });
    $("tour-pause").addEventListener("click", function () { setTourPaused(!tour.paused); });
    $("tour-sound").addEventListener("click", function () { setTourSound(!tour.sound); });
    window.addEventListener("pagehide", closeTour);
  }

  // ---------- Today screen: timetable, tasks and the study plan (logged-in students only).
  // The plan is made by code on the server (planner.py), never by the AI; every change asks
  // for a fresh plan. Nothing here is kept in browser storage.
  var DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  var BLOCK_TYPES = ["school", "tuition", "sports", "other"];
  var QUICK_ADD_MINUTES = 30;
  var planner = { data: null, res: null, tasks: [], blocks: [], settings: null, defaults: null,
                  editing: null, studyDirty: false, token: 0 };

  function localDate(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function localNow() { var d = new Date(); return localDate(d) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }
  function niceDate(iso) {
    var p = String(iso || "").split("-");
    if (p.length !== 3) return String(iso || "");
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  }
  function dueText(item) { return "due " + niceDate(item.due_date) + (item.due_time ? " " + item.due_time : ""); }

  function make(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function emptyItem(list, text) { list.appendChild(make("li", "plan-empty", text)); }

  function plannerMsg(id, text, ok) {
    var el = $(id);
    el.textContent = text || "";
    el.className = "status-msg " + (ok ? "ok" : "bad");
    el.hidden = !text;
  }

  // A failed planner request: 401 means the login ran out; anything else is shown by the form.
  function plannerFailed(res, msgId, fallback) {
    failText("Planner (" + msgId + ")", null, null, res);
    if (res.status === 401) { leaveAccount("Please log in again."); return; }
    plannerMsg(msgId, errorText(res, fallback), false);
  }

  function setViewSwitch(view) {
    var buttons = $("view-switch").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute("data-view") === view));
    }
  }

  function greeting() {
    var h = new Date().getHours();
    var part = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
    return part + ", " + (account.user ? account.user.username : "") + "!";
  }

  function showToday() {
    if (!account.user) return;
    pauseLesson();
    hideJournal();
    $("welcome").hidden = true;
    $("app-view").hidden = true;
    $("audience-switch").hidden = true;
    $("new-session").hidden = true;
    $("progress").hidden = true;
    $("today-view").hidden = false;
    setViewSwitch("today");
    $("today-title").textContent = greeting();
    $("today-date").textContent = new Date().toLocaleDateString(undefined,
      { weekday: "long", day: "numeric", month: "long" });
    if (!$("qa-date").value) $("qa-date").value = localDate(new Date());
    showQuote("today");
    crossFade($("today-view"));
    loadPlanner();
  }

  function showTutor() { chooseAudience(state.audience); }

  // The Today screen loads with ONE request, GET /api/today: on a server with a single worker
  // (PythonAnywhere free plan) parallel requests only wait in line behind each other.
  // Sections show "Still loading…" while it is on its way; after 30 s it is cancelled.
  var TODAY_TIMEOUT_MS = 30000;
  var MSG_LOADING = "Still loading…";

  // Every Today section draws itself from the /api/today answer on its own: a problem in one
  // shows "Something went wrong loading this section" there and never blanks the others.
  var TODAY_SECTIONS = [
    { id: "exam-countdown", name: "Next exam", draw: drawExamCountdown },
    { id: "today-blocks", name: "Today's timetable", draw: drawTodayBlocks },
    { id: "today-sessions", name: "Today's study plan", draw: drawTodaySessions },
    { id: "due-soon", name: "Due soon", draw: drawDueSoon },
    { id: "at-risk", name: "At risk", draw: drawAtRisk },
    { id: "week-view", name: "This week", draw: drawPlannerWeek },
    { id: "task-list", name: "My tasks", draw: renderTasks },
    { id: "block-list", name: "Timetable", draw: renderBlocks },
    { id: "exam-timetable", name: "My exam timetable", draw: drawExamTimetable }
  ];

  // A one-line note inside a section (a list gets an <li>, the week box a <p>).
  function sectionNote(box, text, cls) {
    clearChildren(box);
    box.appendChild(make(box.tagName === "UL" || box.tagName === "OL" ? "li" : "p", "plan-empty " + cls, text));
  }

  function needList(value, what) {
    if (!Array.isArray(value)) throw new Error("/api/today sent no " + what);
    return value;
  }

  function loadPlanner() {
    if (!account.user) return;
    var token = ++planner.token;
    TODAY_SECTIONS.forEach(function (sec) {
      var box = $(sec.id);
      if (!box.firstChild) sectionNote(box, MSG_LOADING, "plan-loading");  // the first load only
    });
    api("GET", "/api/today?now=" + encodeURIComponent(localNow()), undefined,
        { timeout: TODAY_TIMEOUT_MS }).then(function (res) {
      if (token !== planner.token || !account.user) return;  // a newer request is on its way
      if (!res.ok) {
        failText("Today screen", null, null, res);
        if (res.status === 401) { leaveAccount("Please log in again."); return; }
        dropLoadingNotes(MSG_SECTION);
        plannerMsg("planner-msg", errorText(res, "Couldn't load your planner."), false);
        return;
      }
      plannerMsg("planner-msg", "");  // an earlier error is gone once a load works
      var d = res.data;
      planner.data = d;
      planner.res = res;
      planner.tasks = d.tasks;
      planner.blocks = d.timetable;
      planner.settings = d.settings || null;
      planner.defaults = d.defaults || null;
      renderPlanner();
      checkSetup();
    }).catch(function (err) {
      if (token !== planner.token) return;
      var text = failText("Today screen", err, MSG_SECTION);
      if (err && (err.network || err.timeout)) {
        dropLoadingNotes("");
        plannerMsg("planner-msg", text, false);
      } else {
        dropLoadingNotes(MSG_SECTION);
      }
    });
  }

  // After a failed load: sections still saying "Still loading…" say text instead (or go empty).
  function dropLoadingNotes(text) {
    TODAY_SECTIONS.forEach(function (sec) {
      var box = $(sec.id);
      if (!box.querySelector(".plan-loading")) return;
      if (text) sectionNote(box, text, "section-error");
      else clearChildren(box);
    });
  }

  function clearPlanner() {
    planner.token += 1;  // ignore answers still on their way
    planner.data = null; planner.res = null; planner.tasks = []; planner.blocks = [];
    planner.settings = null; planner.defaults = null; planner.editing = null; planner.studyDirty = false;
    ["today-blocks", "today-sessions", "due-soon", "at-risk", "week-view", "task-list",
     "block-list", "schedule-rows", "schedule-problems", "exam-countdown", "exam-timetable"
    ].forEach(function (id) { clearChildren($(id)); });
    closeExamAdd();
    ["planner-msg", "task-form-msg", "block-form-msg", "schedule-msg", "study-msg", "exam-msg",
     "exam-countdown-msg"].forEach(function (id) {
      plannerMsg(id, "");
    });
    $("task-form").hidden = true;
    clearPlanHelper();
    $("schedule-preview").hidden = true;
    $("schedule-text").value = "";
    $("quick-add").reset();
    $("block-form").reset();
    $("today-view").hidden = true;
    $("view-switch").hidden = true;
  }

  function renderPlanner() {
    var d = planner.data;
    if (!d) return;
    TODAY_SECTIONS.forEach(function (sec) {
      var box = $(sec.id);
      try {
        clearChildren(box);
        sec.draw(box, d);
      } catch (err) {
        sectionNote(box, failText("Today section \"" + sec.name + "\"", err, MSG_SECTION, planner.res),
                    "section-error");
      }
    });
    if (planner.studyDirty) return;
    try {
      fillStudyForm(planner.settings);
    } catch (err) {
      plannerMsg("study-msg", failText("Study times", err, MSG_SECTION, planner.res), false);
    }
  }

  function drawTodayBlocks(box, d) {
    var today = needList(d.week, "week")[0];
    needList(today.blocks, "timetable for today").forEach(function (b) {
      var li = make("li", "plan-item block-item");
      li.appendChild(make("span", "plan-time", b.start + "–" + b.end));
      li.appendChild(make("span", "plan-title", b.title));
      li.appendChild(make("span", "tag", b.event ? "today only" : b.type));
      if (b.event) li.appendChild(eventDeleteButton(b));
      box.appendChild(li);
    });
    if (!today.blocks.length) emptyItem(box, "Nothing on your timetable today.");
  }

  function drawTodaySessions(box, d) {
    var today = needList(d.week, "week")[0];
    needList(today.sessions, "study plan for today").forEach(function (s) {
      var li = make("li", "plan-item session-item");
      li.appendChild(make("span", "plan-time", s.start + "–" + s.end));
      li.appendChild(make("span", "plan-title", s.title + (s.subject ? " (" + s.subject + ")" : "")));
      if (s.difficulty === "hard") li.appendChild(make("span", "tag", "hard"));
      if (s.reason) li.appendChild(make("span", "plan-meta plan-reason", s.reason));
      var btn = make("button", "btn btn-secondary plan-btn", "Start focus");
      btn.type = "button";
      btn.setAttribute("aria-label", "Start focus: " + s.title + ", " + s.minutes + " minutes");
      btn.addEventListener("click", function () { startTaskFocus(s); });
      li.appendChild(btn);
      box.appendChild(li);
    });
    if (!today.sessions.length) emptyItem(box, "No study planned for the rest of today.");
  }

  function drawDueSoon(box, d) {
    needList(d.due_soon, "due soon list").forEach(function (t) {
      var li = make("li", "plan-item");
      li.appendChild(make("span", "plan-title", t.title));
      li.appendChild(make("span", "plan-meta", dueText(t) + " · " + t.remaining + " min left"));
      box.appendChild(li);
    });
    if (!d.due_soon.length) emptyItem(box, "Nothing due in the next 3 days.");
  }

  function drawAtRisk(box, d) {
    var items = needList(d.overdue, "overdue list").concat(needList(d.at_risk, "at risk list"));
    items.forEach(function (t) {
      var li = make("li", "plan-item");
      var overdue = t.status === "overdue";
      li.appendChild(make("span", "tag " + (overdue ? "tag-bad" : "tag-warn"), overdue ? "Overdue" : "At risk"));
      li.appendChild(make("span", "plan-title", t.title));
      li.appendChild(make("span", "plan-meta", overdue
        ? dueText(t) + " · " + t.remaining + " min left"
        : dueText(t) + " · " + t.missing + " min don't fit"));
      box.appendChild(li);
    });
    if (!items.length) emptyItem(box, "Everything fits. Nice work!");
  }

  // "This week" on the Today screen (the Progress page's chart is renderProgressWeek).
  function drawPlannerWeek(box, d) {
    needList(d.week, "week").forEach(function (day, i) {
      var col = make("section", "week-day" + (i === 0 ? " is-today" : ""));
      col.setAttribute("aria-label", day.name + " " + niceDate(day.date));
      col.appendChild(make("h3", "week-name", i === 0 ? "Today" : niceDate(day.date)));
      var ul = make("ul", "week-list");
      day.blocks.forEach(function (b) {
        ul.appendChild(make("li", "week-item week-block", b.start + "–" + b.end + " " + b.title
          + (b.event ? " (one-off)" : "")));
      });
      day.sessions.forEach(function (s) {
        var item = make("li", "week-item week-session", s.start + "–" + s.end + " " + s.title);
        if (s.reason) item.title = s.reason;
        ul.appendChild(item);
      });
      if (!ul.firstChild) ul.appendChild(make("li", "plan-empty", "Free"));
      col.appendChild(ul);
      box.appendChild(col);
    });
  }

  var STATUS_LABELS = { todo: "To do", in_progress: "In progress", done: "Done" };

  function renderTasks() {
    var list = $("task-list");
    clearChildren(list);
    needList(planner.tasks, "task list");
    var open = planner.tasks.filter(function (t) { return t.status !== "done"; });
    var done = planner.tasks.filter(function (t) { return t.status === "done"; });
    open.concat(done).forEach(function (t) {
      var li = make("li", "task-item" + (t.status === "done" ? " is-done" : ""));
      var text = make("div", "task-text");
      text.appendChild(make("span", "plan-title", t.title));
      text.appendChild(make("span", "plan-meta", [t.subject, dueText(t),
        t.remaining_minutes + " of " + t.estimated_minutes + " min left",
        t.priority + " priority", (t.difficulty || "medium") + " difficulty",
        STATUS_LABELS[t.status] || t.status].filter(Boolean).join(" · ")));
      li.appendChild(text);
      var edit = make("button", "btn btn-ghost plan-btn", "Edit");
      edit.type = "button";
      edit.setAttribute("aria-label", "Edit " + t.title);
      edit.addEventListener("click", function () { openTaskForm(t); });
      var toggle = make("button", "btn btn-secondary plan-btn", t.status === "done" ? "Reopen" : "Done");
      toggle.type = "button";
      toggle.setAttribute("aria-label", (t.status === "done" ? "Reopen " : "Mark done: ") + t.title);
      toggle.addEventListener("click", function () {
        saveTask(t.id, { status: t.status === "done" ? "todo" : "done" }, "planner-msg");
      });
      li.appendChild(edit);
      li.appendChild(toggle);
      list.appendChild(li);
    });
    if (!planner.tasks.length) emptyItem(list, "No tasks yet. Add one with the bar at the top.");
  }

  function renderBlocks() {
    var list = $("block-list");
    clearChildren(list);
    needList(planner.blocks, "timetable").forEach(function (b) {
      var li = make("li", "plan-item block-item");
      li.appendChild(make("span", "plan-time", DAY_NAMES[b.day].slice(0, 3) + " " + b.start + "–" + b.end));
      li.appendChild(make("span", "plan-title", b.title));
      li.appendChild(make("span", "tag", b.type));
      var del = make("button", "btn btn-ghost plan-btn", "Delete");
      del.type = "button";
      del.setAttribute("aria-label", "Delete " + b.title + " on " + DAY_NAMES[b.day]);
      del.addEventListener("click", function () {
        api("DELETE", "/api/timetable/" + b.id).then(function (res) {
          if (!res.ok) { plannerFailed(res, "block-form-msg", "Couldn't delete that block."); return; }
          loadPlanner();
        }).catch(function (err) { plannerMsg("block-form-msg", failText("renderBlocks", err), false); });
      });
      li.appendChild(del);
      list.appendChild(li);
    });
    if (!planner.blocks.length) emptyItem(list, "No blocks yet.");
  }

  // "Start focus" on a planned session: the focus timer runs for that session's minutes, and
  // when it finishes the minutes count against the task (recordFocus sends task_id).
  function startTaskFocus(s) {
    if (s.task_id === null || s.task_id === undefined) return;
    timer.task = { id: s.task_id, title: s.title, minutes: Math.max(1, Math.min(120, s.minutes)) };
    setTimerTab("focus", false);
    loadStage("focus");
    setTimerOpen(true, false);
    startTimer();
  }

  // ---- tasks
  function addQuickTask(evt) {
    evt.preventDefault();
    var title = $("qa-title").value.trim();
    var date = $("qa-date").value;
    if (!title) { plannerMsg("planner-msg", "Type what you need to do first.", false); $("qa-title").focus(); return; }
    if (!date) { plannerMsg("planner-msg", "Pick a deadline.", false); $("qa-date").focus(); return; }
    $("qa-add").disabled = true;
    api("POST", "/api/tasks", { title: title, due_date: date, estimated_minutes: QUICK_ADD_MINUTES,
                                priority: "medium" }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "planner-msg", "Couldn't add the task."); return; }
      $("qa-title").value = "";
      plannerMsg("planner-msg", "Added. Edit it under My tasks to set the minutes and priority.", true);
      loadPlanner();
    }).catch(function (err) {
      plannerMsg("planner-msg", failText("addQuickTask", err), false);
    }).then(function () { $("qa-add").disabled = false; });
  }

  function openTaskForm(t) {
    planner.editing = t.id;
    $("tf-title").value = t.title;
    $("tf-subject").value = t.subject || "";
    $("tf-minutes").value = t.estimated_minutes;
    $("tf-date").value = t.due_date;
    $("tf-time").value = t.due_time || "";
    $("tf-priority").value = t.priority;
    $("tf-difficulty").value = t.difficulty || "medium";
    $("tf-status").value = t.status;
    $("tf-notes").value = t.notes || "";
    plannerMsg("task-form-msg", "");
    $("task-form").hidden = false;
    $("tf-title").focus();
  }

  function closeTaskForm() {
    planner.editing = null;
    $("task-form").hidden = true;
  }

  function saveTask(id, body, msgId) {
    return api("PATCH", "/api/tasks/" + id, body).then(function (res) {
      if (!res.ok) { plannerFailed(res, msgId, "Couldn't save the task."); return false; }
      loadPlanner();
      return true;
    }).catch(function (err) { plannerMsg(msgId, failText("saveTask", err), false); return false; });
  }

  function submitTaskForm(evt) {
    evt.preventDefault();
    if (planner.editing === null) return;
    var minutes = Number($("tf-minutes").value);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 600) {
      plannerMsg("task-form-msg", "Minutes needed: a whole number from 5 to 600.", false); return;
    }
    if (!$("tf-title").value.trim()) { plannerMsg("task-form-msg", "The task needs a title.", false); return; }
    if (!$("tf-date").value) { plannerMsg("task-form-msg", "Pick a due date.", false); return; }
    saveTask(planner.editing, {
      title: $("tf-title").value.trim(), subject: $("tf-subject").value.trim(),
      estimated_minutes: minutes, due_date: $("tf-date").value, due_time: $("tf-time").value || null,
      priority: $("tf-priority").value, difficulty: $("tf-difficulty").value,
      status: $("tf-status").value, notes: $("tf-notes").value.trim()
    }, "task-form-msg").then(function (ok) { if (ok) closeTaskForm(); });
  }

  function deleteTask() {
    if (planner.editing === null) return;
    if (!window.confirm("Delete this task?")) return;
    api("DELETE", "/api/tasks/" + planner.editing).then(function (res) {
      if (!res.ok) { plannerFailed(res, "task-form-msg", "Couldn't delete the task."); return; }
      closeTaskForm();
      loadPlanner();
    }).catch(function (err) { plannerMsg("task-form-msg", failText("deleteTask", err), false); });
  }

  // ---- timetable
  function fillDaySelect(select, value) {
    clearChildren(select);
    DAY_NAMES.forEach(function (name, i) {
      var o = make("option", "", name);
      o.value = String(i);
      select.appendChild(o);
    });
    select.value = String(value || 0);
  }

  function typeSelect(value) {
    var s = make("select", "type-select");
    BLOCK_TYPES.forEach(function (t) {
      var o = make("option", "", t.charAt(0).toUpperCase() + t.slice(1));
      o.value = t;
      s.appendChild(o);
    });
    s.value = BLOCK_TYPES.indexOf(value) >= 0 ? value : "other";
    return s;
  }

  // The same checks the server makes, so most mistakes are shown at once.
  function blockProblem(b) {
    if (!(b.day >= 0 && b.day <= 6)) return "Pick a day.";
    if (!/^\d{2}:\d{2}$/.test(b.start) || !/^\d{2}:\d{2}$/.test(b.end)) return "Enter a start and an end time.";
    if (b.end <= b.start) return "The end must be after the start.";
    if (!b.title) return "Give the block a title.";
    return "";
  }

  function addBlock(evt) {
    evt.preventDefault();
    var b = { day: Number($("bf-day").value), start: $("bf-start").value, end: $("bf-end").value,
              title: $("bf-title").value.trim(), type: $("bf-type").value };
    var problem = blockProblem(b);
    if (problem) { plannerMsg("block-form-msg", problem, false); return; }
    api("POST", "/api/timetable", b).then(function (res) {
      if (!res.ok) { plannerFailed(res, "block-form-msg", "Couldn't add the block."); return; }
      plannerMsg("block-form-msg", "");
      $("bf-title").value = "";
      loadPlanner();
    }).catch(function (err) { plannerMsg("block-form-msg", failText("addBlock", err), false); });
  }

  // "Type your schedule in words": the AI only makes a PREVIEW. The student checks and edits
  // every row, and nothing is saved until they press Save (POST /api/timetable/confirm).
  function readSchedule() {
    var text = $("schedule-text").value.trim();
    if (!text) { plannerMsg("schedule-msg", "Type your schedule first.", false); return; }
    $("schedule-read").disabled = true;
    plannerMsg("schedule-msg", "Reading your schedule…", true);
    api("POST", "/api/timetable/parse", { text: text }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "schedule-msg", "Couldn't read that schedule."); return; }
      plannerMsg("schedule-msg", "");
      showPreview(res.data.blocks || [], res.data.problems || []);
    }).catch(function (err) {
      plannerMsg("schedule-msg", failText("readSchedule", err), false);
    }).then(function () { $("schedule-read").disabled = false; });
  }

  function previewRow(b) {
    var li = make("li", "schedule-row");
    var day = make("select", "day-select");
    fillDaySelect(day, b.day);
    day.setAttribute("aria-label", "Day");
    var start = make("input");
    start.type = "time"; start.value = b.start || ""; start.setAttribute("aria-label", "Start");
    var end = make("input");
    end.type = "time"; end.value = b.end || ""; end.setAttribute("aria-label", "End");
    var title = make("input");
    title.type = "text"; title.maxLength = 60; title.value = b.title || ""; title.setAttribute("aria-label", "Title");
    var type = typeSelect(b.type);
    type.setAttribute("aria-label", "Type");
    var remove = make("button", "btn btn-ghost plan-btn", "Remove");
    remove.type = "button";
    remove.addEventListener("click", function () {
      li.parentNode.removeChild(li);
      if (!$("schedule-rows").firstChild) hidePreview();
    });
    [day, start, end, title, type, remove].forEach(function (e) { li.appendChild(e); });
    return li;
  }

  function showPreview(blocks, problems) {
    var rows = $("schedule-rows");
    var probs = $("schedule-problems");
    clearChildren(rows);
    clearChildren(probs);
    problems.forEach(function (p) { probs.appendChild(make("li", "", p)); });
    blocks.forEach(function (b) { rows.appendChild(previewRow(b)); });
    $("schedule-preview").hidden = false;
    if (!blocks.length) {
      plannerMsg("schedule-msg", "No timetable blocks were found in that text.", false);
      $("schedule-preview").hidden = !problems.length;
      $("schedule-save").hidden = true;
      return;
    }
    $("schedule-save").hidden = false;
    var first = rows.querySelector("select");
    if (first) first.focus();
  }

  function hidePreview() {
    $("schedule-preview").hidden = true;
    clearChildren($("schedule-rows"));
    clearChildren($("schedule-problems"));
  }

  function saveSchedule() {
    var items = $("schedule-rows").querySelectorAll("li");
    var blocks = [];
    for (var i = 0; i < items.length; i++) {
      var f = items[i].querySelectorAll("select, input");
      var b = { day: Number(f[0].value), start: f[1].value, end: f[2].value,
                title: f[3].value.trim(), type: f[4].value };
      var problem = blockProblem(b);
      if (problem) { plannerMsg("schedule-msg", "Row " + (i + 1) + ": " + problem, false); f[0].focus(); return; }
      blocks.push(b);
    }
    if (!blocks.length) return;
    $("schedule-save").disabled = true;
    api("POST", "/api/timetable/confirm", { confirmed: true, blocks: blocks }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "schedule-msg", "Couldn't save the blocks."); return; }
      hidePreview();
      $("schedule-text").value = "";
      plannerMsg("schedule-msg", "Saved " + blocks.length + " block" + (blocks.length === 1 ? "" : "s") + ".", true);
      loadPlanner();
    }).catch(function (err) {
      plannerMsg("schedule-msg", failText("saveSchedule", err), false);
    }).then(function () { $("schedule-save").disabled = false; });
  }

  // ---- study settings
  function buildStudyDays() {
    var box = $("study-days");
    clearChildren(box);
    DAY_NAMES.forEach(function (name, i) {
      var row = make("div", "study-day");
      var label = make("label", "study-day-name");
      var on = make("input");
      on.type = "checkbox"; on.id = "sd-on-" + i;
      label.appendChild(on);
      label.appendChild(make("span", "", name));
      var start = make("input");
      start.type = "time"; start.id = "sd-start-" + i; start.setAttribute("aria-label", name + " from");
      var end = make("input");
      end.type = "time"; end.id = "sd-end-" + i; end.setAttribute("aria-label", name + " until");
      on.addEventListener("change", function () { start.disabled = end.disabled = !on.checked; });
      row.appendChild(label);
      row.appendChild(start);
      row.appendChild(make("span", "study-to", "to"));
      row.appendChild(end);
      box.appendChild(row);
    });
  }

  function fillStudyForm(s) {
    if (!s) return;
    s.windows.forEach(function (w, i) {
      $("sd-on-" + i).checked = !!w;
      $("sd-start-" + i).value = w ? w.start : "16:00";
      $("sd-end-" + i).value = w ? w.end : "18:00";
      $("sd-start-" + i).disabled = $("sd-end-" + i).disabled = !w;
    });
    $("set-max").value = s.max_daily;
    $("set-session").value = s.session_minutes;
    $("set-break").value = s.break_minutes;
  }

  function saveStudy(evt) {
    evt.preventDefault();
    var windows = [];
    for (var i = 0; i < 7; i++) {
      if (!$("sd-on-" + i).checked) { windows.push(null); continue; }
      var w = { start: $("sd-start-" + i).value, end: $("sd-end-" + i).value };
      if (!w.start || !w.end || w.end <= w.start) {
        plannerMsg("study-msg", DAY_NAMES[i] + ": the study time must end after it starts.", false); return;
      }
      windows.push(w);
    }
    var body = { windows: windows, max_daily: Number($("set-max").value),
                 session_minutes: Number($("set-session").value), break_minutes: Number($("set-break").value) };
    api("PUT", "/api/timetable/settings", body).then(function (res) {
      if (!res.ok) { plannerFailed(res, "study-msg", "Couldn't save the settings."); return; }
      planner.studyDirty = false;
      plannerMsg("study-msg", "Saved. Your plan is updated.", true);
      loadPlanner();
    }).catch(function (err) { plannerMsg("study-msg", failText("saveStudy", err), false); });
  }

  function initPlanner() {
    onEach("#view-switch button", function () {
      var view = this.getAttribute("data-view");
      if (view === "today") showToday();
      else if (view === "journal") showJournal();
      else if (view === "progress") showProgress();
      else showTutor();
    });
    $("open-tutor").addEventListener("click", showTutor);
    $("quick-add").addEventListener("submit", addQuickTask);
    $("task-form").addEventListener("submit", submitTaskForm);
    $("tf-cancel").addEventListener("click", closeTaskForm);
    $("tf-delete").addEventListener("click", deleteTask);
    fillDaySelect($("bf-day"), 0);
    $("block-form").addEventListener("submit", addBlock);
    $("schedule-read").addEventListener("click", readSchedule);
    $("schedule-cancel").addEventListener("click", function () {
      hidePreview();
      plannerMsg("schedule-msg", "Nothing was saved.", true);
    });
    $("schedule-save").addEventListener("click", saveSchedule);
    buildStudyDays();
    $("study-form").addEventListener("input", function () { planner.studyDirty = true; });
    $("study-form").addEventListener("change", function () { planner.studyDirty = true; });
    $("study-form").addEventListener("submit", saveStudy);
    $("study-defaults").addEventListener("click", function () {
      fillStudyForm(planner.defaults);
      planner.studyDirty = true;
      plannerMsg("study-msg", "Defaults filled in. Press Save settings to use them.", true);
    });
    initPlanHelper();
    // coming back to the tab after a while: plan again from the new "now"
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && account.user && !$("today-view").hidden) loadPlanner();
    });
  }

  // ---------- Exams on the Today screen: the next exam's countdown and the exam timetable,
  // drawn from /api/today's "exams" (exams.py counts the days in the school's time zone,
  // APP_TIMEZONE, skips the student's days off and picks the bar's colour). Junior words have
  // stars; Roman Urdu words use English letters only.
  var EXAM_WORDS = {
    en: {
      heading: "Next exam", timetable: "My exam timetable", add: "Add exams",
      addFirst: "Add your exam dates", none: "No exams yet. Add them and I'll count down the days with you.",
      empty: "No exams yet.",
      days: function (n) { return n + " days left"; }, tomorrow: "Tomorrow!", today: "Today, good luck! 🍀",
      studyDays: function (n) { return n === 1 ? "1 study day left" : n + " study days left"; },
      noStudyDays: "No study days left before it. Rest well and do your best!",
      since: function (date, pct) { return "Getting ready since " + date + " · " + pct + "% of the way"; },
      bar: "How close the exam is",
      chipDays: function (n) { return "in " + n + " days"; }, chipTomorrow: "Tomorrow", chipToday: "Today",
      done: "Done ✓", clash: function (other) { return "Clash: same time as " + other; },
      planRevision: "Plan revision", edit: "Edit", del: "Delete", sure: "Sure? Delete",
      hours: "Total hours of revision", difficulty: "How hard is it for you?",
      diff: { hard: "Hard", medium: "Medium", light: "Light" }, make: "Make my revision plan", cancel: "Cancel",
      formAdd: "Add an exam", formEdit: "Edit exam", save: "Save exam",
      aiTitle: "Type, say or paste your exam timetable", textLabel: "One exam per line is easiest",
      read: "Make a preview", addAll: "Add all",
      hint: "Check every exam and fix what's wrong. Nothing is saved until you press Add all.",
      labels: { subject: "Subject", paper: "Paper or component (optional)", date: "Date",
                time: "Start time (optional)", duration: "Duration in minutes (optional)",
                place: "Place (optional)", revise: "Start revising from (optional)", notes: "Notes (optional)" },
      revisionAdded: function (h, date) { return "Added " + h + (h === 1 ? " hour" : " hours") + " of revision, due " + date + ". Your study plan now includes it."; },
      added: function (n) { return "Added " + n + (n === 1 ? " exam." : " exams."); },
      saved: "Exam saved.", deleted: "Exam deleted.", reading: "Reading your exams…",
      needSubject: "Please type the subject.", needDate: "Please pick the exam date.",
      badDuration: "Duration: a whole number of minutes from 10 to 600.",
      badHours: "Hours: a whole number from 1 to 60.",
      nothingFound: "I couldn't find any exams in that. Try one per line, like \"Chemistry Paper 2, 12 May 2027, AM\".",
      typeFirst: "Type, say or paste your exams first.", nothingSaved: "Nothing was saved."
    },
    enJ: {
      heading: "Your next big test ⭐", timetable: "My test calendar", add: "Add tests",
      addFirst: "Add your test dates ⭐", none: "No tests yet! Add them and Hoot will count down with you 🦉",
      empty: "No tests yet!",
      days: function (n) { return n + " days to go! ⭐"; }, tomorrow: "Tomorrow! You've got this ⭐",
      today: "Today! Good luck, superstar! 🍀",
      studyDays: function (n) { return n + (n === 1 ? " practice day" : " practice days") + " to get ready"; },
      noStudyDays: "No practice days left. Sleep well, you can do it! ⭐",
      planRevision: "Plan my practice ⭐", hours: "How many hours of practice?", difficulty: "Is it tricky for you?",
      diff: { hard: "Tricky", medium: "Okay", light: "Easy" }, make: "Make my practice plan ⭐",
      done: "Done ✓ ⭐", formAdd: "Add a test", formEdit: "Change test", save: "Save test",
      revisionAdded: function (h, date) { return "Yay! " + h + (h === 1 ? " hour" : " hours") + " of practice added, ready by " + date + " ⭐"; },
      added: function (n) { return "Yay! Added " + n + (n === 1 ? " test ⭐" : " tests ⭐"); }
    },
    ur: {
      heading: "Agla exam", timetable: "Mera exam timetable", add: "Exams add karein",
      addFirst: "Apni exam dates add karein", none: "Abhi koi exam nahi. Add karein, hum mil kar din ginenge.",
      empty: "Abhi koi exam nahi.",
      days: function (n) { return n + " din baqi"; }, tomorrow: "Kal hai!", today: "Aaj hai, good luck! 🍀",
      studyDays: function (n) { return n + " parhai ke din baqi"; },
      noStudyDays: "Ab parhai ka koi din nahi bacha. Aaram karein aur achha karein!",
      since: function (date, pct) { return date + " se tayyari · " + pct + "% rasta tay"; },
      bar: "Exam kitna qareeb hai",
      chipDays: function (n) { return n + " din"; }, chipTomorrow: "Kal", chipToday: "Aaj",
      done: "Ho gaya ✓", clash: function (other) { return "Takraao: isi waqt " + other + " bhi hai"; },
      planRevision: "Revision plan karein", edit: "Badlein", del: "Hata dein", sure: "Pakka? Hata dein",
      hours: "Revision ke kul ghante", difficulty: "Ye aap ke liye kitna mushkil hai?",
      diff: { hard: "Mushkil", medium: "Theek", light: "Aasan" }, make: "Revision plan banayein", cancel: "Cancel",
      formAdd: "Exam add karein", formEdit: "Exam badlein", save: "Exam save karein",
      aiTitle: "Apna exam timetable likhein, bolein ya paste karein", textLabel: "Har line mein ek exam sab se aasan hai",
      read: "Preview banayein", addAll: "Sab add karein",
      hint: "Har exam check karein. Jab tak aap \"Sab add karein\" nahi dabate, kuch save nahi hota.",
      labels: { subject: "Mazmoon (subject)", paper: "Paper (zaroori nahi)", date: "Tareekh",
                time: "Shuru ka waqt (zaroori nahi)", duration: "Kitne minute (zaroori nahi)",
                place: "Jagah (zaroori nahi)", revise: "Revision kab se shuru (zaroori nahi)", notes: "Notes (zaroori nahi)" },
      revisionAdded: function (h, date) { return h + " ghante ki revision add ho gayi, " + date + " tak. Aap ka study plan update ho gaya."; },
      added: function (n) { return n + " exam add ho gaye."; },
      saved: "Exam save ho gaya.", deleted: "Exam hata diya.", reading: "Aap ke exams parh raha hoon…",
      needSubject: "Mazmoon likhein.", needDate: "Exam ki tareekh chunein.",
      badDuration: "Minute: 10 se 600 tak poora number.", badHours: "Ghante: 1 se 60 tak poora number.",
      nothingFound: "Is mein koi exam nahi mila. Har line mein ek likhein, jaise \"Chemistry Paper 2, 12 May 2027, AM\".",
      typeFirst: "Pehle apne exams likhein, bolein ya paste karein.", nothingSaved: "Kuch save nahi hua."
    },
    urJ: {
      heading: "Agla test ⭐", timetable: "Mera test calendar", add: "Tests add karein",
      addFirst: "Apne test ki dates add karein ⭐", none: "Abhi koi test nahi! Add karein, Hoot din ginega 🦉",
      days: function (n) { return n + " din baqi! ⭐"; }, tomorrow: "Kal hai! Aap kar sakte ho ⭐",
      today: "Aaj hai! Good luck, superstar! 🍀", planRevision: "Practice plan karein ⭐",
      make: "Practice plan banayein ⭐", done: "Ho gaya ✓ ⭐"
    }
  };

  function examLanguage() { return state.language === "roman_ur" ? "roman_ur" : "en"; }

  // The words for this language and audience (a junior word where there is one).
  function examWords() {
    var ur = examLanguage() === "roman_ur";
    var base = EXAM_WORDS[ur ? "ur" : "en"];
    var junior = state.audience === "junior" ? EXAM_WORDS[ur ? "urJ" : "enJ"] : {};
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = junior[k] !== undefined ? junior[k] : base[k]; });
    return out;
  }

  function examName(e) { return e.subject + (e.paper ? " · " + e.paper : ""); }
  function examDate(iso) {
    var p = String(iso || "").split("-");
    if (p.length !== 3) return String(iso || "");
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined,
      { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  function examWhen(e) {
    var parts = [examDate(e.date)];
    if (e.start_time) parts.push(e.start_time);
    if (e.duration) parts.push(e.duration + " min");
    if (e.place) parts.push(e.place);
    return parts.join(" · ");
  }
  function examDaysText(w, n) { return n === 0 ? w.today : n === 1 ? w.tomorrow : w.days(n); }
  function examChipText(w, c) {
    if (c.past) return w.done;
    return c.days_left === 0 ? w.chipToday : c.days_left === 1 ? w.chipTomorrow : w.chipDays(c.days_left);
  }
  function examById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function examClashText(w, exam, list) {
    var names = exam.clashes_with.map(function (id) {
      var other = examById(list, id);
      return other ? examName(other) : "";
    }).filter(Boolean);
    return names.length ? w.clash(names.join(", ")) : "";
  }
  function needExams(d) {
    var x = d.exams;
    if (!x || !Array.isArray(x.exams)) throw new Error("/api/today sent no exams");
    return x;
  }

  function drawExamCountdown(box, d) {
    var x = needExams(d), w = examWords();
    $("exam-countdown-heading").textContent = w.heading;
    if (!x.next) {
      box.appendChild(make("p", "hint", w.none));
      var add = make("button", "btn btn-primary", w.addFirst);
      add.type = "button";
      add.addEventListener("click", function () { openExamAdd(); });
      box.appendChild(add);
      return;
    }
    var e = x.next, c = e.countdown;
    var wrap = make("div", "exam-next");
    wrap.setAttribute("data-tone", c.tone);
    wrap.appendChild(make("p", "exam-subject", examName(e)));
    wrap.appendChild(make("p", "exam-days", examDaysText(w, c.days_left)));
    wrap.appendChild(make("p", "exam-when", examWhen(e)));
    var bar = make("div", "exam-bar");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(c.progress));
    bar.setAttribute("aria-label", w.bar);
    var fill = make("div", "exam-bar-fill");
    fill.style.width = c.progress + "%";
    bar.appendChild(fill);
    wrap.appendChild(bar);
    wrap.appendChild(make("p", "exam-since", w.since(niceDate(c.start), c.progress)));
    if (state.audience === "junior") {  // a star for every fifth of the way
      var stars = make("p", "exam-stars");
      stars.setAttribute("aria-hidden", "true");
      for (var i = 0; i < 5; i++) {
        stars.appendChild(make("span", i < Math.round(c.progress / 20) ? "star on" : "star", "★"));
      }
      wrap.appendChild(stars);
    }
    wrap.appendChild(make("p", "exam-study-days",
      c.days_left > 0 && c.study_days_left > 0 ? w.studyDays(c.study_days_left) : w.noStudyDays));
    var clash = examClashText(w, e, x.exams);
    if (clash) wrap.appendChild(make("p", "chip bad exam-clash", clash));
    var actions = make("div", "row exam-actions");
    if (c.days_left >= 1) {
      var plan = make("button", "btn btn-secondary", w.planRevision);
      plan.type = "button";
      plan.addEventListener("click", function () { openRevision(e, wrap, "exam-countdown-msg"); });
      actions.appendChild(plan);
    }
    wrap.appendChild(actions);
    box.appendChild(wrap);
  }

  function drawExamTimetable(box, d) {
    var x = needExams(d), w = examWords();
    applyExamWords(w);
    if (!x.exams.length) { box.appendChild(make("p", "plan-empty", w.empty)); return; }
    var month = null, list = null;
    x.exams.forEach(function (e) {
      if (e.month !== month) {
        month = e.month;
        var p = month.split("-");
        box.appendChild(make("h3", "exam-month", new Date(+p[0], +p[1] - 1, 1).toLocaleDateString(undefined,
          { month: "long", year: "numeric" })));
        list = make("ul", "exam-list");
        box.appendChild(list);
      }
      list.appendChild(examRow(e, x.exams, w));
    });
  }

  function examRow(e, all, w) {
    var c = e.countdown;
    var li = make("li", "exam-row" + (c.past ? " past" : "") + (e.clashes_with.length ? " clash" : ""));
    var main = make("div", "exam-row-main");
    main.appendChild(make("span", "exam-row-title", examName(e)));
    main.appendChild(make("span", "exam-row-meta", examWhen(e)));
    if (e.notes) main.appendChild(make("span", "exam-row-meta", e.notes));
    var clash = examClashText(w, e, all);
    if (clash) main.appendChild(make("span", "chip bad exam-clash", clash));
    li.appendChild(main);
    var chip = make("span", "exam-chip", examChipText(w, c));
    chip.setAttribute("data-tone", c.tone);
    li.appendChild(chip);
    var actions = make("div", "exam-row-actions");
    if (c.days_left >= 1) {
      var plan = make("button", "btn btn-ghost plan-btn", w.planRevision);
      plan.type = "button";
      plan.setAttribute("aria-label", w.planRevision + ": " + examName(e));
      plan.addEventListener("click", function () { openRevision(e, li, "exam-msg"); });
      actions.appendChild(plan);
    }
    var edit = make("button", "btn btn-ghost plan-btn", w.edit);
    edit.type = "button";
    edit.setAttribute("aria-label", w.edit + ": " + examName(e));
    edit.addEventListener("click", function () { editExam(e); });
    var del = make("button", "btn btn-ghost plan-btn", w.del);
    del.type = "button";
    del.setAttribute("aria-label", w.del + ": " + examName(e));
    del.addEventListener("click", function () { deleteExam(e, del); });
    actions.appendChild(edit);
    actions.appendChild(del);
    li.appendChild(actions);
    return li;
  }

  // ---------- Journal: a private diary (logged-in students only). The server encrypts every
  // entry with a key made from the student's password. Nothing here goes to the AI or into
  // browser storage, and the page is emptied on log out (a shared laptop).
  var JOURNAL_PROMPTS = {
    senior: { learned: "What did I learn today?", hard: "What was hard?",
              proud: "One thing I'm proud of", text: "Free writing", mood: "How do I feel today?" },
    junior: { learned: "What new thing did I learn?", hard: "What was tricky?",
              proud: "What made me happy or proud?", text: "Write anything you like",
              mood: "How do I feel?" }
  };
  var JOURNAL_FIELDS = ["learned", "hard", "proud"];
  var JOURNAL_MAX_WORDS = 1000;
  var JOURNAL_AUTOSAVE_MS = 10000;  // the draft is saved every 10 seconds while it changes
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July",
                     "August", "September", "October", "November", "December"];
  var jr = { today: null, dates: [], streak: 0, viewing: null, mood: null, dirty: false,
             saving: null, interval: null, month: null, token: 0 };

  function wordCount(text) {
    var t = String(text || "").trim();
    return t ? t.split(/\s+/).length : 0;
  }

  function journalMsg(text, ok) {
    var el = $("journal-msg");
    el.textContent = text || "";
    el.className = "status-msg " + (ok ? "ok" : "bad");
    el.hidden = !text;
  }

  function journalOpen() { return !$("journal").hidden; }

  // A failed journal request: 401 means the login ended, or the key is gone from the server's
  // memory (it restarted): logging in again makes the key again.
  function journalFailed(res, fallback) {
    if (res.status === 401) {
      clearJournal();
      leaveAccount(res.data && res.data.locked
        ? "Your journal is locked. Please log in again to open it." : "Please log in again.");
      return;
    }
    journalMsg(errorText(res, fallback), false);
  }

  function journalLabels() {
    var words = JOURNAL_PROMPTS[state.audience] || JOURNAL_PROMPTS.senior;
    JOURNAL_FIELDS.concat(["text"]).forEach(function (k) { $("jp-" + k + "-label").textContent = words[k]; });
    $("mood-label").textContent = words.mood;
  }

  function setMood(mood) {
    jr.mood = mood || null;
    var buttons = $("mood-picker").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute("data-mood") === jr.mood));
    }
  }

  function renderWords() {
    var n = wordCount($("jp-text").value);
    var el = $("jp-words");
    el.textContent = n.toLocaleString() + " / " + JOURNAL_MAX_WORDS.toLocaleString() + " words";
    el.classList.toggle("over", n > JOURNAL_MAX_WORDS);
    return n;
  }

  function fillJournal(entry) {
    entry = entry || {};
    var prompts = entry.prompts || {};
    JOURNAL_FIELDS.forEach(function (k) { $("jp-" + k).value = String(prompts[k] || ""); });
    $("jp-text").value = String(entry.text || "");
    setMood(entry.mood);
    renderWords();
  }

  function setReadOnly(on) {
    JOURNAL_FIELDS.concat(["text"]).forEach(function (k) { $("jp-" + k).readOnly = on; });
    var buttons = $("mood-picker").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = on;
    $("journal-save").hidden = on;
  }

  function journalBody() {
    var prompts = {};
    JOURNAL_FIELDS.forEach(function (k) { prompts[k] = $("jp-" + k).value; });
    return { mood: jr.mood, prompts: prompts, text: $("jp-text").value };
  }

  function markDirty() {
    if (jr.viewing) return;
    jr.dirty = true;
    $("journal-saved").textContent = "Not saved yet";
  }

  function savedAt() {
    return "Saved at " + new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }

  // Save today's page (autosave, the Save button, leaving the page). Always resolves.
  function saveJournal(manual) {
    if (jr.saving) return jr.saving;
    if (!account.user || !jr.today || jr.viewing || (!jr.dirty && !manual)) return Promise.resolve();
    if (renderWords() > JOURNAL_MAX_WORDS) {
      journalMsg("Free writing can be at most 1,000 words. Please make it a little shorter.", false);
      return Promise.resolve();
    }
    jr.dirty = false;
    var token = jr.token;
    $("journal-saved").textContent = "Saving…";
    jr.saving = api("PUT", "/api/journal/" + jr.today, journalBody()).then(function (res) {
      if (token !== jr.token) return;
      if (!res.ok) { jr.dirty = true; $("journal-saved").textContent = ""; journalFailed(res, "Couldn't save your page."); return; }
      journalMsg("");
      jr.dates = res.data.dates || [];
      jr.streak = res.data.streak || 0;
      if (!jr.dirty) $("journal-saved").textContent = savedAt();
      renderStreak();
      renderCalendar();
    }).catch(function (err) {
      if (token !== jr.token) return;
      jr.dirty = true;
      $("journal-saved").textContent = "";
      journalMsg(failText("saveJournal", err), false);
    }).then(function () { jr.saving = null; });
    return jr.saving;
  }

  function renderStreak() {
    var n = jr.streak;
    $("journal-streak").textContent = n ? "🔥 " + n + (n === 1 ? " day" : " days") + " in a row" : "";
  }

  function isoOf(y, m, d) { return y + "-" + pad2(m + 1) + "-" + pad2(d); }

  function renderCalendar() {
    var box = $("cal-days");
    clearChildren(box);
    if (!jr.month) return;
    var y = jr.month.getFullYear(), m = jr.month.getMonth();
    $("cal-title").textContent = MONTH_NAMES[m] + " " + y;
    var lead = (new Date(y, m, 1).getDay() + 6) % 7;  // Monday first
    for (var i = 0; i < lead; i++) box.appendChild(make("span", "cal-blank"));
    var days = new Date(y, m + 1, 0).getDate();
    var selected = jr.viewing || jr.today;
    for (var d = 1; d <= days; d++) {
      var iso = isoOf(y, m, d);
      var has = jr.dates.indexOf(iso) !== -1;
      var cell = make(has ? "button" : "span", "cal-day", d);
      if (iso === jr.today) { cell.classList.add("is-today"); cell.setAttribute("aria-current", "date"); }
      if (jr.today && iso > jr.today) cell.classList.add("is-future");
      if (iso === selected) cell.classList.add("is-selected");
      if (has) {
        cell.type = "button";
        cell.classList.add("has-entry");
        cell.setAttribute("aria-label", "Read your page from " + niceDate(iso));
        cell.addEventListener("click", openDay.bind(null, iso));
      }
      box.appendChild(cell);
    }
  }

  function moveMonth(step) {
    if (!jr.month) return;
    jr.month = new Date(jr.month.getFullYear(), jr.month.getMonth() + step, 1);
    renderCalendar();
  }

  function showViewing(iso) {
    jr.viewing = iso;
    setReadOnly(!!iso);
    $("journal-viewing").hidden = !iso;
    $("journal-viewing-text").textContent = iso ? "Reading your page from " + niceDate(iso) : "";
    $("journal-page-title").textContent = iso ? "An earlier page" : "Today's page";
    $("journal-saved").textContent = "";
  }

  // Open an earlier page to read (today's page is saved first).
  function openDay(iso) {
    if (iso === jr.today) { loadJournal(); return; }
    saveJournal(false).then(function () {
      var token = ++jr.token;
      return api("GET", "/api/journal/" + iso).then(function (res) {
        if (token !== jr.token) return;
        if (!res.ok) { journalFailed(res, "Couldn't open that page."); return; }
        showViewing(iso);
        fillJournal(res.data.entry);
        renderCalendar();
      });
    }).catch(function (err) { journalMsg(failText("openDay", err), false); });
  }

  function loadJournal() {
    if (!account.user) return;
    var token = ++jr.token;
    api("GET", "/api/journal?today=" + localDate(new Date())).then(function (res) {
      if (token !== jr.token || !account.user) return;
      if (!res.ok) { journalFailed(res, "Couldn't open your journal."); return; }
      journalMsg("");
      jr.today = res.data.today;
      jr.dates = res.data.dates || [];
      jr.streak = res.data.streak || 0;
      jr.dirty = false;
      var p = jr.today.split("-");
      jr.month = new Date(+p[0], +p[1] - 1, 1);
      showViewing(null);
      fillJournal(res.data.entry);
      $("journal-date").textContent = niceDate(jr.today);
      renderStreak();
      renderCalendar();
    }).catch(function (err) {
      if (token === jr.token) journalMsg(failText("loadJournal", err), false);
    });
  }

  function stopAutosave() {
    if (jr.interval) clearInterval(jr.interval);
    jr.interval = null;
  }

  function showJournal() {
    pauseLesson();
    if (!account.user) return;
    $("welcome").hidden = true;
    $("app-view").hidden = true;
    $("today-view").hidden = true;
    $("audience-switch").hidden = true;
    $("new-session").hidden = true;
    $("progress").hidden = true;
    $("journal").hidden = false;
    setViewSwitch("journal");
    journalLabels();
    crossFade($("journal"));
    loadJournal();
    stopAutosave();
    jr.interval = setInterval(function () { saveJournal(false); }, JOURNAL_AUTOSAVE_MS);
  }

  // Leaving the journal for another screen: save the draft, stop the autosave.
  function hideJournal() {
    if (!journalOpen()) return;
    saveJournal(false);
    stopAutosave();
    $("journal").hidden = true;
  }

  // Log out or account deleted: forget everything on the page (no save).
  function clearJournal() {
    stopAutosave();
    jr.token += 1;  // ignore answers still on their way
    jr.today = null; jr.dates = []; jr.streak = 0; jr.mood = null; jr.dirty = false;
    jr.month = null; jr.saving = null;
    showViewing(null);
    fillJournal(null);
    journalMsg("");
    renderStreak();
    clearChildren($("cal-days"));
    $("cal-title").textContent = "";
    $("journal-date").textContent = "";
    $("journal").hidden = true;
  }

  function initJournal() {
    onEach("#mood-picker button", function () {
      if (jr.viewing) return;
      var mood = this.getAttribute("data-mood");
      setMood(jr.mood === mood ? null : mood);  // choose it again to clear it
      markDirty();
    });
    JOURNAL_FIELDS.concat(["text"]).forEach(function (k) { $("jp-" + k).addEventListener("input", markDirty); });
    $("jp-text").addEventListener("input", renderWords);
    $("journal-form").addEventListener("submit", function (evt) { evt.preventDefault(); saveJournal(true); });
    $("journal-back").addEventListener("click", loadJournal);
    $("cal-prev").addEventListener("click", function () { moveMonth(-1); });
    $("cal-next").addEventListener("click", function () { moveMonth(1); });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden && account.user && journalOpen()) saveJournal(false);
    });
  }

  // ---------- Progress (logged-in students): totals worked out by the server (progress.py)
  // from the activity log, finished tasks and journal dates. Charts are inline SVG built here
  // with createElementNS (no libraries); every chart has a text summary for screen readers.
  var SVG_NS = "http://www.w3.org/2000/svg";  // the SVG namespace NAME: nothing is loaded from it
  var SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var pg = { token: 0, goal: null, defaultGoal: null };

  function svgEl(tag, attrs, parent) {
    var e = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, String(attrs[k]));
    if (parent) parent.appendChild(e);
    return e;
  }
  function svgText(parent, x, y, text, cls, anchor) {
    var t = svgEl("text", { x: x, y: y, "class": cls || "pg-label", "text-anchor": anchor || "middle" }, parent);
    t.textContent = String(text);
    return t;
  }
  function svgTitle(parent, text) { svgEl("title", {}, parent).textContent = String(text); }

  function isoDate(iso) { var p = String(iso).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function num(n) { return Number(n || 0).toLocaleString(); }
  function mins(n) { return num(n) + (n === 1 ? " minute" : " minutes"); }
  function plural(n, one, many) { return num(n) + " " + (n === 1 ? one : many); }
  function weekdayName(iso) { return DAY_NAMES[(isoDate(iso).getDay() + 6) % 7]; }
  function progressJunior(d) { return (d && d.audience) === "junior"; }

  function progressOpen() { return !$("progress").hidden; }

  function progressMsg(text, ok) {
    var el = $("progress-msg");
    el.textContent = text || "";
    el.className = "status-msg " + (ok ? "ok" : "bad");
    el.hidden = !text;
  }

  // ---- streak cards
  function renderStreaks(d) {
    var box = $("progress-streaks");
    clearChildren(box);
    var s = d.streak || { current: 0, best: 0 };
    var junior = progressJunior(d);
    var cur = make("div", "streak-card");
    cur.appendChild(make("span", "streak-num", (junior && s.current ? "⭐ " : "🔥 ") + num(s.current)));
    cur.appendChild(make("span", "streak-label", s.current === 1 ? "day in a row" : "days in a row"));
    var words;
    if (junior) {
      words = s.current >= 2 ? "You studied " + num(s.current) + " days in a row! " + "⭐".repeat(Math.min(s.current, 5))
        : s.current === 1 ? "You studied today! ⭐ Come back tomorrow for two in a row."
        : "Do a little study today to start a new streak! ⭐";
    } else {
      words = s.current ? "Any study counts: focus, solving, memorizing, tasks or your journal."
        : "Study today to start a new streak.";
    }
    cur.appendChild(make("span", "streak-words", words));
    var best = make("div", "streak-card best");
    best.appendChild(make("span", "streak-num", (junior ? "🏆 " : "") + num(s.best)));
    best.appendChild(make("span", "streak-label", "best streak (" + (s.best === 1 ? "day" : "days") + ")"));
    best.appendChild(make("span", "streak-words", s.best && s.current >= s.best
      ? (junior ? "This is your best streak ever! 🌟" : "You're on your best streak ever.")
      : junior ? "Can you beat it? 💪" : "Your longest run so far."));
    box.appendChild(cur);
    box.appendChild(best);
  }

  // ---- today: three rings
  function ring(kind, label, value, goal, unit) {
    var fig = make("figure", "pg-ring");
    var r = 54, c = 2 * Math.PI * r;
    var frac = goal > 0 ? Math.min(1, value / goal) : 0;
    var text = label + ": " + num(value) + (goal > 0 ? " of " + num(goal) : "") + " " + unit;
    var s = svgEl("svg", { viewBox: "0 0 132 132", role: "img", "aria-label": text }, fig);
    svgEl("circle", { "class": "pg-ring-track", cx: 66, cy: 66, r: r }, s);
    var bar = svgEl("circle", { "class": "pg-ring-bar pg-ring-" + kind, cx: 66, cy: 66, r: r,
                                transform: "rotate(-90 66 66)", "stroke-dasharray": c.toFixed(2),
                                "stroke-dashoffset": c.toFixed(2) }, s);
    if (frac === 0) bar.setAttribute("visibility", "hidden");  // no dot for nothing yet
    var target = (c * (1 - frac)).toFixed(2);
    if (motionOK()) setTimeout(function () { bar.setAttribute("stroke-dashoffset", target); }, 30);
    else bar.setAttribute("stroke-dashoffset", target);
    svgText(s, 66, 70, num(value), "pg-ring-value");
    svgText(s, 66, 90, goal > 0 ? "of " + num(goal) : "nothing due", "pg-ring-of");
    fig.appendChild(make("figcaption", null, label));
    return fig;
  }

  function renderDay(d) {
    var box = $("progress-rings");
    clearChildren(box);
    var r = d.rings, t = d.totals, junior = progressJunior(d);
    box.appendChild(ring("focus", "Focus minutes", r.focus.value, r.focus.goal, "minutes"));
    box.appendChild(ring("tasks", "Tasks done", r.tasks.value, r.tasks.goal, "tasks"));
    box.appendChild(ring("solved", "Problems solved", r.solved.value, r.solved.goal, "problems"));
    var left = Math.max(0, r.focus.goal - r.focus.value);
    var parts = [];
    parts.push(left ? "You focused for " + mins(r.focus.value) + " today, " + mins(left) + " to go for your goal of " + num(r.focus.goal) + "."
                    : "You focused for " + mins(r.focus.value) + " today and reached your goal of " + num(r.focus.goal) + (junior ? "! ⭐" : "."));
    parts.push(r.tasks.goal ? "Tasks: " + num(r.tasks.value) + " of " + num(r.tasks.goal) + " done." : "Tasks done: " + num(t.tasks_done) + ".");
    parts.push("Problems solved: " + num(r.solved.value) + " of " + num(r.solved.goal) + (junior && r.solved.value >= r.solved.goal ? " ⭐" : "") + ".");
    if (t.memorized) parts.push("Memorize sessions: " + num(t.memorized) + ".");
    $("progress-day-summary").textContent = parts.join(" ");
  }

  function renderTotals(id, t) {
    var dl = $(id);
    clearChildren(dl);
    [["Focus minutes", num(t.focus_minutes)], ["Focus sessions", num(t.focus_sessions)],
     ["Tasks done", num(t.tasks_done) + " (" + num(t.tasks_on_time) + " on time, " + num(t.tasks_late) + " late)"],
     ["Problems solved", num(t.solved)], ["Memorize sessions", num(t.memorized)],
     ["Journal days", num(t.journal_days)]].forEach(function (pair) {
      var div = make("div");
      div.appendChild(make("dt", null, pair[0]));
      div.appendChild(make("dd", null, pair[1]));
      dl.appendChild(div);
    });
  }

  // ---- this week: 7-day bar chart of focus minutes
  function renderProgressWeek(d) {
    var W = 640, H = 230, top = 24, bottom = 36, left = 12, right = 12;
    var chartH = H - top - bottom, slot = (W - left - right) / 7, barW = Math.min(56, slot * 0.6);
    var max = Math.max(d.goal || 0, 1);
    d.days.forEach(function (day) { max = Math.max(max, day.focus_minutes); });
    var box = $("progress-week-chart");
    clearChildren(box);
    var s = svgEl("svg", { "class": "pg-chart", viewBox: "0 0 " + W + " " + H, role: "img",
                           "aria-label": "Bar chart: focus minutes for each day this week",
                           "aria-describedby": "progress-week-summary" }, box);
    svgEl("line", { "class": "pg-axis", x1: left, x2: W - right, y1: top + chartH, y2: top + chartH }, s);
    var goalY = top + chartH - (d.goal / max) * chartH;
    svgEl("line", { "class": "pg-goal-line", x1: left, x2: W - right, y1: goalY, y2: goalY }, s);
    svgText(s, W - right, goalY - 4, "goal " + num(d.goal), "pg-label", "end");
    d.days.forEach(function (day, i) {
      var h = (day.focus_minutes / max) * chartH, x = left + slot * i + (slot - barW) / 2;
      var isToday = day.date === d.today;
      if (day.focus_minutes > 0) {
        var bar = svgEl("rect", { "class": "pg-bar" + (isToday ? " is-today" : ""), x: x.toFixed(1),
                                  y: (top + chartH - h).toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: 6 }, s);
        svgTitle(bar, weekdayName(day.date) + ": " + mins(day.focus_minutes));
        svgText(s, x + barW / 2, top + chartH - h - 6, num(day.focus_minutes), "pg-value");
      }
      svgText(s, x + barW / 2, H - 14, SHORT_DAYS[i], "pg-label" + (isToday ? " is-today" : ""));
    });
    // facts: total, week-over-week and the best day
    var facts = $("progress-week-facts");
    clearChildren(facts);
    var c = d.compare, junior = progressJunior(d);
    facts.appendChild(make("span", "pg-fact", "⏱ " + mins(d.totals.focus_minutes) + " this week"));
    var change;
    if (c.percent === null) {
      change = c.this_week ? "New this week: nothing on the same days last week" : "No focus time yet this week";
      facts.appendChild(make("span", "pg-fact", change));
    } else {
      change = (c.percent > 0 ? "+" : "") + c.percent + "% vs the same days last week";
      facts.appendChild(make("span", "pg-fact " + (c.percent >= 0 ? "up" : "down"), (c.percent >= 0 ? "▲ " : "▼ ") + change));
    }
    if (d.best_day) facts.appendChild(make("span", "pg-fact", (junior ? "🌟 " : "🏅 ") + "Best day: " + weekdayName(d.best_day.date) + " (" + mins(d.best_day.focus_minutes) + ")"));
    var listed = d.days.filter(function (x) { return !x.future; }).map(function (x) {
      return weekdayName(x.date) + " " + mins(x.focus_minutes);
    });
    $("progress-week-summary").textContent = "This week you focused for " + mins(d.totals.focus_minutes) + ". " +
      (c.percent === null ? change + ". " : "That is " + change + " (" + mins(c.this_week) + " against " + mins(c.last_week) + "). ") +
      (d.best_day ? "Best day: " + weekdayName(d.best_day.date) + ". " : "") +
      "Day by day: " + listed.join(", ") + ".";
    renderTotals("progress-week-totals", d.totals);
  }

  // ---- this year: a GitHub-style heatmap of 365 days, weeks as columns, Monday on top
  function renderYear(d) {
    var cell = 12, gap = 3, step = cell + gap, leftPad = 30, topPad = 18;
    var lead = (isoDate(d.days[0].date).getDay() + 6) % 7;
    var cols = Math.ceil((lead + d.days.length) / 7);
    var W = leftPad + cols * step, H = topPad + 7 * step;
    var box = $("progress-heatmap");
    clearChildren(box);
    var s = svgEl("svg", { "class": "heatmap", width: W, height: H, viewBox: "0 0 " + W + " " + H, role: "img",
                           "aria-label": "Heatmap of study on each of the last 365 days",
                           "aria-describedby": "progress-year-summary" }, box);
    [[0, "Mon"], [2, "Wed"], [4, "Fri"]].forEach(function (p) {
      svgText(s, 0, topPad + p[0] * step + cell - 2, p[1], "pg-label", "start");
    });
    var lastLabelCol = -9;
    d.days.forEach(function (day, i) {
      var n = lead + i, col = Math.floor(n / 7), row = n % 7, date = isoDate(day.date);
      // a month name above the week where the month starts (if there is room for it)
      if ((i === 0 || date.getDate() === 1) && col - lastLabelCol >= 3) {
        svgText(s, leftPad + col * step, 12, MONTH_NAMES[date.getMonth()].slice(0, 3), "pg-label", "start");
        lastLabelCol = col;
      }
      var rect = svgEl("rect", { "class": "heat-cell heat-" + day.level + (day.date === d.today ? " is-today" : ""),
                                 x: leftPad + col * step, y: topPad + row * step, width: cell, height: cell, rx: 2 }, s);
      svgTitle(rect, niceDate(day.date) + ": " + (day.active ? mins(day.focus_minutes) + " of focus" : "no study"));
    });
    var months = $("progress-months");
    clearChildren(months);
    var busiest = null;
    d.months.forEach(function (m) {
      var p = m.month.split("-");
      var name = MONTH_NAMES[+p[1] - 1].slice(0, 3) + " " + p[0];
      var li = make("li", "month-chip heat-" + m.level);
      li.appendChild(make("strong", null, name));
      li.appendChild(make("span", null, num(m.focus_minutes) + " min · " + plural(m.active_days, "day", "days")));
      months.appendChild(li);
      if (!busiest || m.focus_minutes > busiest.m.focus_minutes) busiest = { m: m, name: MONTH_NAMES[+p[1] - 1] + " " + p[0] };
    });
    var t = d.totals, junior = progressJunior(d);
    $("progress-year-summary").textContent = "In the last 365 days you studied on " + plural(t.active_days, "day", "days") +
      ", with " + mins(t.focus_minutes) + " of focus, " + plural(t.solved, "problem", "problems") + " solved and " +
      plural(t.tasks_done, "task", "tasks") + " done (" + num(t.tasks_on_time) + " on time)." +
      (busiest && busiest.m.focus_minutes ? " Busiest month: " + busiest.name + " (" + mins(busiest.m.focus_minutes) + ")." : "") +
      (junior && t.active_days ? " Amazing work! ⭐" : "");
    renderTotals("progress-year-totals", t);
  }

  function loadProgress() {
    if (!account.user) return;
    var token = ++pg.token;
    var today = localDate(new Date());
    Promise.all(["day", "week", "year"].map(function (range) {
      return api("GET", "/api/progress?range=" + range + "&today=" + today);
    })).then(function (results) {
      if (token !== pg.token || !account.user) return;
      for (var i = 0; i < results.length; i++) {
        if (!results[i].ok) {
          if (results[i].status === 401) { leaveAccount("Please log in again."); return; }
          progressMsg(errorText(results[i], "Couldn't load your progress."), false);
          return;
        }
      }
      progressMsg("");
      var junior = progressJunior(results[0].data);
      $("progress-sub").textContent = junior ? "Look how much you've learned! ⭐" : "Every bit of study counts.";
      renderStreaks(results[0].data);
      renderDay(results[0].data);
      renderProgressWeek(results[1].data);
      renderYear(results[2].data);
    }).catch(function (err) { if (token === pg.token) progressMsg(failText("loadProgress", err), false); });
  }

  function showProgress() {
    pauseLesson();
    if (!account.user) return;
    hideJournal();
    $("welcome").hidden = true;
    $("app-view").hidden = true;
    $("today-view").hidden = true;
    $("audience-switch").hidden = true;
    $("new-session").hidden = true;
    $("progress").hidden = false;
    setViewSwitch("progress");
    crossFade($("progress"));
    loadProgress();
  }

  // Log out or account deleted: empty the page.
  function clearProgress() {
    pg.token += 1;
    pg.goal = null;
    ["progress-streaks", "progress-rings", "progress-week-facts", "progress-week-chart",
     "progress-week-totals", "progress-heatmap", "progress-months", "progress-year-totals"].forEach(function (id) {
      clearChildren($(id));
    });
    ["progress-day-summary", "progress-week-summary", "progress-year-summary"].forEach(function (id) {
      $(id).textContent = "";
    });
    progressMsg("");
    $("progress").hidden = true;
    $("goal-section").hidden = true;
    $("goal-input").value = "";
    goalMsg("");
  }

  // ---- the daily goal (Settings) and the MOCK_MODE demo button
  function goalMsg(text, ok) {
    var el = $("goal-msg");
    el.textContent = text || "";
    el.className = "status-msg " + (ok ? "ok" : "bad");
    el.hidden = !text;
  }

  function loadGoal() {
    api("GET", "/api/progress/goal").then(function (res) {
      if (!res.ok || !account.user) return;
      pg.goal = res.data.goal;
      pg.defaultGoal = res.data.default;
      $("goal-input").value = String(res.data.goal);
      $("goal-section").hidden = false;
    }).catch(function (err) { failText("loadGoal", err); });
  }

  function saveGoal() {
    var minutes = Number($("goal-input").value);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 600) {
      goalMsg("Choose a whole number of minutes from 5 to 600.", false);
      return;
    }
    api("PUT", "/api/progress/goal", { minutes: minutes }).then(function (res) {
      if (!res.ok) {
        if (res.status === 401) { leaveAccount("Please log in again."); return; }
        goalMsg(errorText(res, "Couldn't save the goal."), false);
        return;
      }
      pg.goal = res.data.goal;
      goalMsg("Saved: " + mins(res.data.goal) + " a day.", true);
      if (progressOpen()) loadProgress();
    }).catch(function (err) { goalMsg(failText("saveGoal", err), false); });
  }

  function loadDemo() {
    if (!window.confirm("Log in as demo_student with a year of made-up activity?")) return;
    var go = account.user ? saveJournal(false) : Promise.resolve();
    go.then(function () {
      return api("POST", "/api/progress/demo", { audience: state.audience === "junior" ? "junior" : "senior" });
    }).then(function (res) {
      if (!res.ok) { showBanner(errorText(res, "Couldn't load the demo data.")); return; }
      setSettingsOpen(false, false);
      clearJournal();
      clearProgress();
      clearPlanner();
      enterAsUser(res.data);
      showProgress();
    }).catch(function (err) { showBanner(failText("loadDemo", err)); });
  }

  function initProgress() {
    $("goal-save").addEventListener("click", saveGoal);
    $("goal-input").addEventListener("keydown", function (evt) {
      if (evt.key === "Enter") { evt.preventDefault(); saveGoal(); }
    });
    $("demo-btn").addEventListener("click", loadDemo);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && account.user && progressOpen()) loadProgress();
    });
  }

  // ---------- accounts: log in / sign up, or continue as a guest (nothing saved)
  function showAuth() {
    hideJournal();
    $("progress").hidden = true;
    $("welcome").hidden = true;
    $("app-view").hidden = true;
    $("today-view").hidden = true;
    $("view-switch").hidden = true;
    $("audience-switch").hidden = true;
    $("new-session").hidden = true;
    $("login-btn").hidden = true;
    $("auth").hidden = false;
    setAuthTab(account.tab);
    crossFade($("auth"));
  }

  function continueAsGuest() {
    $("auth").hidden = true;
    $("auth-note").hidden = true;
    $("welcome").hidden = false;
    $("login-btn").hidden = false;
    welcomeIn(0);
    var first = document.querySelector(".audience-card");
    if (first) first.focus();
  }

  function setAuthTab(tab) {
    account.tab = tab === "signup" ? "signup" : "login";
    var signup = account.tab === "signup";
    var buttons = $("auth-tabs").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute("data-auth-tab") === account.tab));
    }
    $("auth-submit").textContent = signup ? "Create account" : "Log in";
    $("auth-username-hint").hidden = !signup;
    $("auth-password-hint").hidden = !signup;
    $("auth-journal-note").hidden = !signup;
    $("auth-audience-wrap").hidden = !signup;
    $("auth-password").setAttribute("autocomplete", signup ? "new-password" : "current-password");
    $("auth-error").hidden = true;
  }

  function setAuthAudience(audience) {
    account.audience = audience === "junior" ? "junior" : "senior";
    var buttons = $("auth-audience").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute("data-auth-audience") === account.audience));
    }
  }

  function authError(text) {
    $("auth-error").textContent = text;
    $("auth-error").hidden = !text;
  }

  function submitAuth(evt) {
    evt.preventDefault();
    var signup = account.tab === "signup";
    var body = { username: $("auth-username").value.trim(), password: $("auth-password").value };
    if (!body.username || !body.password) { authError("Please enter a username and a password."); return; }
    if (signup && !/^[A-Za-z0-9_]{3,20}$/.test(body.username)) {
      authError("Username: 3-20 letters, digits or underscores."); return;
    }
    if (signup && body.password.length < 8) { authError("Password: at least 8 characters."); return; }
    if (signup) body.audience = account.audience;
    authError("");
    $("auth-submit").disabled = true;
    api("POST", signup ? "/api/signup" : "/api/login", body).then(function (res) {
      if (!res.ok) {
        authError(errorText(res, signup ? "Couldn't create the account. Please try again." : "Couldn't log in. Please try again."));
        return;
      }
      $("auth-password").value = "";
      $("auth-note").hidden = true;
      enterAsUser(res.data);
    }).catch(function (err) {
      authError(failText("submitAuth", err));
    }).then(function () {
      $("auth-submit").disabled = false;
    });
  }

  function enterAsUser(user) {
    account.user = { username: String(user.username || ""), audience: user.audience };
    $("account-name").textContent = account.user.username;
    $("account").hidden = false;
    $("login-btn").hidden = true;
    $("auth").hidden = true;
    timer.server = null;
    timer.task = null;
    resetSession(true);
    setAudience(account.user.audience);
    $("view-switch").hidden = false;
    showToday();  // logged in: the Today screen comes first
    renderTimer();
    loadServerStats();
    loadGoal();
    $("productive-hours").hidden = false;
  }

  // After logging out or deleting the account: back to the start screen as nobody.
  function leaveAccount(note) {
    clearJournal();
    clearProgress();
    account.user = null;
    timer.server = null;
    clearPlanner();
    clearStudyStyle();
    setAccountOpen(false, false);
    $("account").hidden = true;
    $("account-name").textContent = "";
    resetSession(true);
    renderTimer();
    showAuth();
    $("auth-note").textContent = note || "";
    $("auth-note").hidden = !note;
    $("auth-username").focus();
  }

  function accountOpen() { return !$("account-panel").hidden; }

  function setAccountOpen(open, returnFocus) {
    $("account-panel").hidden = !open;
    $("account-btn").setAttribute("aria-expanded", String(open));
    if (open) {
      $("pw-open").focus();
    } else {
      showAccountForm(null);
      accountMsg("");
      if (returnFocus) $("account-btn").focus();
    }
  }

  function showAccountForm(which) {
    $("pw-form").hidden = which !== "pw";
    $("delete-form").hidden = which !== "delete";
    $("pw-open").setAttribute("aria-expanded", String(which === "pw"));
    $("delete-open").setAttribute("aria-expanded", String(which === "delete"));
    $("pw-old").value = "";
    $("pw-new").value = "";
    $("delete-pw").value = "";
    if (which) $(which === "pw" ? "pw-old" : "delete-pw").focus();
  }

  function accountMsg(text, ok) {
    var el = $("account-msg");
    el.textContent = text || "";
    el.className = "status-msg " + (ok ? "ok" : "bad");
    el.hidden = !text;
  }

  function accountFailed(res, fallback) {
    if (res.status === 401) { leaveAccount("Please log in again."); return; }
    accountMsg(errorText(res, fallback), false);
  }

  function changePassword(evt) {
    evt.preventDefault();
    var body = { old_password: $("pw-old").value, new_password: $("pw-new").value };
    if (body.new_password.length < 8) { accountMsg("The new password needs at least 8 characters.", false); return; }
    api("POST", "/api/account/password", body).then(function (res) {
      if (!res.ok) { accountFailed(res, "Couldn't change the password."); return; }
      showAccountForm(null);
      accountMsg("Password changed.", true);
    }).catch(function (err) { accountMsg(failText("changePassword", err), false); });
  }

  function deleteAccount(evt) {
    evt.preventDefault();
    var password = $("delete-pw").value;
    if (!password) { accountMsg("Please type your password to delete the account.", false); return; }
    if (!window.confirm("Delete your account and all your progress? This can't be undone.")) return;
    api("DELETE", "/api/account", { password: password }).then(function (res) {
      if (!res.ok) { accountFailed(res, "Couldn't delete the account."); return; }
      leaveAccount("Your account and all its data were deleted.");
    }).catch(function (err) { accountMsg(failText("deleteAccount", err), false); });
  }

  function logOut() {
    // save the journal draft first: the key leaves the server's memory with the login
    saveJournal(false).then(function () {
      return api("POST", "/api/logout");
    }).then(function (res) {
      if (!res.ok) { accountMsg(errorText(res, "Couldn't log out."), false); return; }
      leaveAccount("You're logged out.");
    }).catch(function (err) { accountMsg(failText("logOut", err), false); });
  }

  function initAccount() {
    onEach("#auth-tabs button", function () { setAuthTab(this.getAttribute("data-auth-tab")); });
    onEach("#auth-audience button", function () { setAuthAudience(this.getAttribute("data-auth-audience")); });
    $("auth-form").addEventListener("submit", submitAuth);
    $("guest-btn").addEventListener("click", continueAsGuest);
    $("login-btn").addEventListener("click", function () {
      resetSession(true);
      showAuth();
      $("auth-username").focus();
    });
    $("account-btn").addEventListener("click", function () { setAccountOpen(!accountOpen(), false); });
    $("account-close").addEventListener("click", function () { setAccountOpen(false, true); });
    $("pw-open").addEventListener("click", function () { showAccountForm($("pw-form").hidden ? "pw" : null); });
    $("delete-open").addEventListener("click", function () { showAccountForm($("delete-form").hidden ? "delete" : null); });
    $("pw-form").addEventListener("submit", changePassword);
    $("delete-form").addEventListener("submit", deleteAccount);
    $("logout-btn").addEventListener("click", logOut);
    setAuthAudience(account.audience);
    api("GET", "/api/me").then(function (res) {
      if (res.ok && res.data.logged_in) enterAsUser(res.data);
      else showAuth();
    }).catch(function (err) { failText("checkLogin", err); showAuth(); })
      .then(function () { tourGate("screen"); });
  }

  // ---------- Planner helpers (logged-in students), kept apart from the Today screen's code:
  // the Today screen still loads with ONE request (/api/today). Everything below calls
  // /api/planner/... only when the student does something (or, once, for a brand-new
  // student's setup card), and nothing here is kept in browser storage.
  // ---------- One-off events (from "Plan with me"): shown on Today and in the week view.
  function eventDeleteButton(e) {
    var del = make("button", "btn btn-ghost plan-btn", "Delete");
    del.type = "button";
    del.setAttribute("aria-label", "Delete " + e.title + " on " + niceDate(e.date));
    del.addEventListener("click", function () {
      api("DELETE", "/api/planner/events/" + e.id).then(function (res) {
        if (!res.ok) { plannerFailed(res, "planner-msg", "Couldn't delete that event."); return; }
        loadPlanner();
      }).catch(function (err) { plannerMsg("planner-msg", failText("deleteEvent", err), false); });
    });
    return del;
  }

  // ---------- "My study style" (Settings, logged-in students): when they focus best (a weekly
  // grid of hours, or a preset), session length, breaks, the daily max, days off and "hard
  // subjects first". Saved on the server (/api/planner/preferences), never in the browser.
  var SS_FIRST_HOUR = 6;   // the grid shows 06:00-07:00 ...
  var SS_LAST_HOUR = 22;   // ... to 22:00-23:00
  var ss = { cells: null, session: null, daysOff: [], presets: null, gridDirty: false,
             dirty: false, token: 0, focusCell: [0, 0] };

  function ssMsg(text, ok) { plannerMsg("ph-msg", text, ok); }

  function ssEmptyCells() {
    var cells = [];
    for (var d = 0; d < 7; d++) cells.push({});
    return cells;
  }

  function ssMinutes(hhmm) { var p = String(hhmm).split(":"); return Number(p[0]) * 60 + Number(p[1]); }

  // slots (7 lists of {start, end}) -> the hours that are switched on in the grid
  function ssCellsFrom(slots) {
    var cells = ssEmptyCells();
    (slots || []).forEach(function (ranges, d) {
      (ranges || []).forEach(function (r) {
        var start = ssMinutes(r.start), end = ssMinutes(r.end);
        for (var h = SS_FIRST_HOUR; h <= SS_LAST_HOUR; h++) {
          if (h * 60 < end && (h + 1) * 60 > start) cells[d][h] = true;
        }
      });
    });
    return cells;
  }

  // the grid -> slots: hours next to each other become one range
  function ssSlotsFrom(cells) {
    return cells.map(function (day) {
      var ranges = [], h = SS_FIRST_HOUR;
      while (h <= SS_LAST_HOUR) {
        if (!day[h]) { h++; continue; }
        var start = h;
        while (h <= SS_LAST_HOUR && day[h]) h++;
        ranges.push({ start: pad2(start) + ":00", end: pad2(h) + ":00" });
      }
      return ranges;
    });
  }

  function ssCell(d, h) {
    return $("ph-grid").querySelector('[data-day="' + d + '"][data-hour="' + h + '"]');
  }

  function buildStudyGrid() {
    var grid = $("ph-grid");
    clearChildren(grid);
    var corner = make("span", "ph-corner");
    corner.setAttribute("aria-hidden", "true");
    grid.appendChild(corner);
    DAY_NAMES.forEach(function (name) {
      var head = make("span", "ph-head", name.slice(0, 2));
      head.setAttribute("aria-hidden", "true");
      grid.appendChild(head);
    });
    for (var h = SS_FIRST_HOUR; h <= SS_LAST_HOUR; h++) {
      var label = make("span", "ph-hour", pad2(h));
      label.setAttribute("aria-hidden", "true");
      grid.appendChild(label);
      for (var d = 0; d < 7; d++) {
        var cell = make("button", "ph-cell");
        cell.type = "button";
        cell.setAttribute("data-day", String(d));
        cell.setAttribute("data-hour", String(h));
        cell.setAttribute("aria-label", DAY_NAMES[d] + " " + pad2(h) + ":00 to " + pad2(h + 1) + ":00");
        cell.setAttribute("aria-pressed", "false");
        cell.tabIndex = -1;
        grid.appendChild(cell);
      }
    }
    grid.addEventListener("click", function (evt) {
      var cell = evt.target.closest ? evt.target.closest(".ph-cell") : null;
      if (!cell) return;
      ssToggle(Number(cell.getAttribute("data-day")), Number(cell.getAttribute("data-hour")));
    });
    grid.addEventListener("keydown", ssGridKey);
    renderStudyGrid();
  }

  function renderStudyGrid() {
    var cells = ss.cells || ssEmptyCells();
    for (var h = SS_FIRST_HOUR; h <= SS_LAST_HOUR; h++) {
      for (var d = 0; d < 7; d++) {
        var cell = ssCell(d, h);
        cell.setAttribute("aria-pressed", String(!!cells[d][h]));
        cell.tabIndex = (d === ss.focusCell[0] && h === ss.focusCell[1] + SS_FIRST_HOUR) ? 0 : -1;
      }
    }
  }

  function ssToggle(d, h) {
    if (!ss.cells) ss.cells = ssEmptyCells();
    ss.cells[d][h] = !ss.cells[d][h];
    ss.gridDirty = ss.dirty = true;
    ss.focusCell = [d, h - SS_FIRST_HOUR];
    renderStudyGrid();
  }

  // One tab stop for the whole grid; the arrow keys move between hours (up/down) and days.
  function ssGridKey(evt) {
    var cell = evt.target.closest ? evt.target.closest(".ph-cell") : null;
    if (!cell) return;
    var d = Number(cell.getAttribute("data-day"));
    var h = Number(cell.getAttribute("data-hour"));
    var moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    var move = moves[evt.key];
    if (evt.key === "Home") move = [-d, 0];
    if (evt.key === "End") move = [6 - d, 0];
    if (!move) return;
    evt.preventDefault();
    d = Math.max(0, Math.min(6, d + move[0]));
    h = Math.max(SS_FIRST_HOUR, Math.min(SS_LAST_HOUR, h + move[1]));
    ss.focusCell = [d, h - SS_FIRST_HOUR];
    renderStudyGrid();
    ssCell(d, h).focus();
  }

  function buildDaysOff() {
    var box = $("ph-days-off");
    clearChildren(box);
    DAY_NAMES.forEach(function (name, i) {
      var b = make("button", "ph-day-btn", name.slice(0, 3));
      b.type = "button";
      b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", name + " off");
      b.addEventListener("click", function () {
        var at = ss.daysOff.indexOf(i);
        if (at >= 0) ss.daysOff.splice(at, 1);
        else ss.daysOff.push(i);
        ss.dirty = true;
        renderDaysOff();
      });
      box.appendChild(b);
    });
  }

  function renderDaysOff() {
    var buttons = $("ph-days-off").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute("aria-pressed", String(ss.daysOff.indexOf(i) >= 0));
  }

  function renderSessionChoice() {
    var buttons = $("ph-session").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(Number(buttons[i].getAttribute("data-session")) === ss.session));
    }
  }

  function fillStudyStyle(d) {
    var p = d.preferences;
    ss.presets = d.presets || null;
    ss.cells = ssCellsFrom(p.slots);
    ss.session = p.session_minutes;
    ss.daysOff = (p.days_off || []).slice();
    ss.gridDirty = ss.dirty = false;
    $("ph-break").value = p.break_minutes;
    $("ph-max").value = p.max_daily;
    $("ph-hard-first").checked = !!p.hard_first;
    renderStudyGrid();
    renderSessionChoice();
    renderDaysOff();
  }

  function loadStudyStyle() {
    var token = ++ss.token;
    api("GET", "/api/planner/preferences").then(function (res) {
      if (token !== ss.token || !account.user) return;
      if (!res.ok) { plannerFailed(res, "ph-msg", "Couldn't load your study style."); return; }
      if (!ss.dirty) fillStudyStyle(res.data);  // never throw away changes not saved yet
    }).catch(function (err) { if (token === ss.token) ssMsg(failText("loadStudyStyle", err), false); });
  }

  function saveStudyStyle() {
    var brk = Number($("ph-break").value), max = Number($("ph-max").value);
    if (!Number.isInteger(brk) || brk < 0 || brk > 30) { ssMsg("Break: a whole number of minutes from 0 to 30.", false); $("ph-break").focus(); return; }
    if (!Number.isInteger(max) || max < 15 || max > 600) { ssMsg("Most study per day: a whole number from 15 to 600.", false); $("ph-max").focus(); return; }
    if (ss.daysOff.length >= 7) { ssMsg("Keep at least one day for study.", false); return; }
    var body = { break_minutes: brk, max_daily: max, days_off: ss.daysOff.slice().sort(),
                 hard_first: $("ph-hard-first").checked, setup_done: true };
    if ([25, 45, 60].indexOf(ss.session) >= 0) body.session_minutes = ss.session;
    if (ss.gridDirty && ss.cells) body.slots = ssSlotsFrom(ss.cells);
    $("ph-save").disabled = true;
    api("PUT", "/api/planner/preferences", body).then(function (res) {
      if (!res.ok) { plannerFailed(res, "ph-msg", "Couldn't save your study style."); return; }
      fillStudyStyle(res.data);
      ssMsg("Saved. Your plan now uses your study style.", true);
      $("plan-setup").hidden = true;
      if (!$("today-view").hidden) loadPlanner();
    }).catch(function (err) { ssMsg(failText("saveStudyStyle", err), false); })
      .then(function () { $("ph-save").disabled = false; });
  }

  function clearStudyStyle() {
    ss.token += 1;
    ss.cells = null; ss.session = null; ss.daysOff = []; ss.gridDirty = ss.dirty = false;
    renderStudyGrid();
    renderSessionChoice();
    renderDaysOff();
    $("ph-break").value = "";
    $("ph-max").value = "";
    $("ph-hard-first").checked = false;
    ssMsg("");
    $("productive-hours").hidden = true;
  }

  function initStudyStyle() {
    buildStudyGrid();
    buildDaysOff();
    onEach("#ph-presets button", function () {
      var name = this.getAttribute("data-preset");
      if (name !== "clear" && !(ss.presets && ss.presets[name])) return;
      ss.cells = name === "clear" ? ssEmptyCells() : ssCellsFrom(ss.presets[name]);
      ss.gridDirty = ss.dirty = true;
      renderStudyGrid();
      ssMsg(name === "clear" ? "Cleared. Press Save to keep it." : this.textContent.trim() + " picked. Press Save to keep it.", true);
    });
    onEach("#ph-session button", function () {
      ss.session = Number(this.getAttribute("data-session"));
      ss.dirty = true;
      renderSessionChoice();
    });
    ["ph-break", "ph-max", "ph-hard-first"].forEach(function (id) {
      $(id).addEventListener("change", function () { ss.dirty = true; });
    });
    $("ph-save").addEventListener("click", saveStudyStyle);
  }

  // ---------- First time: a short setup (weekly timetable first, then productive hours).
  var setup = { checked: false };

  function checkSetup() {
    if (setup.checked || !account.user) return;
    setup.checked = true;
    if (planner.tasks.length || planner.blocks.length) return;  // not new to the planner
    api("GET", "/api/planner/preferences").then(function (res) {
      if (!res.ok || !account.user) return;
      ss.presets = res.data.presets || ss.presets;
      $("plan-setup").hidden = !!res.data.preferences.setup_done;
    }).catch(function (err) { failText("checkSetup", err); });
  }

  function finishSetup() {
    $("plan-setup").hidden = true;
    api("PUT", "/api/planner/preferences", { setup_done: true }).then(function (res) {
      if (!res.ok) plannerFailed(res, "planner-msg", "Couldn't save that.");
    }).catch(function (err) { plannerMsg("planner-msg", failText("finishSetup", err), false); });
  }

  // ---------- "Plan with me": the guided questions (one at a time) and the preview.
  // Junior gets simpler wording and fewer questions; Roman Urdu questions use English letters.
  var WIZ_Q = {
    must: { type: "text", label: "Must finish today",
      en: "What must you finish today?", enJ: "What do you need to finish today?",
      ur: "Aaj aap ko kya khatam karna hai?", urJ: "Aaj kya khatam karna hai?",
      none: { en: "Nothing today", ur: "Aaj kuch nahi" },
      hint: { en: "e.g. maths worksheet, read chapter 4", ur: "jaise maths worksheet, chapter 4 parhna" } },
    tomorrow: { type: "text", label: "Due tomorrow",
      en: "Anything due tomorrow?", enJ: "Anything for tomorrow?",
      ur: "Kal ke liye kuch due hai?", urJ: "Kal ke liye kuch hai?",
      none: { en: "No", ur: "Nahi" },
      hint: { en: "e.g. English essay", ur: "jaise English essay" } },
    events: { type: "text", label: "Classes, tuition or events today",
      en: "Any classes, tuition or events today?", ur: "Aaj koi class, tuition ya event hai?",
      none: { en: "None", ur: "Koi nahi" },
      hint: { en: "e.g. tuition 5 to 6", ur: "jaise tuition 5 se 6" } },
    minutes: { type: "minutes",
      en: "How much time do you have for study today?", ur: "Aaj parhai ke liye kitna waqt hai?",
      hint: { en: "or type it, e.g. 90 minutes", ur: "ya likhein, jaise 2 ghante" } },
    energy: { type: "energy",
      en: "How are you feeling?", enJ: "How do you feel right now?",
      ur: "Aap kaisa mehsoos kar rahe hain?", urJ: "Abhi kaisa lag raha hai?" },
    due: { type: "text", label: "Due this week",
      en: "What's due this week, and when?", enJ: "What do you need to finish this week?",
      ur: "Is hafte kya due hai, aur kab?", urJ: "Is hafte kya khatam karna hai?",
      none: { en: "Nothing", ur: "Kuch nahi" },
      hint: { en: "e.g. science project Thursday, essay next Monday", ur: "jaise science project Jumeraat ko" } },
    later: { type: "text", label: "Can wait until later",
      en: "What can wait until later?", ur: "Kya kaam baad mein ho sakta hai?",
      none: { en: "Nothing", ur: "Kuch nahi" },
      hint: { en: "e.g. tidy my notes", ur: "jaise notes saaf karna" } },
    tests: { type: "text", label: "Tests coming up",
      en: "Any tests coming up?", enJ: "Any tests soon?",
      ur: "Koi test aa raha hai?", urJ: "Koi test hai?",
      none: { en: "No tests", ur: "Koi test nahi" },
      hint: { en: "e.g. maths test on Friday", ur: "jaise Jumma ko maths test" } },
    focus: { type: "subject",
      en: "Which subject needs the most work?", ur: "Kis subject par sab se zyada mehnat chahiye?",
      none: { en: "Not sure", ur: "Pata nahi" },
      hint: { en: "e.g. Chemistry", ur: "jaise Chemistry" } }
  };
  var WIZ_FLOWS = {
    day: { senior: ["must", "tomorrow", "events", "minutes", "energy"], junior: ["must", "tomorrow", "energy"] },
    week: { senior: ["due", "later", "tests", "focus"], junior: ["due", "tests"] }
  };
  var WIZ_ENERGY = [
    { value: "energised", emoji: "⚡", en: "Energised", enJ: "Full of energy", ur: "Energy se bhara" },
    { value: "normal", emoji: "🙂", en: "Normal", enJ: "Okay", ur: "Theek" },
    { value: "tired", emoji: "😴", en: "Tired", enJ: "Sleepy", ur: "Thaka hua" }
  ];
  var WIZ_MINUTES = [30, 60, 90, 120, 180];
  var wiz = { kind: null, steps: [], index: 0, answers: {}, lang: "en", langChosen: false };
  var pp = { day: null, context: "free" };

  function planLanguage() { return wiz.lang === "roman_ur" ? "roman_ur" : "en"; }
  function wizUr() { return wiz.lang === "roman_ur"; }

  // The wording for this audience and language (junior wording when there is one).
  function wizWords(item) {
    var base = wizUr() ? "ur" : "en";
    if (state.audience === "junior" && item[base + "J"]) return item[base + "J"];
    return item[base];
  }

  function wizMinutesLabel(m) {
    if (wizUr()) return m < 60 ? m + " minute" : (m / 60) + (m === 60 ? " ghanta" : " ghante");
    return m < 60 ? m + " min" : (m / 60) + (m === 60 ? " hour" : " hours");
  }

  // "90 minutes", "2 hours", "1.5 ghante", "2" (a small number means hours) -> minutes
  function wizMinutes(text) {
    var t = String(text).toLowerCase().replace(",", ".");
    var m = t.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|ghant\w*)?/);
    if (!m) {
      if (/half|aadha/.test(t)) return 30;
      if (/\b(an|one|ek)\s+(hour|ghanta)/.test(t)) return 60;
      return null;
    }
    var n = parseFloat(m[1]);
    var minutes = (m[2] || n <= 10) ? n * 60 : n;
    minutes = Math.round(minutes / 5) * 5;
    return minutes >= 0 && minutes <= 600 ? minutes : null;
  }

  function wizSubjects() {
    var seen = {}, out = [];
    planner.tasks.forEach(function (t) {
      var name = (t.subject || "").trim();
      if (t.status !== "done" && name && !seen[name.toLowerCase()] && out.length < 6) {
        seen[name.toLowerCase()] = true;
        out.push(name);
      }
    });
    return out;
  }

  function wizChip(text, emoji, pressed, onPick) {
    var b = make("button", "btn btn-chip wiz-chip");
    b.type = "button";
    if (emoji) {
      var e = make("span", "", emoji);
      e.setAttribute("aria-hidden", "true");
      b.appendChild(e);
      b.appendChild(document.createTextNode(" "));
    }
    b.appendChild(document.createTextNode(text));
    b.setAttribute("aria-pressed", String(!!pressed));
    b.addEventListener("click", onPick);
    return b;
  }

  function renderWizLang() {
    var buttons = $("wiz-language").querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(buttons[i].getAttribute("data-wiz-lang") === planLanguage()));
    }
  }

  function showWizStep(focusQuestion) {
    var key = wiz.steps[wiz.index];
    var q = WIZ_Q[key];
    var last = wiz.index === wiz.steps.length - 1;
    var answer = wiz.answers[key];
    $("wiz-step").textContent = (wizUr() ? "Sawal " : "Question ") + (wiz.index + 1) + " / " + wiz.steps.length;
    $("wiz-question").textContent = wizWords(q);
    var options = $("wiz-options");
    clearChildren(options);
    function pick(value) {
      return function () {
        wiz.answers[key] = value;
        $("wiz-text").value = "";
        wizNext(true);
      };
    }
    if (q.type === "minutes") {
      WIZ_MINUTES.forEach(function (m) { options.appendChild(wizChip(wizMinutesLabel(m), "", answer === m, pick(m))); });
    } else if (q.type === "energy") {
      WIZ_ENERGY.forEach(function (e) { options.appendChild(wizChip(wizWords(e), e.emoji, answer === e.value, pick(e.value))); });
    } else {
      if (q.type === "subject") {
        wizSubjects().forEach(function (name) { options.appendChild(wizChip(name, "", answer === name, pick(name))); });
      }
      options.appendChild(wizChip(wizWords(q.none), "", answer === "", pick("")));
    }
    var typed = q.type !== "energy";
    $("wiz-answer").hidden = !typed;
    $("wiz-text").value = typeof answer === "string" ? answer : "";
    $("wiz-text").placeholder = q.hint ? wizWords(q.hint) : "";
    $("wiz-text-label").textContent = wizUr() ? "Aap ka jawab" : "Your answer";
    $("wiz-back").disabled = wiz.index === 0;
    $("wiz-next").textContent = last ? (wizUr() ? "Plan banayein" : "Make my plan") : (wizUr() ? "Aage" : "Next");
    renderWizLang();
    if (focusQuestion) $("wiz-question").focus();
  }

  // Keep what is typed in the box for this question (false: the time could not be read).
  function wizKeepTyped() {
    var key = wiz.steps[wiz.index];
    var q = WIZ_Q[key];
    var typed = $("wiz-text").value.trim();
    if (q.type === "text" || q.type === "subject") {
      wiz.answers[key] = typed;
    } else if (q.type === "minutes" && typed) {
      var m = wizMinutes(typed);
      if (m === null) {
        plannerMsg("plan-msg", wizUr() ? "Waqt aise likhein: 90 minute ya 2 ghante, ya koi choice dabayein."
          : "Type the time like 90 minutes or 2 hours, or tap a choice.", false);
        $("wiz-text").focus();
        return false;
      }
      wiz.answers[key] = m;
    }
    return true;
  }

  function wizNext(picked) {
    if (!picked && !wizKeepTyped()) return;
    plannerMsg("plan-msg", "");
    if (wiz.index >= wiz.steps.length - 1) { wizFinish(); return; }
    wiz.index += 1;
    showWizStep(true);
  }

  function wizBack() {
    if (wiz.index === 0) return;
    wizKeepTyped();
    plannerMsg("plan-msg", "");
    wiz.index -= 1;
    showWizStep(true);
  }

  function openWizard(kind) {
    if (!account.user) return;
    hidePlanPreview();
    if (!wiz.langChosen) wiz.lang = state.language === "roman_ur" ? "roman_ur" : "en";
    wiz.kind = kind;
    wiz.steps = WIZ_FLOWS[kind][state.audience === "junior" ? "junior" : "senior"];
    wiz.index = 0;
    wiz.answers = {};
    $("plan-wizard").hidden = false;
    $("plan-tell").hidden = true;
    plannerMsg("plan-msg", "");
    showWizStep(true);
  }

  function closeWizard(returnFocus) {
    if (micRecording() && mic.target === "wizard") stopRecording(true);
    $("plan-wizard").hidden = true;
    $("plan-tell").hidden = false;
    if (returnFocus) $(wiz.kind === "week" ? "plan-week-btn" : "plan-day-btn").focus();
  }

  // The answers become one text for the AI to read (labelled lines); time and feeling are
  // kept by the browser and only saved with "Add all".
  function wizFinish() {
    var lines = [];
    wiz.steps.forEach(function (key) {
      var q = WIZ_Q[key];
      if (q.type === "text" && wiz.answers[key]) lines.push(q.label + ": " + wiz.answers[key]);
    });
    var day = null;
    if (wiz.kind === "day" && (wiz.answers.energy || typeof wiz.answers.minutes === "number")) {
      day = { energy: wiz.answers.energy || null,
              minutes: typeof wiz.answers.minutes === "number" ? wiz.answers.minutes : null };
    }
    var focus = wiz.kind === "week" ? (wiz.answers.focus || "") : "";
    if (!lines.length) {
      if (!day) {
        plannerMsg("plan-msg", wizUr() ? "Kuch add karne ko nahi. Ek do sawalon ka jawab dein."
          : "Nothing to add yet. Answer a question or two, then try again.", false);
        return;
      }
      closeWizard(false);
      showPlanPreview({ tasks: [], events: [], problems: [] }, day, wiz.kind);
      return;
    }
    readPlan(lines.join("\n"), wiz.kind, focus, day, $("wiz-next"));
  }

  function readPlan(text, context, focus, day, button) {
    button.disabled = true;
    plannerMsg("plan-msg", "Reading what you need to do…", true);
    api("POST", "/api/planner/parse", { text: text, language: planLanguage(), context: context,
                                        focus_subject: focus || "" }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "plan-msg", "Couldn't read that. Please try again."); return; }
      plannerMsg("plan-msg", "");
      if (context !== "free") closeWizard(false);
      showPlanPreview(res.data, day, context);
    }).catch(function (err) {
      plannerMsg("plan-msg", failText("readPlan", err), false);
    }).then(function () { button.disabled = false; });
  }

  function readTellMe() {
    var text = $("plan-text").value.trim();
    if (!text) { plannerMsg("plan-msg", "Tell me what you need to do first.", false); $("plan-text").focus(); return; }
    readPlan(text, "free", "", null, $("plan-read"));
  }

  // ---- the preview: every row can be changed or removed; nothing is saved until "Add all"
  function ppField(el, field, label) {
    el.setAttribute("data-field", field);
    el.setAttribute("aria-label", label);
    return el;
  }
  function ppInput(type, value, field, label, max) {
    var el = make("input");
    el.type = type;
    el.value = value === null || value === undefined ? "" : String(value);
    if (max) el.maxLength = max;
    return ppField(el, field, label);
  }
  function ppSelect(choices, value, field, label) {
    var el = make("select");
    choices.forEach(function (c) {
      var o = make("option", "", c.charAt(0).toUpperCase() + c.slice(1));
      o.value = c;
      el.appendChild(o);
    });
    el.value = choices.indexOf(value) >= 0 ? value : choices[Math.floor(choices.length / 2)];
    return ppField(el, field, label);
  }

  function ppRemoveButton(li) {
    var remove = make("button", "btn btn-ghost plan-btn", "Remove");
    remove.type = "button";
    remove.addEventListener("click", function () {
      li.parentNode.removeChild(li);
      if (!$("plan-rows").firstChild && !pp.day) hidePlanPreview();
    });
    return remove;
  }

  function taskPreviewRow(t) {
    var li = make("li", "schedule-row plan-row");
    li.setAttribute("data-kind", "task");
    li.appendChild(make("span", "tag", "Task"));
    var minutes = ppInput("number", t.estimated_minutes, "minutes", "Minutes needed");
    minutes.min = "5"; minutes.max = "600"; minutes.step = "5";
    [ppInput("text", t.title, "title", "Task title", 80),
     ppInput("text", t.subject, "subject", "Subject", 40),
     ppInput("date", t.due_date, "due_date", "Due date"),
     minutes,
     ppSelect(["low", "medium", "high"], t.priority, "priority", "Priority"),
     ppSelect(["light", "medium", "hard"], t.difficulty, "difficulty", "Difficulty"),
     ppRemoveButton(li)].forEach(function (e) { li.appendChild(e); });
    if (t.due_time) li.setAttribute("data-due-time", t.due_time);
    return li;
  }

  function eventPreviewRow(e) {
    var li = make("li", "schedule-row plan-row");
    li.setAttribute("data-kind", "event");
    li.appendChild(make("span", "tag", "Event"));
    var type = typeSelect(e.type);
    ppField(type, "type", "Type");
    [ppInput("text", e.title, "title", "Event title", 60),
     ppInput("date", e.date, "date", "Date"),
     ppInput("time", e.start, "start", "Start"),
     ppInput("time", e.end, "end", "End"),
     type, ppRemoveButton(li)].forEach(function (el) { li.appendChild(el); });
    return li;
  }

  function daySummary(day) {
    var energy = { energised: "feeling energised", normal: "feeling normal",
                   tired: "feeling tired, so shorter sessions and lighter work first" }[day.energy];
    var parts = [];
    if (typeof day.minutes === "number") parts.push(day.minutes + " minutes for study");
    if (energy) parts.push(energy);
    return "Today: " + parts.join(" · ");
  }

  function showPlanPreview(data, day, context) {
    pp.day = day || null;
    pp.context = context || "free";
    var rows = $("plan-rows"), probs = $("plan-problems");
    clearChildren(rows);
    clearChildren(probs);
    (data.problems || []).forEach(function (p) { probs.appendChild(make("li", "", p)); });
    (data.tasks || []).forEach(function (t) { rows.appendChild(taskPreviewRow(t)); });
    (data.events || []).forEach(function (e) { rows.appendChild(eventPreviewRow(e)); });
    $("plan-day-summary").textContent = pp.day ? daySummary(pp.day) : "";
    $("plan-day-summary").hidden = !pp.day;
    if (!rows.firstChild && !pp.day) {
      plannerMsg("plan-msg", "I couldn't find any tasks or events in that. Try short parts like \"maths worksheet due tomorrow\".", false);
      $("plan-preview").hidden = !probs.firstChild;
      $("plan-add").hidden = true;
      return;
    }
    $("plan-add").hidden = false;
    $("plan-add").textContent = pp.context === "free" ? "Add all" : "Add all and plan";
    $("plan-preview").hidden = false;
    var first = rows.querySelector("input") || $("plan-add");
    first.focus();
  }

  function hidePlanPreview() {
    pp.day = null;
    $("plan-preview").hidden = true;
    clearChildren($("plan-rows"));
    clearChildren($("plan-problems"));
    $("plan-day-summary").hidden = true;
  }

  function ppValue(li, field) {
    var el = li.querySelector('[data-field="' + field + '"]');
    return el ? el.value.trim() : "";
  }

  function addAllPlanned() {
    var items = $("plan-rows").children;
    var tasks = [], events = [];
    for (var i = 0; i < items.length; i++) {
      var li = items[i];
      var where = "Row " + (i + 1) + ": ";
      if (li.getAttribute("data-kind") === "task") {
        var minutes = Number(ppValue(li, "minutes"));
        var t = { title: ppValue(li, "title"), subject: ppValue(li, "subject"),
                  due_date: ppValue(li, "due_date"), due_time: li.getAttribute("data-due-time") || null,
                  estimated_minutes: minutes, priority: ppValue(li, "priority"),
                  difficulty: ppValue(li, "difficulty") };
        var problem = !t.title ? "the task needs a title." : !t.due_date ? "pick a due date."
          : (!Number.isInteger(minutes) || minutes < 5 || minutes > 600) ? "minutes: a whole number from 5 to 600." : "";
        if (problem) { plannerMsg("plan-msg", where + problem, false); li.querySelector("input").focus(); return; }
        tasks.push(t);
      } else {
        var e = { title: ppValue(li, "title"), date: ppValue(li, "date"), start: ppValue(li, "start"),
                  end: ppValue(li, "end"), type: ppValue(li, "type") };
        var bad = !e.date ? "pick a date." : blockProblem({ day: 0, start: e.start, end: e.end, title: e.title });
        if (bad) { plannerMsg("plan-msg", where + bad.charAt(0).toLowerCase() + bad.slice(1), false); li.querySelector("input").focus(); return; }
        events.push(e);
      }
    }
    if (!tasks.length && !events.length && !pp.day) return;
    var body = { confirmed: true, tasks: tasks, events: events };
    if (pp.day) body.day = pp.day;
    $("plan-add").disabled = true;
    api("POST", "/api/planner/confirm", body).then(function (res) {
      if (!res.ok) { plannerFailed(res, "plan-msg", "Couldn't add those. Nothing was saved."); return; }
      hidePlanPreview();
      $("plan-text").value = "";
      var parts = [];
      if (tasks.length) parts.push(tasks.length + (tasks.length === 1 ? " task" : " tasks"));
      if (events.length) parts.push(events.length + (events.length === 1 ? " event" : " events"));
      plannerMsg("plan-msg", (parts.length ? "Added " + parts.join(" and ") + ". " : "")
        + "Your plan is ready: see Today's study plan and the reason for each session.", true);
      loadPlanner();
      $("today-sessions").scrollIntoView({ block: "nearest" });
    }).catch(function (err) {
      plannerMsg("plan-msg", failText("addAllPlanned", err), false);
    }).then(function () { $("plan-add").disabled = false; });
  }

  function clearPlanHelper() {
    if (micRecording() && mic.target !== "chat") stopRecording(true);
    $("plan-wizard").hidden = true;
    $("plan-tell").hidden = false;
    hidePlanPreview();
    $("plan-text").value = "";
    $("wiz-text").value = "";
    wiz.kind = null; wiz.answers = {}; wiz.index = 0; wiz.langChosen = false;
    plannerMsg("plan-msg", "");
    $("plan-setup").hidden = true;
    setup.checked = false;
  }

  function initPlanHelper() {
    initStudyStyle();
    $("plan-day-btn").addEventListener("click", function () { openWizard("day"); });
    $("plan-week-btn").addEventListener("click", function () { openWizard("week"); });
    $("wiz-next").addEventListener("click", function () { wizNext(false); });
    $("wiz-back").addEventListener("click", wizBack);
    $("wiz-cancel").addEventListener("click", function () {
      closeWizard(true);
      plannerMsg("plan-msg", "Nothing was saved.", true);
    });
    $("wiz-text").addEventListener("keydown", function (evt) {
      if (evt.key === "Enter" && !evt.shiftKey) { evt.preventDefault(); wizNext(false); }
    });
    onEach("#wiz-language button", function () {
      wizKeepTyped();
      wiz.lang = this.getAttribute("data-wiz-lang") === "roman_ur" ? "roman_ur" : "en";
      wiz.langChosen = true;
      if (wiz.kind) showWizStep(false);
      else renderWizLang();
    });
    $("plan-read").addEventListener("click", readTellMe);
    $("plan-cancel").addEventListener("click", function () {
      hidePlanPreview();
      plannerMsg("plan-msg", "Nothing was saved.", true);
    });
    $("plan-add").addEventListener("click", addAllPlanned);
    $("setup-timetable").addEventListener("click", function () {
      $("timetable-card").open = true;
      $("timetable-card").scrollIntoView({ block: "start" });
      $("schedule-text").focus();
    });
    $("setup-hours").addEventListener("click", function () {
      setSettingsOpen(true, false);
      $("productive-hours").scrollIntoView({ block: "start" });
      var cell = $("ph-grid").querySelector('.ph-cell[tabindex="0"]');
      if (cell) cell.focus();
    });
    $("setup-done").addEventListener("click", finishSetup);
    initExams();
  }

  // ---------- Exams: adding (a form, or typed / said / pasted text read into a PREVIEW that is
  // saved only by "Add all"), editing, deleting and "Plan revision" (a task due the day
  // before the exam, which the planner spreads over the student's productive hours).
  var examForm = { editing: null };

  function applyExamWords(w) {
    $("exam-timetable-heading").textContent = w.timetable;
    $("exam-add-btn").textContent = w.add;
    $("exam-form-title").textContent = examForm.editing ? w.formEdit : w.formAdd;
    $("ef-save").textContent = w.save;
    $("ef-cancel").textContent = w.cancel;
    $("exam-ai-title").textContent = w.aiTitle;
    $("exam-text-label").textContent = w.textLabel;
    $("exam-read").textContent = w.read;
    $("exam-add-all").textContent = w.addAll;
    $("exam-cancel").textContent = w.cancel;
    $("exam-preview-hint").textContent = w.hint;
    Object.keys(w.labels).forEach(function (k) { $("ef-" + k + "-label").textContent = w.labels[k]; });
  }

  function openExamAdd() {
    applyExamWords(examWords());
    $("exam-add").hidden = false;
    $("exam-add-btn").setAttribute("aria-expanded", "true");
    $("exam-card").scrollIntoView({ block: "start" });
    $("ef-subject").focus();
  }

  function closeExamAdd() {
    examForm.editing = null;
    $("exam-form").reset();
    plannerMsg("exam-form-msg", "");
    hideExamPreview();
    $("exam-text").value = "";
    $("exam-add").hidden = true;
    $("exam-add-btn").setAttribute("aria-expanded", "false");
  }

  function editExam(e) {
    openExamAdd();
    examForm.editing = e.id;
    $("exam-form-title").textContent = examWords().formEdit;
    $("ef-subject").value = e.subject;
    $("ef-paper").value = e.paper || "";
    $("ef-date").value = e.date;
    $("ef-time").value = e.start_time || "";
    $("ef-duration").value = e.duration || "";
    $("ef-place").value = e.place || "";
    $("ef-revise").value = e.revise_from || "";
    $("ef-notes").value = e.notes || "";
    $("ef-subject").focus();
  }

  // The form's exam, or a problem to show (the server checks everything again).
  function examFromForm(w) {
    var duration = $("ef-duration").value.trim();
    var exam = { subject: $("ef-subject").value.trim(), paper: $("ef-paper").value.trim(),
                 date: $("ef-date").value, start_time: $("ef-time").value || null,
                 duration: duration ? Number(duration) : null, place: $("ef-place").value.trim(),
                 notes: $("ef-notes").value.trim(), revise_from: $("ef-revise").value || null };
    if (!exam.subject) return { problem: w.needSubject, field: "ef-subject" };
    if (!exam.date) return { problem: w.needDate, field: "ef-date" };
    if (exam.duration !== null && (!Number.isInteger(exam.duration) || exam.duration < 10 || exam.duration > 600)) {
      return { problem: w.badDuration, field: "ef-duration" };
    }
    return { exam: exam };
  }

  function saveExam(evt) {
    evt.preventDefault();
    var w = examWords(), got = examFromForm(w);
    if (got.problem) { plannerMsg("exam-form-msg", got.problem, false); $(got.field).focus(); return; }
    var editing = examForm.editing;
    $("ef-save").disabled = true;
    api(editing ? "PUT" : "POST", editing ? "/api/exams/" + editing : "/api/exams", got.exam).then(function (res) {
      if (!res.ok) { plannerFailed(res, "exam-form-msg", "Couldn't save that exam."); return; }
      closeExamAdd();
      plannerMsg("exam-msg", w.saved, true);
      loadPlanner();
    }).catch(function (err) {
      plannerMsg("exam-form-msg", failText("saveExam", err), false);
    }).then(function () { $("ef-save").disabled = false; });
  }

  // Delete needs two presses: the first one asks "Sure?".
  function deleteExam(e, button) {
    var w = examWords();
    if (button.getAttribute("data-armed") !== "1") {
      button.setAttribute("data-armed", "1");
      button.textContent = w.sure;
      return;
    }
    button.disabled = true;
    api("DELETE", "/api/exams/" + e.id).then(function (res) {
      if (!res.ok) { plannerFailed(res, "exam-msg", "Couldn't delete that exam."); return; }
      if (examForm.editing === e.id) closeExamAdd();
      plannerMsg("exam-msg", w.deleted, true);
      loadPlanner();
    }).catch(function (err) {
      plannerMsg("exam-msg", failText("deleteExam", err), false);
    }).then(function () { button.disabled = false; });
  }

  // "Plan revision": total hours and difficulty -> task(s) due the day before the exam.
  function openRevision(e, holder, msgId) {
    var old = document.getElementById("revision-form");
    if (old) old.parentNode.removeChild(old);
    var w = examWords();
    var form = make("form", "revision-form");
    form.id = "revision-form";
    form.noValidate = true;
    form.setAttribute("aria-label", w.planRevision + ": " + examName(e));
    var grid = make("div", "form-grid");
    var hoursBox = make("div");
    var hoursLabel = make("label", "", w.hours);
    hoursLabel.htmlFor = "rev-hours";
    var hours = make("input");
    hours.id = "rev-hours"; hours.type = "number"; hours.min = "1"; hours.max = "60"; hours.step = "1";
    hours.inputMode = "numeric";
    hours.value = state.audience === "junior" ? "5" : "10";
    hoursBox.appendChild(hoursLabel);
    hoursBox.appendChild(hours);
    var diffBox = make("div");
    var diffLabel = make("label", "", w.difficulty);
    diffLabel.htmlFor = "rev-difficulty";
    var diff = make("select");
    diff.id = "rev-difficulty";
    ["hard", "medium", "light"].forEach(function (k) {
      var o = make("option", "", w.diff[k]);
      o.value = k;
      diff.appendChild(o);
    });
    diff.value = "medium";
    diffBox.appendChild(diffLabel);
    diffBox.appendChild(diff);
    grid.appendChild(hoursBox);
    grid.appendChild(diffBox);
    form.appendChild(grid);
    var msg = make("p", "status-msg bad");
    msg.id = "revision-msg";
    msg.setAttribute("role", "alert");
    msg.hidden = true;
    form.appendChild(msg);
    var row = make("div", "row end");
    var cancel = make("button", "btn btn-secondary", w.cancel);
    cancel.type = "button";
    cancel.addEventListener("click", function () { form.parentNode.removeChild(form); });
    var go = make("button", "btn btn-primary", w.make);
    go.type = "submit";
    row.appendChild(cancel);
    row.appendChild(go);
    form.appendChild(row);
    form.addEventListener("submit", function (evt) {
      evt.preventDefault();
      var h = Number(hours.value);
      if (!Number.isInteger(h) || h < 1 || h > 60) { plannerMsg("revision-msg", w.badHours, false); hours.focus(); return; }
      go.disabled = true;
      api("POST", "/api/exams/" + e.id + "/revision", { hours: h, difficulty: diff.value }).then(function (res) {
        if (!res.ok) { plannerFailed(res, "revision-msg", "Couldn't plan the revision."); return; }
        var due = res.data.tasks && res.data.tasks[0] ? niceDate(res.data.tasks[0].due_date) : "";
        if (form.parentNode) form.parentNode.removeChild(form);
        plannerMsg(msgId, w.revisionAdded(h, due), true);
        loadPlanner();
      }).catch(function (err) {
        plannerMsg("revision-msg", failText("planRevision", err), false);
      }).then(function () { go.disabled = false; });
    });
    holder.appendChild(form);
    hours.focus();
  }

  // ---- typed, said or pasted exams: a preview first; nothing is saved until "Add all"
  function readExams() {
    var w = examWords(), text = $("exam-text").value.trim();
    if (!text) { plannerMsg("exam-msg", w.typeFirst, false); $("exam-text").focus(); return; }
    $("exam-read").disabled = true;
    plannerMsg("exam-msg", w.reading, true);
    api("POST", "/api/exams/parse", { text: text, language: examLanguage() }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "exam-msg", "Couldn't read those exams. Please try again."); return; }
      plannerMsg("exam-msg", "");
      showExamPreview(res.data);
    }).catch(function (err) {
      plannerMsg("exam-msg", failText("readExams", err), false);
    }).then(function () { $("exam-read").disabled = false; });
  }

  function examPreviewRow(e) {
    var w = examWords(), li = make("li", "schedule-row plan-row exam-preview-row");
    var duration = ppInput("number", e.duration, "duration", w.labels.duration);
    duration.min = "10"; duration.max = "600"; duration.step = "5";
    var remove = make("button", "btn btn-ghost plan-btn", w.del);
    remove.type = "button";
    remove.addEventListener("click", function () {
      li.parentNode.removeChild(li);
      if (!$("exam-rows").firstChild) hideExamPreview();
    });
    [ppInput("text", e.subject, "subject", w.labels.subject, 40),
     ppInput("text", e.paper, "paper", w.labels.paper, 60),
     ppInput("date", e.date, "date", w.labels.date),
     ppInput("time", e.start_time, "start_time", w.labels.time),
     duration,
     ppInput("text", e.place, "place", w.labels.place, 60),
     ppInput("text", e.notes, "notes", w.labels.notes, 300),
     remove].forEach(function (el) { li.appendChild(el); });
    return li;
  }

  function showExamPreview(data) {
    var w = examWords(), rows = $("exam-rows"), probs = $("exam-problems");
    clearChildren(rows);
    clearChildren(probs);
    (data.problems || []).forEach(function (p) { probs.appendChild(make("li", "", p)); });
    (data.exams || []).forEach(function (e) { rows.appendChild(examPreviewRow(e)); });
    if (!rows.firstChild) {
      plannerMsg("exam-msg", w.nothingFound, false);
      $("exam-preview").hidden = !probs.firstChild;
      $("exam-add-all").hidden = true;
      return;
    }
    $("exam-add-all").hidden = false;
    $("exam-preview").hidden = false;
    rows.querySelector("input").focus();
  }

  function hideExamPreview() {
    $("exam-preview").hidden = true;
    clearChildren($("exam-rows"));
    clearChildren($("exam-problems"));
  }

  function addAllExams() {
    var w = examWords(), items = $("exam-rows").children, list = [];
    for (var i = 0; i < items.length; i++) {
      var li = items[i], duration = ppValue(li, "duration");
      var e = { subject: ppValue(li, "subject"), paper: ppValue(li, "paper"), date: ppValue(li, "date"),
                start_time: ppValue(li, "start_time") || null, duration: duration ? Number(duration) : null,
                place: ppValue(li, "place"), notes: ppValue(li, "notes") };
      var problem = !e.subject ? w.needSubject : !e.date ? w.needDate
        : (e.duration !== null && (!Number.isInteger(e.duration) || e.duration < 10 || e.duration > 600)) ? w.badDuration : "";
      if (problem) { plannerMsg("exam-msg", (i + 1) + ". " + problem, false); li.querySelector("input").focus(); return; }
      list.push(e);
    }
    if (!list.length) return;
    $("exam-add-all").disabled = true;
    api("POST", "/api/exams/confirm", { confirmed: true, exams: list }).then(function (res) {
      if (!res.ok) { plannerFailed(res, "exam-msg", "Couldn't add those exams. Nothing was saved."); return; }
      hideExamPreview();
      $("exam-text").value = "";
      $("exam-add").hidden = true;
      $("exam-add-btn").setAttribute("aria-expanded", "false");
      plannerMsg("exam-msg", w.added(list.length), true);
      loadPlanner();
    }).catch(function (err) {
      plannerMsg("exam-msg", failText("addAllExams", err), false);
    }).then(function () { $("exam-add-all").disabled = false; });
  }

  function initExams() {
    $("exam-add-btn").addEventListener("click", function () {
      if ($("exam-add").hidden) openExamAdd();
      else closeExamAdd();
    });
    $("exam-form").addEventListener("submit", saveExam);
    $("ef-cancel").addEventListener("click", function () {
      closeExamAdd();
      $("exam-add-btn").focus();
    });
    $("exam-read").addEventListener("click", readExams);
    $("exam-cancel").addEventListener("click", function () {
      hideExamPreview();
      plannerMsg("exam-msg", examWords().nothingSaved, true);
    });
    $("exam-add-all").addEventListener("click", addAllExams);
  }

  // ---------- wiring
  // ---------- install as an app (PWA): the service worker caches only the app shell
  var installPrompt = null;

  function isStandalone() {
    return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      navigator.standalone === true;
  }

  function isIos() {
    var ua = navigator.userAgent || "";
    // iPadOS reports itself as a Mac, but with touch
    return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  }

  function renderInstall() {
    var canPrompt = !!installPrompt && !isStandalone();
    var iosTip = !canPrompt && isIos() && !isStandalone();
    $("install-btn").hidden = !canPrompt;
    $("install-settings-btn").hidden = !canPrompt;
    $("install-ios").hidden = !iosTip;
    $("install-section").hidden = !(canPrompt || iosTip);
  }

  function installApp() {
    if (!installPrompt) return;
    var prompt = installPrompt;
    installPrompt = null;  // the browser allows each prompt only once
    renderInstall();
    prompt.prompt();
    if (prompt.userChoice) prompt.userChoice.catch(function () { return null; });
  }

  function initInstall() {
    window.addEventListener("beforeinstallprompt", function (evt) {
      evt.preventDefault();  // show our own button instead of the browser's mini bar
      installPrompt = evt;
      renderInstall();
    });
    window.addEventListener("appinstalled", function () {
      installPrompt = null;
      renderInstall();
    });
    $("install-btn").addEventListener("click", installApp);
    $("install-settings-btn").addEventListener("click", installApp);
    renderInstall();
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(function (err) {
          console.error("[tutor] service worker registration failed", err);  // no offline page then; the app works the same
        });
      });
    }
  }

  function onEach(selector, handler) {
    var els = document.querySelectorAll(selector);
    for (var i = 0; i < els.length; i++) els[i].addEventListener("click", handler);
  }

  onEach(".audience-card", function () { chooseAudience(this.getAttribute("data-audience-choice")); });
  onEach("#audience-switch button", function () { switchAudience(this.getAttribute("data-audience-choice")); });
  onEach("#mode-select button", function () {
    var mode = this.getAttribute("data-mode");
    if (mode !== state.mode || state.sessionId) {
      setMode(mode);
      crossFade($("setup-panel"), document.querySelector(".conversation"));
    }
  });
  onEach("#language-select button", function () { setLanguage(this.getAttribute("data-lang")); });
  $("setup-form").addEventListener("submit", startSession);
  $("secret-answer").addEventListener("input", updateSecretTip);
  $("composer").addEventListener("submit", sendMessage);
  $("message").addEventListener("keydown", onKeyDown);
  $("hint-btn").addEventListener("click", askForHint);
  $("reveal-btn").addEventListener("click", reveal);
  $("banner").addEventListener("click", hideBanner);
  $("story-btn").addEventListener("click", loadStory);
  $("story-replay").addEventListener("click", function () { showScene(0); });
  $("story-back").addEventListener("click", function () { showScene(story.index - 1); });
  $("story-next").addEventListener("click", function () { showScene(story.index + 1); });
  $("story-auto").addEventListener("change", function () { setStoryAuto(this.checked); });
  $("story-speed").addEventListener("change", function () { setStorySpeed(this.value); });
  $("story-close").addEventListener("click", closeStory);
  $("pin").addEventListener("keydown", function (evt) {
    if (evt.key === "Enter") { evt.preventDefault(); reveal(); }
  });
  $("new-session").addEventListener("click", function () {
    resetSession(true);
    checkHealth();
    focusSetup();
  });

  $("settings-btn").addEventListener("click", function () { setSettingsOpen(!settingsOpen(), false); });
  $("settings-close").addEventListener("click", function () { setSettingsOpen(false, true); });
  document.addEventListener("keydown", function (evt) {
    if (evt.key !== "Escape") return;
    if (micRecording()) { evt.preventDefault(); stopRecording(true); return; }
    if (settingsOpen()) setSettingsOpen(false, true);
    else if (accountOpen()) setAccountOpen(false, true);
    else if (timerOpen()) setTimerOpen(false, true);
  });
  document.addEventListener("click", function (evt) {
    if (settingsOpen() && !evt.target.closest(".settings")) setSettingsOpen(false, false);
    if (accountOpen() && !evt.target.closest(".menu-wrap")) setAccountOpen(false, false);
  });

  initTour();
  initIntro(function () { tourGate("splash"); });
  initSettings();
  initTimer();
  initQuotes();
  initTts();
  initMic();
  initLesson();
  initInstall();
  initPlanner();
  initJournal();
  initProgress();
  setAudience(document.body.getAttribute("data-audience"));
  setMode("socratic");
  checkHealth();
  initAccount();
})();
