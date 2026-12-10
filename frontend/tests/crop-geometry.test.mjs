import assert from 'node:assert/strict';
import test from 'node:test';
import { containBox, dragRect, FULL, isFull, pickHandle, toPixels } from '../src/crop-geometry.ts';

const min = { width: 0.1, height: 0.1 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
function rectIs(rect, x, y, width, height) {
  near(rect.x, x); near(rect.y, y); near(rect.width, width); near(rect.height, height);
}

test('the photo is drawn as large as fits, in the middle', () => {
  assert.deepEqual(containBox({ width: 340, height: 640 }, { width: 3000, height: 4000 }, 20), { x: 20, y: 120, width: 300, height: 400 });
  assert.deepEqual(containBox({ width: 440, height: 240 }, { width: 3000, height: 4000 }, 20), { x: 145, y: 20, width: 150, height: 200 });
});

test('a whole photo is recognised, also after tiny rounding', () => {
  assert.equal(isFull(FULL), true);
  assert.equal(isFull({ x: 0.0001, y: 0, width: 0.9999, height: 1 }), true);
  assert.equal(isFull({ x: 0, y: 0, width: 0.9, height: 1 }), false);
});

test('corners can be dragged inwards and back out, never outside the photo', () => {
  rectIs(dragRect(FULL, 'topLeft', 0.2, 0.3, min), 0.2, 0.3, 0.8, 0.7);
  rectIs(dragRect(FULL, 'bottomRight', -0.2, -0.3, min), 0, 0, 0.8, 0.7);
  rectIs(dragRect(FULL, 'topRight', -0.5, 0.1, min), 0, 0.1, 0.5, 0.9);
  rectIs(dragRect(FULL, 'bottomLeft', 0.5, -0.1, min), 0.5, 0, 0.5, 0.9);
  rectIs(dragRect({ x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, 'topLeft', -9, -9, min), 0, 0, 0.7, 0.7);
  rectIs(dragRect({ x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, 'bottomRight', 9, 9, min), 0.2, 0.2, 0.8, 0.8);
});

test('edges move one side only', () => {
  rectIs(dragRect(FULL, 'left', 0.25, 0.9, min), 0.25, 0, 0.75, 1);
  rectIs(dragRect(FULL, 'right', -0.25, 0.9, min), 0, 0, 0.75, 1);
  rectIs(dragRect(FULL, 'top', 0.9, 0.25, min), 0, 0.25, 1, 0.75);
  rectIs(dragRect(FULL, 'bottom', 0.9, -0.25, min), 0, 0, 1, 0.75);
});

test('the frame never gets too small or turns inside out', () => {
  rectIs(dragRect(FULL, 'topLeft', 5, 5, min), 0.9, 0.9, 0.1, 0.1);
  rectIs(dragRect(FULL, 'bottomRight', -5, -5, min), 0, 0, 0.1, 0.1);
  rectIs(dragRect(FULL, 'left', 5, 0, min), 0.9, 0, 0.1, 1);
  // A photo so narrow that the minimum is its whole width.
  rectIs(dragRect(FULL, 'left', 0.5, 0, { width: 1, height: 0.1 }), 0, 0, 1, 1);
});

test('moving keeps the size and stays inside', () => {
  const rect = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
  rectIs(dragRect(rect, 'move', 0.1, -0.1, min), 0.3, 0.1, 0.5, 0.5);
  rectIs(dragRect(rect, 'move', 9, 9, min), 0.5, 0.5, 0.5, 0.5);
  rectIs(dragRect(rect, 'move', -9, -9, min), 0, 0, 0.5, 0.5);
  rectIs(dragRect(FULL, 'move', 0.3, 0.3, min), 0, 0, 1, 1);
});

test('a touch grabs the nearest corner, then an edge, then the frame', () => {
  const rect = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
  const reach = { x: 0.1, y: 0.1 };
  assert.equal(pickHandle(rect, { x: 0.2, y: 0.2 }, reach), 'topLeft');
  assert.equal(pickHandle(rect, { x: 0.12, y: 0.13 }, reach), 'topLeft', 'also from outside the frame');
  assert.equal(pickHandle(rect, { x: 0.82, y: 0.78 }, reach), 'bottomRight');
  assert.equal(pickHandle(rect, { x: 0.5, y: 0.21 }, reach), 'top');
  assert.equal(pickHandle(rect, { x: 0.5, y: 0.79 }, reach), 'bottom');
  assert.equal(pickHandle(rect, { x: 0.19, y: 0.5 }, reach), 'left');
  assert.equal(pickHandle(rect, { x: 0.81, y: 0.5 }, reach), 'right');
  assert.equal(pickHandle(rect, { x: 0.5, y: 0.5 }, reach), 'move');
  assert.equal(pickHandle(rect, { x: 0.02, y: 0.5 }, reach), null);
  // Corners of the whole photo, touched a little outside it.
  assert.equal(pickHandle(FULL, { x: 1.05, y: 1.05 }, reach), 'bottomRight');
  // A tiny frame: the nearest of the overlapping corners.
  const tiny = { x: 0.5, y: 0.5, width: 0.1, height: 0.1 };
  assert.equal(pickHandle(tiny, { x: 0.59, y: 0.58 }, reach), 'bottomRight');
});

test('the crop is whole pixels inside the photo', () => {
  assert.deepEqual(toPixels({ x: 0.25, y: 0.1, width: 0.5, height: 0.8 }, { width: 3024, height: 4032 }), {
    originX: 756, originY: 403, width: 1512, height: 3226,
  });
  assert.deepEqual(toPixels(FULL, { width: 10, height: 20 }), { originX: 0, originY: 0, width: 10, height: 20 });
  const edge = toPixels({ x: 0.6667, y: 0.6667, width: 0.3333, height: 0.3333 }, { width: 101, height: 101 });
  assert.ok(edge.originX + edge.width <= 101 && edge.originY + edge.height <= 101);
  const none = toPixels({ x: 1, y: 1, width: 0, height: 0 }, { width: 10, height: 10 });
  assert.deepEqual(none, { originX: 9, originY: 9, width: 1, height: 1 });
});
