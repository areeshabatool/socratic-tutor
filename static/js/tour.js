// Socratic Tutor intro tour: THE list of scenes Socra (the guide character) presents.
// app.js plays them; this file only describes them. Loaded before app.js, it sets
// window.TUTOR_TOUR = { version, scenes } and nothing else.
//
// RULE: every new user-facing feature must add a scene to TOUR_SCENES and bump TOUR_VERSION.
// Give the new scene `since: <the new version>`, so students who saw an older tour get a short
// "What's new" tour with only the scenes added since then.
//
// A scene:
//   id     a short name (also the CSS class "art-<id>")
//   needs  CSS selectors that must all exist in the page, else the scene is skipped
//   since  the TOUR_VERSION that added it
//   pose   what Socra does: "wave" (hello), "point" (at the picture), "thumb" (thumbs-up + goodbye)
//   say    the narration, 1-2 short sentences: senior, junior, roman_ur, roman_ur_junior
//          (Roman Urdu in English letters only, never Urdu script)
//   art    the animated picture, built by app.js with createElement / createElementNS and
//          textContent only, and hidden from screen readers (the narration says it all).
//          A node is [tag, className, content, attrs]: tag "svg:x" is an SVG element, content
//          is text or a list of nodes and strings, attrs starting with "--" are CSS variables.
//          Every child also gets --i = its position, for staggered CSS animations.
(function () {
  "use strict";

  var TOUR_VERSION = 2;

  // the heatmap in the journal + progress scene: 5 weeks that get busier
  function heatCells(n) {
    var out = [];
    for (var j = 0; j < n; j++) {
      var level = Math.min(4, Math.floor(j / 9) + ((j * 7) % 5 === 0 ? 1 : 0));
      out.push(["span", level ? "lv" + level : "", ""]);
    }
    return out;
  }

  var TOUR_SCENES = [
    {
      id: "welcome", needs: [], since: 1, pose: "wave",
      // hello: the start screen ("▶ Meet Socra"); news: opens the short "What's new" tour
      hello: {
        senior: "Hi! I'm Socra. Want a quick tour?",
        junior: "Hi there! I'm Socra. Want to see around?",
        roman_ur: "Salaam! Main Socra hoon. Chhota sa tour karein?",
        roman_ur_junior: "Salaam! Main Socra hoon. Chalo, sair karein?"
      },
      news: {
        senior: "I learned some new tricks! Here's what's new.",
        junior: "I learned some new tricks! Look what's new!",
        roman_ur: "Maine kuch naye kamaal seekhe hain! Dekhiye kya naya hai.",
        roman_ur_junior: "Maine naye kamaal seekhe hain! Dekho kya naya hai!"
      },
      say: {
        senior: "Hi! I'm Socra, your study buddy. Let me show you around.",
        junior: "Hi! I'm Socra, your study buddy. Let me show you around!",
        roman_ur: "Salaam! Main Socra hoon, aap ka study buddy. Chaliye, app ki sair karein.",
        roman_ur_junior: "Salaam! Main Socra hoon, tumhara study buddy. Chalo, app ki sair karein!"
      },
      art: [
        ["div", "ta-hello", [
          ["p", "ta-brand", "Socratic Tutor"],
          ["div", "ta-icons", [["span", "", "🧩"], ["span", "", "🧠"], ["span", "", "📚"],
                               ["span", "", "📅"], ["span", "", "⏱"], ["span", "", "📔"]]]
        ]]
      ]
    },
    {
      id: "hints", needs: ['[data-mode="socratic"]'], since: 1, pose: "point",
      say: {
        senior: "Stuck on homework? I never just give answers, I help you find them.",
        junior: "Stuck on homework? I never just give answers. I help you find them!",
        roman_ur: "Homework mein phans gaye? Yahan seedha jawab nahi milta, hints se aap khud dhoondte hain.",
        roman_ur_junior: "Homework mushkil hai? Seedha jawab nahi, hints se tum khud dhoondo ge!"
      },
      art: [
        ["ol", "ta-stages", [
          ["li", "", [["span", "ta-num", "1"], "Concept Check"]],
          ["li", "", [["span", "ta-num", "2"], "Guided Question"]],
          ["li", "", [["span", "ta-num", "3"], "Twin Example"]],
          ["li", "", [["span", "ta-num", "4"], "Final Verification"]]
        ]],
        ["p", "ta-solved", [
          ["svg:svg", "", [["svg:path", "", null, { d: "M5 12.5l4.5 4.5L19 7.5" }]], { viewBox: "0 0 24 24" }],
          "Solved"
        ]]
      ]
    },
    {
      id: "memorize", needs: ['[data-mode="memorize"]', "#story-btn"], since: 1, pose: "point",
      say: {
        senior: "Need to learn something by heart? I break it into small chunks, then turn it into a Visual Story.",
        junior: "Big lesson to learn? I cut it into small bits and make a picture story!",
        roman_ur: "Kuch yaad karna hai? Lamba sabaq chhote hisson mein, phir ek Visual Story.",
        roman_ur_junior: "Bara sabaq? Chhote hissay karo, phir tasveeron wali kahani dekho!"
      },
      art: [
        ["div", "ta-para", [["span", "", "Plants take in light,"], ["span", "", "water and air"],
                            ["span", "", "and make sugar"], ["span", "", "for energy."]]],
        ["div", "ta-story", [["span", "", "☀️"], ["span", "", "💧"], ["span", "", "🌱"], ["span", "", "🍬"]]]
      ]
    },
    {
      id: "teach", needs: ["#teach-view"], since: 1, pose: "point",
      say: {
        senior: "Want a lesson on any school topic? Teach me explains it on a board, then gives a quick quiz.",
        junior: "Ask Teach me about any topic. I explain it on the board, then a fun quiz!",
        roman_ur: "Kisi bhi topic par sabaq chahiye? Teach me board par samjhata hai, phir chhota sa quiz.",
        roman_ur_junior: "Teach me se kuch bhi poochho. Board par sabaq, phir mazedaar quiz!"
      },
      art: [
        ["div", "ta-board", [
          ["p", "ta-board-title", "The water cycle"],
          ["ul", "ta-points", [["li", "", "☀️ The sun heats water"], ["li", "", "☁️ Vapour makes clouds"],
                               ["li", "", "🌧️ Rain falls back"]]],
          ["p", "ta-quiz", "Quick quiz: 3 questions"]
        ]]
      ]
    },
    {
      id: "voice", needs: ["#mic-btn"], since: 2, pose: "point",
      say: {
        senior: "Rather talk than type? Tap the mic and speak, and your words appear in the box.",
        junior: "Tap the mic and talk to me. Your words pop into the box!",
        roman_ur: "Type nahi karna? Mic dabaiye aur boliye, alfaaz box mein aa jate hain.",
        roman_ur_junior: "Mic dabao aur bolo. Tumhare alfaaz box mein aa jayenge!"
      },
      art: [
        ["div", "ta-mic", [["span", "ta-mic-ring", ""], ["span", "ta-mic-icon", "🎤"]]],
        ["p", "ta-heard", [["span", "", "What"], ["span", "", "is"], ["span", "", "photosynthesis?"]]]
      ]
    },
    {
      id: "planner", needs: ["#plan-day-btn"], since: 2, pose: "point",
      say: {
        senior: "Answer a few quick questions in Plan my day, and I fit your tasks into your best study hours.",
        junior: "Answer a few easy questions and I find the best time for each task!",
        roman_ur: "Plan my day mein chand sawalon ke jawab dijiye, kaam aap ke behtareen waqt mein lag jate hain.",
        roman_ur_junior: "Chand asaan sawal, phir har kaam ka behtareen waqt mil jata hai!"
      },
      art: [
        ["div", "ta-qs", [["span", "ta-q", "How much time today?"], ["span", "ta-q", "How are you feeling?"]]],
        ["div", "ta-day", [
          ["span", "ta-best", "best hours"],
          ["span", "ta-block", "Maths", { "--fx": "50px" }],
          ["span", "ta-block", "Science", { "--fx": "-40px" }],
          ["span", "ta-block", "Reading", { "--fx": "20px" }]
        ]]
      ]
    },
    {
      id: "exams", needs: ["#exam-countdown"], since: 2, pose: "point",
      say: {
        senior: "Add your exam dates and watch the countdown, so revision never sneaks up on you.",
        junior: "Add your exam days and watch the countdown. No surprises!",
        roman_ur: "Exam ki dates likhiye aur countdown dekhiye, taake revision waqt par ho.",
        roman_ur_junior: "Exam ke din likho aur ulti ginti dekho. Koi surprise nahi!"
      },
      art: [
        ["div", "ta-exam", [
          ["p", "ta-exam-name", "🎓 Maths, Paper 2"],
          ["div", "ta-bar", [["span", "ta-bar-fill", ""]]],
          ["p", "ta-days", [["span", "ta-day-n", "7 days left"], ["span", "ta-day-n", "6 days left"],
                            ["span", "ta-day-n", "5 days left"]]]
        ]]
      ]
    },
    {
      id: "focus", needs: ["#focus-timer", "#tab-stopwatch"], since: 2, pose: "point",
      say: {
        senior: "Study in short bursts with the focus timer, or time a lap with the stopwatch.",
        junior: "Start the focus timer, study hard, then take a break. The stopwatch counts laps too!",
        roman_ur: "Focus timer se thori thori der parhiye, ya stopwatch se lap record kijiye.",
        roman_ur_junior: "Focus timer chalao, dil laga kar parho, phir break lo!"
      },
      art: [
        ["div", "ta-timer", [
          ["svg:svg", "ta-ring", [
            ["svg:circle", "ta-ring-bg", null, { cx: "50", cy: "50", r: "42" }],
            ["svg:circle", "ta-ring-bar", null, { cx: "50", cy: "50", r: "42" }]
          ], { viewBox: "0 0 100 100" }],
          ["span", "ta-time", "25:00"]
        ]],
        ["ul", "ta-laps", [["li", "", "Lap 1 · 0:42"], ["li", "", "Lap 2 · 0:39"]]]
      ]
    },
    {
      id: "journal", needs: ["#journal", "#progress"], since: 2, pose: "point",
      say: {
        senior: "Write a private journal page each day, and watch your progress fill the year.",
        junior: "Write in your private diary and watch your squares fill with colour!",
        roman_ur: "Har din apni private diary likhiye, aur saal bhar ki progress dekhiye.",
        roman_ur_junior: "Apni diary likho aur dekho, khaane rang se bharte jate hain!"
      },
      art: [
        ["div", "ta-book", [
          ["div", "ta-page", [["span", "ta-mood", "😊"], ["span", "ta-line", ""], ["span", "ta-line", ""],
                              ["span", "ta-line ta-short", ""]]],
          ["div", "ta-page ta-flip", [["span", "ta-mood", "🙂"], ["span", "ta-line", ""],
                                      ["span", "ta-line ta-short", ""]]]
        ]],
        ["div", "ta-heat", heatCells(35)]
      ]
    },
    {
      id: "goodbye", needs: [], since: 1, pose: "thumb",
      say: {
        senior: "That's the tour. You've got this, let's start!",
        junior: "That's everything! You've got this. Let's start!",
        roman_ur: "Bas itna hi! Aap kar sakte hain, chaliye shuru karein!",
        roman_ur_junior: "Bas itna hi! Tum kar sakte ho, chalo shuru karein!"
      },
      art: [
        ["div", "ta-bye", [["span", "", "🌟"], ["span", "", "⭐"], ["span", "", "✨"]]]
      ]
    }
  ];

  window.TUTOR_TOUR = { version: TOUR_VERSION, scenes: TOUR_SCENES };
})();
