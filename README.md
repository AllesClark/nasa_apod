# NASA APOD Viewer

**English** | [简体中文](README_CN.md)

A full-screen, zoomable gallery for NASA's **Astronomy Picture of the Day (APOD)**. Browse over 2,000 daily pictures from 2021 to today, filter them by year, and explore each one in high resolution with smooth pan and zoom — in a bilingual English / 简体中文 interface.

![NASA APOD Viewer — English interface](screenshots/screenshot_en.png)

> The Chinese interface is shown in [README_CN.md](README_CN.md).

## Features

- **Deep-zoom viewer** — Built on OpenSeadragon: mouse-wheel / pinch zoom, drag to pan, double-click to zoom to a point (or return to fit), zooming from "fit to screen" up to 200% (2× native pixels), with a one-click **1:1** actual-size view.
- **Original resolution** — Each picture is loaded directly from NASA's original image URL (preferring `hdurl`), so full-size details can be inspected without bundling large images in the repository.
- **Year timeline** — Switch between *All time* and individual years (2021–2026) with live picture counts.
- **Filmstrip** — A thumbnail strip of every picture in the current selection; thumbnails are loaded lazily via `IntersectionObserver` (max 4 concurrent requests) and unloaded when scrolled far out of view.
- **Smooth browsing** — Previous / next buttons, arrow keys, touch swipe, and neighbor preloading for fast transitions. A blurred backdrop fades in while the full-resolution image downloads.
- **Bilingual UI** — Automatic English / Chinese detection from the browser language, a manual switcher remembered in `localStorage`, and per-picture Chinese translations of titles and explanations.
- **Shareable deep links** — Every picture has a `#/YYYY-MM-DD` hash URL; opening a link automatically selects the matching year.
- **Distraction-free viewing** — When zoomed in, the UI auto-hides after a short idle period and reappears on pointer movement or keyboard focus.
- **Accessible & responsive** — Keyboard-operable controls, ARIA labels and live announcements, `prefers-reduced-motion` support, and layouts for both desktop and mobile.

## Tech Stack

| Layer | Choice |
| --- | --- |
| Language | TypeScript (strict mode) |
| Build tool | Vite 8 (`base: './'`, ES2022 target) |
| Image viewer | OpenSeadragon 6 |
| Fonts | Manrope Variable, Noto Serif SC (via `@fontsource`) |
| Data pipeline | Python 3 (`requests`, `Pillow`) |
| Translation | Google Translate public endpoint (`translate.googleapis.com`) |

## Project Structure

```
.
├── index.html                  # App shell and static UI labels
├── src/
│   ├── main.ts                 # Gallery state, i18n, timeline, filmstrip, shortcuts
│   ├── viewer.ts               # OpenSeadragon wrapper (PhotoViewer)
│   ├── style.css               # Layout, theme and animations
│   └── types.ts                # Manifest and picture data types
├── public/
│   ├── manifest.json           # Site info + date index (committed)
│   ├── details/<year>/<date>.json           # Full metadata per picture (generated)
│   ├── thumbnails/<year>/<date>.webp        # 512 px backdrop thumbnails (generated)
│   └── thumbnails-small/<year>/<date>.webp  # 192 px filmstrip thumbnails (generated)
├── nasa_apod/
│   ├── download.py             # Fetch APOD JSON + HD images from NASA
│   └── transform.py            # Build manifest, details, thumbnails and translations
├── nginx.conf.example          # Example Nginx configuration for sub-path deployment
└── screenshots/                # README preview images
```

## Getting Started

### Prerequisites

- **Node.js** `^20.19.0` or `>=22.12.0` (required by Vite 8)
- **npm**
- **Python 3.9+** with `requests` and `Pillow` — only needed for the data pipeline

### Install & run locally

```bash
npm install
npm run dev
```

Vite prints a local URL (typically `http://localhost:5173`).

### Build

```bash
npm run build     # tsc --noEmit && vite build → dist/
npm run preview   # serve the production build locally
```

Because Vite is configured with `base: './'`, the contents of `dist/` can be hosted at a domain root or any sub-path.

> **Note:** [`.gitignore`](.gitignore) excludes `public/details/`, `public/thumbnails/`, `public/thumbnails-small/`, and the raw APOD downloads under `nasa_apod/<year>/`. A fresh clone only contains `public/manifest.json`, so run the data pipeline below to regenerate the assets the gallery needs.

## Data Pipeline

The repository ships without image binaries: metadata, thumbnails and translations are generated from NASA's APOD API by two Python scripts.

### 1. Download APOD data and images

```bash
python -m pip install requests pillow
python nasa_apod/download.py -d nasa_apod -s 2026-12-01 -e 2026-12-21
```

For each day in the range, the script:

1. Requests the APOD record from `https://science.nasa.gov/wp-json/wp/v2/apod-basic/<YYMMDD>` and saves `<directory>/<year>/<YYYY-MM-DD>.json`.
2. Downloads the original image (`hdurl`, falling back to `url`) to `<directory>/<year>/<YYYY-MM-DD>_<original-filename>`.
3. Skips days that have no APOD entry, are not images (`media_type != image`), already exist locally, or fall outside the APOD archive (before 1995-06-16 or after today).
4. Uses a thread pool for parallel downloads (default concurrency `min(8, days)`).

| Option | Description | Default |
| --- | --- | --- |
| `-s`, `--start YYYY-MM-DD` | Start date | `end - 7 days` |
| `-e`, `--end YYYY-MM-DD` | End date | today |
| `-p`, `--parallel N` | Number of worker threads | `min(8, days)` |
| `-d`, `--directory DIR` | Output root directory | `.` |
| `-v`, `--verbose` | Enable debug logging | off |

> `transform.py` reads source JSON from `nasa_apod/` by default, so pass `-d nasa_apod` (or run `download.py` from inside the `nasa_apod/` folder) to keep both scripts in sync.

### 2. Generate manifest, details, thumbnails and translations

```bash
python nasa_apod/transform.py
```

What it does:

- Scans `nasa_apod/` for APOD JSON files and keeps only dates that have a readable local image.
- Writes the lightweight **`public/manifest.json`** (site info + `[{ "date": "YYYY-MM-DD" }]`, newest first).
- Writes one detail file per picture to **`public/details/<year>/<date>.json`** and removes stale files.
- Generates WebP thumbnails (existing ones are skipped):
  - `public/thumbnails/<year>/<date>.webp` — 512 px long edge, quality 82 (backdrop).
  - `public/thumbnails-small/<year>/<date>.webp` — 192 px long edge, quality 75 (filmstrip).
- Translates English `title` and `explanation` into Simplified Chinese via Google Translate, only when the `zh` field is empty; existing Chinese copy is preserved on re-runs.

| Option | Description | Default |
| --- | --- | --- |
| `-s`, `--source DIR` | APOD JSON source directory | `nasa_apod/` |
| `-m`, `--manifest PATH` | Output manifest path | `public/manifest.json` |
| `-t`, `--thumbnails DIR` | Large thumbnail directory | `public/thumbnails/` |
| `--small-thumbnails DIR` | Small thumbnail directory | `public/thumbnails-small/` |
| `-d`, `--details DIR` | Detail JSON directory | `public/details/` |
| `-v`, `--verbose` | Enable debug logging | off |

### Data format

`public/manifest.json` stores only the date index; full copy is fetched on demand:

```json
{
  "site": {
    "title": { "zh": "NASA 每日一图", "en": "NASA APOD" },
    "author": "Clark Jian"
  },
  "pictures": [
    { "date": "2026-12-21" },
    { "date": "2026-12-20" }
  ]
}
```

`public/details/2026/2026-12-21.json`:

```json
{
  "date": "2026-12-21",
  "title": { "zh": "NGC 1365：大棒旋星系", "en": "NGC 1365: The Great Barred Spiral Galaxy" },
  "explanation": { "zh": "……", "en": "…" },
  "url": "https://…/original-image.jpg",
  "permalink": "https://…/apod-page",
  "credit": "Image Credit & Copyright: …",
  "authors": ["…"]
}
```

`url` points to NASA's original image and is opened directly by the viewer; `permalink` links to the NASA APOD page.

## Using the Viewer

| Action | Control |
| --- | --- |
| Zoom in / out | Mouse wheel, pinch, `+` / `-`, or toolbar buttons |
| Pan | Drag |
| Double-click / double-tap | Zoom to that point; when zoomed, return to fit |
| Fit to screen | `0` or the fit button |
| Actual size (1:1) | `1` or the `1:1` button |
| Previous / next picture | `←` / `→`, side arrows, or swipe left/right on touch screens |
| Jump to a picture | Click a filmstrip thumbnail |
| Filter by year | Click a year (or *All time*) in the timeline |
| Fullscreen | `F` |
| Pin / unpin overlay | `I` (prevents auto-hide while zoomed) |
| Switch language | `EN` / `中文` in the top-right corner |

## Configuration

- **Timeline years** — edit `TIMELINE_YEARS` in `src/main.ts` (`[2026, 2025, 2024, 2023, 2022, 2021]` by default).
- **Site title / author** — edit `site` in `public/manifest.json` (falls back to the default in `src/main.ts`).
- **UI copy** — the `UI` dictionary in `src/main.ts` holds all Chinese and English interface strings.
- **Thumbnail sizes** — `THUMBNAIL_LONG_EDGE` / `THUMBNAIL_QUALITY` and `SMALL_THUMBNAIL_LONG_EDGE` / `SMALL_THUMBNAIL_QUALITY` in `nasa_apod/transform.py`.
- **Max zoom** — `MAX_ZOOM_PIXEL_RATIO = 2` in `src/viewer.ts`.

## Deployment

1. Run `npm run build`.
2. Upload the contents of `dist/` to your web root. The site uses relative paths and hash routing, so it works at `/` or under any sub-path such as `/astro/`.
3. See [`nginx.conf.example`](nginx.conf.example) for a sub-path Nginx configuration with suitable cache headers:
   - `thumbnails/`, `thumbnails-small/`, `assets/` → `Cache-Control: public, max-age=31536000, immutable`
   - `details/`, `manifest.json` → `Cache-Control: no-cache`

No server-side rewrite rules are required: picture navigation happens entirely through `#/date` hashes.

## Notes & Disclaimer

- APOD images, titles and explanations are credited to NASA and the original APOD authors; image copyrights remain with their respective owners. The viewer displays the `credit` and `authors` fields for each picture.
- Chinese translations are generated automatically and may contain inaccuracies.
- The viewer requires network access to NASA's image URLs at runtime.
