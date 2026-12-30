// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
import L from 'leaflet';
import { writeFlatPosition } from '@home/components/widget/lib/maps/leaflet/flat-placement';

const ZOOM_DURATION_MS = 250;

const VIEW_MARGIN_PX = 70;

export class FlatItem {
  element: HTMLElement;
  shadow: HTMLElement;
  x = 0;
  y = 0;
  fromX = 0;
  fromY = 0;
  toX = 0;
  toY = 0;
  offsetX = 0;
  offsetY = 0;
  inView = false;

  constructor(readonly latLng: () => L.LatLng,
              readonly setOrder?: (y: number) => void) {}
}

interface ZoomRun {
  fromZoom: number;
  scale: number;
  oldOrigin: L.Point;
  newOrigin: L.Point;
  view: L.Bounds;
  items: Set<FlatItem>;
  startTime: number;
  mapTransitions: Animation[];
  progress: number;
}

const zoomEasing = (time: number): number => {
  let low = 0;
  let high = 1;
  let t = time;
  for (let i = 0; i < 18; i++) {
    t = (low + high) / 2;
    if (0.75 * (1 - t) * t * t + t * t * t < time) {
      low = t;
    } else {
      high = t;
    }
  }
  return 3 * (1 - t) * t * t + t * t * t;
};

const isInView = ({min, max}: L.Bounds, x: number, y: number): boolean =>
  x > min.x && y > min.y && x < max.x && y < max.y;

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
    map.on('zoomanim', this.start, this);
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

  private start(e: L.ZoomAnimEvent) {
    if (!this.map._animatingZoom) {
      return;
    }
    const viewMin = this.map._getMapPanePos().multiplyBy(-1);
    const margin = L.point(VIEW_MARGIN_PX, VIEW_MARGIN_PX);
    const run: ZoomRun = {
      fromZoom: this.map.getZoom(),
      scale: this.map.getZoomScale(e.zoom, this.map.getZoom()),
      oldOrigin: this.map.getPixelOrigin(),
      newOrigin: this.map._getNewPixelOrigin(e.center, e.zoom),
      view: L.bounds(viewMin.subtract(margin), viewMin.add(this.map.getSize()).add(margin)),
      items: new Set<FlatItem>(),
      startTime: null,
      mapTransitions: [],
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

  private aim(item: FlatItem, zoom: number, origin: L.Point) {
    const point = this.map.project(item.latLng(), zoom);
    item.toX = Math.round(point.x) - origin.x;
    item.toY = Math.round(point.y) - origin.y;
  }

  private track(run: ZoomRun, item: FlatItem) {
    item.inView = isInView(run.view, item.fromX, item.fromY);
    if (item.inView || isInView(run.view, item.toX, item.toY)) {
      run.items.add(item);
    } else {
      run.items.delete(item);
    }
  }

  private join(run: ZoomRun, item: FlatItem) {
    item.fromX = (item.toX + run.newOrigin.x) / run.scale - run.oldOrigin.x;
    item.fromY = (item.toY + run.newOrigin.y) / run.scale - run.oldOrigin.y;
    this.track(run, item);
    this.advance(run, item, true);
    item.setOrder?.(Math.round(this.map.project(item.latLng(), run.fromZoom).y) - run.oldOrigin.y);
  }

  private advance(run: ZoomRun, item: FlatItem, force = false) {
    const x = item.fromX + (item.toX - item.fromX) * run.progress;
    const y = item.fromY + (item.toY - item.fromY) * run.progress;
    const inView = isInView(run.view, x, y);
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
    const elapsed = now - run.startTime;
    run.mapTransitions.forEach(transition => transition.currentTime = elapsed);
    run.progress = zoomEasing(Math.min(1, elapsed / ZOOM_DURATION_MS));
    run.items.forEach(item => this.advance(run, item));
    requestAnimationFrame(now => this.step(run, now));
  }

  private holdMap(run: ZoomRun) {
    if (this.run !== run) {
      return;
    }
    run.mapTransitions = this.map.getPane('mapPane').getAnimations({subtree: true})
      .filter(animation => (animation as CSSTransition).transitionProperty === 'transform'
        && animation.effect.getTiming().duration === ZOOM_DURATION_MS);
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
    this.run = null;
  }
}
