# image-colour-organizer
[![FOSSA Status](https://app.fossa.com/api/projects/git%2Bgithub.com%2FGenieTim%2Fimage-colour-organizer.svg?type=shield)](https://app.fossa.com/projects/git%2Bgithub.com%2FGenieTim%2Fimage-colour-organizer?ref=badge_shield)

A **100% client-side** web app to index, sort, and filter your local photos/images by colour — directly in the browser, with no backend required and no images uploaded anywhere.

## Features

- **Privacy-first local loading:** Choose a folder, pick individual files, or drag & drop folders directly into the browser. Uses the File System Access API (`showDirectoryPicker`) in Chromium browsers with automatic fallback to `<input type="file" webkitdirectory>` / drag & drop everywhere else.
- **Persistent folder handle (Chromium):** Reopen your last selected folder with one click after reloading the page.
- **Fast background indexing:** Generates resized WebP thumbnails (`OffscreenCanvas` / `createImageBitmap`) and extracts dominant colour palettes using pure JS Median Cut quantization inside a Web Worker pool so the UI stays responsive.
- **Smart local caching:** Stores thumbnail `Blob`s in the **Cache API** (with transparent fallback to **IndexedDB**) and image metadata, favourites, and folder handles in **IndexedDB** so reopening a folder skips already-indexed files.
- **Perceptual colour filtering & sorting:** Filter by colour using CIELAB ΔE (CIE94), click any image's palette swatch to match similar colours, search by filename/path, sort by name / closest colour / favourites, and filter to hearted images.
- **In-app Lightbox & exports:** View full-resolution images via Object URLs with keyboard navigation (`←`, `→`, `Esc`), copy relative paths, export filtered results as JSON, or copy filtered image files to another folder (File System Access API).

## Run Locally

No backend server or indexer step is needed:

```bash
cd frontend
npm install
npm run dev
```

Open the URL printed in the console (typically `http://localhost:5000/`).

To create a production build:

```bash
cd frontend
npm run build
```

The built static site is output to `frontend/public`.

## Deploy to GitHub Pages

This repository includes a GitHub Actions workflow at [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml) that builds `frontend` and deploys `frontend/public` to GitHub Pages on every push to `master` (or manual dispatch).

To enable it:
1. Open your repository **Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Push to `master` or trigger the **Deploy to GitHub Pages** workflow manually.

All asset and worker paths use relative URLs (`./build/...`, `./global.css`), so it works out of the box on both root domains and project subpaths (`/<repo-name>/`).

## Legacy CLI Backend

The original Node.js CLI indexer in `backend/` is kept for historical reference only and is no longer required by the web app.

## License
[![FOSSA Status](https://app.fossa.com/api/projects/git%2Bgithub.com%2FGenieTim%2Fimage-colour-organizer.svg?type=large)](https://app.fossa.com/projects/git%2Bgithub.com%2FGenieTim%2Fimage-colour-organizer?ref=badge_large)
