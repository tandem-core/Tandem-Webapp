"use client";
// Browser version of the Tandem device. One button:
//   hold  ask a question (or answer yes/no when asked)
//   tap   while playing: stop. Otherwise: hear the doctor's words again.
// The space bar works as the button. The ring mirrors the Atom Echo's LED.
import { useCallback, useEffect, useRef, useState } from "react";
import { preloadActions, releasePreloaded, startThinkingSound } from "./audio";

const HOLD_MS = 350;
const RING = {
  idle: { color: "#9aa6ab", label: "Ready. Hold to ask." },
  listening: { color: "#c0392b", label: "Listening… release when done" },
  thinking: { color: "#d68910", label: "Checking your recordings…" },
  speaking: { color: "#1f4e5f", label: "Speaking. Tap to stop." },
  playing: { color: "#2471a3", label: "Playing what was said. Tap to stop." },
  yes_no: { color: "#2f6b3a", label: "Hold and say yes or no." },
  error: { color: "#7a5a00", label: "Something went wrong" },
};

function beep(ctx, freq, ms) {
  if (!ctx) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + ms / 1000);
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + ms / 1000 + 0.02);
}

export default function DeviceClient() {
  const [state, setState] = useState("idle");
  const [log, setLog] = useState([]);
  const [typed, setTyped] = useState("");
  const sessionId = useRef(null);
  const phrases = useRef({});
  const expectRef = useRef("question");
  const audioCtx = useRef(null);
  const recorder = useRef(null);
  const chunks = useRef([]);
  const pressAt = useRef(0);
  const holdTimer = useRef(null);
  const current = useRef(null); // { stop() } for whatever is playing
  const cancelled = useRef(false);
  const busy = useRef(false);

  // Paired mode (/device?atom=<id>): this tab is the speaker for a physical
  // button via the bridge (scripts/atom-bridge.mjs).
  const [pair, setPair] = useState(null); // { device, bridge: "connecting"|"connected"|"closed", atom: bool }
  const [soundReady, setSoundReady] = useState(false);
  const [backups, setBackups] = useState([]);
  const loadBackups = () =>
    fetch("/api/voice/cache")
      .then((r) => r.json())
      .then((d) => setBackups(d.turns ?? []))
      .catch(() => {});
  const bridgeWs = useRef(null);
  const ackRef = useRef(Promise.resolve());
  const answered = useRef(false);
  const thinkingSound = useRef(null);
  // Reviewer feedback: the acknowledgment came "too quickly/unnaturally". Wait a
  // beat after release, and skip it if the answer is already here.
  const ACK_DELAY_MS = 700;

  const addLog = (entry) => setLog((l) => [{ at: new Date().toLocaleTimeString(), ...entry }, ...l].slice(0, 12));
  const idleState = () => (expectRef.current === "yes_no" ? "yes_no" : "idle");

  useEffect(() => {
    loadBackups();
    sessionId.current = sessionStorage.getItem("tandem-device-session");
    fetch("/api/voice/phrases")
      .then((r) => r.json())
      .then((d) => {
        for (const [k, v] of Object.entries(d.phrases)) {
          if (v.url) {
            const a = new Audio(v.url);
            a.preload = "auto";
            phrases.current[k] = { ...v, audio: a };
          } else phrases.current[k] = v;
        }
      })
      .catch(() => {});
  }, []);

  // --- Playback -------------------------------------------------------------

  const playUrl = (url) =>
    new Promise((resolve) => {
      const a = new Audio(url);
      current.current = { stop: () => { a.pause(); resolve(); } };
      a.onended = () => resolve("ended");
      a.onerror = () => resolve("failed");
      a.play().catch(() => resolve("failed"));
    });

  const speakLocally = (text) =>
    new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.onend = resolve;
      u.onerror = resolve;
      current.current = { stop: () => { speechSynthesis.cancel(); resolve(); } };
      speechSynthesis.speak(u);
    });

  const playPhrase = (key) => {
    const p = phrases.current[key];
    if (!p) return Promise.resolve();
    if (p.audio) {
      p.audio.currentTime = 0;
      return new Promise((resolve) => {
        current.current = { stop: () => { p.audio.pause(); resolve(); } };
        p.audio.onended = resolve;
        p.audio.play().catch(resolve);
      });
    }
    return speakLocally(p.text);
  };

  // After the acknowledgement (or in its place), a soft chime until the answer
  // arrives. Resolves when the acknowledgement is done, not when the chime stops.
  const delayedAck = (withAck = true) =>
    new Promise((r) => setTimeout(r, ACK_DELAY_MS))
      .then(() => (answered.current || !withAck ? undefined : playPhrase("ack")))
      .then(() => {
        if (!answered.current) thinkingSound.current = startThinkingSound();
      });

  const stopPlayback = () => {
    cancelled.current = true;
    thinkingSound.current?.stop();
    current.current?.stop();
    current.current = null;
  };

  const perform = useCallback(async (actions) => {
    cancelled.current = false;
    thinkingSound.current?.stop();
    // Download every clip up front so they follow on without a pause.
    const sources = preloadActions(actions);
    for (const [i, a] of actions.entries()) {
      if (cancelled.current) break;
      const src = sources[i] ? await sources[i] : null;
      if (a.type === "speak") {
        setState("speaking");
        // A speech file that fails to load is spoken by the browser instead.
        if (!src || (await playUrl(src)) === "failed") await speakLocally(a.text);
      } else if (a.type === "play") {
        setState("playing");
        await playUrl(src);
      } else if (a.type === "listen") {
        expectRef.current = a.expect;
      }
    }
    releasePreloaded(sources);
    current.current = null;
    setState(idleState());
  }, []);

  // --- Paired with a physical button through the bridge ----------------------

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const deviceId = params.get("atom");
    if (!deviceId) return;
    const bridgeUrl = params.get("bridge") ?? `ws://${window.location.hostname}:8765`;
    let closed = false;
    let retry = null;

    const connect = () => {
      setPair((p) => ({ device: deviceId, atom: p?.atom ?? false, bridge: "connecting" }));
      const ws = new WebSocket(`${bridgeUrl}/speaker?device=${encodeURIComponent(deviceId)}`);
      bridgeWs.current = ws;
      const tell = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));

      ws.onopen = () => setPair((p) => ({ ...p, bridge: "connected" }));
      ws.onclose = () => {
        setPair((p) => ({ ...p, bridge: "closed" }));
        if (!closed) retry = setTimeout(connect, 2000);
      };
      ws.onmessage = async (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "paired") setPair((p) => ({ ...p, atom: msg.atomConnected }));
        else if (msg.type === "atom") setPair((p) => ({ ...p, atom: msg.connected }));
        else if (msg.type === "listening") {
          stopPlayback();
          setState("listening");
        } else if (msg.type === "thinking") {
          setState("thinking");
          answered.current = false;
          ackRef.current = delayedAck(Boolean(msg.ack));
        } else if (msg.type === "stop") {
          stopPlayback();
        } else if (msg.type === "idle") {
          setState(idleState());
        } else if (msg.type === "error") {
          answered.current = true;
          thinkingSound.current?.stop();
          addLog({ kind: "error", heard: msg.message });
          await ackRef.current;
          setState("error");
          await playPhrase("error");
          setState(idleState());
        } else if (msg.type === "actions") {
          answered.current = true;
          addLog({ kind: "button", heard: msg.heard, timings: msg.timings, actions: msg.actions.filter((a) => a.type !== "listen") });
          loadBackups();
          await ackRef.current;
          tell({ type: "busy" });
          await perform(msg.actions);
          tell({ type: "idle", expect: expectRef.current });
        }
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      bridgeWs.current?.close();
    };
    // Handlers only touch refs and stable callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Talking to the server ------------------------------------------------

  const sendTurn = useCallback(
    async (body, label) => {
      busy.current = true;
      setState("thinking");
      const started = performance.now();
      // The instant acknowledgment covers the wait for a new question, not a yes/no or tap.
      answered.current = false;
      const ack = delayedAck(expectRef.current === "question" && label !== "tap");
      try {
        const res = await fetch("/api/voice/turn", body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = await res.json();
        answered.current = true;
        if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
        sessionId.current = data.sessionId;
        sessionStorage.setItem("tandem-device-session", data.sessionId);
        const roundTrip = Math.round(performance.now() - started);
        addLog({ kind: data.fromCache ? `${label} (saved answer, offline)` : label, heard: data.heard, timings: { ...data.timings, roundTripMs: roundTrip }, actions: data.actions.filter((a) => a.type !== "listen") });
        await ack;
        await perform(data.actions);
        loadBackups();
      } catch (err) {
        answered.current = true;
        await ack;
        thinkingSound.current?.stop();
        addLog({ kind: "error", heard: err.message });
        setState("error");
        await playPhrase("error");
        setState(idleState());
      } finally {
        busy.current = false;
      }
    },
    // delayedAck and playPhrase only read refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [perform],
  );

  // --- The button -----------------------------------------------------------

  const startRecording = async () => {
    audioCtx.current ??= new AudioContext();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunks.current = [];
      mr.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      mr.start();
      recorder.current = mr;
      beep(audioCtx.current, 880, 90);
      setState("listening");
    } catch {
      addLog({ kind: "error", heard: "Microphone permission is needed." });
      setState("error");
    }
  };

  const stopRecording = () =>
    new Promise((resolve) => {
      const mr = recorder.current;
      if (!mr) return resolve(null);
      mr.onstop = () => {
        mr.stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        resolve(new Blob(chunks.current, { type: mr.mimeType || "audio/webm" }));
      };
      mr.stop();
    });

  const press = () => {
    if (busy.current && !current.current) return; // waiting on the server
    pressAt.current = performance.now();
    audioCtx.current ??= new AudioContext();
    // Holding starts recording after a short delay, so a tap never records.
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      stopPlayback(); // holding during playback interrupts it
      startRecording();
    }, HOLD_MS);
  };

  const release = async () => {
    if (holdTimer.current) {
      // Tap
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
      if (current.current) {
        stopPlayback();
        setState(idleState());
      } else if (!busy.current) {
        sendTurn({ event: "tap", sessionId: sessionId.current }, "tap");
      }
      return;
    }
    if (!recorder.current) return;
    const blob = await stopRecording();
    beep(audioCtx.current, 660, 90);
    if (!blob || blob.size < 2000) {
      setState(idleState());
      return;
    }
    const form = new FormData();
    form.append("event", "question");
    form.append("audio", blob, "question.webm");
    if (sessionId.current) form.append("sessionId", sessionId.current);
    sendTurn(form, expectRef.current === "yes_no" ? "yes/no" : "question");
  };

  useEffect(() => {
    const down = (e) => {
      if (e.code === "Space" && !e.repeat && e.target.tagName !== "INPUT") {
        e.preventDefault();
        press();
      }
    };
    const up = (e) => {
      if (e.code === "Space" && e.target.tagName !== "INPUT") {
        e.preventDefault();
        release();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  const ring = RING[state];
  return (
    <div style={{ textAlign: "center" }}>
      <p className="small muted" style={{ marginTop: 0 }}>Tandem device (browser stand-in)</p>
      {pair ? (
        <div className="card" style={{ textAlign: "left" }}>
          <p style={{ margin: 0 }}>
            <b>Speaker for {pair.device}</b> · bridge {pair.bridge} · button {pair.atom ? "connected" : "not connected"}
          </p>
          {!soundReady ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                // Browsers only allow audio after a click on the page.
                audioCtx.current ??= new AudioContext();
                audioCtx.current.resume();
                const a = phrases.current.hint?.audio;
                if (a) {
                  // A media element, not React state: muting it for one silent play is what unlocks sound.
                  // eslint-disable-next-line react-hooks/immutability
                  a.volume = 0;
                  a.play().then(() => { a.pause(); a.volume = 1; }).catch(() => {});
                }
                setSoundReady(true);
              }}
            >
              Enable sound
            </button>
          ) : (
            <p className="small muted" style={{ margin: "6px 0 0" }}>Sound on. Answers to the button play here.</p>
          )}
        </div>
      ) : null}
      <button
        type="button"
        aria-label="Tandem button. Hold to ask, tap to replay or stop."
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); press(); }}
        onPointerUp={release}
        onPointerCancel={release}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          width: 240,
          height: 240,
          borderRadius: "50%",
          margin: "28px auto 16px",
          display: "block",
          border: `14px solid ${ring.color}`,
          background: "radial-gradient(circle at 35% 30%, #ffffff, #e8e2d8)",
          boxShadow: state === "thinking" || state === "yes_no" ? `0 0 0 10px ${ring.color}33` : "0 8px 24px rgba(0,0,0,0.15)",
          transition: "border-color 0.2s, box-shadow 0.4s",
          touchAction: "none",
          userSelect: "none",
          cursor: "pointer",
          font: "inherit",
          fontWeight: 700,
          fontSize: "1.2rem",
          color: "#1b1b1b",
        }}
      >
        {state === "listening" ? "Listening…" : "Remember"}
      </button>
      <p style={{ fontWeight: 700, color: ring.color, minHeight: 28 }} aria-live="polite">{ring.label}</p>
      <p className="small muted">Hold (or hold the space bar) to ask · Tap to hear it again or stop</p>

      <form
        className="card"
        style={{ textAlign: "left" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed.trim() || busy.current) return;
          sendTurn({ event: "question", text: typed.trim(), sessionId: sessionId.current }, "typed");
          setTyped("");
        }}
      >
        <label htmlFor="typed" style={{ marginTop: 0 }}>Testing: type instead of speaking</label>
        <input id="typed" type="text" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Did the doctor change my medication?" />
      </form>

      {backups.length ? (
        <details className="card" style={{ textAlign: "left" }}>
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>Demo backup: rehearsed answers ({backups.filter((b) => b.offlineReady).length} ready offline)</summary>
          <p className="small muted">
            If the internet fails mid-demo, play a rehearsed answer from here. Answers marked ready have their speech saved on this computer; the doctor&apos;s clips always are.
            If a live question fails, Tandem also falls back to the closest rehearsed answer automatically.
          </p>
          <ul className="list-plain">
            {backups.map((b) => (
              <li key={b.heard} style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <button
                  type="button"
                  className="btn secondary"
                  style={{ width: "auto", minHeight: 40, padding: "4px 14px" }}
                  onClick={async () => {
                    if (current.current) stopPlayback();
                    await perform(b.actions);
                  }}
                >
                  ▶
                </button>
                <span style={{ flex: 1 }}>“{b.heard}”</span>
                <span className="small" style={{ color: b.offlineReady ? "var(--ok)" : "var(--warn)" }}>{b.offlineReady ? "ready offline" : "play once online"}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {log.length ? (
        <div className="card" style={{ textAlign: "left" }}>
          <h3>Turns</h3>
          <ul className="list-plain">
            {log.map((l, i) => (
              <li key={i} className="small">
                <b>{l.at} · {l.kind}</b>
                {l.heard ? <> · heard “{l.heard}”</> : null}
                {l.timings ? (
                  <div className="muted">
                    {Object.entries(l.timings).map(([k, v]) => `${k.replace("Ms", "")} ${(v / 1000).toFixed(1)}s`).join(" · ")}
                  </div>
                ) : null}
                {l.actions?.map((a, j) => (
                  <div key={j} className="muted">
                    {a.type === "speak" ? `🔊 ${a.text.slice(0, 90)}${a.text.length > 90 ? "…" : ""}` : `▶ ${a.speaker ?? ""} ${a.start?.toFixed(1)}–${a.end?.toFixed(1)}s: ${a.text?.slice(0, 60) ?? ""}`}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
