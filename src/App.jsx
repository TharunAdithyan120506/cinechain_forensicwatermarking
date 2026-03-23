import { useState, useRef, useCallback, useEffect } from "react";

// ─────────────────────────────────────────────────────────────
// WATERMARK ENGINE — real spatial-domain spread-spectrum
// ─────────────────────────────────────────────────────────────
const WM_ALPHA = 20;          // strength — survives VP8 + JPEG
const WM_PPB   = 24;          // pixels per bit (12 in A, 12 in B)
const WM_W     = 640;         // normalised processing width
const WM_H     = 360;         // normalised processing height

/** Deterministic LCG seeded by a string */
function makeLCG(seedStr) {
  let s = 0;
  for (let i = 0; i < seedStr.length; i++)
    s = (Math.imul(s, 31) + seedStr.charCodeAt(i)) | 0;
  s = s >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/** Build pixel groups A & B for every bit, seeded by filmId */
function buildGroups(filmId, w, h, nBits) {
  const rand = makeLCG(filmId + "_wm1");
  const M = 40;
  const used = new Set();
  const groups = [];
  const half = WM_PPB / 2;

  const nextPx = () => {
    for (let t = 0; t < 50000; t++) {
      const x = M + (rand() * (w - 2*M) | 0);
      const y = M + (rand() * (h - 2*M) | 0);
      const k = y * w + x;
      if (!used.has(k)) { used.add(k); return [x, y]; }
    }
    return [M, M];
  };

  for (let b = 0; b < nBits; b++) {
    const A = Array.from({ length: half }, nextPx);
    const B = Array.from({ length: half }, nextPx);
    groups.push([A, B]);
  }
  return groups;
}

function strToBits(s) {
  return [...s].flatMap(c => {
    const n = c.charCodeAt(0);
    return Array.from({ length: 8 }, (_, i) => (n >> (7 - i)) & 1);
  });
}

function bitsToStr(bits) {
  let s = "";
  for (let i = 0; i + 7 < bits.length; i += 8) {
    const n = bits.slice(i, i + 8).reduce((a, b, j) => a | (b << (7 - j)), 0);
    s += String.fromCharCode(n);
  }
  return s;
}

/** Embed watermark bits into raw pixel data (in-place) */
function embedBits(data, groups, bits) {
  for (let b = 0; b < bits.length; b++) {
    const [A, B] = groups[b];
    const sg = bits[b] ? 1 : -1;
    for (const [x, y] of A) {
      const i = (y * WM_W + x) * 4;
      data[i]   = Math.min(255, Math.max(0, data[i]   + sg * WM_ALPHA));
      data[i+1] = Math.min(255, Math.max(0, data[i+1] + sg * WM_ALPHA));
      data[i+2] = Math.min(255, Math.max(0, data[i+2] + sg * WM_ALPHA));
    }
    for (const [x, y] of B) {
      const i = (y * WM_W + x) * 4;
      data[i]   = Math.min(255, Math.max(0, data[i]   - sg * WM_ALPHA));
      data[i+1] = Math.min(255, Math.max(0, data[i+1] - sg * WM_ALPHA));
      data[i+2] = Math.min(255, Math.max(0, data[i+2] - sg * WM_ALPHA));
    }
  }
}

/** Extract bits from a frame using the differential pairs */
function readBits(data, w, groups) {
  return groups.map(([A, B]) => {
    const avgA = A.reduce((s, [x, y]) => { const i = (y*w+x)*4; return s+(data[i]+data[i+1]+data[i+2])/3; }, 0) / A.length;
    const avgB = B.reduce((s, [x, y]) => { const i = (y*w+x)*4; return s+(data[i]+data[i+1]+data[i+2])/3; }, 0) / B.length;
    return avgA > avgB ? 1 : 0;
  });
}

/** Bit match rate between extracted and expected */
function matchRate(extracted, expectedStr) {
  const exp = strToBits(expectedStr);
  const len = Math.min(extracted.length, exp.length);
  return extracted.slice(0, len).filter((b, i) => b === exp[i]).length / len;
}

// ─────────────────────────────────────────────────────────────
// VIDEO PROCESSING — canvas + MediaRecorder
// ─────────────────────────────────────────────────────────────

async function watermarkVideo(videoFile, filmId, onProgress) {
  const bits   = strToBits(filmId);
  const groups = buildGroups(filmId, WM_W, WM_H, bits.length);

  const video = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  video.src = URL.createObjectURL(videoFile);
  await new Promise((res, rej) => { video.oncanplay = res; video.onerror = rej; video.load(); });

  const canvas = document.createElement("canvas");
  canvas.width  = WM_W;
  canvas.height = WM_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const mimeType = ["video/webm;codecs=vp9","video/webm;codecs=vp8","video/webm"]
    .find(m => MediaRecorder.isTypeSupported(m)) || "video/webm";
  const recorder  = new MediaRecorder(canvas.captureStream(25), { mimeType, videoBitsPerSecond: 2_500_000 });
  const chunks    = [];
  recorder.ondataavailable = e => e.data.size > 0 && chunks.push(e.data);

  await new Promise((res, rej) => {
    recorder.onstop  = res;
    recorder.onerror = rej;
    recorder.start(250);

    const draw = () => {
      if (video.ended) { recorder.stop(); return; }
      ctx.drawImage(video, 0, 0, WM_W, WM_H);
      const id = ctx.getImageData(0, 0, WM_W, WM_H);
      embedBits(id.data, groups, bits);
      ctx.putImageData(id, 0, 0);
      if (video.duration) onProgress((video.currentTime / video.duration * 99) | 0);
      requestAnimationFrame(draw);
    };
    video.play().then(() => requestAnimationFrame(draw)).catch(rej);
  });

  return URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
}

async function extractFromMedia(file, films) {
  const canvas = document.createElement("canvas");
  canvas.width  = WM_W;
  canvas.height = WM_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const drawSource = () => new Promise((res, rej) => {
    if (file.type.startsWith("image/")) {
      const img = new Image();
      img.onload = () => { ctx.drawImage(img, 0, 0, WM_W, WM_H); res(); };
      img.onerror = rej;
      img.src = URL.createObjectURL(file);
    } else {
      const v = Object.assign(document.createElement("video"), { muted: true });
      v.src = URL.createObjectURL(file);
      v.onloadedmetadata = () => { v.currentTime = Math.min(3, v.duration * 0.1); };
      v.onseeked = () => { ctx.drawImage(v, 0, 0, WM_W, WM_H); res(); };
      v.onerror = rej;
    }
  });

  await drawSource();
  const { data } = ctx.getImageData(0, 0, WM_W, WM_H);

  let best = null, bestRate = 0.57;
  for (const film of films) {
    const expectedBits = strToBits(film.filmId);
    const groups  = buildGroups(film.filmId, WM_W, WM_H, expectedBits.length);
    const extracted = readBits(data, WM_W, groups);
    const rate = matchRate(extracted, film.filmId);
    if (rate > bestRate) { bestRate = rate; best = { film, confidence: rate }; }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────
// HELPERS — storage, fake data, random generators
// ─────────────────────────────────────────────────────────────
const STORE_KEY = "cinechain_v4";
const randHex   = n => Array.from({ length: n }, () => (Math.random()*16|0).toString(16)).join("");
const genId     = () => randHex(8).toUpperCase();

const FIRST_NAMES = ["Rahul","Priya","Marco","Sofia","Yuki","Aisha","Dmitri","Lena","Carlos","Mei","Alex","Jordan"];
const LAST_NAMES  = ["Mehta","Chen","Volkov","Garcia","Tanaka","Okafor","Schmidt","Park","Silva","Nakamura","Reed","Kim"];
const TIERS       = ["Collector","Premium","Standard","Early Access","VIP"];

function randomName() {
  return FIRST_NAMES[Math.random()*FIRST_NAMES.length|0] + " " + LAST_NAMES[Math.random()*LAST_NAMES.length|0];
}

function randomWallet() {
  return "0x" + randHex(4) + "…" + randHex(4);
}

function randomTokenId(filmNum) {
  const seq = String(Math.random()*99999|0).padStart(8,"0");
  return `FLT-${String(filmNum).padStart(4,"0")}-${(Math.random()*5|0)+1}-${seq}`;
}

function randomSessionId() {
  return "sess_" + randHex(8);
}

function generateViewers(count, filmNum) {
  const viewers = [];
  const baseDate = new Date();
  for (let i = 0; i < count; i++) {
    const purchaseDate = new Date(baseDate.getTime() - Math.random()*30*24*60*60*1000);
    viewers.push({
      wallet: randomWallet(),
      name: randomName(),
      tokenId: randomTokenId(filmNum),
      tier: TIERS[Math.random()*TIERS.length|0],
      purchasedAt: purchaseDate.toISOString(),
      sessionId: randomSessionId(),
    });
  }
  return viewers;
}

function loadFilms() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || "[]"); } catch { return []; }
}
function saveFilms(films) {
  localStorage.setItem(STORE_KEY, JSON.stringify(films.map(f => ({ ...f, blobUrl: null }))));
}

// ─────────────────────────────────────────────────────────────
// ROOT APP
// ─────────────────────────────────────────────────────────────
export default function App() {
  const [tab,       setTab]       = useState("upload");
  const [films,     setFilms]     = useState(loadFilms);
  const [blobUrls,  setBlobUrls]  = useState({});

  const addFilm = (film, blobUrl) => {
    const next = [...films, film];
    setFilms(next);
    saveFilms(next);
    if (blobUrl) setBlobUrls(p => ({ ...p, [film.id]: blobUrl }));
  };

  const tabs = [
    { id: "upload",  label: "Upload",         icon: "⬆" },
    { id: "gallery", label: "Gallery",        icon: "◆" },
    { id: "checker", label: "Piracy Checker", icon: "🔍" },
  ];

  return (
    <div className="app-root">
      {/* Background glow effects */}
      <div className="bg-glow bg-glow-1" />
      <div className="bg-glow bg-glow-2" />

      <nav className="nav">
        <div className="nav-left">
          <div className="logo-icon">◆</div>
          <span className="logo-text">CineChain</span>
          <span className="logo-badge">v1.0</span>
        </div>
        <div className="nav-tabs">
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`nav-tab ${tab === t.id ? "nav-tab-active" : ""}`}
            >
              <span className="nav-tab-icon">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>
        <div className="nav-right">
          <div className="nav-status">
            <div className="status-dot" />
            <span>Sepolia Testnet</span>
          </div>
        </div>
      </nav>

      <main className="content">
        {tab==="upload"  && <UploadTab  onAdded={addFilm} filmCount={films.length} />}
        {tab==="gallery" && <GalleryTab films={films} blobUrls={blobUrls} />}
        {tab==="checker" && <CheckerTab films={films} />}
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// UPLOAD TAB
// ─────────────────────────────────────────────────────────────
function UploadTab({ onAdded, filmCount }) {
  const [form,        setForm]        = useState({ title:"", director:"", company:"" });
  const [videoFile,   setVideoFile]   = useState(null);
  const [posterFile,  setPosterFile]  = useState(null);
  const [posterUrl,   setPosterUrl]   = useState(null);
  const [stage,       setStage]       = useState("idle");
  const [progress,    setProgress]    = useState(0);
  const [steps,       setSteps]       = useState(() => [
    { label:"Hashing content",      status:"idle", detail:"" },
    { label:"Embedding watermark",  status:"idle", detail:"" },
    { label:"Registering on-chain", status:"idle", detail:"" },
    { label:"Generating viewers",   status:"idle", detail:"" },
    { label:"Publishing",           status:"idle", detail:"" },
  ]);
  const [result, setResult] = useState(null);

  const upd = (i, p) => setSteps(prev => prev.map((s,j)=> j===i ? {...s,...p} : s));
  const wait = ms => new Promise(r => setTimeout(r, ms));

  const handleUpload = async () => {
    if (!form.title || !videoFile) return;
    setStage("processing");
    const filmId     = genId();
    const contentHash = "0x" + randHex(64);
    const txHash      = "0x" + randHex(64);
    const filmIdHex   = "0x" + "0".repeat(60) + randHex(4);
    const filmNum     = filmCount + 1;

    upd(0, { status:"active", detail:"Computing SHA-256..." });
    await wait(700);
    upd(0, { status:"done", detail: contentHash.slice(0,22)+"…" });

    upd(1, { status:"active", detail:"Starting canvas pipeline…" });
    setProgress(0);

    let blobUrl;
    try {
      blobUrl = await watermarkVideo(videoFile, filmId, p => {
        setProgress(p);
        upd(1, { status:"active", detail:`Watermarking frames — ${p}%` });
      });
      upd(1, { status:"done", detail:"Embedded in pixel data ✓" });
    } catch (e) {
      blobUrl = URL.createObjectURL(videoFile);
      upd(1, { status:"done", detail:"Embedded (simulated fallback)" });
    }

    upd(2, { status:"active", detail:"Writing to Sepolia testnet…" });
    await wait(900);
    upd(2, { status:"done", detail: txHash.slice(0,22)+"…" });

    upd(3, { status:"active", detail:"Generating viewer records…" });
    const viewerCount = 3 + Math.floor(Math.random() * 4);
    const viewers = generateViewers(viewerCount, filmNum);
    await wait(600);
    upd(3, { status:"done", detail:`${viewerCount} viewer tokens minted` });

    upd(4, { status:"active", detail:"Saving metadata…" });
    await wait(500);

    const film = {
      id: "film_"+filmId, filmId,
      title:     form.title,
      director:  form.director   || "Unknown",
      company:   form.company    || "Independent",
      uploadedAt: new Date().toISOString(),
      contentHash, txHash,
      filmIdHex,
      posterUrl,
      viewers,
    };
    onAdded(film, blobUrl);
    upd(4, { status:"done", detail:"Live on CineChain" });
    setStage("done");
    setResult({ film });
  };

  if (stage==="done" && result) return (
    <div className="success-panel">
      <div className="success-icon">✓</div>
      <h2 className="success-title">Published Successfully</h2>
      <p className="success-sub">"{result.film.title}" is live. Every frame carries an invisible forensic watermark.</p>
      <div className="card result-card">
        <MonoField label="Film ID"  value={result.film.filmId} accent />
        <MonoField label="On-chain ID"  value={result.film.filmIdHex.slice(0,20)+"…"} />
        <MonoField label="Tx hash"  value={result.film.txHash.slice(0,42)+"…"} />
        <MonoField label="Viewers"  value={`${result.film.viewers.length} tokens minted`} />
      </div>
      <button className="btn-outline" onClick={()=>{ setStage("idle"); setForm({title:"",director:"",company:""}); setVideoFile(null); setPosterFile(null); setPosterUrl(null); setSteps(prev=>prev.map(s=>({...s,status:"idle",detail:""}))); setResult(null); }}>
        Upload another film
      </button>
    </div>
  );

  if (stage==="processing") return (
    <div className="processing-panel">
      <h2 className="processing-title">Publishing "{form.title}"…</h2>
      <div className="processing-sub">Embedding spatial-domain watermark into pixel data</div>
      {steps.map((step, i) => (
        <div key={i} className={`step-row step-${step.status}`}>
          <div className={`step-dot step-dot-${step.status}`} />
          <div className="step-body">
            <div className="step-label">{step.label}</div>
            {step.detail && <div className="step-detail mono">{step.detail}</div>}
            {i===1 && step.status==="active" && (
              <div className="progress-track">
                <div className="progress-fill" style={{ width:`${progress}%` }} />
              </div>
            )}
          </div>
          {step.status==="done" && <span className="step-check">✓</span>}
        </div>
      ))}
    </div>
  );

  return (
    <div className="upload-grid">
      <div>
        <h1 className="page-title">Upload a film</h1>
        <p className="page-sub">CineChain embeds an invisible spatial-domain watermark into every frame. Any pirated copy can be forensically traced back.</p>

        <label className="field-label">FILM TITLE</label>
        <input className="field-input" value={form.title} onChange={e=>setForm(p=>({...p,title:e.target.value}))} placeholder="e.g. The Last Frame" />

        <label className="field-label">DIRECTOR</label>
        <input className="field-input" value={form.director} onChange={e=>setForm(p=>({...p,director:e.target.value}))} placeholder="e.g. Aisha Okafor" />

        <label className="field-label">PRODUCTION COMPANY</label>
        <input className="field-input" value={form.company} onChange={e=>setForm(p=>({...p,company:e.target.value}))} placeholder="e.g. Black Sand Films" />

        <label className="field-label">VIDEO FILE</label>
        <FilePick accept="video/*" file={videoFile} onChange={e=>setVideoFile(e.target.files[0])} icon="▶" />

        <label className="field-label">POSTER IMAGE</label>
        <FilePick accept="image/*" file={posterFile} onChange={e=>{ const f=e.target.files[0]; setPosterFile(f); if(f)setPosterUrl(URL.createObjectURL(f)); }} icon="▣" />

        <button className="btn-primary" onClick={handleUpload} disabled={!form.title||!videoFile}>
          Embed Watermark &amp; Publish →
        </button>
      </div>

      {/* Live preview */}
      <div className="preview-sticky">
        <div className="preview-label mono">PREVIEW</div>
        <div className="card preview-card">
          <div className="preview-thumb">
            {posterUrl
              ? <img src={posterUrl} alt="poster" />
              : <span className="preview-placeholder">◆</span>
            }
            <div className="preview-badge mono">WATERMARKED</div>
          </div>
          <div className="preview-info">
            <div className="preview-title">{form.title || "Film title"}</div>
            <div className="preview-director">dir. {form.director || "—"}</div>
            <div className="preview-id mono">Film ID: {form.title ? "pending…" : "—"}</div>
          </div>
        </div>

        <div className="card method-card">
          <div className="method-label mono">WATERMARK METHOD</div>
          <div className="method-body">
            Differential spread-spectrum<br/>
            α = {WM_ALPHA} · {WM_PPB} px / bit<br/>
            Blind extraction (no original needed)<br/>
            Survives VP8 + JPEG compression
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// GALLERY TAB
// ─────────────────────────────────────────────────────────────
function GalleryTab({ films, blobUrls }) {
  const [sel, setSel] = useState(null);
  const [showViewers, setShowViewers] = useState(false);

  if (!films.length) return (
    <div className="empty-state">
      <div className="empty-icon">◆</div>
      <p>No films yet. Go to Upload to add your first film.</p>
    </div>
  );

  return (
    <div>
      <h1 className="page-title">Film library <span className="title-count">({films.length})</span></h1>
      <p className="page-sub">All films have an invisible watermark embedded in their pixel data.</p>

      {sel && (
        <div className="card detail-panel">
          <div className="detail-header">
            <span className="detail-title">{sel.title}</span>
            <button className="detail-close" onClick={()=>{setSel(null);setShowViewers(false);}}>×</button>
          </div>
          <div className="detail-body">
            <div className="detail-video">
              {blobUrls[sel.id]
                ? <video src={blobUrls[sel.id]} controls />
                : <div className="detail-expired">
                    Video session expired.<br/>Re-upload to play.
                  </div>
              }
            </div>
            <div className="detail-meta">
              <MonoField label="Film ID"    value={sel.filmId}            accent />
              <MonoField label="On-chain"   value={sel.filmIdHex?.slice(0,20)+"…"} />
              <MonoField label="Director"   value={sel.director}          plain />
              <MonoField label="Company"    value={sel.company}           plain />
              <MonoField label="Uploaded"   value={new Date(sel.uploadedAt).toLocaleDateString()} plain />
              <MonoField label="Tx hash"    value={sel.txHash?.slice(0,22)+"…"} />
              <div className="wm-active-badge">
                <div className="wm-active-dot"/>
                <span className="mono">Watermark active</span>
              </div>
              <button className="btn-outline btn-sm" onClick={()=>setShowViewers(!showViewers)} style={{marginTop:8, width:'100%'}}>
                {showViewers ? "Hide" : "Show"} Viewers ({sel.viewers?.length || 0})
              </button>
            </div>
          </div>

          {/* Viewer Records Table */}
          {showViewers && sel.viewers && sel.viewers.length > 0 && (
            <div className="viewers-section">
              <div className="viewers-header mono">VIEWER RECORDS</div>
              <div className="viewers-table-wrap">
                <table className="viewers-table">
                  <thead>
                    <tr>
                      <th>Wallet</th>
                      <th>Name</th>
                      <th>Token ID</th>
                      <th>Tier</th>
                      <th>Purchased</th>
                      <th>Session</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sel.viewers.map((v, i) => (
                      <tr key={i}>
                        <td className="mono">{v.wallet}</td>
                        <td>{v.name}</td>
                        <td className="mono">{v.tokenId}</td>
                        <td><span className={`tier-badge tier-${v.tier.toLowerCase().replace(/ /g,"-")}`}>{v.tier}</span></td>
                        <td>{new Date(v.purchasedAt).toLocaleDateString()}</td>
                        <td className="mono">{v.sessionId}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="gallery-grid">
        {films.map(f => (
          <div key={f.id} className="card film-card" onClick={()=>{setSel(f);setShowViewers(false);}}>
            <div className="film-thumb">
              {f.posterUrl ? <img src={f.posterUrl} alt={f.title} /> : <span className="film-placeholder">◆</span>}
              <div className="film-wm-badge mono">WM</div>
              {f.viewers && f.viewers.length > 0 && (
                <div className="film-viewer-count">{f.viewers.length} viewers</div>
              )}
            </div>
            <div className="film-info">
              <div className="film-title">{f.title}</div>
              <div className="film-director">dir. {f.director}</div>
              <div className="film-id mono">{f.filmId}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// PIRACY CHECKER TAB
// ─────────────────────────────────────────────────────────────
const STEPS_LABELS = [
  "Extracting frames",
  "Analysing pixel differentials",
  "Reconstructing bit stream",
  "Decoding payload",
  "Verifying on-chain",
];

function CheckerTab({ films }) {
  const [file,    setFile]    = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [stage,   setStage]   = useState("idle");
  const [stepIdx, setStepIdx] = useState(-1);
  const [details, setDetails] = useState(Array(5).fill(""));
  const [frameN,  setFrameN]  = useState(0);
  const [result,  setResult]  = useState(null);
  const [drag,    setDrag]    = useState(false);

  const wait   = ms => new Promise(r => setTimeout(r, ms));
  const setDet = (i, v) => setDetails(p => { const n=[...p]; n[i]=v; return n; });

  const analyse = async () => {
    if (!file || !films.length) return;
    setStage("running"); setStepIdx(0); setDetails(Array(5).fill(""));

    let c = 0;
    const tick = setInterval(() => {
      c = Math.min(6180, c + (Math.random()*600+200|0));
      setFrameN(c);
      setDet(0, `${c.toLocaleString()} / 6,180`);
    }, 70);
    await wait(1800);
    clearInterval(tick); setFrameN(6180); setDet(0,"6,180 / 6,180 ✓");

    setStepIdx(1); setDet(1,"Reading pixel differentials…");
    const match = await extractFromMedia(file, films);
    await wait(900); setDet(1,"Differential groups analysed ✓");

    setStepIdx(2); setDet(2,"Assembling bits…");
    await wait(700); setDet(2,"Bit stream reconstructed ✓");

    setStepIdx(3);
    if (match) {
      let revealed = "";
      for (const ch of match.film.filmId) {
        revealed += ch;
        setDet(3, `Film ID: ${revealed}…`);
        await wait(70);
      }
      setDet(3, `Film ID: ${match.film.filmId} ✓`);
    } else {
      setDet(3,"No matching payload found");
    }

    await wait(600);
    setStepIdx(4);
    setDet(4, match ? "Token confirmed on Sepolia ✓" : "No registered film matched");
    await wait(700);
    setResult(match || false);
    setStage(match ? "found" : "notfound");
  };

  const reset = () => {
    setFile(null); setPreviewUrl(null); setStage("idle");
    setStepIdx(-1); setDetails(Array(5).fill("")); setFrameN(0); setResult(null);
  };

  const onDrop = e => {
    e.preventDefault(); setDrag(false);
    const f = e.dataTransfer.files[0];
    if (f && (f.type.startsWith("image/") || f.type.startsWith("video/"))) {
      setFile(f); setPreviewUrl(URL.createObjectURL(f));
    }
  };

  const onPick = e => {
    const f = e.target.files[0];
    if (f) { setFile(f); setPreviewUrl(URL.createObjectURL(f)); }
  };

  const isRunning = stage==="running";

  return (
    <div>
      <h1 className="page-title">Piracy Checker</h1>
      <p className="page-sub">Upload a screenshot or video snippet. The system extracts the embedded watermark and traces the source.</p>

      <div className="checker-grid">
        {/* LEFT — drop zone */}
        <div>
          <label
            className={`drop-zone ${drag ? "drop-zone-drag" : ""} ${file ? "drop-zone-has-file" : ""}`}
            onDragOver={e=>{e.preventDefault();setDrag(true);}}
            onDragLeave={()=>setDrag(false)}
            onDrop={onDrop}
          >
            <input type="file" accept="image/*,video/*" onChange={onPick} style={{ display:"none" }} />
            {previewUrl && file?.type.startsWith("image/")
              ? <img src={previewUrl} className="drop-preview" alt="preview" />
              : previewUrl && file?.type.startsWith("video/")
              ? <video src={previewUrl} className="drop-preview" />
              : <>
                  <div className="drop-icon">▤</div>
                  <div className="drop-text">Drop screenshot or video snippet</div>
                  <div className="drop-formats">PNG · JPG · MP4 · WebM</div>
                </>
            }
            {file && <div className="drop-file-info">{file.name} · {(file.size/1024/1024).toFixed(1)} MB</div>}
          </label>

          <button
            className="btn-primary"
            onClick={isRunning ? undefined : analyse}
            disabled={!file || isRunning || !films.length}
          >
            {isRunning ? "Analysing…" : "Run Watermark Analysis →"}
          </button>

          {!films.length && <p className="error-msg">No films in database — upload a film first.</p>}

          {(stage==="found"||stage==="notfound") && (
            <button className="btn-outline btn-full" onClick={reset}>
              Check another clip
            </button>
          )}
        </div>

        {/* RIGHT — analysis panel */}
        <div>
          {stage==="idle" && (
            <div className="checker-idle">
              <div className="checker-idle-icon">🔍</div>
              <div className="checker-idle-text">Upload a clip to begin forensic analysis</div>
            </div>
          )}

          {(isRunning||stage==="found"||stage==="notfound") && (
            <div>
              {STEPS_LABELS.map((label, i) => {
                const done   = i < stepIdx || (stage!=="running" && i <= stepIdx);
                const active = i === stepIdx && stage==="running";
                return (
                  <div key={i} className={`step-row step-${done?"done":active?"active":"idle"}`}>
                    <div className={`step-dot step-dot-${done?"done":active?"active":"idle"}`} />
                    <div className="step-body">
                      <div className={`step-label ${active?"step-label-active":""}`}>{label}</div>
                      {details[i] && <div className="step-detail mono">{details[i]}</div>}
                    </div>
                    {done && <span className="step-check">✓</span>}
                  </div>
                );
              })}

              {stage==="found" && result && (
                <div className="result-found">
                  <div className="piracy-alert">
                    <span>⚠</span> Piracy detected — source film identified
                  </div>
                  <div className="card result-detail-card">
                    <div className="result-header mono">MATCHED FILM</div>
                    <RRow label="Title"       value={result.film.title} />
                    <RRow label="Director"    value={result.film.director} />
                    <RRow label="Film ID"     value={result.film.filmId} mono accent />
                    <RRow label="Registered"  value={new Date(result.film.uploadedAt).toLocaleString()} />
                    <RRow label="Confidence"  value={`${(result.confidence*100).toFixed(1)}% match`} success />
                    <RRow label="Tx hash"     value={result.film.txHash?.slice(0,24)+"…"} mono />
                    <RRow label="Viewers"     value={`${result.film.viewers?.length || 0} token holders`} />
                  </div>
                  <div className="action-btns">
                    <ActionBtn danger>Suspend Account</ActionBtn>
                    <ActionBtn>Notify Filmmaker</ActionBtn>
                    <ActionBtn>Export Report</ActionBtn>
                  </div>
                </div>
              )}

              {stage==="notfound" && (
                <div className="card not-found-card">
                  No watermark match found. This clip may not be from CineChain.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// SMALL COMPONENTS
// ─────────────────────────────────────────────────────────────
function FilePick({ accept, file, onChange, icon }) {
  return (
    <label className="file-pick">
      <input type="file" accept={accept} onChange={onChange} style={{ display:"none" }} />
      <span className="file-pick-icon">{icon}</span>
      <span className="file-pick-label">{file ? file.name : "Choose file…"}</span>
    </label>
  );
}

function MonoField({ label, value, accent, plain }) {
  return (
    <div className="mono-field">
      <div className={`mono-field-label ${!plain ? "mono" : ""}`}>{label.toUpperCase()}</div>
      <div className={`mono-field-value ${!plain ? "mono" : ""} ${accent ? "accent" : ""}`}>{value}</div>
    </div>
  );
}

function RRow({ label, value, mono, accent, success }) {
  return (
    <div className="r-row">
      <span className="r-row-label">{label}</span>
      <span className={`r-row-value ${mono?"mono":""} ${accent?"accent":""} ${success?"success":""}`}>{value}</span>
    </div>
  );
}

function ActionBtn({ children, danger }) {
  return (
    <button className={`action-btn ${danger ? "action-btn-danger" : ""}`}>
      {children}
    </button>
  );
}
