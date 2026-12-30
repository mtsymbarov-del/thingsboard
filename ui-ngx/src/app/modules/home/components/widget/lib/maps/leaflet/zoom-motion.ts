// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
import L from 'leaflet';
import { writeFlatPosition } from '@home/components/widget/lib/maps/leaflet/flat-placement';

const LEAFLET_ZOOM_DURATION_MS = 250;

const LEAFLET_EASING_CONTROL_POINT = {x: 0.25, y: 1};

const LEAFLET_ZOOM_EASING = `cubic-bezier(0, 0, ${LEAFLET_EASING_CONTROL_POINT.x}, ${LEAFLET_EASING_CONTROL_POINT.y})`;

const EASING_SEARCH_STEPS = 18;

const VIEW_MARGIN_PX = 70;

export class FlatItem {
  element: HTMLElement;
  box: HTMLElement;
  shadow: HTMLElement;
  x = 0;
  y = 0;
  fromX = 0;
  fromY = 0;
  toX = 0;
  toY = 0;
  offsetX = 0;
  offsetY = 0;
  reachX = Infinity;
  reachY = Infinity;
  inView = false;

  constructor(readonly latLng: () => L.LatLng,
              readonly setOrder?: (y: number) => void) {}
}

interface ZoomRun {
  fromZoom: number;
  oldOrigin: L.Point;
  newOrigin: L.Point;
  view: L.Bounds;
  items: Set<FlatItem>;
  startTime: number;
  mapTransitions: Animation[];
  carried: Animation[];
  elapsed: number;
  progress: number;
}

const bezierFromOrigin = (controlPoint: number, t: number): number => 3 * (1 - t) * t * t * controlPoint + t * t * t;

const leafletZoomEasing = (time: number): number => {
  let low = 0;
  let high = 1;
  let t = time;
  for (let i = 0; i < EASING_SEARCH_STEPS; i++) {
    t = (low + high) / 2;
    if (bezierFromOrigin(LEAFLET_EASING_CONTROL_POINT.x, t) < time) {
      low = t;
    } else {
      high = t;
    }
  }
  return bezierFromOrigin(LEAFLET_EASING_CONTROL_POINT.y, t);
};

const isInView = ({min, max}: L.Bounds, {reachX, reachY}: FlatItem, x: number, y: number): boolean =>
  x + reachX > min.x && y + reachY > min.y && x - reachX < max.x && y - reachY < max.y;

const draw = (item: FlatItem, x: number, y: number) => {
  item.x = x;
  item.y = y;
  writeFlatPosition(item.element, x + item.offsetX, y + item.offsetY);
  if (item.shadow) {
    writeFlatPosition(item.shadow, x + item.offsetX, y + item.offsetY);
  }
};

export class ZoomMotion {

  private items = new Set<FlatItem>();
  private run: ZoomRun = null;

  constructor(private map: L.Map,
              private runOutsideAngular: (fn: () => void) => void) {
    map.on('zoomstart', this.measure, this);
    map.on('zoomanim', this.start, this);
    map.on('layeradd', this.carry, this);
    map.on('resize', this.resize, this);
    map.on('zoomend', this.finish, this);
    map.on('viewprereset unload', this.stop, this);
  }

  public add(item: FlatItem) {
    this.items.add(item);
  }

  public remove(item: FlatItem) {
    this.items.delete(item);
    this.run?.items.delete(item);
  }

  public place(item: FlatItem, x: number, y: number, offsetX = 0, offsetY = 0) {
    item.toX = x;
    item.toY = y;
    item.offsetX = offsetX;
    item.offsetY = offsetY;
    if (this.run && this.map._animatingZoom) {
      this.join(this.run, item);
    } else {
      draw(item, x, y);
      item.setOrder?.(y);
    }
  }

  private carry({layer}: L.LayerEvent) {
    const {run, map} = this;
    const marker = layer as L.Marker;
    const element: HTMLElement & {_leaflet_pos?: L.Point} = marker.getElement?.();
    if (!run || !element?._leaflet_pos) {
      return;
    }
    const target = this.pointAt(marker.getLatLng(), map.getZoom(), run.newOrigin);
    const behind = this.pointAt(marker.getLatLng(), run.fromZoom, run.oldOrigin).subtract(target);
    const animation = element.animate(
      [{transform: `translate(${behind.x}px, ${behind.y}px)`}, {transform: 'translate(0, 0)'}],
      {duration: LEAFLET_ZOOM_DURATION_MS, easing: LEAFLET_ZOOM_EASING, composite: 'add'}
    );
    animation.pause();
    animation.currentTime = run.elapsed;
    run.carried.push(animation);
  }

  private measure() {
    this.items.forEach(item => {
      item.reachX = Math.abs(item.offsetX) + item.box.offsetWidth;
      item.reachY = Math.abs(item.offsetY) + item.box.offsetHeight;
    });
  }

  private resize() {
    if (this.run) {
      this.run.view = this.visibleBounds();
      this.items.forEach(item => this.track(this.run, item));
    }
  }

  private visibleBounds(): L.Bounds {
    const min = this.map._getMapPanePos().multiplyBy(-1);
    const margin = L.point(VIEW_MARGIN_PX, VIEW_MARGIN_PX);
    return L.bounds(min.subtract(margin), min.add(this.map.getSize()).add(margin));
  }

  private start(e: L.ZoomAnimEvent) {
    if (!this.map._animatingZoom) {
      return;
    }
    const run: ZoomRun = {
      fromZoom: this.map.getZoom(),
      oldOrigin: this.map.getPixelOrigin(),
      newOrigin: this.map._getNewPixelOrigin(e.center, e.zoom),
      view: this.visibleBounds(),
      items: new Set<FlatItem>(),
      startTime: null,
      mapTransitions: [],
      carried: [],
      elapsed: 0,
      progress: 0
    };
    this.items.forEach(item => {
      item.fromX = item.x;
      item.fromY = item.y;
      this.aim(item, e.zoom, run.newOrigin);
      this.track(run, item);
    });
    this.run = run;
    this.runOutsideAngular(() => {
      queueMicrotask(() => this.holdMap(run));
      requestAnimationFrame(now => this.step(run, now));
    });
  }

  private pointAt(latLng: L.LatLng, zoom: number, origin: L.Point): L.Point {
    return this.map.project(latLng, zoom).round().subtract(origin);
  }

  private aim(item: FlatItem, zoom: number, origin: L.Point) {
    const target = this.pointAt(item.latLng(), zoom, origin);
    item.toX = target.x;
    item.toY = target.y;
  }

  private track(run: ZoomRun, item: FlatItem) {
    item.inView = isInView(run.view, item, item.fromX, item.fromY);
    if (item.inView || isInView(run.view, item, item.toX, item.toY)) {
      run.items.add(item);
    } else {
      run.items.delete(item);
    }
  }

  private join(run: ZoomRun, item: FlatItem) {
    const start = this.pointAt(item.latLng(), run.fromZoom, run.oldOrigin);
    item.fromX = start.x;
    item.fromY = start.y;
    this.track(run, item);
    this.advance(run, item, true);
    item.setOrder?.(item.fromY);
  }

  private advance(run: ZoomRun, item: FlatItem, force = false) {
    const x = item.fromX + (item.toX - item.fromX) * run.progress;
    const y = item.fromY + (item.toY - item.fromY) * run.progress;
    const inView = isInView(run.view, item, x, y);
    if (force || inView || item.inView) {
      draw(item, x, y);
    }
    item.inView = inView;
  }

  private step(run: ZoomRun, now: number) {
    if (this.run !== run) {
      return;
    }
    run.startTime ??= now;
    run.elapsed = Math.min(LEAFLET_ZOOM_DURATION_MS, now - run.startTime);
    [...run.mapTransitions, ...run.carried].forEach(animation => animation.currentTime = run.elapsed);
    run.progress = leafletZoomEasing(run.elapsed / LEAFLET_ZOOM_DURATION_MS);
    run.items.forEach(item => this.advance(run, item));
    requestAnimationFrame(next => this.step(run, next));
  }

  private holdMap(run: ZoomRun) {
    if (this.run !== run) {
      return;
    }
    run.mapTransitions = this.map.getPane('mapPane').getAnimations({subtree: true})
      .filter(animation => (animation as CSSTransition).transitionProperty === 'transform'
        && animation.effect.getTiming().duration === LEAFLET_ZOOM_DURATION_MS);
    run.mapTransitions.forEach(transition => transition.pause());
  }

  private finish() {
    this.stop();
    this.items.forEach(item => {
      this.aim(item, this.map.getZoom(), this.map.getPixelOrigin());
      if (item.x !== item.toX || item.y !== item.toY) {
        draw(item, item.toX, item.toY);
      }
      item.setOrder?.(item.toY);
    });
  }

  private stop() {
    this.run?.mapTransitions.forEach(transition => transition.finish());
    this.run?.carried.forEach(animation => animation.cancel());
    this.run = null;
  }
}

export class FlatPlacement {

  private readonly item: FlatItem;

  constructor(private motion: ZoomMotion,
              latLng: () => L.LatLng,
              setOrder?: (y: number) => void) {
    this.item = new FlatItem(latLng, setOrder);
    motion.add(this.item);
  }

  public place(elements: Pick<FlatItem, 'element' | 'box' | 'shadow'>, pos: L.Point, offset?: L.Point) {
    Object.assign(this.item, elements);
    this.motion.place(this.item, pos.x, pos.y, offset?.x, offset?.y);
  }

  public remove() {
    this.motion.remove(this.item);
  }
}

export const ignorePendingZoomEnd = (map: L.Map) => {
  map._animatingZoom = false;
};
