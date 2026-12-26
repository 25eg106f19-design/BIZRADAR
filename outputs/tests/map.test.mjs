import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeLocation, buildOverpassQuery, distanceMetres, parseOverpass, scorePlaces, validateAnalyzeInput } from '../map.mjs';

const request = { lat: 17.45, lon: 78.68, radius_m: 1000, business_type: 'cafe', target: 'students', budget: 500000, setup_cost: 400000 };

test('validates map and finance inputs', () => {
  assert.equal(validateAnalyzeInput(request), null);
  assert.match(validateAnalyzeInput({ ...request, lat: 91 }), /Latitude/);
  assert.match(validateAnalyzeInput({ ...request, radius_m: 750 }), /Radius/);
  assert.match(validateAnalyzeInput({ ...request, business_type: 'other' }), /Business/);
  assert.match(validateAnalyzeInput({ ...request, budget: 19999 }), /₹20,000/);
  assert.equal(validateAnalyzeInput({ ...request, budget: 20000 }), null);
});

test('builds business-specific Overpass queries', () => {
  assert.match(buildOverpassQuery(request), /\[amenity=cafe\]/);
  assert.match(buildOverpassQuery({ ...request, business_type: 'stationery' }), /\[shop=stationery\]/);
  assert.match(buildOverpassQuery({ ...request, business_type: 'tiffin' }), /restaurant\|fast_food/);
  assert.match(buildOverpassQuery(request), /\[office\]/);
});

test('normalizes nodes and way centers, skips unusable coordinates, and deduplicates OSM ids', () => {
  const elements = [
    { type: 'node', id: 1, lat: 17.451, lon: 78.681, tags: { amenity: 'cafe', name: 'Cafe A' } },
    { type: 'node', id: 1, lat: 17.451, lon: 78.681, tags: { amenity: 'cafe', name: 'Duplicate' } },
    { type: 'way', id: 2, center: { lat: 17.452, lon: 78.682 }, tags: { amenity: 'college' } },
    { type: 'relation', id: 3, tags: { office: 'company' } },
  ];
  const places = parseOverpass(elements, request);
  assert.equal(places.length, 2);
  assert.equal(places[0].name, 'Cafe A');
  assert.equal(places[0].category, 'competitors');
  assert.equal(places[1].name, 'Unnamed place');
  assert.equal(places[1].category, 'colleges');
  assert.ok(places[1].distance_m > 0);
  assert.equal(distanceMetres(0, 0, 0, 0), 0);
});

test('scores mapped counts and withholds the score when coverage is thin', () => {
  const places = [
    { category: 'competitors', distance_m: 500 }, { category: 'competitors', distance_m: 600 },
    { category: 'colleges', distance_m: 400 }, { category: 'hostels', distance_m: 450 },
    { category: 'hostels', distance_m: 500 }, { category: 'offices', distance_m: 700 },
    { category: 'transport', distance_m: 200 },
  ];
  const result = scorePlaces(places, request);
  assert.equal(result.counts.competitors, 2);
  assert.equal(result.factors.demand, 100 * 8 / 15);
  assert.equal(result.factors.competition, 100 * 8 / 12);
  assert.equal(result.factors.accessibility, 100);
  assert.equal(result.coverage, 100);
  assert.ok(Number.isFinite(result.score));
  const unavailable = scorePlaces(null, request);
  assert.equal(unavailable.counts.competitors, null);
  assert.equal(unavailable.factors.competition, null);
  assert.equal(unavailable.coverage, 25);
  assert.equal(unavailable.score, null);
});

test('uses the JSON cache and falls back to stale cache on Overpass failure', async () => {
  const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'bizscope-map-'));
  try {
    let calls = 0, now = Date.UTC(2026, 0, 1);
    const fetchImpl = async (_url, options) => {
      calls++;
      assert.equal(options.method, 'POST');
      assert.match(options.headers['User-Agent'], /BizScopeAI/);
      return { ok: true, json: async () => ({ elements: [{ type: 'node', id: 9, lat: 17.451, lon: 78.681, tags: { amenity: 'cafe', name: 'Mapped Cafe' } }] }) };
    };
    const live = await analyzeLocation(request, { fetchImpl, cacheDir, now: () => now });
    assert.equal(live.source, 'live');
    assert.equal(live.counts.competitors, 1);
    const cached = await analyzeLocation(request, { fetchImpl: async () => { throw new Error('offline'); }, cacheDir, now: () => now + 1000 });
    assert.equal(cached.source, 'cache');
    assert.equal(calls, 1);
    const stale = await analyzeLocation(request, { fetchImpl: async () => { throw new Error('offline'); }, cacheDir, ttlMs: 1, now: () => now + 86400000 });
    assert.equal(stale.source, 'cache');
    assert.match(stale.warning, /Live map data was unavailable/);
  } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test('a failed request without cache stays unavailable, not zero competitors', async () => {
  const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'bizscope-map-'));
  try {
    const result = await analyzeLocation(request, { fetchImpl: async () => { throw new Error('offline'); }, cacheDir });
    assert.equal(result.source, 'unavailable');
    assert.equal(result.counts.competitors, null);
    assert.equal(result.factors.competition, null);
  } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});
