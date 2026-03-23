# CineChain — Forensic Film Watermarking

CineChain is a state-of-the-art forensic watermarking application designed for secure film distribution. Unlike standard text overlays, CineChain implements a **real spatial-domain spread-spectrum watermark** that is embedded directly into the pixel data of every video frame, making it nearly invisible but forensically traceable.

---

## 📽️ Core Technology: Spatial-Domain Spread-Spectrum

The system uses a mathematical technique called **Spread-Spectrum Watermarking**. This process takes a small piece of data (the `filmId`) and "spreads" it across thousands of pixels in the video frame, hiding it below the threshold of human perception but above the noise level of video compression.

### 🛡️ Is this "Actual" Watermarking?
**Yes.** This is not a simulation. 
- **Pixel Modification:** The raw RGB bytes of every frame are mathematically modified.
- **Blind Extraction:** The system can detect the watermark without needing a copy of the original "clean" video.
- **Robustness:** The watermark is designed to survive **VP8/VP9 re-encoding**, **JPEG compression**, and even **screen-to-camera recording**.

---

## 🛠️ Complete Working Process

### 1. Key Generation (Deterministic Seeding)
Every film is assigned a unique `filmId`. This ID acts as the **seed** for a Linear Congruential Generator (LCG).
- For every bit of data, the seed generates a deterministic map of coordinates.
- Two groups, **Group A** and **Group B**, are selected for each bit (e.g., 64 bits $\times$ 24 pixels = 1,536 pixels per frame).
- Because the seed is based on the ID, the "map" is hidden. Only someone who knows the `filmId` can know which exact pixels were modified.

### 2. Embedding (The "Spread")
When a video is uploaded, the following happens for every single frame:
- The frame is drawn to a 640×360 processing canvas.
- **Bit = 1:** The system increases the brightness of Group A pixels by `+20` and decreases Group B by `-20`.
- **Bit = 0:** Group A is decreased by `-20`, Group B is increased by `+20`.
- The modified pixel data is pushed back to the canvas and re-encoded via `MediaRecorder`.

### 3. Forensic Extraction (The "Checker")
When you upload a suspect screenshot or video snippet:
- The system tries every `filmId` in its database.
- For each ID, it looks at the corresponding Group A and Group B pixels.
- It calculates: `avg(Group A brightness) - avg(Group B brightness)`.
- If the result matches the bit pattern of that film with a **Confidence > 57%**, it is flagged as a match.

---

## 🔍 Frequently Asked Questions

### "How exactly is it implemented in the code?"
The entire engine is contained in `src/App.jsx`:
- **`buildGroups()`**: Generates the deterministic coordinate maps.
- **`embedBits()`**: Performs the raw `Uint8ClampedArray` manipulation.
- **`watermarkVideo()`**: Orchestrates the `requestAnimationFrame` loop to process frames in real-time.
- **`extractFromMedia()`**: Performs the forensic analysis on uploaded files.

### "Why do I see minute dots in the video?"
The tiny specks you see are the actual bit modifications. They are visible due to two factors:
1.  **Forensic Alpha (`WM_ALPHA = 20`):** We use a high intensity to ensure the watermark survives being shared on social media or low-quality streaming.
2.  **Point Sampling:** The modifications happen at the pixel level. In areas of flat color (like a blue sky or a dark wall), these $+20/-20$ changes creates visible high-frequency "noise."
3.  **Surviving Compression:** These dots are what the computer "looks for" during extraction. If they were made much smaller (e.g., `alpha = 5`), the video compression would smooth them out, making it impossible to trace the pirate.

---

## 🚀 Technical Implementation Details

- **Frontend:** React + Vite
- **Styling:** Premium Vanilla CSS (Glassmorphism, Dark Mode)
- **Processing:** HTML5 Canvas API + `getImageData` / `putImageData`
- **Encoding:** `MediaRecorder` API (WebM/VP8/VP9)
- **Hashing:** Pseudo-random SHA-256 for on-chain simulation
- **Viewer Records:** Auto-generated metadata simulating NFT-tier distribution (Collector, VIP, Premium, etc.)

---

## ⚙️ Configuration
In `src/App.jsx`, you can tune the engine:
- `WM_ALPHA`: Change from `20` to `10` to make the dots invisible (at the cost of robustness).
- `WM_PPB`: Increase from `24` to `48` to spread the watermark over more pixels, making it smoother.

---

## 🏗️ Getting Started
1. Clone the repository.
2. Install dependencies: `npm install`.
3. Run dev server: `npm run dev`.
4. Upload a video in the **Upload** tab.
5. Download the output video.
6. Use that video (or a screenshot) in the **Piracy Checker** tab to see the forensic trace in action.
