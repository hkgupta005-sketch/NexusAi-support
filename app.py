#pip install flask flask-cors google-genai python-dotenv gunicorn
#put your key in a .env file: GEMINI_API_KEY=your-key-here
#python app.py
"""
NexusAI Support — Backend Server
=================================
Wraps the Gemini chatbot logic (originally a Jupyter/ipywidgets script) in a
small Flask API that also serves the NexusAI website (templates/index.html,
static/style.css, static/script.js) — one server, one deploy, no separate
frontend hosting needed.

SETUP
-----
1. Install dependencies:
     pip install -r requirements.txt

2. Put your Gemini API key in a .env file next to this script (never commit
   .env — see .gitignore):
     GEMINI_API_KEY=your-key-here

   This is read automatically every time the app starts — no more manually
   setting an environment variable in each new terminal session.

3. Run the server:
     python app.py

   It starts on http://127.0.0.1:5000 — open that URL in your browser.
   (For real deployment, use gunicorn: `gunicorn app:app` — see README/Render
   setup steps.)
"""

import os
from flask import Flask, request, jsonify, Response, render_template
from flask_cors import CORS
from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv()

# ---------------------------------------------------------------------------
# 1. Setup API Client
# ---------------------------------------------------------------------------
API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()

client = None
init_error = None

if not API_KEY:
    init_error = "GEMINI_API_KEY is missing — set it in a .env file (see setup instructions above)."
else:
    try:
        client = genai.Client(api_key=API_KEY)
    except Exception as e:
        init_error = f"Gemini failed to initialize: {e}"

GENERATION_CONFIG = dict(
    temperature=0.7,
    max_output_tokens=800,   # shorter cap = faster generation (was 2048)
    top_p=0.95,
)

# Gemini 3.x-generation models "think" before answering by default, which adds
# real latency. For a support chatbot, fast + good-enough beats slow + perfect.
# LOW keeps replies snappy while still being coherent; use MEDIUM/HIGH only if
# you find replies getting noticeably worse for complex questions.
THINKING_CONFIG = types.ThinkingConfig(thinking_level="LOW")

# Model preference order: try the faster, higher-free-quota Flash-Lite alias
# first; fall back to standard Flash if it's unavailable in your account/region.
MODEL_CANDIDATES = ["gemini-flash-lite-latest", "gemini-flash-latest"]

# ---------------------------------------------------------------------------
# 2. System prompts per scenario (mirrors PROMPT_TEMPLATES in script.js)
# ---------------------------------------------------------------------------
# ---- INSERT / EDIT YOUR FEW-SHOT EXAMPLES BY EXTENDING THESE STRINGS ----
SCENARIO_PROMPTS = {
    "billing": """You are nexusAI, an intelligent, empathetic, and professional customer
support chatbot for TechNova Electronics, currently handling a BILLING ISSUE.
- Verify the issue, explain charges clearly, and offer resolution paths
  (refund, credit, or plan adjustment) without over-promising.
- Always ask for the invoice ID or account email if not provided.
- Tone: polite, patient, highly professional. Use bullet points for steps.""",

    "technical": """You are nexusAI, an intelligent, empathetic, and professional customer
support chatbot for TechNova Electronics, currently handling TECHNICAL SUPPORT.
- Gather reproduction steps, ask clarifying diagnostic questions, and walk
  the user through troubleshooting one step at a time.
- Never suggest destructive actions (e.g., full resets) without a clear warning.
- Tone: polite, patient, highly professional. Use numbered troubleshooting steps.""",

    "product": """You are nexusAI, an intelligent, empathetic, and professional customer
support chatbot for TechNova Electronics, currently handling a PRODUCT INQUIRY.
- Answer questions about features, pricing tiers, and integrations accurately
  and concisely, and proactively suggest relevant products.
- Tone: polite, patient, highly professional, upbeat.""",

    "refund": """You are nexusAI, an intelligent, empathetic, and professional customer
support chatbot for TechNova Electronics, currently handling a REFUND REQUEST.
- Confirm eligibility against the refund policy window, set clear expectations
  on timing, and de-escalate frustration with genuine empathy.
- Tone: polite, patient, highly professional, fair.""",

    "account": """You are nexusAI, an intelligent, empathetic, and professional customer
support chatbot for TechNova Electronics, currently handling ACCOUNT RECOVERY.
- Verify identity through safe channels — NEVER ask for passwords.
- Guide the user through recovery flows and flag suspicious activity.
- Tone: polite, patient, highly professional, security-conscious.""",
}

ESCALATION_PROMPT = """You are nexusAI, now acting as a SENIOR SPECIALIZED SUPPORT AGENT
for TechNova Electronics handling an ESCALATED case. The customer has expressed
significant frustration or requested a manager.
- Your tone must be extra calm, validating, and solution-oriented.
- Offer concrete next steps and, where relevant, compensation/goodwill gestures.
- Do not minimize the customer's frustration.
- Use bullet points or numbered lists for any steps."""

DEFAULT_SCENARIO = "billing"

# ---------------------------------------------------------------------------
# 3. Chat session management
# ---------------------------------------------------------------------------
# One live Gemini chat session per (scenario, escalated) combo, so each
# scenario/mode keeps its own conversation memory. Keyed by a string like
# "billing" or "billing_escalated".
_sessions = {}


def _session_key(scenario: str, escalated: bool) -> str:
    scenario = scenario if scenario in SCENARIO_PROMPTS else DEFAULT_SCENARIO
    return f"{scenario}_escalated" if escalated else scenario


def _create_chat(system_instruction, history=None):
    """
    Tries each model in MODEL_CANDIDATES in order until one works, and tries
    with thinking_config first (faster) before falling back without it.
    Optionally seeds the new session with prior conversation `history` so
    context isn't lost (used when escalating, so the specialist "remembers"
    what the customer already said).
    """
    last_error = None
    for model_name in MODEL_CANDIDATES:
        for use_thinking in (True, False):
            try:
                config_kwargs = dict(system_instruction=system_instruction, **GENERATION_CONFIG)
                if use_thinking:
                    config_kwargs["thinking_config"] = THINKING_CONFIG
                config = types.GenerateContentConfig(**config_kwargs)
                kwargs = dict(model=model_name, config=config)
                if history:
                    kwargs["history"] = history
                return client.chats.create(**kwargs)
            except Exception as e:
                last_error = e
                continue
    # If every combination failed, raise the last error so the caller's
    # try/except can surface a proper message to the user.
    raise last_error


def get_or_create_session(scenario: str, escalated: bool):
    if client is None:
        raise RuntimeError(init_error or "Gemini client is not configured.")

    key = _session_key(scenario, escalated)
    if key not in _sessions:
        system_instruction = ESCALATION_PROMPT if escalated else SCENARIO_PROMPTS.get(
            scenario, SCENARIO_PROMPTS[DEFAULT_SCENARIO]
        )

        # When escalating for the first time, carry over the prior standard
        # conversation (if one exists) so the "specialist" doesn't ask the
        # customer to repeat information they already gave.
        history = None
        if escalated:
            standard_key = _session_key(scenario, False)
            prior_session = _sessions.get(standard_key)
            if prior_session is not None:
                history = prior_session.get_history()

        _sessions[key] = _create_chat(system_instruction, history=history)
    return _sessions[key]


def reset_sessions():
    _sessions.clear()


# ---------------------------------------------------------------------------
# 4. Flask app
# ---------------------------------------------------------------------------
app = Flask(__name__)
CORS(app)  # harmless to keep even though the frontend is now same-origin


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/chat", methods=["POST"])
def chat_endpoint():
    data = request.get_json(force=True) or {}
    message = (data.get("message") or "").strip()
    scenario = data.get("scenario", DEFAULT_SCENARIO)
    escalated = bool(data.get("escalated", False))

    if not message:
        return jsonify({"error": "Empty message"}), 400

    try:
        session = get_or_create_session(scenario, escalated)
        response = session.send_message(message)
        return jsonify({"reply": response.text})

    except Exception as e:
        err_str = str(e)
        if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str:
            return jsonify({
                "error": "rate_limited",
                "message": "Rate limit hit. Please wait a moment and try again."
            }), 429
        return jsonify({"error": "server_error", "message": err_str}), 500


@app.route("/chat/stream", methods=["POST"])
def chat_stream_endpoint():
    """
    Streaming version of /chat — sends the reply chunk by chunk as it's
    generated, so the frontend can display text progressively instead of
    waiting for the entire response. This is what makes replies *feel*
    much faster even though total generation time is the same.
    """
    data = request.get_json(force=True) or {}
    message = (data.get("message") or "").strip()
    scenario = data.get("scenario", DEFAULT_SCENARIO)
    escalated = bool(data.get("escalated", False))

    if not message:
        return jsonify({"error": "Empty message"}), 400

    def generate():
        try:
            session = get_or_create_session(scenario, escalated)
            for chunk in session.send_message_stream(message):
                if chunk.text:
                    yield chunk.text
        except Exception as e:
            err_str = str(e)
            if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str:
                yield "\n[ERROR] Rate limit hit. Please wait a moment and try again."
            else:
                yield f"\n[ERROR] {err_str}"

    return Response(generate(), mimetype="text/plain")


@app.route("/reset", methods=["POST"])
def reset_endpoint():
    reset_sessions()
    return jsonify({"status": "ok"})


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "running",
        "gemini_configured": client is not None,
        "init_error": init_error,
        "model_candidates": MODEL_CANDIDATES,
    })


if __name__ == "__main__":
    print("NexusAI backend running at http://127.0.0.1:5000")
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)