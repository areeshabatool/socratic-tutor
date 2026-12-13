// Socratic Tutor frontend. No libraries, nothing loaded from outside the app. The only things
// kept between visits are the three display preferences in Settings (theme, accent, text size).
// Model text is only ever rendered with textContent.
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
      hint: { socratic: "Ask for a hint", memorize: "Explain it another way" },
      hintMessage: { socratic: "Can I have a hint?", memorize: "Can you explain that another way?" },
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
      hint: { socratic: "Need a hint?", memorize: "Explain it again?" },
      hintMessage: { socratic: "I need a hint, please.", memorize: "Can you explain it again in a simpler way?" },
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
  // Only tutor replies from /api/chat and Visual Story captions from /api/visualize are
  // ever spoken: both were checked by the server. The Tutor-only reveal panel is never spoken.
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

  // ---------- helpers
  function api(method, path, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    });
  }

  function showBanner(text) {
    var b = $("banner");
    b.textContent = text;
    b.hidden = false;
  }
  function hideBanner() { $("banner").hidden = true; }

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
      if (d.ollama === "up") setStatus("ok", (d.model || "Model") + " ready");
      else if (d.ollama === "skipped") setStatus("warn", "Mock mode");
      else setStatus("bad", "Ollama offline");
    }).catch(function () { setStatus("bad", "Ollama offline"); });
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
    bubble.textContent = text;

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

  // ---------- stage badge (senior: "Stage 2 of 4" + bar; junior: "Level 2 of 4" + stars)
  function unitWord() { return L().unit[state.mode] || "Stage"; }

  function renderBadge() {
    var text = $("stage-text");
    var stepper = $("stepper");
    var junior = state.audience === "junior";
    clearChildren(stepper);
    text.className = "";
    if (state.solved) {
      text.textContent = L().solved;
      text.className = "solved";
    } else {
      text.textContent = unitWord() + " " + state.stage + " of " + state.maxStage + " · " + state.stageName;
    }
    for (var i = 1; i <= state.maxStage; i++) {
      var step = document.createElement("span");
      var status = state.solved || i < state.stage ? "done" : (i === state.stage ? "current" : "upcoming");
      step.className = "step " + status;
      if (junior) step.textContent = "⭐";
      stepper.appendChild(step);
    }
    stepper.setAttribute("aria-label", state.solved ? "All " + unitWord().toLowerCase() + "s done"
      : unitWord() + " " + state.stage + " of " + state.maxStage);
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
    $("send-btn").textContent = l.send;
    $("message").placeholder = l.placeholder;
    $("hint-btn").textContent = l.hint[state.mode];
    var empty = $("empty-state");
    if (empty) {
      empty.textContent = !state.sessionId ? l.emptySetup
        : (state.mode === "socratic" ? l.emptySocratic : l.emptyMemorize);
    }
    if (state.sessionId) renderBadge();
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
  }

  function focusSetup() {
    ($("problem").offsetParent ? $("problem") : $("material")).focus();
  }

  // Welcome card: choose the audience and open the tutor.
  function chooseAudience(audience) {
    setAudience(audience);
    $("welcome").hidden = true;
    $("app-view").hidden = false;
    $("audience-switch").hidden = false;
    $("new-session").hidden = false;
    focusSetup();
  }

  // Header switch: a different audience always starts a new session.
  function switchAudience(audience) {
    if (audience === state.audience) return;
    setAudience(audience);
    resetSession(!!state.sessionId);
  }

  // ---------- mode / session lifecycle
  function setComposerEnabled(on) {
    $("message").disabled = !on;
    $("send-btn").disabled = !on;
    $("hint-btn").disabled = !on;
  }

  function hideReveal() {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    $("reveal-answer").textContent = "";
    $("reveal-answer").hidden = true;
    $("reveal-msg").hidden = true;
    $("pin").value = "";
  }

  function resetSession(clearInputs) {
    closeStory();
    $("story-btn").hidden = true;
    stopSpeaking();
    state.sessionId = null;
    state.solved = false;
    state.stage = 1;
    state.busy = false;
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
    $("tutor-reveal").hidden = mode !== "socratic";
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
      var source = state.mode === "socratic" ? body.problem : body.material;
      $("summary-line").textContent = (state.mode === "socratic" ? "Problem: " : "Material: ")
        + (source.length > 160 ? source.slice(0, 160) + "…" : source);
      renderBadge();
      $("setup-panel").hidden = true;
      $("session-summary").hidden = false;

      resetChat(state.mode === "socratic" ? L().emptySocratic : L().emptyMemorize);
      setComposerEnabled(true);
      $("message").focus();
    }).catch(function () {
      errEl.textContent = MSG_NET;
      errEl.hidden = false;
    }).then(function () {
      $("start-btn").disabled = false;
    });
  }

  // ---------- sending
  function sendMessage(evt, preset) {
    if (evt) evt.preventDefault();
    var input = $("message");
    var typed = input.value;
    var text = (preset || typed).trim();
    if (!text || state.busy || !state.sessionId) return;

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
      state.solved = state.solved || !!d.solved;  // once solved, stays solved
      var reply = typeof d.reply === "string" ? d.reply : "";
      addMessage("tutor", reply, {
        blocked: !!d.blocked,
        stageLabel: d.stage_name,
        speakable: true
      });
      renderBadge();
      // An answer at the last stage that was not confirmed: encourage another go.
      setNudge(state.mode === "socratic" && !state.solved && d.stage === d.max_stage
        ? L().finalNudge : "");
      // Visual Story becomes available once step 1 (the plain-language breakdown) is done.
      if (state.mode === "memorize") $("story-btn").hidden = false;
      if (tts.on) speak(reply);
    }).catch(function () {
      thinking.remove();
      if (sid !== state.sessionId) return;
      showBanner(MSG_NET);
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
    }).catch(function () {
      if (sid === state.sessionId) showBanner(MSG_NET);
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
        text = "Locked: too many wrong PIN attempts for this session. Start a new session to try again.";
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
    }).catch(function () {
      msg.textContent = MSG_NET;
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
            values: ["normal", "large"], fallback: "normal" }
  };

  function savePreference(kind, value) {
    try {
      if (kind === "theme") localStorage.setItem("tutor.theme", value);
      else if (kind === "accent") localStorage.setItem("tutor.accent", value);
      else if (kind === "size") localStorage.setItem("tutor.textSize", value);
    } catch (e) { /* saving is blocked: the choice still applies until the page is closed */ }
  }

  function applySetting(kind, value, save) {
    var s = SETTINGS[kind];
    if (s.values.indexOf(value) < 0) value = s.fallback;
    document.documentElement.setAttribute(s.attr, value);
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
    $("settings-btn").setAttribute("aria-expanded", String(open));
    if (open) {
      var pressed = $("settings-panel").querySelector('[aria-pressed="true"]');
      if (pressed) pressed.focus();
    } else if (returnFocus) {
      $("settings-btn").focus();
    }
  }

  // ---------- wiring
  function onEach(selector, handler) {
    var els = document.querySelectorAll(selector);
    for (var i = 0; i < els.length; i++) els[i].addEventListener("click", handler);
  }

  onEach(".audience-card", function () { chooseAudience(this.getAttribute("data-audience-choice")); });
  onEach("#audience-switch button", function () { switchAudience(this.getAttribute("data-audience-choice")); });
  onEach("#mode-select button", function () {
    var mode = this.getAttribute("data-mode");
    if (mode !== state.mode || state.sessionId) setMode(mode);
  });
  onEach("#language-select button", function () { setLanguage(this.getAttribute("data-lang")); });
  $("setup-form").addEventListener("submit", startSession);
  $("secret-answer").addEventListener("input", updateSecretTip);
  $("composer").addEventListener("submit", sendMessage);
  $("message").addEventListener("keydown", onKeyDown);
  $("hint-btn").addEventListener("click", askForHint);
  $("reveal-btn").addEventListener("click", reveal);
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
    if (evt.key === "Escape" && settingsOpen()) setSettingsOpen(false, true);
  });
  document.addEventListener("click", function (evt) {
    if (settingsOpen() && !evt.target.closest(".settings")) setSettingsOpen(false, false);
  });

  initSettings();
  initTts();
  setAudience(document.body.getAttribute("data-audience"));
  setMode("socratic");
  checkHealth();
})();
