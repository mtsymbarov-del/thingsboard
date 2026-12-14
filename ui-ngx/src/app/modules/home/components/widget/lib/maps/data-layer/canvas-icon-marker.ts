// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
import L from 'leaflet';
import { FormattedData } from '@shared/models/widget.models';
import { TbMapDatasource } from '@shared/models/widget/maps/map.models';

export interface TbCanvasIconMarkerOptions extends L.CircleMarkerOptions {
  icon: L.Icon | L.DivIcon;
  tbMarkerData?: FormattedData<TbMapDatasource>;
}

interface CanvasMarkerImage {
  image: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
  sprites: Map<string, CanvasMarkerSprite>;
  pending: Set<CanvasMarkerSprite>;
}

interface CanvasMarkerSprite {
  imageEntry: CanvasMarkerImage;
  width: number;
  height: number;
  ratio: number;
  source: HTMLCanvasElement | ImageBitmap | null;
  failed: boolean;
  waiting: Set<TbCanvasIconMarker>;
}

const CANVAS_MARKER_IMAGE_CACHE_SIZE = 256;

const SVG_BASE64_DATA_URI_PREFIX = 'data:image/svg+xml;base64,';

const SVG_UTF8_DATA_URI_PREFIX = 'data:image/svg+xml;charset=utf-8,';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';

const canvasMarkerImages = new Map<string, CanvasMarkerImage>();

let activeCanvasRenderers = 0;

const svgAttribute = (tag: string, name: string): string | null => {
  const match = new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag);
  return match ? match[1] : null;
};

const isAbsoluteSvgLength = (value: string | null): boolean => !!value && /^\s*[\d.]+(px)?\s*$/i.test(value);

const normalizeSvgRoot = (svg: string): string => {
  const match = /<svg\b[^>]*>/i.exec(svg);
  if (!match) {
    return svg;
  }
  let tag = match[0];
  if (svgAttribute(tag, 'xmlns') === null) {
    tag = tag.replace(/^<svg\b/i, `<svg xmlns="${SVG_NAMESPACE}"`);
  }
  if (svgAttribute(tag, 'xmlns:xlink') === null && svg.includes('xlink:')) {
    tag = tag.replace(/^<svg\b/i, `<svg xmlns:xlink="${XLINK_NAMESPACE}"`);
  }
  if (!isAbsoluteSvgLength(svgAttribute(tag, 'width')) || !isAbsoluteSvgLength(svgAttribute(tag, 'height'))) {
    const viewBox = (svgAttribute(tag, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
    if (viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
      tag = tag.replace(/\s(width|height)\s*=\s*["'][^"']*["']/gi, '')
        .replace(/^<svg\b/i, `<svg width="${viewBox[2]}" height="${viewBox[3]}"`);
    }
  }
  if (tag === match[0]) {
    return svg;
  }
  return svg.substring(0, match.index) + tag + svg.substring(match.index + match[0].length);
};

const svgMarkupImageSrc = (svg: string): string => SVG_UTF8_DATA_URI_PREFIX + encodeURIComponent(normalizeSvgRoot(svg.trim()));

const urlImageSrc = (url: string): string => {
  if (!url.startsWith(SVG_BASE64_DATA_URI_PREFIX)) {
    return url;
  }
  let svg: string;
  try {
    svg = atob(url.substring(SVG_BASE64_DATA_URI_PREFIX.length));
  } catch {
    return url;
  }
  const normalized = normalizeSvgRoot(svg);
  if (normalized === svg) {
    return url;
  }
  try {
    return SVG_BASE64_DATA_URI_PREFIX + btoa(normalized);
  } catch {
    return url;
  }
};

const isSvgMarkup = (html: unknown): html is string => typeof html === 'string' && /^\s*<svg[\s>]/i.test(html);

const settleImage = (entry: CanvasMarkerImage, loaded: boolean) => {
  entry.loaded = loaded;
  entry.failed = !loaded;
  const pending = Array.from(entry.pending);
  entry.pending.clear();
  pending.forEach(sprite => {
    if (loaded) {
      rasterizeSprite(sprite);
    } else {
      sprite.failed = true;
    }
    const waiting = Array.from(sprite.waiting);
    sprite.waiting.clear();
    if (sprite.source) {
      waiting.forEach(marker => marker.spriteReady(sprite));
    }
  });
};

const canvasMarkerImage = (key: string, src: () => string): CanvasMarkerImage => {
  const cached = canvasMarkerImages.get(key);
  if (cached) {
    canvasMarkerImages.delete(key);
    canvasMarkerImages.set(key, cached);
    return cached;
  }
  const image = new Image();
  const entry: CanvasMarkerImage = {image, loaded: false, failed: false, sprites: new Map(), pending: new Set()};
  image.onload = () => settleImage(entry, true);
  image.onerror = () => settleImage(entry, false);
  image.src = src();
  canvasMarkerImages.set(key, entry);
  if (canvasMarkerImages.size > CANVAS_MARKER_IMAGE_CACHE_SIZE) {
    canvasMarkerImages.delete(canvasMarkerImages.keys().next().value);
  }
  return entry;
};

const canvasPixelRatio = (): number => L.Browser.retina ? 2 : 1;

const rasterizeSprite = (sprite: CanvasMarkerSprite) => {
  if (sprite.source || sprite.failed) {
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sprite.width * sprite.ratio));
  canvas.height = Math.max(1, Math.round(sprite.height * sprite.ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    sprite.failed = true;
    return;
  }
  ctx.imageSmoothingQuality = 'high';
  try {
    ctx.drawImage(sprite.imageEntry.image, 0, 0, canvas.width, canvas.height);
  } catch {
    sprite.failed = true;
    return;
  }
  sprite.source = canvas;
  if (typeof createImageBitmap === 'function') {
    createImageBitmap(canvas).then(
      (bitmap) => {
        sprite.source = bitmap;
      },
      () => {}
    );
  }
};

const ensureSprite = (sprite: CanvasMarkerSprite): boolean => {
  if (sprite.source) {
    return true;
  }
  const entry = sprite.imageEntry;
  if (sprite.failed || entry.failed) {
    return false;
  }
  if (!entry.loaded && entry.image.complete && entry.image.naturalWidth > 0) {
    entry.loaded = true;
  }
  if (entry.loaded) {
    rasterizeSprite(sprite);
    return !!sprite.source;
  }
  entry.pending.add(sprite);
  return false;
};

const canvasMarkerSprite = (icon: L.Icon | L.DivIcon, size: L.Point): CanvasMarkerSprite | null => {
  if (!(size.x > 0) || !(size.y > 0)) {
    return null;
  }
  let entry: CanvasMarkerImage;
  if (icon instanceof L.DivIcon) {
    const html = icon.options.html;
    if (!isSvgMarkup(html)) {
      return null;
    }
    entry = canvasMarkerImage(html, () => svgMarkupImageSrc(html));
  } else {
    const url = (icon.options as L.IconOptions).iconUrl;
    if (!url) {
      return null;
    }
    entry = canvasMarkerImage(url, () => urlImageSrc(url));
  }
  const ratio = canvasPixelRatio();
  const spriteKey = `${size.x}|${size.y}|${ratio}`;
  let sprite = entry.sprites.get(spriteKey);
  if (!sprite) {
    sprite = {imageEntry: entry, width: size.x, height: size.y, ratio, source: null, failed: false, waiting: new Set()};
    entry.sprites.set(spriteKey, sprite);
  }
  return sprite;
};

const toPoint = (value: L.PointExpression | undefined, fallback: L.Point): L.Point =>
  value ? L.point(value) : fallback;

interface CanvasDrawOrder {
  layer: TbCanvasIconMarker;
  prev: CanvasDrawOrder;
  next: CanvasDrawOrder;
}

export class TbCanvasIconMarker extends L.CircleMarker {

  declare options: TbCanvasIconMarkerOptions;
  declare _map: L.Map;
  declare _latlng: L.LatLng;
  declare _point: L.Point;
  declare _pxBounds: L.Bounds;
  declare _renderer: TbMarkersCanvasRenderer;
  declare _order: CanvasDrawOrder;

  public drawIndex = 0;
  public gridRange: number[] = null;

  private sprite: CanvasMarkerSprite = null;
  private drawnSprite: CanvasMarkerSprite = null;
  private boundsY: number = null;
  private iconSize: L.Point;
  private iconAnchor: L.Point;

  constructor(latlng: L.LatLngExpression, options: TbCanvasIconMarkerOptions) {
    super(latlng, options);
    this.applyIcon(options.icon);
  }

  public setIcon(icon: L.Icon | L.DivIcon): this {
    const prevSprite = this.sprite;
    const prevSize = this.iconSize;
    const prevAnchor = this.iconAnchor;
    this.options.icon = icon;
    this.applyIcon(icon);
    if (!prevSize.equals(this.iconSize)) {
      this.drawnSprite = null;
    }
    if (this._map && this._renderer) {
      if (!prevSize.equals(this.iconSize) || !prevAnchor.equals(this.iconAnchor)) {
        this.redraw();
      } else if (prevSprite !== this.sprite) {
        this._renderer._requestRedraw(this);
      }
    }
    return this;
  }

  public getIcon(): L.Icon | L.DivIcon {
    return this.options.icon;
  }

  public onRemove(map: L.Map): this {
    this.sprite?.waiting.delete(this);
    return super.onRemove(map);
  }

  public spriteReady(sprite: CanvasMarkerSprite) {
    if (sprite === this.sprite && this._map && this._renderer) {
      this._renderer._requestRedraw(this);
    }
  }

  public drawOn(ctx: CanvasRenderingContext2D) {
    const sprite = this.sprite;
    if (!sprite || !this._pxBounds || this._empty()) {
      return;
    }
    let source: HTMLCanvasElement | ImageBitmap;
    if (ensureSprite(sprite)) {
      this.drawnSprite = sprite;
      source = sprite.source;
    } else if (sprite.failed || sprite.imageEntry.failed) {
      this.drawnSprite = null;
      return;
    } else {
      sprite.waiting.add(this);
      source = this.drawnSprite?.source;
      if (!source) {
        return;
      }
    }
    const min = this._pxBounds.min;
    ctx.drawImage(source, min.x, min.y, this.iconSize.x, this.iconSize.y);
  }

  _project() {
    this._point = this._map.latLngToLayerPoint(this._latlng).round();
    this._updateBounds();
  }

  _updateBounds() {
    const yChanged = this.boundsY !== this._point.y;
    this.boundsY = this._point.y;
    const min = this._point.subtract(this.iconAnchor).round();
    this._pxBounds = L.bounds(min, min.add(this.iconSize));
    this._renderer?.layerBoundsChanged(this, yChanged);
  }

  _empty(): boolean {
    return !this._renderer._bounds || !this._renderer._bounds.intersects(this._pxBounds);
  }

  _updatePath() {
    if (this._renderer._drawing) {
      this.drawOn(this._renderer._ctx);
    }
  }

  _containsPoint(p: L.Point): boolean {
    return this.iconSize.x > 0 && this.iconSize.y > 0 && !!this._pxBounds && this._pxBounds.contains(p);
  }

  _getPopupAnchor(): L.PointExpression {
    return this.options.icon.options.popupAnchor || [0, 0];
  }

  _getTooltipAnchor(): L.PointExpression {
    return this.options.icon.options.tooltipAnchor || [0, 0];
  }

  private applyIcon(icon: L.Icon | L.DivIcon) {
    const iconOptions = icon.options;
    this.iconSize = toPoint(iconOptions.iconSize, L.point(0, 0));
    this.iconAnchor = toPoint(iconOptions.iconAnchor, this.iconSize.divideBy(2));
    const sprite = canvasMarkerSprite(icon, this.iconSize);
    if (sprite !== this.sprite) {
      this.sprite?.waiting.delete(this);
      this.sprite = sprite;
    }
  }
}

const GRID_CELL_SIZE = 128;

const GRID_ROW_STRIDE = 1048576;

const MAX_DIRTY_RECTS = 64;

const FULL_REDRAW_AREA_RATIO = 0.5;

const gridKey = (cx: number, cy: number): number => cx * GRID_ROW_STRIDE + cy;

const gridRange = (bounds: L.Bounds): number[] => [
  Math.floor(bounds.min.x / GRID_CELL_SIZE),
  Math.floor(bounds.min.y / GRID_CELL_SIZE),
  Math.floor(bounds.max.x / GRID_CELL_SIZE),
  Math.floor(bounds.max.y / GRID_CELL_SIZE)
];

const sameRange = (a: number[], b: number[]): boolean =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

const boundsArea = (bounds: L.Bounds): number => {
  const size = bounds.getSize();
  return size.x * size.y;
};

const drawOrderY = (order: CanvasDrawOrder): number => order.layer._point?.y ?? 0;

export class TbMarkersCanvasRenderer extends L.Canvas {

  declare _map: L.Map;
  declare _container: HTMLCanvasElement;
  declare _ctx: CanvasRenderingContext2D;
  declare _bounds: L.Bounds;
  declare _zoom: number;
  declare _update: () => void;
  declare _drawing: boolean;
  declare _drawFirst: CanvasDrawOrder;
  declare _drawLast: CanvasDrawOrder;
  declare _layers: {[id: number]: TbCanvasIconMarker};
  declare _hoveredLayer: TbCanvasIconMarker;
  declare _mouseHoverThrottled: boolean;
  declare _postponeUpdatePaths: boolean;
  declare _redrawRequest: number;
  declare _requestRedraw: (layer: TbCanvasIconMarker) => void;
  declare _fireEvent: (layers: L.Layer[] | false, e: Event, type?: string) => void;
  declare _handleMouseOut: (e: Event) => void;

  private dirtyRects: L.Bounds[] = [];
  private dirtyUnion: L.Bounds = null;
  private fullRedraw = false;
  private orderDirty = false;
  private grid = new Map<number, Set<TbCanvasIconMarker>>();
  private gridValid = false;
  private geometryVersion = 0;
  private pointerTestVersion = -1;
  private pointerTestPoint: L.Point = null;
  private pointerActive = false;
  private pointerContainer: HTMLElement = null;
  private lastPointer: PointerEvent = null;
  private lastPointerContainerPoint: L.Point = null;

  private readonly onPointer = (e: PointerEvent) => {
    this.lastPointer = e;
    this.lastPointerContainerPoint = this._map ? this._map.mouseEventToContainerPoint(e) : null;
    this.updatePointerTarget();
  };

  private readonly onClickCapture = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!this._map || !this._container || !this.pointerActive || target === this._container ||
      !(target instanceof Node) || !target.contains(this._container)) {
      return;
    }
    if (this.hitLayer(this._map.mouseEventToLayerPoint(e))) {
      L.DomEvent.stopPropagation(e);
      this._onClick(e);
    }
  };

  private readonly onPointerLeave = (e: PointerEvent) => {
    this.lastPointer = null;
    this.lastPointerContainerPoint = null;
    this.pointerTestPoint = null;
    if (this._container && e.pointerType === 'mouse') {
      this.setPointerActive(false, e);
    }
  };

  public onAdd(map: L.Map): this {
    activeCanvasRenderers++;
    super.onAdd(map);
    this._container.style.pointerEvents = 'none';
    this.pointerActive = false;
    this.pointerContainer = map.getContainer();
    this.pointerContainer.addEventListener('pointermove', this.onPointer, {passive: true});
    this.pointerContainer.addEventListener('pointerdown', this.onPointer, {capture: true, passive: true});
    this.pointerContainer.addEventListener('pointerleave', this.onPointerLeave, {passive: true});
    this.pointerContainer.addEventListener('click', this.onClickCapture, {capture: true});
    return this;
  }

  public onRemove(map: L.Map): this {
    if (this.pointerContainer) {
      this.pointerContainer.removeEventListener('pointermove', this.onPointer);
      this.pointerContainer.removeEventListener('pointerdown', this.onPointer, {capture: true});
      this.pointerContainer.removeEventListener('pointerleave', this.onPointerLeave);
      this.pointerContainer.removeEventListener('click', this.onClickCapture, {capture: true});
      this.pointerContainer = null;
    }
    this.lastPointer = null;
    this.lastPointerContainerPoint = null;
    this.pointerTestPoint = null;
    this.resetDirty();
    this.invalidateGrid();
    activeCanvasRenderers = Math.max(0, activeCanvasRenderers - 1);
    if (!activeCanvasRenderers) {
      canvasMarkerImages.clear();
    }
    return super.onRemove(map);
  }

  public getEvents(): {[name: string]: L.LeafletEventHandlerFn} {
    const events = (L.Canvas.prototype as any).getEvents.call(this);
    events.move = this.onMapMove;
    return events;
  }

  public layerBoundsChanged(layer: TbCanvasIconMarker, yChanged: boolean) {
    this.geometryVersion++;
    if (yChanged && !this.orderDirty && layer._order) {
      const order = layer._order;
      const y = layer._point.y;
      if ((order.prev && drawOrderY(order.prev) > y) || (order.next && y > drawOrderY(order.next))) {
        this.orderDirty = true;
      }
    }
    if (this.gridValid && this._layers[L.Util.stamp(layer)] === layer) {
      this.updateGridCells(layer);
    }
  }

  public hitLayer(point: L.Point): TbCanvasIconMarker | null {
    this.ensureOrder();
    this.ensureGrid();
    const cell = this.grid.get(gridKey(Math.floor(point.x / GRID_CELL_SIZE), Math.floor(point.y / GRID_CELL_SIZE)));
    let result: TbCanvasIconMarker = null;
    cell?.forEach(layer => {
      if (layer.options.interactive && layer._containsPoint(point) && (!result || layer.drawIndex > result.drawIndex)) {
        result = layer;
      }
    });
    return result;
  }

  _initPath(layer: TbCanvasIconMarker) {
    (L.Canvas.prototype as any)._initPath.call(this, layer);
    const prev = layer._order.prev;
    layer.drawIndex = prev ? prev.layer.drawIndex + 1 : 0;
    layer.gridRange = null;
  }

  _addPath(layer: TbCanvasIconMarker) {
    const prev = layer._order?.prev;
    if (!this.orderDirty && prev && layer._point && drawOrderY(prev) > layer._point.y) {
      this.orderDirty = true;
    }
    (L.Canvas.prototype as any)._addPath.call(this, layer);
  }

  _removePath(layer: TbCanvasIconMarker) {
    this.removeFromGrid(layer);
    this.geometryVersion++;
    (L.Canvas.prototype as any)._removePath.call(this, layer);
  }

  _onZoomEnd() {
    this.invalidateGrid();
    this.orderDirty = true;
    (L.Canvas.prototype as any)._onZoomEnd.call(this);
  }

  _reset() {
    this.invalidateGrid();
    this.orderDirty = true;
    (L.Canvas.prototype as any)._reset.call(this);
  }

  _updatePaths() {
    if (this._postponeUpdatePaths) {
      return;
    }
    this.fullRedraw = true;
    this._redraw();
  }

  _extendRedrawBounds(layer: TbCanvasIconMarker) {
    const bounds = layer._pxBounds;
    if (!bounds || this.fullRedraw) {
      return;
    }
    const rect = L.bounds(bounds.min.subtract([1, 1]).floor(), bounds.max.add([1, 1]).ceil());
    if (this.dirtyRects.length < MAX_DIRTY_RECTS + 1) {
      this.dirtyRects.push(rect);
    }
    this.dirtyUnion = this.dirtyUnion ? this.dirtyUnion.extend(rect.min).extend(rect.max) : L.bounds(rect.min, rect.max);
  }

  _redraw() {
    if (this._redrawRequest) {
      L.Util.cancelAnimFrame(this._redrawRequest);
      this._redrawRequest = null;
    }
    if (!this._ctx || !this._map) {
      this.resetDirty();
      return;
    }
    if (this.fullRedraw) {
      this.redrawAll();
    } else if (this.dirtyRects.length) {
      if (this.dirtyRects.length <= MAX_DIRTY_RECTS) {
        this.dirtyRects.forEach(rect => this.redrawRect(rect));
      } else if (this._bounds && boundsArea(this.dirtyUnion) > boundsArea(this._bounds) * FULL_REDRAW_AREA_RATIO) {
        this.redrawAll();
      } else {
        this.redrawRect(this.dirtyUnion);
      }
    }
    this.resetDirty();
    this.retestPointer();
  }

  _draw() {
    this.ensureOrder();
    const ctx = this._ctx;
    this._drawing = true;
    for (let order = this._drawFirst; order; order = order.next) {
      order.layer.drawOn(ctx);
    }
    this._drawing = false;
  }

  _onClick(e: MouseEvent) {
    const map = this._map;
    const layer = this.hitLayer(map.mouseEventToLayerPoint(e));
    const isClick = e.type === 'click' || e.type === 'preclick';
    const clicked = layer && (!isClick || !(map as any)._draggableMoved(layer)) ? layer : null;
    this._fireEvent(clicked ? [clicked] : false, e);
  }

  _handleMouseHover(e: MouseEvent, point: L.Point) {
    if (this._mouseHoverThrottled) {
      return;
    }
    const candidate = this.hitLayer(point);
    if (candidate !== this._hoveredLayer) {
      this._handleMouseOut(e);
      if (candidate) {
        L.DomUtil.addClass(this._container, 'leaflet-interactive');
        this._fireEvent([candidate], e, 'mouseover');
        this._hoveredLayer = candidate;
      }
    }
    this._fireEvent(this._hoveredLayer ? [this._hoveredLayer] : false, e);
    this._mouseHoverThrottled = true;
    setTimeout(() => {
      this._mouseHoverThrottled = false;
    }, 32);
  }

  private onMapMove() {
    const map = this._map;
    if (!map || !this._bounds || (map as any)._animatingZoom || map.getZoom() !== this._zoom) {
      return;
    }
    const min = map.containerPointToLayerPoint([0, 0]);
    if (!this._bounds.contains(L.bounds(min, min.add(map.getSize())))) {
      this._update();
    }
  }

  private resetDirty() {
    this.dirtyRects = [];
    this.dirtyUnion = null;
    this.fullRedraw = false;
  }

  private redrawAll() {
    const ctx = this._ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._container.width, this._container.height);
    ctx.restore();
    this._draw();
  }

  private redrawRect(rect: L.Bounds) {
    if (!this._bounds || !this._bounds.intersects(rect)) {
      return;
    }
    const ctx = this._ctx;
    const size = rect.getSize();
    ctx.clearRect(rect.min.x, rect.min.y, size.x, size.y);
    const layers = this.layersIn(rect);
    if (!layers.length) {
      return;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.min.x, rect.min.y, size.x, size.y);
    ctx.clip();
    this._drawing = true;
    layers.forEach(layer => layer.drawOn(ctx));
    this._drawing = false;
    ctx.restore();
  }

  private layersIn(rect: L.Bounds): TbCanvasIconMarker[] {
    this.ensureOrder();
    this.ensureGrid();
    const range = gridRange(rect);
    const found = new Set<TbCanvasIconMarker>();
    for (let cx = range[0]; cx <= range[2]; cx++) {
      for (let cy = range[1]; cy <= range[3]; cy++) {
        this.grid.get(gridKey(cx, cy))?.forEach(layer => {
          if (layer._pxBounds.intersects(rect)) {
            found.add(layer);
          }
        });
      }
    }
    return Array.from(found).sort((a, b) => a.drawIndex - b.drawIndex);
  }

  private ensureOrder() {
    if (!this.orderDirty) {
      return;
    }
    this.orderDirty = false;
    const orders: CanvasDrawOrder[] = [];
    let sorted = true;
    for (let order = this._drawFirst; order; order = order.next) {
      if (orders.length && drawOrderY(orders[orders.length - 1]) > drawOrderY(order)) {
        sorted = false;
      }
      orders.push(order);
    }
    if (!sorted) {
      orders.sort((a, b) => drawOrderY(a) - drawOrderY(b));
      orders.forEach((order, index) => {
        order.prev = orders[index - 1] ?? null;
        order.next = orders[index + 1] ?? null;
      });
      this._drawFirst = orders[0] ?? null;
      this._drawLast = orders[orders.length - 1] ?? null;
      this.geometryVersion++;
    }
    orders.forEach((order, index) => {
      order.layer.drawIndex = index;
    });
  }

  private invalidateGrid() {
    this.gridValid = false;
    this.grid.clear();
  }

  private ensureGrid() {
    if (this.gridValid) {
      return;
    }
    this.grid.clear();
    for (const id of Object.keys(this._layers)) {
      const layer = this._layers[id];
      layer.gridRange = null;
      this.addToGrid(layer);
    }
    this.gridValid = true;
  }

  private updateGridCells(layer: TbCanvasIconMarker) {
    if (layer.gridRange && layer._pxBounds && sameRange(layer.gridRange, gridRange(layer._pxBounds))) {
      return;
    }
    this.removeFromGrid(layer);
    this.addToGrid(layer);
  }

  private addToGrid(layer: TbCanvasIconMarker) {
    if (!layer._pxBounds) {
      return;
    }
    const range = gridRange(layer._pxBounds);
    for (let cx = range[0]; cx <= range[2]; cx++) {
      for (let cy = range[1]; cy <= range[3]; cy++) {
        const key = gridKey(cx, cy);
        let cell = this.grid.get(key);
        if (!cell) {
          cell = new Set();
          this.grid.set(key, cell);
        }
        cell.add(layer);
      }
    }
    layer.gridRange = range;
  }

  private removeFromGrid(layer: TbCanvasIconMarker) {
    const range = layer.gridRange;
    layer.gridRange = null;
    if (!range || !this.gridValid) {
      return;
    }
    for (let cx = range[0]; cx <= range[2]; cx++) {
      for (let cy = range[1]; cy <= range[3]; cy++) {
        const key = gridKey(cx, cy);
        const cell = this.grid.get(key);
        if (cell) {
          cell.delete(layer);
          if (!cell.size) {
            this.grid.delete(key);
          }
        }
      }
    }
  }

  private retestPointer() {
    if (!this.lastPointer || !this.lastPointerContainerPoint || !this._map) {
      return;
    }
    const point = this._map.containerPointToLayerPoint(this.lastPointerContainerPoint);
    if (this.pointerTestVersion === this.geometryVersion && this.pointerTestPoint && this.pointerTestPoint.equals(point)) {
      return;
    }
    this.updatePointerTarget();
  }

  private updatePointerTarget() {
    const map = this._map;
    const e = this.lastPointer;
    if (!map || !this._container || !e || !this.lastPointerContainerPoint ||
      (map.dragging as L.Handler & {moving(): boolean})?.moving() || (map as any)._animatingZoom) {
      return;
    }
    const point = map.containerPointToLayerPoint(this.lastPointerContainerPoint);
    const layer = this.hitLayer(point);
    this.pointerTestPoint = point;
    this.pointerTestVersion = this.geometryVersion;
    this.setPointerActive(!!layer, e);
    if (layer && layer !== this._hoveredLayer) {
      this._handleMouseOut(e);
      L.DomUtil.addClass(this._container, 'leaflet-interactive');
      this._fireEvent([layer], e, 'mouseover');
      this._hoveredLayer = layer;
    }
  }

  private setPointerActive(active: boolean, e: PointerEvent) {
    if (active !== this.pointerActive) {
      this.pointerActive = active;
      this._container.style.pointerEvents = active ? '' : 'none';
      if (!active) {
        this.leaveHoveredLayer(e);
      }
    }
  }

  private leaveHoveredLayer(e: PointerEvent) {
    const layer = this._hoveredLayer;
    if (layer && this._map) {
      L.DomUtil.removeClass(this._container, 'leaflet-interactive');
      this._hoveredLayer = null;
      this._mouseHoverThrottled = false;
      const containerPoint = this._map.mouseEventToContainerPoint(e);
      layer.fire('mouseout', {
        originalEvent: e,
        containerPoint,
        layerPoint: this._map.containerPointToLayerPoint(containerPoint),
        latlng: this._map.containerPointToLatLng(containerPoint)
      });
    }
  }
}
