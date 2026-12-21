import '@fontsource-variable/manrope';
import '@fontsource/noto-serif-sc/600.css';
import './style.css';
import { PhotoViewer, type ZoomState } from './viewer';
import type { GalleryManifest, LocalizedText, Picture, PictureIndex, SiteInfo } from './types';

const LAST_KEY = 'nasa_apod:last';
const HIDE_DELAY = 2800;
/** Must cover the .viewer opacity fade-in in style.css. */
const VIEWER_FADE_MS = 600;
/** Fixed timeline entries, newest first: calendar years. */
const TIMELINE_YEARS = [2026, 2025, 2024, 2023, 2022, 2021];

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const els = {
  fatal: byId('fatal'),
  backdropA: byId('backdrop-a'),
  backdropB: byId('backdrop-b'),
  osd: byId('osd'),
  brandTitle: byId('brand-title'),
  timeline: byId('timeline'),
  empty: byId('empty'),
  emptyTitle: byId('empty-title'),
  emptyReset: byId<HTMLButtonElement>('empty-reset'),
  zoomOut: byId<HTMLButtonElement>('zoom-out'),
  zoomIn: byId<HTMLButtonElement>('zoom-in'),
  zoomPct: byId('zoom-pct'),
  fit: byId<HTMLButtonElement>('fit'),
  actual: byId<HTMLButtonElement>('actual'),
  langEn: byId<HTMLButtonElement>('lang-en'),
  langZh: byId<HTMLButtonElement>('lang-zh'),
  prev: byId<HTMLButtonElement>('prev'),
  next: byId<HTMLButtonElement>('next'),
  sidenav: document.querySelector('.sidenav') as HTMLElement,
  titleblock: byId('titleblock'),
  workIndex: byId('work-index'),
  workTotal: byId('work-total'),
  workTitle: byId('work-title'),
  workDesc: byId('work-desc'),
  infoMeta: byId<HTMLDListElement>('info-meta'),
  filmstrip: byId('filmstrip'),
  filmstripWrap: document.querySelector('.filmstrip-wrap') as HTMLElement,
  announcer: byId('announcer'),
};

let baseUrl: URL;
let site: SiteInfo = {
  title: { zh: 'NASA 每日一图', en: 'NASA APOD' },
  author: 'Clark Jian',
};
let pictures: PictureIndex[] = [];
/** Full picture details fetched on demand and cached by date. */
const detailsByDate = new Map<string, Picture>();
let viewer: PhotoViewer | null = null;
let currentIndex = -1;
let changeToken = 0;
let activeBackdrop = -1;
let backdropTimer = 0;
let preloadScheduled = false;
/** null = 所有时间; otherwise only pictures from that calendar year are visible. */
let activeYear: number | null = null;
/** Indices into `pictures` that belong to the active timeline selection. */
let visibleIndices: number[] = [];

/* ---------- filmstrip thumbnail loading ---------- */

/** Only thumbnails near the visible filmstrip window are fetched, a few at a time. */
const THUMB_LOAD_MARGIN = '0px 320px';
const THUMB_UNLOAD_MARGIN = '0px 1600px';
const THUMB_MAX_CONCURRENT = 4;
const THUMB_LOAD_TIMEOUT = 30000;

interface ThumbLoadState {
  img: HTMLImageElement;
  url: string;
  status: 'idle' | 'queued' | 'loading' | 'loaded';
}

let thumbQueue: ThumbLoadState[] = [];
let thumbLoading = 0;
let thumbObservers: IntersectionObserver[] = [];
let thumbButtons = new Map<number, HTMLElement>();
let activeThumbElement: HTMLElement | null = null;

function pumpThumbQueue(): void {
  while (thumbLoading < THUMB_MAX_CONCURRENT && thumbQueue.length) {
    const item = thumbQueue.shift();
    if (!item) break;
    if (!item.img.isConnected) {
      item.status = 'idle';
      continue;
    }
    item.status = 'loading';
    thumbLoading++;
    let timer = 0;
    const settle = () => {
      if (item.status !== 'loading') return;
      item.status = 'loaded';
      window.clearTimeout(timer);
      thumbLoading = Math.max(0, thumbLoading - 1);
      pumpThumbQueue();
    };
    timer = window.setTimeout(settle, THUMB_LOAD_TIMEOUT);
    item.img.addEventListener('load', settle, { once: true });
    item.img.addEventListener('error', settle, { once: true });
    item.img.addEventListener('load', () => item.img.classList.remove('is-missing'), { once: true });
    item.img.addEventListener('error', () => item.img.classList.add('is-missing'), { once: true });
    item.img.src = item.url;
  }
}

const chromeState = {
  pinned: false,
  hidden: false,
  zoomed: false,
  focusHold: false,
  timer: 0,
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/* ---------- locale ---------- */

type Locale = keyof LocalizedText;
const LOCALE_KEY = 'nasa_apod:locale';

/** Interface copy; the gallery data carries its own { zh, en } fields. */
const UI = {
  zh: {
    pageTitle: 'NASA 每日一图',
    metaDescription: 'NASA 每日一图 —— 浏览 NASA 天文每日一图（APOD），在可以放大细看的高清天文影像里漫游。',
    brandAria: 'NASA 每日一图，返回随机作品',
    timelineAria: '拍摄年份',
    controlsAria: '视图控制',
    langGroup: '语言切换',
    langEn: '英文',
    langZh: '中文',
    allTime: '所有时间',
    noWorks: '暂无作品',
    viewAllTime: '查看所有时间',
    date: '日期',
    credit: '署名',
    authors: '作者',
    source: '来源',
    pictureInfo: '图片信息',
    colon: '：',
    viewPrefix: '查看：',
    workInfo: '作品信息',
    filmstrip: '作品缩略图',
    zoomOut: '缩小',
    zoomOutTitle: '缩小 (−)',
    zoomIn: '放大',
    zoomInTitle: '放大 (+)',
    fit: '适配屏幕',
    fitTitle: '适配屏幕 (0)',
    actual: '原始尺寸 1:1',
    actualTitle: '原始尺寸 1:1 (1)',
    prev: '上一张',
    prevTitle: '上一张 (←)',
    next: '下一张',
    nextTitle: '下一张 (→)',
    fatal: '作品清单加载失败，请稍后刷新重试。',
    disclaimerLabel: '声明',
    disclaimer: '本站为非官方个人项目，未获NASA背书。',
  },
  en: {
    pageTitle: 'NASA APOD',
    metaDescription: "NASA APOD — browse NASA's Astronomy Picture of the Day in a zoomable gallery.",
    brandAria: 'NASA APOD, back to a random picture',
    timelineAria: 'Years',
    controlsAria: 'View controls',
    langGroup: 'Language',
    langEn: 'English',
    langZh: 'Chinese',
    allTime: 'All time',
    noWorks: 'No works',
    viewAllTime: 'View all time',
    date: 'Date',
    credit: 'Credit',
    authors: 'Authors',
    source: 'Source',
    pictureInfo: 'Picture details',
    colon: ': ',
    viewPrefix: 'View ',
    workInfo: 'Work details',
    filmstrip: 'Work thumbnails',
    zoomOut: 'Zoom out',
    zoomOutTitle: 'Zoom out (−)',
    zoomIn: 'Zoom in',
    zoomInTitle: 'Zoom in (+)',
    fit: 'Fit to screen',
    fitTitle: 'Fit to screen (0)',
    actual: 'Actual size 1:1',
    actualTitle: 'Actual size 1:1 (1)',
    prev: 'Previous',
    prevTitle: 'Previous (←)',
    next: 'Next',
    nextTitle: 'Next (→)',
    fatal: 'Could not load the gallery. Please refresh and try again.',
    disclaimerLabel: 'Disclaimer',
    disclaimer: 'Unofficial personal project; not endorsed by NASA.',
  },
} satisfies Record<Locale, Record<string, string>>;

type UiKey = keyof typeof UI.zh;

function savedLocale(): Locale | null {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    return saved === 'zh' || saved === 'en' ? saved : null;
  } catch {
    return null;
  }
}

/* System language decides the default; a manual choice wins until it is changed. */
function systemLocale(): Locale {
  const language = navigator.languages?.[0] || navigator.language || '';
  return /^zh\b/i.test(language) ? 'zh' : 'en';
}

const storedLocale = savedLocale();
let locale: Locale = storedLocale ?? systemLocale();
let manualLocale = storedLocale !== null;

function ui(key: UiKey): string {
  return UI[locale][key];
}

/** Resolve localized copy, falling back to zh; old string manifests still work. */
function t(value: LocalizedText | string): string {
  if (typeof value === 'string') return value;
  return value?.[locale] || value?.zh || value?.en || '';
}

/** Apply the locale to <html> and every static label carrying a data-i18n-* key. */
function applyLocaleLabels(): void {
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
    element.setAttribute('aria-label', ui(element.dataset.i18nAria as UiKey));
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
    element.title = ui(element.dataset.i18nTitle as UiKey);
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-text]')) {
    element.textContent = ui(element.dataset.i18nText as UiKey);
  }
  for (const element of document.querySelectorAll<HTMLMetaElement>('[data-i18n-content]')) {
    element.content = ui(element.dataset.i18nContent as UiKey);
  }
  for (const button of [els.langEn, els.langZh]) {
    button.setAttribute('aria-pressed', String(button.dataset.locale === locale));
  }
  document.title = ui('pageTitle');
}

/** Re-render every piece of copy that depends on the active locale. */
function applyLocale(): void {
  applyLocaleLabels();
  els.brandTitle.textContent = t(site.title);
  renderTimeline();
  renderFilmstrip();
  if (currentIndex >= 0 && visibleIndices.includes(currentIndex)) {
    const picture = detailsByDate.get(pictures[currentIndex].date);
    if (picture) {
      renderText(picture, currentIndex);
      document.title = `${t(picture.title)} · ${t(site.title)}`;
    }
    updateActiveThumb(currentIndex, true);
  } else if (!els.empty.hidden) {
    els.emptyTitle.textContent = emptyTitleText();
    els.announcer.textContent = els.emptyTitle.textContent;
  }
}

function changeLocale(next: Locale, manual: boolean): void {
  if (next === locale) return;
  locale = next;
  if (manual) {
    manualLocale = true;
    try {
      localStorage.setItem(LOCALE_KEY, next);
    } catch {
      /* storage can be unavailable in private modes */
    }
  }
  applyLocale();
}

applyLocaleLabels();

/** Calendar year parsed from the picture date (YYYY-MM-DD). */
function yearOf(picture: PictureIndex): number | null {
  const match = picture.date?.match(/^(\d{4})-\d{2}-\d{2}$/);
  return match ? Number(match[1]) : null;
}

/** Large thumbnails drive the backdrop; small 192px ones drive the filmstrip. */
function thumbUrl(date: string, small = false): string {
  const year = date.slice(0, 4);
  const dir = small ? 'thumbnails-small' : 'thumbnails';
  return new URL(`${dir}/${year}/${date}.webp`, baseUrl).href;
}

function detailUrl(date: string): string {
  return new URL(`details/${date.slice(0, 4)}/${date}.json`, baseUrl).href;
}

async function loadDetail(date: string): Promise<Picture> {
  const cached = detailsByDate.get(date);
  if (cached) return cached;
  const response = await fetch(detailUrl(date), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`details/${date}.json HTTP ${response.status}`);
  const picture = (await response.json()) as Picture;
  detailsByDate.set(date, picture);
  return picture;
}

function yearLabel(year: number): string {
  return locale === 'zh' ? `${year} 年` : String(year);
}

function computeVisible(): void {
  visibleIndices = pictures
    .map((_, index) => index)
    .filter((index) => activeYear === null || yearOf(pictures[index]) === activeYear);
}

function visiblePosition(index: number): number {
  return visibleIndices.indexOf(index);
}

function yearInTimeline(year: number | null): boolean {
  return year !== null && TIMELINE_YEARS.includes(year);
}

function renderTimeline(): void {
  const entries: Array<{ year: number | null; label: string; count: number }> = [
    { year: null, label: ui('allTime'), count: pictures.length },
    ...TIMELINE_YEARS.map((year) => ({
      year,
      label: yearLabel(year),
      count: pictures.filter((picture) => yearOf(picture) === year).length,
    })),
  ];

  els.timeline.replaceChildren();
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'timeline-item';
    button.dataset.year = entry.year === null ? 'all' : String(entry.year);
    button.setAttribute('aria-pressed', String(entry.year === activeYear));
    button.setAttribute(
      'aria-label',
      locale === 'zh' ? `${entry.label}，${entry.count} 张作品` : `${entry.count} works, ${entry.label}`,
    );

    const label = document.createElement('span');
    label.className = 'timeline-label';
    label.textContent = entry.label;
    const count = document.createElement('span');
    count.className = 'timeline-count';
    count.textContent = pad2(entry.count);
    button.append(label, count);
    button.addEventListener('click', () => selectYear(entry.year));
    els.timeline.append(button);
  }
}

function updateTimelineState(): void {
  for (const button of Array.from(els.timeline.children) as HTMLElement[]) {
    const year = button.dataset.year === 'all' ? null : Number(button.dataset.year);
    button.setAttribute('aria-pressed', String(year === activeYear));
  }
}

function selectYear(year: number | null): void {
  activeYear = year;
  computeVisible();
  updateTimelineState();
  renderFilmstrip();
  if (!visibleIndices.length) {
    showEmptyState();
    return;
  }
  hideEmptyState();

  // The currently displayed photo may already belong to this year; only
  // update the numbering and active thumbnail in that case.
  if (visibleIndices.includes(currentIndex)) {
    const picture = detailsByDate.get(pictures[currentIndex].date);
    if (picture) renderText(picture, currentIndex);
    updateActiveThumb(currentIndex, true);
    return;
  }
  goTo(visibleIndices[0]);
}

function emptyTitleText(): string {
  if (activeYear === null) return ui('noWorks');
  const label = yearLabel(activeYear);
  return locale === 'zh' ? `${label}暂无作品` : `No works in ${label}`;
}

function showEmptyState(): void {
  changeToken++;
  currentIndex = -1;
  viewer?.clear();
  document.body.classList.add('is-empty');
  els.empty.hidden = false;
  els.emptyTitle.textContent = emptyTitleText();
  els.announcer.textContent = els.emptyTitle.textContent;
  document.title = t(site.title);
  els.osd.classList.remove('is-visible');
  clearBackdrop();
  activeBackdrop = -1;
  els.zoomPct.textContent = '—';
  els.workIndex.textContent = '00';
  els.workTotal.textContent = '00';
  for (const button of [els.zoomOut, els.zoomIn, els.fit, els.actual, els.prev, els.next]) {
    button.disabled = true;
  }
  chromeState.zoomed = false;
  cancelHide();
  if (chromeState.hidden) setChromeHidden(false);
}

function hideEmptyState(): void {
  document.body.classList.remove('is-empty');
  els.empty.hidden = true;
  els.prev.disabled = false;
  els.next.disabled = false;
}

function renderText(picture: Picture, index: number): void {
  const position = visiblePosition(index);
  const number = position >= 0 ? position + 1 : index + 1;
  const total = visibleIndices.length || pictures.length;
  els.workIndex.textContent = pad2(number);
  els.workTotal.textContent = pad2(total);

  const title = t(picture.title);
  const explanation = t(picture.explanation);
  els.workTitle.textContent = title;

  els.workDesc.hidden = !explanation;
  els.workDesc.textContent = explanation;

  const info: Array<[string, string]> = [
    [ui('date'), picture.date],
    [ui('credit'), picture.credit],
    [ui('authors'), (picture.authors || []).join(', ')],
  ];
  els.infoMeta.replaceChildren();
  for (const [label, value] of info) {
    if (!value) continue;
    const item = document.createElement('div');
    item.className = 'meta-item';
    const dt = document.createElement('dt');
    dt.textContent = `${label}${ui('colon')}`;
    const dd = document.createElement('dd');
    dd.textContent = value;
    item.append(dt, dd);
    els.infoMeta.append(item);
  }
  if (/^https?:\/\//i.test(picture.permalink)) {
    const item = document.createElement('div');
    item.className = 'meta-item';
    const dt = document.createElement('dt');
    dt.textContent = `${ui('source')}${ui('colon')}`;
    const dd = document.createElement('dd');
    const link = document.createElement('a');
    link.className = 'source-link';
    link.href = picture.permalink;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'NASA APOD';
    dd.append(link);
    item.append(dt, dd);
    els.infoMeta.append(item);
  }
  const disclaimer = ui('disclaimer');
  if (disclaimer) {
    const item = document.createElement('div');
    item.className = 'meta-item';
    const dt = document.createElement('dt');
    dt.textContent = `${ui('disclaimerLabel')}${ui('colon')}`;
    const dd = document.createElement('dd');
    dd.textContent = disclaimer;
    item.append(dt, dd);
    els.infoMeta.append(item);
  }
  els.infoMeta.hidden = els.infoMeta.childElementCount === 0;

  els.announcer.textContent =
    locale === 'zh' ? `第 ${number} 张，共 ${total} 张：${title}` : `${number} of ${total}: ${title}`;
}

function clearBackdrop(): void {
  if (backdropTimer) {
    window.clearTimeout(backdropTimer);
    backdropTimer = 0;
  }
  els.backdropA.classList.remove('is-active');
  els.backdropB.classList.remove('is-active');
}

function updateBackdrop(date: string, immediate = false): void {
  if (backdropTimer) {
    window.clearTimeout(backdropTimer);
    backdropTimer = 0;
  }
  const layers = [els.backdropA, els.backdropB];
  const next = activeBackdrop === 0 ? 1 : 0;
  const incoming = layers[next];
  const outgoing = activeBackdrop >= 0 ? layers[activeBackdrop] : null;

  incoming.style.transition = immediate ? 'none' : '';
  incoming.style.backgroundImage = `url("${thumbUrl(date)}")`;
  if (immediate) {
    void incoming.offsetWidth;
    incoming.style.transition = '';
  }
  incoming.classList.add('is-active');
  outgoing?.classList.remove('is-active');
  activeBackdrop = next;
}

/** The backdrop is only a preview while loading; hide it once the canvas is opaque. */
function scheduleBackdropHide(token: number): void {
  if (backdropTimer) window.clearTimeout(backdropTimer);
  backdropTimer = window.setTimeout(() => {
    backdropTimer = 0;
    if (token !== changeToken) return;
    clearBackdrop();
    activeBackdrop = -1;
  }, VIEWER_FADE_MS);
}

function updateActiveThumb(index: number, instant = false): void {
  const next = thumbButtons.get(index) ?? null;
  if (activeThumbElement && activeThumbElement !== next) {
    activeThumbElement.classList.remove('is-active');
    activeThumbElement.removeAttribute('aria-current');
  }
  activeThumbElement = next;
  if (!next) return;
  next.classList.add('is-active');
  next.setAttribute('aria-current', 'true');

  // Skip smooth scrolling across long distances so intermediate thumbnails
  // are not requested while the strip animates past them.
  const stripRect = els.filmstrip.getBoundingClientRect();
  const thumbRect = next.getBoundingClientRect();
  const distance = Math.abs(
    thumbRect.left + thumbRect.width / 2 - (stripRect.left + stripRect.width / 2),
  );
  const far = distance > stripRect.width * 1.5;
  next.scrollIntoView({
    behavior: instant || far ? 'auto' : 'smooth',
    inline: 'center',
    block: 'nearest',
  });
}

function renderFilmstrip(): void {
  for (const observer of thumbObservers) observer.disconnect();
  thumbObservers = [];
  thumbQueue = [];
  thumbButtons = new Map();
  activeThumbElement = null;
  els.filmstrip.replaceChildren();

  const supportsObserver = typeof IntersectionObserver === 'function';
  const states = new WeakMap<Element, ThumbLoadState>();
  let loadObserver: IntersectionObserver | null = null;
  let unloadObserver: IntersectionObserver | null = null;

  if (supportsObserver) {
    loadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const state = states.get(entry.target);
          if (!state) continue;
          if (entry.isIntersecting) {
            if (state.status === 'idle') {
              state.status = 'queued';
              thumbQueue.push(state);
              pumpThumbQueue();
            }
          } else if (state.status === 'queued') {
            const at = thumbQueue.indexOf(state);
            if (at >= 0) thumbQueue.splice(at, 1);
            state.status = 'idle';
          }
        }
      },
      { root: els.filmstrip, rootMargin: THUMB_LOAD_MARGIN },
    );

    unloadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) continue;
          const state = states.get(entry.target);
          if (!state || state.status !== 'loaded') continue;
          state.img.removeAttribute('src');
          state.status = 'idle';
        }
      },
      { root: els.filmstrip, rootMargin: THUMB_UNLOAD_MARGIN },
    );
    thumbObservers = [loadObserver, unloadObserver];
  }

  visibleIndices.forEach((index) => {
    const date = pictures[index].date;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumb';
    button.dataset.index = String(index);
    button.setAttribute('aria-label', `${ui('viewPrefix')}${date}`);
    button.title = date;

    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;

    const state: ThumbLoadState = {
      img,
      url: thumbUrl(date, true),
      status: 'idle',
    };

    if (supportsObserver) {
      states.set(button, state);
    } else {
      img.src = state.url;
      state.status = 'loaded';
    }

    button.append(img);
    button.addEventListener('click', () => goTo(index));
    els.filmstrip.append(button);
    thumbButtons.set(index, button);

    if (loadObserver && unloadObserver) {
      loadObserver.observe(button);
      unloadObserver.observe(button);
    }
  });

  const single = visibleIndices.length <= 1;
  els.sidenav.hidden = single;
  els.filmstripWrap.hidden = single;
}

function remember(index: number): void {
  if (!pictures[index]) return;
  try {
    sessionStorage.setItem(LAST_KEY, pictures[index].date);
  } catch {
    /* storage can be unavailable in private modes */
  }
}

function pickInitialIndex(): number {
  const hashIndex = indexFromHash();
  if (hashIndex >= 0 && visibleIndices.includes(hashIndex)) return hashIndex;
  if (visibleIndices.length <= 1) return visibleIndices[0] ?? 0;

  let last: string | null = null;
  try {
    last = sessionStorage.getItem(LAST_KEY);
  } catch {
    last = null;
  }
  const pool = visibleIndices.filter((i) => pictures[i].date !== last);
  const candidates = pool.length ? pool : visibleIndices;
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return candidates[random[0] % candidates.length];
}

function indexFromHash(): number {
  const match = location.hash.match(/^#\/(.+)$/);
  if (!match) return -1;
  let date = match[1];
  try {
    date = decodeURIComponent(date);
  } catch {
    date = match[1];
  }
  return pictures.findIndex((picture) => picture.date === date);
}

function writeHash(index: number, mode: 'push' | 'replace'): void {
  const hash = `#/${encodeURIComponent(pictures[index].date)}`;
  if (location.hash === hash) return;
  if (mode === 'push') history.pushState(null, '', hash);
  else history.replaceState(null, '', hash);
}

function preloadNeighbors(index: number): void {
  if (preloadScheduled || visibleIndices.length <= 2) return;
  preloadScheduled = true;
  const run = () => {
    if (currentIndex !== index) return;
    const position = visiblePosition(index);
    if (position < 0) return;
    const count = visibleIndices.length;
    for (const neighbour of [(position + 1) % count, (position - 1 + count) % count]) {
      const img = new Image();
      img.decoding = 'async';
      img.src = thumbUrl(pictures[visibleIndices[neighbour]].date, true);
    }
  };
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof idle === 'function') idle(run, { timeout: 3000 });
  else window.setTimeout(run, 1500);
}

function onPhotoShown(token: number): void {
  preloadNeighbors(currentIndex);
  if (document.body.classList.contains('is-ready')) return;

  // First reveal: wait until the thumbnail bitmap is ready too, so the interface
  // never appears over an empty frame while the original is still downloading.
  const thumb = new Image();
  thumb.decoding = 'async';
  const reveal = () => {
    if (token !== changeToken) return;
    document.body.classList.add('is-ready');
  };
  thumb.onload = reveal;
  thumb.onerror = reveal;
  thumb.src = thumbUrl(pictures[currentIndex].date, true);
  if (thumb.complete) reveal();
}

async function goTo(index: number, options: { push?: boolean; initial?: boolean } = {}): Promise<void> {
  if (!pictures.length || !viewer || !visibleIndices.length) return;
  const next = visibleIndices.includes(index) ? index : visibleIndices[0];
  if (!options.initial && next === currentIndex) return;

  const token = ++changeToken;
  currentIndex = next;
  const date = pictures[next].date;
  hideEmptyState();

  writeHash(next, options.initial || options.push === false ? 'replace' : 'push');
  remember(next);
  updateBackdrop(date, Boolean(options.initial));
  updateActiveThumb(next, Boolean(options.initial));
  els.osd.classList.remove('is-visible');

  if (!options.initial) els.titleblock.classList.add('is-switching');

  let picture: Picture;
  try {
    picture = await loadDetail(date);
  } catch (error) {
    console.error(error);
    if (token !== changeToken) return;
    els.titleblock.classList.remove('is-switching');
    if (options.initial) showError();
    return;
  }
  if (token !== changeToken) return;

  document.title = `${t(picture.title)} · ${t(site.title)}`;
  if (options.initial) {
    renderText(picture, next);
  } else {
    window.setTimeout(() => {
      if (token !== changeToken) return;
      renderText(picture, next);
      els.titleblock.classList.remove('is-switching');
    }, 180);
  }

  if (chromeState.hidden) setChromeHidden(false);
  if (chromeState.zoomed) scheduleHide();

  const currentViewer = viewer;
  currentViewer.open(picture, () => {
    if (token !== changeToken) return;
    els.osd.classList.add('is-visible');
    if (currentViewer.isReady()) scheduleBackdropHide(token);
    onPhotoShown(token);
  });
}

function step(delta: number): void {
  if (!visibleIndices.length) return;
  const position = visiblePosition(currentIndex);
  const base = position >= 0 ? position : 0;
  const count = visibleIndices.length;
  const next = ((base + delta) % count + count) % count;
  goTo(visibleIndices[next]);
}

/* ---------- chrome auto-hide ---------- */

function setChromeHidden(hidden: boolean): void {
  chromeState.hidden = hidden;
  document.body.classList.toggle('chrome-hidden', hidden);
  if (hidden) cancelHide();
}

function cancelHide(): void {
  if (chromeState.timer) {
    window.clearTimeout(chromeState.timer);
    chromeState.timer = 0;
  }
}

function scheduleHide(): void {
  cancelHide();
  if (chromeState.hidden || chromeState.pinned || !chromeState.zoomed) return;
  if (chromeState.focusHold) return;
  chromeState.timer = window.setTimeout(() => {
    chromeState.timer = 0;
    if (chromeState.zoomed && !chromeState.pinned && !chromeState.focusHold) {
      setChromeHidden(true);
    }
  }, HIDE_DELAY);
}

function holdChanged(): void {
  cancelHide();
  if (chromeState.focusHold) {
    if (chromeState.hidden) setChromeHidden(false);
  } else if (chromeState.zoomed && !chromeState.pinned) {
    scheduleHide();
  }
}

function setPinned(pinned: boolean): void {
  chromeState.pinned = pinned;
  if (pinned) {
    cancelHide();
    if (chromeState.hidden) setChromeHidden(false);
  } else if (chromeState.zoomed) {
    scheduleHide();
  }
}

/* ---------- zoom / controls ---------- */

function handleZoom(state: ZoomState): void {
  if (!viewer?.isReady()) return;
  const maxPercent = Math.round(state.max * 100);
  const percent = Math.min(maxPercent, Math.max(1, Math.round(state.zoom * 100)));
  els.zoomPct.textContent = `${percent}%`;
  els.zoomOut.disabled = state.atHome;
  els.fit.disabled = state.atHome;
  els.zoomIn.disabled = state.zoom >= state.max * 0.996;
  els.actual.disabled = state.zoom >= 0.994;

  if (state.atHome) {
    chromeState.zoomed = false;
    cancelHide();
    if (chromeState.hidden) setChromeHidden(false);
  } else {
    chromeState.zoomed = true;
    if (!chromeState.pinned && !chromeState.focusHold) scheduleHide();
  }
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    /* fullscreen requests can be rejected by the browser */
  }
}

function bindInteractions(): void {
  els.langEn.addEventListener('click', () => changeLocale('en', true));
  els.langZh.addEventListener('click', () => changeLocale('zh', true));
  window.addEventListener('languagechange', () => {
    if (!manualLocale) changeLocale(systemLocale(), false);
  });
  els.zoomIn.addEventListener('click', () => viewer?.zoomIn());
  els.zoomOut.addEventListener('click', () => viewer?.zoomOut());
  els.fit.addEventListener('click', () => viewer?.goHome());
  els.actual.addEventListener('click', () => viewer?.actualSize());
  els.prev.addEventListener('click', () => step(-1));
  els.next.addEventListener('click', () => step(1));
  els.emptyReset.addEventListener('click', () => selectYear(null));

  // Any pointer movement wakes the overlay; while zoomed it re-arms the idle timer.
  window.addEventListener(
    'pointermove',
    () => {
      if (chromeState.hidden) setChromeHidden(false);
      if (chromeState.zoomed && !chromeState.pinned) scheduleHide();
    },
    { passive: true },
  );

  window.addEventListener(
    'pointerdown',
    (event) => {
      if (chromeState.hidden) setChromeHidden(false);
      if (event.pointerType !== 'mouse' && chromeState.zoomed && !chromeState.pinned) scheduleHide();
    },
    { passive: true },
  );

  // Keyboard focus holds the overlay open; mouse clicks (which leave :focus without
  // :focus-visible) do not, so the chrome can still fade after the pointer rests.
  document.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.controls, .filmstrip, .sidenav, .timeline, .empty')) return;
    if (!target.matches(':focus-visible')) return;
    chromeState.focusHold = true;
    holdChanged();
  });
  document.addEventListener('focusout', () => {
    if (!chromeState.focusHold) return;
    chromeState.focusHold = false;
    holdChanged();
  });

  // Keyboard shortcuts. Capture phase keeps things predictable even when a button has focus.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      let handled = true;
      switch (event.key) {
        case 'ArrowRight':
          step(1);
          break;
        case 'ArrowLeft':
          step(-1);
          break;
        case '+':
        case '=':
          viewer?.zoomIn();
          break;
        case '-':
        case '_':
          viewer?.zoomOut();
          break;
        case '0':
          viewer?.goHome();
          break;
        case '1':
          viewer?.actualSize();
          break;
        case 'f':
        case 'F':
          if (typeof document.documentElement.requestFullscreen === 'function') void toggleFullscreen();
          break;
        case 'i':
        case 'I':
          setPinned(!chromeState.pinned);
          break;
        case 'Escape':
          if (chromeState.hidden) {
            setChromeHidden(false);
            handled = false;
          } else {
            handled = false;
          }
          break;
        default:
          handled = false;
      }
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  // Swipe between photos on touch screens when viewing the whole image.
  let touchPointers = 0;
  let swipe: { id: number; x: number; y: number; t: number; wakeOnly: boolean } | null = null;

  els.osd.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'touch') return;
      touchPointers++;
      if (touchPointers === 1) {
        swipe = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          t: performance.now(),
          wakeOnly: chromeState.hidden,
        };
      } else {
        swipe = null;
      }
    },
    true,
  );

  els.osd.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType !== 'touch') return;
      touchPointers = Math.max(0, touchPointers - 1);
      const current = swipe;
      swipe = null;
      if (!current || current.id !== event.pointerId) return;
      if (current.wakeOnly || chromeState.hidden || viewer?.isZoomed()) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      const elapsed = performance.now() - current.t;
      if (elapsed < 700 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        step(dx < 0 ? 1 : -1);
      }
    },
    true,
  );

  els.osd.addEventListener(
    'pointercancel',
    (event) => {
      if (event.pointerType !== 'touch') return;
      touchPointers = Math.max(0, touchPointers - 1);
      swipe = null;
    },
    true,
  );

  const syncFromLocation = () => {
    const index = indexFromHash();
    if (index < 0) return;
    // A shared link always wins: align the timeline with the linked picture.
    const pictureYear = yearOf(pictures[index]);
    const linkedYear = yearInTimeline(pictureYear) ? pictureYear : null;
    if (linkedYear !== activeYear) {
      activeYear = linkedYear;
      computeVisible();
      updateTimelineState();
      renderFilmstrip();
      hideEmptyState();
    }
    if (index !== currentIndex) goTo(index, { push: false });
  };
  window.addEventListener('popstate', syncFromLocation);
  window.addEventListener('hashchange', syncFromLocation);
}

/* ---------- error state ---------- */

function showError(): void {
  els.fatal.hidden = false;
}

async function init(): Promise<void> {
  baseUrl = new URL('./', document.baseURI);
  const response = await fetch(new URL('manifest.json', baseUrl).href, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`manifest.json HTTP ${response.status}`);
  const manifest = (await response.json()) as GalleryManifest;
  pictures = (Array.isArray(manifest.pictures) ? manifest.pictures : []).filter(
    (item): item is PictureIndex => Boolean(item && typeof item.date === 'string' && item.date),
  );
  if (!pictures.length) throw new Error('作品清单为空');
  if (manifest.site) site = { ...site, ...manifest.site };

  els.brandTitle.textContent = t(site.title);

  const hashIndex = indexFromHash();
  const linkedYear = hashIndex >= 0 ? yearOf(pictures[hashIndex]) : null;
  activeYear = yearInTimeline(linkedYear) ? linkedYear : null;
  computeVisible();
  renderTimeline();
  renderFilmstrip();
  els.workTotal.textContent = pad2(visibleIndices.length || pictures.length);
  bindInteractions();
  viewer = new PhotoViewer(els.osd, handleZoom);
  if (visibleIndices.length) await goTo(pickInitialIndex(), { initial: true });
  else showEmptyState();
}

init().catch((error) => {
  console.error(error);
  showError();
});
