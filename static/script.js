/* ==========================================================================
   NexusAI Support — script.js
   Vanilla ES6+ frontend logic, connected to a real Flask + Gemini backend.

   BACKEND_URL is intentionally empty — the frontend is served BY the same
   Flask app that runs the /chat endpoints, so a relative path always hits
   the right server whether you're running locally or it's deployed.
   ========================================================================== */

// ---------------------------------------------------------------------------
// BACKEND CONFIG
// ---------------------------------------------------------------------------
const BACKEND_URL = "";

// ---------------------------------------------------------------------------
// THEME TOGGLE (light / dark) — persisted via localStorage
// ---------------------------------------------------------------------------
function initTheme() {
  const themeToggle = document.getElementById('themeToggle');
  const root = document.documentElement;
  const saved = localStorage.getItem('nexusai-theme');

  // Default to dark unless the user has previously chosen light,
  // or their OS is explicitly set to light mode.
  const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  const initial = saved || (prefersLight ? 'light' : 'dark');
  root.setAttribute('data-theme', initial);

  themeToggle.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    localStorage.setItem('nexusai-theme', next);
  });
}

// ---------------------------------------------------------------------------
// 0. INTRO / BOOT SEQUENCE
// ---------------------------------------------------------------------------
// Plays a short animated "robot assembling itself" splash screen on load,
// then reveals the main dashboard. Purely presentational — safe to remove
// or shorten the timing below without touching any chat logic.
function playIntroSequence() {
  const introScreen = document.getElementById('introScreen');
  const appRoot = document.getElementById('appRoot');
  const INTRO_DURATION_MS = 3600; // total time the splash stays on screen

  setTimeout(() => {
    introScreen.classList.add('intro-hide');
    appRoot.classList.add('app-visible');
    // Remove the intro node after its fade-out transition completes
    setTimeout(() => introScreen.remove(), 750);
  }, INTRO_DURATION_MS);
}

// ---------------------------------------------------------------------------
// 1. DOM REFERENCES
// ---------------------------------------------------------------------------
const messagesEl      = document.getElementById('messages');
const typingRow        = document.getElementById('typingRow');
const composerForm     = document.getElementById('composerForm');
const chatInput        = document.getElementById('chatInput');
const scenarioSelect   = document.getElementById('scenarioSelect');
const scenarioTitle    = document.getElementById('scenarioTitle');
const scenarioDesc     = document.getElementById('scenarioDesc');
const modeBadge        = document.getElementById('modeBadge');
const statusCard       = document.getElementById('statusCard');
const statusTitle      = document.getElementById('statusTitle');
const statusSub        = document.getElementById('statusSub');
const pipelineList     = document.getElementById('pipelineList');
const resetBtn         = document.getElementById('resetBtn');
const attachBtn        = document.getElementById('attachBtn');
const sendBtn          = document.getElementById('sendBtn');
const robot            = document.getElementById('robot');
const robotMouth       = document.getElementById('robotMouth');
const speechBubble      = document.getElementById('speechBubble');

// ---------------------------------------------------------------------------
// 2. PROMPT TEMPLATE LIBRARY
// ---------------------------------------------------------------------------
// This is the core structure your backend/API layer will consume.
// Each scenario maps to a system prompt + metadata used to steer the model.
// Replace/extend the `fewShotExamples` arrays with your real curated
// examples (input/output pairs) for few-shot prompting.
//
// When wiring this to a real LLM API, you'd typically do something like:
//
//   const payload = {
//     model: "your-model-id",
//     system: PROMPT_TEMPLATES[scenario].systemPrompt,
//     messages: [
//       ...PROMPT_TEMPLATES[scenario].fewShotExamples.flatMap(ex => ([
//         { role: "user", content: ex.input },
//         { role: "assistant", content: ex.output }
//       ])),
//       ...conversationHistory,
//       { role: "user", content: userMessage }
//     ]
//   };
//   const res = await fetch("/api/chat", { method: "POST", body: JSON.stringify(payload) });
//
// ---------------------------------------------------------------------------
const PROMPT_TEMPLATES = {
  billing: {
    label: "Billing Issue",
    description: "Connected to standard AI support agent",
    systemPrompt: `You are a professional, empathetic billing support agent for a SaaS company.
Your goals: verify the issue, explain charges clearly, and offer resolution paths
(refund, credit, or plan adjustment) without over-promising.
Always ask for the invoice ID or account email if not provided.`,
    // ---- INSERT YOUR FEW-SHOT EXAMPLES HERE ----
    fewShotExamples: [
      // { input: "I was charged twice this month", output: "I'm sorry about that — let me pull up..." },
      // { input: "Why is my invoice higher than usual?", output: "Great question! Let's break down..." },
    ],
  },

  technical: {
    label: "Technical Support",
    description: "Connected to standard AI technical agent",
    systemPrompt: `You are a calm, methodical technical support agent.
Your goals: gather reproduction steps, ask clarifying diagnostic questions,
and walk the user through troubleshooting one step at a time.
Never suggest destructive actions (e.g., full data resets) without a clear warning.`,
    // ---- INSERT YOUR FEW-SHOT EXAMPLES HERE ----
    fewShotExamples: [
      // { input: "The app keeps crashing on launch", output: "Thanks for flagging this. First, can you tell me..." },
    ],
  },

  product: {
    label: "Product Inquiry",
    description: "Connected to standard AI product specialist",
    systemPrompt: `You are a knowledgeable, upbeat product specialist.
Your goals: answer questions about features, pricing tiers, and integrations
accurately and concisely, and proactively suggest relevant features.`,
    // ---- INSERT YOUR FEW-SHOT EXAMPLES HERE ----
    fewShotExamples: [
      // { input: "Does your product support SSO?", output: "Yes! SSO is available on..." },
    ],
  },

  refund: {
    label: "Refund Request",
    description: "Connected to standard AI refund specialist",
    systemPrompt: `You are a fair, policy-aware refund specialist.
Your goals: confirm eligibility against the refund policy window, set clear
expectations on timing, and de-escalate frustration with genuine empathy.`,
    // ---- INSERT YOUR FEW-SHOT EXAMPLES HERE ----
    fewShotExamples: [
      // { input: "I want my money back, this is unacceptable", output: "I completely understand the frustration..." },
    ],
  },

  account: {
    label: "Account Recovery",
    description: "Connected to standard AI security & recovery agent",
    systemPrompt: `You are a security-conscious account recovery agent.
Your goals: verify identity through safe channels (never ask for passwords),
guide the user through recovery flows, and flag suspicious activity for review.`,
    // ---- INSERT YOUR FEW-SHOT EXAMPLES HERE ----
    fewShotExamples: [
      // { input: "I can't log in and lost access to my email", output: "Let's get you back in safely. First..." },
    ],
  },
};

// ---------------------------------------------------------------------------
// 3. ESCALATION / PROMPT-CHAINING CONFIG
// ---------------------------------------------------------------------------
// Trigger words that kick off the simulated multi-step prompt chain.
// In production, step 1 (intent classification) would itself be a real
// (cheap/fast) LLM call, and step 2 would route to an escalation-specific
// system prompt or a human-in-the-loop queue.
const ESCALATION_TRIGGERS = ["manager", "angry", "failed", "furious", "lawsuit", "cancel my account"];

const ESCALATION_SYSTEM_PROMPT = `You are a senior specialized support agent handling an ESCALATED case.
The customer has expressed significant frustration or requested a manager.
Your tone must be extra calm, validating, and solution-oriented.
Offer concrete next steps and, where relevant, compensation/goodwill gestures.
Do not minimize the customer's frustration.`;

// ---------------------------------------------------------------------------
// 4. STATE
// ---------------------------------------------------------------------------
let currentScenario = 'billing';
let isEscalated = false;
let conversationHistory = []; // { role: 'user' | 'assistant', content: string }

// ---------------------------------------------------------------------------
// 5. ROBOT MASCOT GUIDE — reacts to state changes with tips + expressions
// ---------------------------------------------------------------------------
const ROBOT_TIPS = {
  scenarioChanged: (label) => `Great pick! Ask me anything about your ${label.toLowerCase()}.`,
  thinking: "Let me think about that for a sec... 🤔",
  escalating: "Uh oh, hang tight — getting you a specialist! 🚨",
  escalated: "You're in good hands with our specialist now! 💪",
  replied: "Let me know if that helps, or ask anything else!",
  reset: "Fresh start! What can I help you with?",
};

function sayRobot(text, mood) {
  speechBubble.textContent = text;
  robot.classList.remove('talking', 'alert');
  if (mood === 'alert') {
    robot.classList.add('alert');
    robotMouth.style.width = '14px';
    robotMouth.style.height = '14px';
    robotMouth.style.borderRadius = '50%';
  } else if (mood === 'talking') {
    robot.classList.add('talking');
    robotMouth.style.width = '26px';
    setTimeout(() => {
      robot.classList.remove('talking');
      robotMouth.style.width = '22px';
      robotMouth.style.height = '8px';
      robotMouth.style.borderRadius = '0 0 10px 10px';
    }, 1200);
  }
}

// ---------------------------------------------------------------------------
// 6. INITIALIZATION
// ---------------------------------------------------------------------------
function init() {
  renderScenarioHeader();
  addBotMessage(getGreetingForScenario(currentScenario));

  scenarioSelect.addEventListener('change', handleScenarioChange);
  composerForm.addEventListener('submit', handleSubmit);
  resetBtn.addEventListener('click', resetSession);
  attachBtn.addEventListener('click', () => {
    // Placeholder — wire up a real <input type="file"> + upload handler here.
    addSystemMessage('📎 File upload is a placeholder in this demo UI.');
  });
}

function getGreetingForScenario(scenario) {
  const greetings = {
    billing: "Hi there! I'm your billing assistant. Could you share your account email or invoice ID so I can look into this?",
    technical: "Hello! I'm here to help troubleshoot. Can you describe the issue and what device/browser you're using?",
    product: "Hey! Happy to answer any questions about our product, pricing, or features. What would you like to know?",
    refund: "Hi! I can help with your refund request. Could you provide your order ID and the reason for the refund?",
    account: "Hello, I'm your account recovery assistant. For your security, I won't ask for your password — let's verify your identity another way.",
  };
  return greetings[scenario] || "Hello! How can I help you today?";
}

// ---------------------------------------------------------------------------
// 7. SCENARIO SELECTION
// ---------------------------------------------------------------------------
function handleScenarioChange(e) {
  currentScenario = e.target.value;
  renderScenarioHeader();
  addSystemMessage(`Scenario switched to "${PROMPT_TEMPLATES[currentScenario].label}"`);
  addBotMessage(getGreetingForScenario(currentScenario));
  sayRobot(ROBOT_TIPS.scenarioChanged(PROMPT_TEMPLATES[currentScenario].label), 'talking');
}

function renderScenarioHeader() {
  const config = PROMPT_TEMPLATES[currentScenario];
  scenarioTitle.textContent = config.label;
  scenarioDesc.textContent = isEscalated
    ? 'Connected to escalated specialist agent'
    : config.description;
}

// ---------------------------------------------------------------------------
// 8. MESSAGE SUBMISSION + SIMULATED PROMPT CHAIN
// ---------------------------------------------------------------------------
async function handleSubmit(e) {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;

  // Prevent accidental double-sends (e.g. clicking Send while a reply is
  // still streaming) from burning through a rate-limited API quota faster
  // than necessary.
  if (sendBtn.disabled) return;
  sendBtn.disabled = true;
  chatInput.disabled = true;

  addUserMessage(text);
  conversationHistory.push({ role: 'user', content: text });
  chatInput.value = '';

  const triggersEscalation = ESCALATION_TRIGGERS.some(word =>
    text.toLowerCase().includes(word)
  );

  try {
    if (triggersEscalation && !isEscalated) {
      await runEscalationChain(text);
    } else {
      await runStandardResponse(text);
    }
  } finally {
    sendBtn.disabled = false;
    chatInput.disabled = false;
    chatInput.focus();
  }
}

// --- Standard (non-escalated) single-step response -------------------------
async function runStandardResponse(userText) {
  setPipelineStep('classify', 'Analyzing message...');
  showTyping(true);
  sayRobot(ROBOT_TIPS.thinking, 'talking');

  let fullReply = '';
  let bubbleText = null;

  try {
    const response = await fetch(`${BACKEND_URL}/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: userText,
        scenario: currentScenario,
        escalated: isEscalated,
      }),
    });

    if (!response.ok || !response.body) {
      showTyping(false);
      setPipelineStep('done', 'Error from backend');
      addSystemMessage('⚠️ Something went wrong reaching the AI backend.');
      sayRobot("Oops, hit a snag talking to the backend!", 'alert');
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });

      // First chunk arrived — swap the typing indicator for a real,
      // progressively-filling message bubble.
      if (!bubbleText) {
        showTyping(false);
        bubbleText = createStreamingRow(isEscalated ? 'escalated' : 'bot');
      }

      fullReply += chunk;
      bubbleText.textContent = fullReply;
      scrollToBottom();
    }
  } catch (err) {
    // Network error — backend likely not running
    showTyping(false);
    setPipelineStep('done', 'Connection error');
    addSystemMessage('⚠️ Could not reach the AI backend. Try refreshing the page.');
    sayRobot("I can't reach my brain right now — is the backend running?", 'alert');
    return;
  }

  showTyping(false);
  setPipelineStep('done', 'Response delivered');
  conversationHistory.push({ role: 'assistant', content: fullReply });
  sayRobot(ROBOT_TIPS.replied, 'talking');
}

// --- Multi-step simulated prompt chain for escalation -----------------------
async function runEscalationChain(userText) {
  // STEP 1: Classify user intent (simulated) -------------------------------
  setPipelineStep('classify', 'Step 1/3 — Classifying intent...');
  showTyping(true);
  sayRobot(ROBOT_TIPS.escalating, 'alert');
  await delay(350);

  // ---------------------------------------------------------------
  // REPLACE WITH REAL API CALL (intent classification):
  //
  //   const intentRes = await fetch('/api/classify-intent', {
  //     method: 'POST',
  //     body: JSON.stringify({ message: userText })
  //   });
  //   const { intent, sentiment, urgency } = await intentRes.json();
  // ---------------------------------------------------------------
  const simulatedIntent = { intent: 'complaint_escalation', sentiment: 'negative', urgency: 'high' };

  // STEP 2: Trigger escalation protocol ------------------------------------
  setPipelineStep('escalate', 'Step 2/3 — Escalation protocol triggered');
  await delay(300);

  isEscalated = true;
  renderScenarioHeader();
  modeBadge.textContent = 'ESCALATED';
  modeBadge.classList.add('escalated');
  statusCard.classList.add('escalated');
  statusTitle.textContent = 'Escalated to Specialist';
  statusSub.textContent = `Intent: ${simulatedIntent.intent} · Urgency: ${simulatedIntent.urgency}`;

  // STEP 3: System message + handoff ---------------------------------------
  setPipelineStep('handoff', 'Step 3/3 — Handing off to specialized agent...');
  addSystemMessage('⚠️ Escalating to a specialized agent...');
  await delay(400);

  let fullReply = '';
  let bubbleText = null;

  try {
    const response = await fetch(`${BACKEND_URL}/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: userText,
        scenario: currentScenario,
        escalated: true,
      }),
    });

    if (!response.ok || !response.body) {
      showTyping(false);
      setPipelineStep('done', 'Error from backend');
      addSystemMessage('⚠️ Something went wrong reaching the AI backend.');
      sayRobot("Oops, hit a snag talking to the backend!", 'alert');
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });

      if (!bubbleText) {
        showTyping(false);
        bubbleText = createStreamingRow('escalated');
      }

      fullReply += chunk;
      bubbleText.textContent = fullReply;
      scrollToBottom();
    }
  } catch (err) {
    showTyping(false);
    setPipelineStep('done', 'Connection error');
    addSystemMessage('⚠️ Could not reach the AI backend. Try refreshing the page.');
    sayRobot("I can't reach my brain right now — is the backend running?", 'alert');
    return;
  }

  showTyping(false);
  setPipelineStep('done', 'Specialist response delivered');
  conversationHistory.push({ role: 'assistant', content: fullReply });
  sayRobot(ROBOT_TIPS.escalated, 'talking');
}

// ---------------------------------------------------------------------------
// 9. PIPELINE (sidebar) VISUALIZATION
// ---------------------------------------------------------------------------
const PIPELINE_STEPS = {
  classify: { icon: '●', text: 'Classifying user intent...' },
  escalate: { icon: '▲', text: 'Escalation protocol active' },
  handoff:  { icon: '◆', text: 'Handing off to specialist...' },
  done:     { icon: '✓', text: 'Response delivered' },
};

function setPipelineStep(stepKey, customText) {
  const step = PIPELINE_STEPS[stepKey];
  if (!step) return;

  const li = document.createElement('li');
  li.className = `pipeline-item active${stepKey === 'escalate' || stepKey === 'handoff' ? ' escalated' : ''}`;
  li.innerHTML = `<span class="pipeline-icon">${step.icon}</span> ${customText || step.text}`;

  // Mark previous active items as done
  pipelineList.querySelectorAll('.pipeline-item.active').forEach(el => {
    el.classList.remove('active');
    el.classList.add('done');
  });

  pipelineList.appendChild(li);

  // Keep the pipeline list from growing unbounded
  while (pipelineList.children.length > 4) {
    pipelineList.removeChild(pipelineList.firstChild);
  }
}

// ---------------------------------------------------------------------------
// 10. MESSAGE RENDERING HELPERS
// ---------------------------------------------------------------------------
function addUserMessage(text) {
  const row = createMessageRow('user', text, {
    avatarHtml: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 12a5 5 0 100-10 5 5 0 000 10zM4 22a8 8 0 0116 0" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>`,
    avatarClass: 'user-avatar',
  });
  messagesEl.appendChild(row);
  scrollToBottom();
}

function addBotMessage(text) {
  const row = createMessageRow('bot', text, {
    avatarHtml: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" fill="currentColor"/></svg>`,
    avatarClass: 'bot-avatar',
    label: 'NexusAI Assistant',
  });
  messagesEl.appendChild(row);
  scrollToBottom();
}

function addEscalatedMessage(text) {
  const row = createMessageRow('escalated', text, {
    avatarHtml: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2l9 16H3l9-16z" fill="currentColor"/></svg>`,
    avatarClass: 'escalated-avatar',
    label: 'Escalated Human Agent',
  });
  messagesEl.appendChild(row);
  scrollToBottom();
}

function addSystemMessage(text) {
  const row = document.createElement('div');
  row.className = 'msg-row system';
  row.innerHTML = `<div class="bubble">${escapeHtml(text)}</div>`;
  messagesEl.appendChild(row);
  scrollToBottom();
}

function createMessageRow(type, text, { avatarHtml, avatarClass, label }) {
  const row = document.createElement('div');
  row.className = `msg-row ${type}`;

  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const labelHtml = label ? `<span class="msg-meta">${label} · ${time}</span>` : `<span class="msg-meta">${time}</span>`;

  row.innerHTML = `
    <div class="msg-avatar ${avatarClass}">${avatarHtml}</div>
    <div class="bubble"><span class="bubble-text">${escapeHtml(text)}</span>${labelHtml}</div>
  `;
  return row;
}

// Creates an empty message bubble immediately (used for streaming), returning
// a reference to the inner text span so callers can append chunks to it.
function createStreamingRow(type) {
  const config = type === 'escalated'
    ? {
        avatarHtml: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2l9 16H3l9-16z" fill="currentColor"/></svg>`,
        avatarClass: 'escalated-avatar',
        label: 'Escalated Human Agent',
      }
    : {
        avatarHtml: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" fill="currentColor"/></svg>`,
        avatarClass: 'bot-avatar',
        label: 'NexusAI Assistant',
      };

  const row = createMessageRow(type, '', config);
  messagesEl.appendChild(row);
  scrollToBottom();
  return row.querySelector('.bubble-text');
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ---------------------------------------------------------------------------
// 11. UI UTILITIES
// ---------------------------------------------------------------------------
function showTyping(visible) {
  typingRow.hidden = !visible;
  if (visible) scrollToBottom();
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// 12. RESET
// ---------------------------------------------------------------------------
function resetSession() {
  isEscalated = false;
  conversationHistory = [];
  messagesEl.innerHTML = '';
  modeBadge.textContent = 'STANDARD AI';
  modeBadge.classList.remove('escalated');
  statusCard.classList.remove('escalated');
  statusTitle.textContent = 'AI Assistant Active';
  statusSub.textContent = 'Standard support tier';
  pipelineList.innerHTML = `
    <li data-step="idle" class="pipeline-item active">
      <span class="pipeline-icon">●</span> Awaiting input
    </li>`;
  renderScenarioHeader();
  addBotMessage(getGreetingForScenario(currentScenario));
  sayRobot(ROBOT_TIPS.reset, 'talking');

  // Tell the backend to forget conversation history for all scenarios too,
  // so the AI doesn't carry over context from before the reset.
  fetch(`${BACKEND_URL}/reset`, { method: 'POST' }).catch(() => {
    // Non-fatal — if the backend isn't running, the UI still resets locally.
  });
}

// ---------------------------------------------------------------------------
// BOOT
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  playIntroSequence();
  init();
});