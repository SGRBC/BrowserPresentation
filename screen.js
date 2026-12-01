// Shared rendering used by the operator preview and the output window.
// All text is written with textContent, never innerHTML, to avoid injection from sheet data.
import { getMediaUrl, MEDIA_ID_RE } from "./media.js";

export const CHANNEL_NAME = "presentation-channel";

export function applyTheme(screen, theme) {
  screen.style.setProperty("--screen-bg", theme.background);
  screen.style.setProperty("--screen-fg", theme.color);
  screen.style.setProperty("--screen-font", theme.fontFamily);
  screen.style.setProperty("--screen-size", String(theme.fontSize));
  screen.style.setProperty("--screen-align", theme.align);
  screen.style.setProperty("--screen-case", theme.uppercase ? "uppercase" : "none");
  screen._autoFit = Boolean(theme.autoFit);
  fitText(screen, theme);
}

// Auto-fit: finds the largest font size (in cqmin units) at which the text still sits inside the screen.
const FIT_MIN = 1;
const FIT_MAX = 100;

function fitText(screen, theme) {
  if (!screen._autoFit || screen._isTitle) {
    screen.style.setProperty("--screen-size", String(theme.fontSize));
    return;
  }
  const inner = screen.querySelector(".inner");
  if (!inner || screen._fitting) return;
  const w = screen.clientWidth, h = screen.clientHeight;
  if (!w || !h) return; // not visible yet; the resize observer will call again
  screen._fitting = true;
  // Stop long words from being broken mid-word while measuring, so a word wider than the screen counts as too big.
  inner.style.overflowWrap = "normal";
  const fits = (size) => {
    screen.style.setProperty("--screen-size", String(size));
    return inner.offsetHeight <= h && inner.scrollWidth <= w;
  };
  let lo = FIT_MIN, hi = FIT_MAX;
  if (fits(hi)) lo = hi;
  else {
    while (hi - lo > 0.25) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid; else hi = mid;
    }
  }
  screen.style.setProperty("--screen-size", String(lo));
  inner.style.overflowWrap = "";
  screen._fitting = false;
}

function watchSize(screen, theme) {
  screen._theme = theme;
  if (screen._resizeObserver || typeof ResizeObserver === "undefined") return;
  screen._resizeObserver = new ResizeObserver(() => fitText(screen, screen._theme));
  screen._resizeObserver.observe(screen);
}

const BG_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

// ---------- video / stored picture layer ----------
export function getVideo(screen) {
  return screen.querySelector(":scope > .media > video");
}

// cmd: "play" | "pause" | "restart"
export function videoCommand(screen, cmd) {
  const v = getVideo(screen);
  if (!v) return;
  if (cmd === "pause") v.pause();
  else if (cmd === "play") v.play().catch(() => {});
  else if (cmd === "restart") { v.currentTime = 0; v.play().catch(() => {}); }
}

// Called after a click/key press, when sound was blocked by the browser. Does nothing otherwise.
export function unlockSound(screen) {
  const v = getVideo(screen);
  if (!v || !v._soundBlocked) return;
  v._soundBlocked = false;
  v.muted = Boolean(v._wantMuted) || Boolean(v._forceMute);
  if (!v._blankPaused) v.play().catch(() => {});
}

function startVideo(v, opts) {
  v.play().catch(() => {
    if (v.muted) return;
    // Browsers refuse sound until the page has had a click or key press: play silently and ask for one.
    v._soundBlocked = true;
    v.muted = true;
    v.play().catch(() => {});
    if (opts.onSoundBlocked) opts.onSoundBlocked();
  });
}

async function syncMedia(screen, state, opts, token) {
  let layer = screen.querySelector(":scope > .media");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "media";
    screen.prepend(layer);
  }
  const isClient = Boolean(state.attachmentUrl);
  const video = isClient ? (state.attachmentType && state.attachmentType.startsWith("video/")) : (MEDIA_ID_RE.test(state.video || "") ? state.video : "");
  const image = isClient ? (state.attachmentType && state.attachmentType.startsWith("image/")) : (!video && MEDIA_ID_RE.test(state.image || "") ? state.image : "");
  const key = isClient ? state.attachmentUrl : (video || image);

  // Only rebuild when the media changes, so theme changes and Blank do not restart a playing video.
  if ((layer.firstElementChild ? layer.firstElementChild.dataset.mediaId : "") !== key) {
    layer.replaceChildren();
    if (!key) return;
    let url = "";
    if (isClient) {
      url = state.attachmentUrl;
    } else {
      try { url = await getMediaUrl(key); } catch (err) { console.error(err); }
    }
    if (token !== screen._renderToken || !url) return; // a newer slide took over, or the file is missing
    let el;
    if (video) {
      el = document.createElement("video");
      el.playsInline = true;
      el.preload = "auto";
      el._forceMute = Boolean(opts.mute);
      el.muted = el._forceMute || Boolean(state.muted);
      el._wantMuted = Boolean(state.muted);
      el._blankPaused = Boolean(state.blank);
      el.src = url;
      el.dataset.mediaId = key;
      layer.append(el);
      if (!state.blank && !state.paused) startVideo(el, opts);
    } else {
      el = document.createElement("img");
      el.alt = "";
      el.src = url;
      el.dataset.mediaId = key;
      layer.append(el);
    }
    return;
  }

  const v = getVideo(screen);
  if (!v) return;
  v._wantMuted = Boolean(state.muted);
  v._forceMute = Boolean(opts.mute);
  v.muted = v._wantMuted || v._forceMute || Boolean(v._soundBlocked);
  if (state.blank) {
    if (!v.paused) { v.pause(); v._blankPaused = true; }
  } else if (v._blankPaused) {
    v._blankPaused = false;
    // Same path as a fresh start: if the browser blocks sound, play silently and show the "click once" hint.
    if (!state.paused) startVideo(v, opts);
  }
}

// Picture shown instead of a black screen while the output is blank (set in Settings). Only validated ids are used.
async function syncBlankImage(screen, theme) {
  let img = screen.querySelector(":scope > .blank-img");
  const id = theme && MEDIA_ID_RE.test(theme.blankImage || "") ? theme.blankImage : "";
  if (!id) { if (img) img.remove(); return; }
  if (!img) {
    img = document.createElement("img");
    img.className = "blank-img";
    img.alt = "";
    screen.append(img);
  }
  if (img.dataset.mediaId === id) return;
  img.dataset.mediaId = id;
  let url = "";
  try { url = await getMediaUrl(id); } catch (err) { console.error(err); }
  if (img.dataset.mediaId !== id) return; // a newer image was chosen meanwhile
  if (url) img.src = url; else img.remove();
}

async function syncBackground(screen, state, theme, token) {
  if (state.blank) {
    screen.style.backgroundImage = "none";
    return;
  }
  // 1. Explicit slide background (from custom slide)
  if (state.bg && BG_RE.test(state.bg)) {
    const d = Math.max(0, Math.min(80, Number(state.dim) || 0)) / 100;
    screen.style.backgroundImage = `linear-gradient(rgba(0,0,0,${d}),rgba(0,0,0,${d})), url("${state.bg}")`;
    return;
  }
  // 2. Global background image for all lyric slides (unless playing a video or image slide deck)
  const bgId = theme && MEDIA_ID_RE.test(theme.backgroundImage || "") ? theme.backgroundImage : "";
  if (bgId && !state.video && !state.image) {
    let url = "";
    try { url = await getMediaUrl(bgId); } catch (err) { console.error(err); }
    if (token !== screen._renderToken) return;
    if (url) {
      const d = Math.max(0, Math.min(80, Number(theme.backgroundDim != null ? theme.backgroundDim : 40))) / 100;
      screen.style.backgroundImage = `linear-gradient(rgba(0,0,0,${d}),rgba(0,0,0,${d})), url("${url}")`;
      return;
    }
  }
  screen.style.backgroundImage = "none";
}

// opts: { mute: true } keeps the video silent (the output window is always silent; the operator preview
//       plays the sound, because only a window the operator has clicked is allowed to make sound);
//       { onSoundBlocked } is called when the browser blocks sound.
const leftSlots = [
  "call to worship",
  "text #1",
  "hymn #1",
  "reading of the law",
  "text #2",
  "hymn #2",
  "reading in the nt",
  "text #3",
  "hymn #3",
  "corporate confession",
  "response hymn",
  "doxology"
];

const rightSlots = [
  "sunday school hymn",
  "sunday school presentation",
  "lord's table hymn",
  "tinapay ng buhay",
  "covenant oath",
  "benediction"
];

const LITURGY_HEADER_COLOR = "#c9a27a"; // light brown

function cleanSlotName(s) {
  return s.toLowerCase().replace(/:$/, "").trim();
}

function isLiturgyList(text) {
  if (!text) return false;
  const lines = text.split("\n");
  let hasLeft = false;
  let hasRight = false;
  for (const line of lines) {
    const clean = cleanSlotName(line);
    if (leftSlots.includes(clean)) hasLeft = true;
    if (rightSlots.includes(clean)) hasRight = true;
  }
  return hasLeft && hasRight;
}

function renderLiturgyColumns(inner, text, theme) {
  const lines = text.split("\n");
  const leftCol = [];
  const rightCol = [];
  let currentGroup = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const clean = cleanSlotName(trimmed);
    const isLeft = leftSlots.includes(clean);
    const isRight = rightSlots.includes(clean);

    if (isLeft || isRight) {
      currentGroup = { header: trimmed, titles: [], isLeft };
      if (isLeft) leftCol.push(currentGroup);
      else rightCol.push(currentGroup);
    } else {
      if (currentGroup) {
        currentGroup.titles.push(trimmed);
      } else {
        currentGroup = { header: "", titles: [trimmed], isLeft: true };
        leftCol.push(currentGroup);
      }
    }
  }

  inner.style.display = "flex";
  inner.style.flexDirection = "row";
  inner.style.justifyContent = "space-between";
  inner.style.alignItems = "flex-start";
  inner.style.width = "100%";
  inner.style.gap = "6cqmin";

  const buildColumn = (groups) => {
    const col = document.createElement("div");
    col.style.flex = "1";
    col.style.textAlign = "left";
    col.style.whiteSpace = "pre-line";
    for (const group of groups) {
      if (group.header) {
        const h = document.createElement("div");
        h.style.color = LITURGY_HEADER_COLOR;
        h.textContent = group.header;
        col.append(h);
      }
      for (const title of group.titles) {
        const t = document.createElement("div");
        t.style.paddingLeft = "1em"; // leading spaces collapse in pre-line, so offset with padding
        t.textContent = title;
        col.append(t);
      }
    }
    return col;
  };

  inner.append(buildColumn(leftCol), buildColumn(rightCol));
}

// ---------- Time overlay ----------
const CLOCK_FONTS = {
  sans: "Segoe UI, system-ui, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "Consolas, 'Courier New', monospace",
};
// [align-items, justify-content] of the overlay for each position
const CLOCK_POSITIONS = {
  center: ["center", "center"],
  "top-left": ["flex-start", "flex-start"],
  "top-right": ["flex-start", "flex-end"],
  "bottom-left": ["flex-end", "flex-start"],
  "bottom-right": ["flex-end", "flex-end"],
};
const CLOCK_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function renderClock(screen, state, theme) {
  let el = screen.querySelector(":scope > .clock-overlay");
  if (!state.clock) {
    if (el) el.remove();
    clearInterval(screen._clockTimer);
    screen._clockTimer = 0;
    screen.classList.remove("clock-on");
    return;
  }
  const t = theme || {};
  const size = Number(t.clockSize);
  const opacity = Number(t.clockBgOpacity);
  const [alignItems, justifyContent] = CLOCK_POSITIONS[t.clockPosition] || CLOCK_POSITIONS.center;
  const show24 = t.clock24h === true;
  const showSeconds = t.clockSeconds === true;

  if (!el) {
    el = document.createElement("div");
    el.className = "clock-overlay";
    const time = document.createElement("span");
    time.className = "clock-time";
    el.append(time);
    screen.append(el);
  }
  el.style.alignItems = alignItems;
  el.style.justifyContent = justifyContent;
  const time = el.firstElementChild;
  time.style.fontSize = `${Number.isFinite(size) ? Math.max(2, Math.min(40, size)) : 8}cqmin`;
  time.style.color = CLOCK_COLOR_RE.test(t.clockColor) ? t.clockColor : "#ffffff";
  time.style.fontFamily = CLOCK_FONTS[t.clockFont] || CLOCK_FONTS.sans;
  time.style.fontWeight = t.clockBold === false ? "400" : "700";
  time.style.background = `rgba(0, 0, 0, ${(Number.isFinite(opacity) ? Math.max(0, Math.min(100, opacity)) : 50) / 100})`;

  screen._clockUpdate = () => {
    time.textContent = new Date().toLocaleTimeString([], {
      hour: "numeric", minute: "2-digit", second: showSeconds ? "2-digit" : undefined, hour12: !show24,
    });
  };
  screen._clockUpdate();
  if (!screen._clockTimer) screen._clockTimer = setInterval(() => screen._clockUpdate && screen._clockUpdate(), 1000);
  screen.classList.add("clock-on");
}

export function renderSlide(screen, state, theme, opts = {}) {
  const token = (screen._renderToken = (screen._renderToken || 0) + 1);
  syncMedia(screen, state, opts, token).catch((err) => console.error(err));
  syncBlankImage(screen, theme).catch((err) => console.error(err));
  syncBackground(screen, state, theme, token).catch((err) => console.error(err));
  const inner = screen.querySelector(".inner");
  
  // Reset any previous flex layouts
  inner.style.display = "";
  inner.style.flexDirection = "";
  inner.style.justifyContent = "";
  inner.style.alignItems = "";
  inner.style.width = "";
  inner.style.gap = "";

  inner.replaceChildren();
  inner.classList.toggle("title-slide", Boolean(state.isTitle));
  if (state.isTitle) {
    const t = document.createElement("span");
    t.className = "song-title";
    t.textContent = state.title;
    inner.append(t);
    if (state.author) {
      const a = document.createElement("span");
      a.className = "song-author";
      a.textContent = state.author;
      inner.append(a);
    }
  } else {
    const text = state.text || "";
    if (isLiturgyList(text)) {
      renderLiturgyColumns(inner, text, theme);
    } else {
      inner.append(document.createTextNode(text));
    }
  }
  screen.classList.toggle("blank", Boolean(state.blank));
  renderClock(screen, state, theme);
  screen._autoFit = Boolean(theme.autoFit) || Boolean(state.isSetlistFill);
  screen._isTitle = Boolean(state.isTitle);
  watchSize(screen, theme);
  fitText(screen, theme);
}
