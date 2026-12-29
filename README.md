# Course Self-Test System

A lightweight, zero-build web application for rapid figure-based and concept self-testing, built for college courses and hosted directly on **GitHub Pages**.

## Features

- **Progressive Figure Self-Testing**
  - **Explore Mode:** Tap occlusion boxes to peek at labels and instructor study notes.
  - **Recognition (Drag & Drop + Tap-to-Place):** Drag chips onto boxes on desktop, or tap-a-chip → tap-a-box on phones and tablets. Handles duplicate labels across multi-panel figures (e.g., coronal + sagittal views) interchangeably.
  - **Recognition (Multiple Choice):** Automatically generates deduplicated distractors from other labels on the figure.
  - **Recall (Fill-in-the-Blank):** Fuzzy spelling matcher accepts minor typos (with a friendly spelling nudge), plural variations, and instructor-defined abbreviations/synonyms.
  - **Zoom & Pan:** Pinch-to-zoom on touchscreens, mouse wheel zoom on desktop, plus smooth auto-centering on dense anatomical plates.
- **Standard Question Types & Smart Randomization**
  - Multiple Choice (randomized by default, with per-question lock & automatic detection for *"All of the above"*), Short Answer (fuzzy recall), and Matching.
  - Question order randomizes by default (configurable per quiz).
- **Multi-Chapter Exam Review**
  - Students can combine any selection of chapters into a single shuffled review session, filter to unmastered items or figures only, and cycle through missed items until mastered.
- **Instructor Studio (`studio.html`)**
  - **Gemini Vision Auto-Detection:** Upload or `Ctrl+V` paste any labeled figure → Gemini detects label text, bounding boxes, and common abbreviations automatically.
  - **Automatic Image Optimization:** Transparent textbook PNG/WebP figures are flattened onto white and compressed to crisp WebP (~50–150 KB each) right in your browser.
  - **AI Bulk Question Import:** Paste an existing quiz from Word/Docs → Gemini formats it into structured JSON questions.
  - **Reusable CC Attribution Presets:** Save open-access textbook citations once and tag figures in one click.

---

## Quick Start (Local Authoring on Windows — No Node or Python Needed)

1. Double-click **`start-local.bat`** in this folder.
   - It launches a lightweight local server using Windows' built-in PowerShell and opens **Instructor Studio** at `http://localhost:8080/studio.html`.
   - Student view is at `http://localhost:8080/`.
2. In **Instructor Studio** (Chrome or Edge), click **Open Local Repo Folder** and select this `quizzes` folder.
   - Now every uploaded image and quiz edit saves directly into `assets/images/` and `data/`.

---

## Setting Up Your Gemini API Key (For Auto-Detect & Bulk Import)

1. Visit [Google AI Studio — API Keys](https://aistudio.google.com/apikey) and sign in with your Google account.
2. Click **Create API key** and copy the key (`AIza...`).
3. In **Instructor Studio**, click **Gemini AI Key**, paste your key, click **Test Connection**, and click **Save Settings**.

> **Privacy & Safety:** Your API key is stored *only* in your local browser's `localStorage`. It is never written to any file in this repository and will never be published to GitHub.

---

## Publishing to GitHub Pages (1 Repo = 1 Course)

1. Create a new repository on GitHub (or mark this repo as a **Template repository** so future courses take 2 minutes to spin up).
2. Commit and push this folder using GitHub Desktop or `git`:
   ```powershell
   git init
   git add .
   git commit -m "Initial course self-tests"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<course-repo>.git
   git push -u origin main
   ```
3. On GitHub, go to **Settings → Pages**:
   - Under **Build and deployment → Source**, choose **Deploy from a branch**.
   - Select branch **`main`** and folder **`/ (root)`**, then click **Save**.
4. Within ~1 minute, your course is live at:
   - **Students:** `https://<your-username>.github.io/<course-repo>/` (share this link or embed it in a Canvas Module!)
   - **Instructor Studio:** `https://<your-username>.github.io/<course-repo>/studio.html` (works right from your live site in Chrome/Edge—just connect your local repo folder to save edits directly, then commit & push!).
   - **Live Class Review:** `https://<your-username>.github.io/<course-repo>/live.html`

---

## Setting Up Live Class Review (Optional — Free Firebase Spark Tier)

Live Class Review lets you run anonymous QR-code classroom polling from the exact same figure and concept quizzes—supporting Figure Multiple Choice, **Tap-the-Structure (Pin Heatmap)**, Fuzzy Recall, and Standard MCQs.

> You can preview Presenter + Student tabs locally right away using **Local Demo Mode** on `live.html`. To use it across student phones in class, complete this one-time 5-minute free Firebase setup:

1. Go to [Firebase Console](https://console.firebase.google.com/) and click **Create a project** (the free **Spark** plan handles up to 1,000,000 simultaneous connections and thousands of daily classroom votes at \$0).
2. **Enable Anonymous Authentication** (keeps voting 100% anonymous with zero login screen, while preventing ballot stuffing and projector hijacking):
   - In the left menu: **Build → Authentication → Get started → Sign-in method → Anonymous → Enable → Save**.
   - Under **Authentication → Settings → Authorized domains**, add your GitHub Pages domain (e.g., `<your-username>.github.io`). `localhost` is already allowed by default.
3. **Create Cloud Firestore Database**:
   - In the left menu: **Build → Firestore Database → Create database → Standard edition** → pick a nearby region → start in **Production mode**.
   - Open the **Rules** tab, copy the contents of [`firestore.rules`](firestore.rules) from this repo, paste it in, and click **Publish**.
4. **Register a Web App & Paste Config into Studio**:
   - Go to **Project Settings** (gear icon) → **Your apps** → click the **`</>` Web** icon → register an app name → copy the `firebaseConfig = { ... }` snippet.
   - Open **Instructor Studio** (`studio.html`) → **Course & Chapter Settings** → **Live Class Review (Firebase Setup)** → paste the snippet into **Quick Paste**, click **Save Changes**, and push to GitHub Pages!
