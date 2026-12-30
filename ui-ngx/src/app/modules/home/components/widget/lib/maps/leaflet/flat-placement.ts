// SPDX-FileCopyrightText: Copyright The ThingsBoard Authors
// SPDX-FileCopyrightText: Modifications Copyright ThingsBoard, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BUSL-1.1
export const writeFlatPosition = (element: HTMLElement, x: number, y: number) => {
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
};
