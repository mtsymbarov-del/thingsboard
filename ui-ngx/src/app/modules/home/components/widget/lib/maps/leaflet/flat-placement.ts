// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
import L from 'leaflet';

const FLAT_LABELS_PANE = 'tb-flat-labels-pane';

const FLAT_MARKERS_PANE = 'tb-flat-markers-pane';

export const writeFlatPosition = (element: HTMLElement, x: number, y: number) => {
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
};

const createFlatPane = (map: L.Map, name: string): HTMLElement => {
  const pane = map.createPane(name);
  pane.classList.add(name);
  return pane;
};

const createFlatMarkersPane = (map: L.Map): HTMLElement => {
  const pane = createFlatPane(map, FLAT_MARKERS_PANE);
  pane.classList.add('tb-markers-pane');
  map.getPane('markerPane').before(pane);
  return pane;
};

export const flatLabelsPane = (map: L.Map): HTMLElement =>
  map.getPane(FLAT_LABELS_PANE) ?? createFlatPane(map, FLAT_LABELS_PANE);

export const flatMarkersPane = (map: L.Map): HTMLElement =>
  map.getPane(FLAT_MARKERS_PANE) ?? createFlatMarkersPane(map);
