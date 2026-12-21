import OpenSeadragon from 'openseadragon';
import type { Picture } from './types';

export interface ZoomState {
  zoom: number;
  home: number;
  max: number;
  atHome: boolean;
}

type ZoomListener = (state: ZoomState) => void;

/** Zoom percentages are relative to native pixels; allow up to 2x native (200%). */
const MAX_ZOOM_PIXEL_RATIO = 2;

/**
 * Thin wrapper around OpenSeadragon: one reusable viewer that opens each
 * picture's remote original image URL directly as a plain image source.
 */
export class PhotoViewer {
  private readonly viewer: OpenSeadragon.Viewer;
  private readonly onZoom: ZoomListener;
  private readonly reducedMotion: boolean;

  private token = 0;
  private ready = false;
  private atHome = true;
  private resizeTimer = 0;

  constructor(element: HTMLElement, onZoom: ZoomListener) {
    this.onZoom = onZoom;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const gesture = {
      clickToZoom: false,
      dblClickToZoom: false,
      pinchToZoom: true,
      zoomToRefPoint: true,
      flickEnabled: true,
      flickMomentum: 0.12,
      dragToPan: true,
      pinchRotate: false,
    };

    this.viewer = OpenSeadragon({
      element,
      prefix: 'osd',
      showNavigationControl: false,
      showNavigator: false,
      showSequenceControl: false,
      showHomeControl: false,
      showFullPageControl: false,
      showZoomControl: false,
      showRotationControl: false,
      showFlipControl: false,
      showReferenceStrip: false,
      keyboardNavEnabled: false,
      mouseNavEnabled: true,
      animationTime: this.reducedMotion ? 0.001 : 0.8,
      springStiffness: 8,
      maxSpringStiffness: 14,
      minZoomImageRatio: 1,
      maxZoomPixelRatio: MAX_ZOOM_PIXEL_RATIO,
      visibilityRatio: 1,
      constrainDuringPan: true,
      wrapHorizontal: false,
      wrapVertical: false,
      zoomPerScroll: 1.18,
      zoomPerClick: 2,
      zoomPerSecond: 1.1,
      blendTime: 0,
      autoResize: true,
      preserveImageSizeOnResize: false,
      immediateRender: true,
      imageLoaderLimit: 8,
      timeout: 90000,
      drawer: 'canvas',
      gestureSettingsMouse: gesture,
      gestureSettingsTouch: { ...gesture },
      gestureSettingsPen: { ...gesture, flickEnabled: false },
    } as OpenSeadragon.Options);

    this.viewer.addHandler('zoom', () => this.emit());
    this.viewer.addHandler('animation-finish', () => this.emit());
    this.viewer.addHandler('resize', () => this.handleResize());

    // Double click / double tap: zoom to that point, or return to fit when zoomed.
    this.viewer.addHandler('canvas-double-click', (event: unknown) => {
      const e = event as { preventDefaultAction: boolean; position: OpenSeadragon.Point };
      e.preventDefaultAction = true;
      if (!this.ready) return;
      const viewport = this.viewer.viewport;
      if (!this.atHome) {
        viewport.goHome();
      } else {
        viewport.zoomBy(2, viewport.pointFromPixel(e.position, true));
      }
    });
  }

  open(picture: Picture, onReady: () => void): void {
    const token = ++this.token;
    this.ready = false;
    this.atHome = true;
    const url = picture.url;

    this.viewer.addOnceHandler('open', () => {
      if (token !== this.token) return;
      // Let the canvas paint at least one frame before the viewer fades in.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (token !== this.token) return;
          this.ready = true;
          this.viewer.viewport.goHome(true);
          this.emit();
          onReady();
        });
      });
    });

    this.viewer.addOnceHandler('open-failed', (event) => {
      if (token !== this.token) return;
      console.error('作品加载失败：', event);
      onReady();
    });

    try {
      this.viewer.open({ tileSource: { type: 'image', url, buildPyramid: false } });
    } catch (error) {
      console.error('无法打开作品：', error);
    }
  }

  isReady(): boolean {
    return this.ready;
  }

  /** Drop the current image and cancel any pending open callbacks. */
  clear(): void {
    this.token++;
    this.ready = false;
    this.atHome = true;
    this.viewer.close();
  }

  isZoomed(): boolean {
    return this.ready && !this.atHome;
  }

  zoomIn(): void {
    if (!this.ready) return;
    this.viewer.viewport.zoomBy(1.35);
  }

  zoomOut(): void {
    if (!this.ready) return;
    this.viewer.viewport.zoomBy(1 / 1.35);
  }

  goHome(): void {
    if (!this.ready) return;
    this.viewer.viewport.goHome();
  }

  actualSize(): void {
    if (!this.ready) return;
    // Jump to the true 1:1 native-pixel zoom, not to the 200% limit.
    this.viewer.viewport.zoomTo(this.nativeZoom());
  }

  /** Zoom at which one image pixel maps to one screen pixel (never below fit). */
  private nativeZoom(): number {
    const viewport = this.viewer.viewport;
    return Math.max(viewport.getMaxZoom() / MAX_ZOOM_PIXEL_RATIO, viewport.getHomeZoom());
  }

  private emit(): void {
    if (!this.ready || !this.viewer.viewport) return;
    const viewport = this.viewer.viewport;
    const zoom = viewport.getZoom(true);
    const home = viewport.getHomeZoom();
    // 1 means one image pixel per screen pixel; fit view is usually 0.15–0.35.
    const native = this.nativeZoom();
    const tolerance = Math.max(home * 0.012, 0.0004);
    this.atHome = zoom <= home + tolerance;
    this.onZoom({
      zoom: Math.min(MAX_ZOOM_PIXEL_RATIO, zoom / native),
      home: Math.min(1, home / native),
      max: MAX_ZOOM_PIXEL_RATIO,
      atHome: this.atHome,
    });
  }

  private handleResize(): void {
    if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
    const wasAtHome = this.atHome;
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = 0;
      if (!this.ready) return;
      if (wasAtHome || this.atHome) {
        this.viewer.viewport.goHome(true);
      }
      this.emit();
    }, 120);
  }
}
