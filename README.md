# A2Sync — Built by Aadu & Anshi

A clean, romantic, real-time YouTube Watch Party & Together Music Listening web app for **Aadu & Anshi**, optimized for **iPhone (iOS Safari & Brave)**.

## Features
- **Real-Time Cross-Device Sync (Socket.io):** Two iPhones on different networks stay synced via a server-authoritative clock (`time:ping` RTT offset calibration).
- **Live YouTube Search & Autocomplete:** Real-time YouTube Innertube JSON search + live autocomplete suggestions + direct URL/ID oEmbed support (no API key required).
- **Live Synced Lyrics:** Real-time scrolling lyrics via LRCLIB (`Chat | Queue | Lyrics`) with tap-to-seek.
- **Couple Touches:** **You ♥ Me** empty stage, **∞ 11:11** logo, gentle snowfall overlay, dynamic **Ambient Light** glow around the player, **🤗 Hug** & **💖 Miss You** synced particle bursts, **Sleep Timer** (`15m / 30m / 60m`), **Auto-Play Radio**, and **Chat Replies + Reactions**.
- **iOS PWA Ready:** Sticky mobile player, safe-area insets, `manifest.json` (`display: standalone`), Apple Web App meta tags, `navigator.mediaSession` lock-screen controls, and `"Tap to Join Live Audio Sync"` unlock overlay.

## Free 24×7 Deploy on Render (Recommended)
1. Push this folder to a **GitHub** repo (e.g. `a2sync`).
2. Go to [render.com](https://render.com) → **New +** → **Web Service** (or **Blueprint** to auto-read `render.yaml`).
3. Connect your GitHub repo and use:
   - **Runtime:** `Node`
   - **Build Command:** `npm install --include=dev && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
   - **Plan:** `Free`
4. Open your live `https://<your-app>.onrender.com` link on both iPhones!
   - In iPhone Safari, tap **Share → Add to Home Screen** to install A2Sync as a full-screen app with your **∞ 11:11** icon.

> **Tip:** Render's free tier sleeps after ~15 min of inactivity. The first load after sleep takes ~30–50 seconds; keeping `/api/health` pinged or simply waiting once wakes it right up.

## Local Development
```bash
npm install
npm run build
npm start
```
Open `http://localhost:3001`.
