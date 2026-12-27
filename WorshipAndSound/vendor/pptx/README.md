# pptx-viewer.js

[pptx-vanilla-viewer](https://github.com/ChristopherVR/pptx-viewer) 4.25.0 (Apache-2.0, see LICENSE and NOTICE), bundled into
one file for the projection screen (`../../pptx-live.js`). Changes from the original, all in `build.mjs`: editor, AI, export,
3D and collaboration code left out; `position()` added to the playback (which click a slide is on); no browser full screen.

Rebuild: `npm i pptx-vanilla-viewer@4.25.0 esbuild && node build.mjs` in an empty folder with `entry.js` and `build.mjs`,
then raise `?v=` in `pptx-live.js`.
