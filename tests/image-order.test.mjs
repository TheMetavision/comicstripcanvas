// image-order: the product page and the Google feed show listing, poster, room,
// studio, then anything else; and the feed lists the mockups as additional images.
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { orderImages, mockupImages } from '../src/lib/image-order.ts';

const im = (k) => ({ _key: k, asset: { url: `https://cdn/${k}.jpg` } });
const keys = (a) => a.map((x) => x._key);

test('listing, poster, room, studio, then the rest, whatever order they are stored in', () => {
  const stored = [im('mockup-studio'), im('extra'), im('mockup-room'), im('listing'), im('mockup-poster')];
  assert.deepEqual(keys(orderImages(stored)), ['listing', 'mockup-poster', 'mockup-room', 'mockup-studio', 'extra']);
  assert.deepEqual(keys(stored), ['mockup-studio', 'extra', 'mockup-room', 'listing', 'mockup-poster'], 'the input is not changed');
});

test('missing mockups are simply absent; nothing is duplicated', () => {
  assert.deepEqual(keys(orderImages([im('listing'), im('mockup-room')])), ['listing', 'mockup-room']);
  assert.deepEqual(keys(orderImages([im('listing')])), ['listing']);
});

test('an older product with no listing key keeps its first image first', () => {
  assert.deepEqual(keys(orderImages([im('img-1'), im('img-2'), im('mockup-poster')])), ['img-1', 'mockup-poster', 'img-2']);
});

test('empty, null and holes', () => {
  assert.deepEqual(orderImages(null), []);
  assert.deepEqual(orderImages([]), []);
  assert.deepEqual(keys(orderImages([null, im('listing')])), ['listing']);
});

test('mockupImages is the three mockups alone, in order', () => {
  assert.deepEqual(keys(mockupImages([im('mockup-studio'), im('listing'), im('mockup-poster')])), ['mockup-poster', 'mockup-studio']);
  assert.deepEqual(mockupImages(undefined), []);
});

test('the page and the feed both use it, and both queries carry _key', () => {
  const page = fs.readFileSync(new URL('../src/pages/store/[slug].astro', import.meta.url), 'utf8');
  const feed = fs.readFileSync(new URL('../src/pages/feeds/google-shopping.xml.ts', import.meta.url), 'utf8');
  const queries = fs.readFileSync(new URL('../src/lib/queries.ts', import.meta.url), 'utf8');
  assert.match(page, /product\.images = orderImages\(product\.images\)/);
  assert.match(feed, /product\.images = orderImages\(product\.images\)/);
  assert.match(feed, /<g:additional_image_link>/);
  assert.match(feed, /images\[\]\{_key, asset->/);
  const bySlug = queries.slice(queries.indexOf('export const productBySlugQuery'));
  assert.match(bySlug.slice(0, bySlug.indexOf('`', bySlug.indexOf('`') + 1)), /images\[\] \{\s*_key,/);
});
