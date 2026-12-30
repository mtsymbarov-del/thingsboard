// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
import L from 'leaflet';

const FLAT_LABELS_PANE = 'tb-flat-labels-pane';

export const writeFlatPosition = (element: HTMLElement, x: number, y: number) => {
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
};

export const flatLabelsPane = (map: L.Map): HTMLElement => {
  const pane = map.getPane(FLAT_LABELS_PANE);
  if (pane) {
    return pane;
  }
  const created = map.createPane(FLAT_LABELS_PANE);
  created.classList.add(FLAT_LABELS_PANE);
  return created;
};
