// The remote app's DOM (ui/remote-app.ts mounts it into the loader's slot). A module of its own, only a
// string, so tools can render the pill without running the app (tools/check-pill-layout.ts).
// #view is the screen between tests (ui/remote-view.ts); it covers the frames while no test is on.
export const MARKUP = `
<div id="bar" class="pill" role="status"><i id="dot"></i><svg id="ring" viewBox="0 0 16 16" aria-hidden="true"><circle class="track" cx="8" cy="8" r="6.5"/><circle class="fill" cx="8" cy="8" r="6.5" pathLength="100"/></svg><span id="msg"></span></div>
<div id="solo" hidden></div>
<div id="frames"><div class="frame-slot"><iframe id="f" title="Lab" allow="autoplay; fullscreen; picture-in-picture"></iframe></div></div>
<div id="view" role="status"></div>`;
