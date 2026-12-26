import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cacheRoot = process.env.MAP_CACHE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'map-cache');
const categories = ['competitors', 'colleges', 'hostels', 'offices', 'transport'];
const matches = {
  cafe: { students: 90, office_workers: 80, residents: 70 },
  stationery: { students: 90, office_workers: 70, residents: 60 },
  tiffin: { students: 80, office_workers: 80, residents: 90 },
};
const clamp = value => Math.max(0, Math.min(100, value));

export function validateAnalyzeInput(data) {
  if (!data || !Number.isFinite(data.lat) || data.lat < -90 || data.lat > 90) return 'Latitude must be between -90 and 90.';
  if (!Number.isFinite(data.lon) || data.lon < -180 || data.lon > 180) return 'Longitude must be between -180 and 180.';
  if (![500, 1000, 2000].includes(data.radius_m)) return 'Radius must be 500, 1,000, or 2,000 metres.';
  if (!Object.hasOwn(matches, data.business_type)) return 'Business type must be cafe, stationery, or tiffin.';
  if (!Object.hasOwn(matches[data.business_type], data.target)) return 'Choose students, office workers, or residents.';
  if (!Number.isFinite(data.budget) || data.budget < 20000) return 'Budget must be at least ₹20,000.';
  if (!Number.isFinite(data.setup_cost) || data.setup_cost <= 0) return 'Setup cost must be greater than zero.';
  return null;
}

export function buildOverpassQuery({ lat, lon, radius_m, business_type }) {
  const competitor = {
    cafe: '[amenity=cafe]',
    stationery: '[shop=stationery]',
    tiffin: '[amenity~"^(restaurant|fast_food)$"]',
  }[business_type];
  return `[out:json][timeout:25];\n(\n` + [
    `nwr(around:${radius_m},${lat},${lon})${competitor};`,
    `nwr(around:${radius_m},${lat},${lon})[amenity~"^(college|university)$"];`,
    `nwr(around:${radius_m},${lat},${lon})[tourism=hostel];`,
    `nwr(around:${radius_m},${lat},${lon})[building=dormitory];`,
    `nwr(around:${radius_m},${lat},${lon})[office];`,
    `nwr(around:${radius_m},${lat},${lon})[highway=bus_stop];`,
    `nwr(around:${radius_m},${lat},${lon})[railway=station];`,
  ].join('\n') + '\n);\nout center;';
}

export function distanceMetres(lat1, lon1, lat2, lon2) {
  const radians = degrees => degrees * Math.PI / 180;
  const dLat = radians(lat2 - lat1), dLon = radians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function categoryFor(tags, business) {
  if ((business === 'cafe' && tags.amenity === 'cafe') || (business === 'stationery' && tags.shop === 'stationery') || (business === 'tiffin' && ['restaurant', 'fast_food'].includes(tags.amenity))) return 'competitors';
  if (['college', 'university'].includes(tags.amenity)) return 'colleges';
  if (tags.tourism === 'hostel' || tags.building === 'dormitory') return 'hostels';
  if (tags.office) return 'offices';
  if (tags.highway === 'bus_stop' || tags.railway === 'station') return 'transport';
  return null;
}

export function parseOverpass(elements, request) {
  const seen = new Set(), places = [];
  for (const item of elements || []) {
    const key = `${item.type}/${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const lat = item.lat ?? item.center?.lat, lon = item.lon ?? item.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const tags = item.tags || {}, category = categoryFor(tags, request.business_type);
    if (!category) continue;
    const details = Object.fromEntries(['amenity', 'shop', 'office', 'tourism', 'building', 'highway', 'railway', 'opening_hours', 'cuisine', 'operator'].filter(tag => tags[tag]).map(tag => [tag, tags[tag]]));
    places.push({ name: tags.name || 'Unnamed place', category, lat, lon, distance_m: distanceMetres(request.lat, request.lon, lat, lon), details, osm_type: item.type, osm_id: item.id });
  }
  return places;
}

export function scorePlaces(places, request) {
  const counts = Object.fromEntries(categories.map(category => [category, places === null ? null : places.filter(place => place.category === category).length]));
  const demandUnits = counts.colleges === null ? null : counts.colleges * 3 + counts.hostels * 2 + counts.offices;
  const nearest = places?.filter(place => place.category === 'transport').reduce((min, place) => Math.min(min, place.distance_m), Infinity) ?? Infinity;
  const factors = {
    demand: demandUnits === null ? null : clamp(100 * demandUnits / 15),
    competition: demandUnits === null || counts.competitors === null || counts.competitors === 0 ? null : clamp(100 * demandUnits / (demandUnits + 2 * counts.competitors)),
    accessibility: Number.isFinite(nearest) ? clamp(100 * (1000 - nearest) / 800) : null,
    budget: clamp(100 * request.budget / request.setup_cost),
    customer_match: matches[request.business_type][request.target],
  };
  const weights = { demand: 30, competition: 25, accessibility: 20, budget: 15, customer_match: 10 };
  const available = Object.entries(factors).filter(([, value]) => value !== null);
  const coverage = available.reduce((sum, [name]) => sum + weights[name], 0);
  const score = coverage < 70 ? null : available.reduce((sum, [name, value]) => sum + value * weights[name], 0) / coverage;
  return { counts, factors, coverage, score };
}

function readCache(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(data.places) && Number.isFinite(Date.parse(data.retrieved_at)) ? data : null;
  } catch { return null; }
}

function cachePath(request, directory) {
  const key = `${request.lat.toFixed(6)}|${request.lon.toFixed(6)}|${request.radius_m}|${request.business_type}`;
  return path.join(directory, createHash('sha256').update(key).digest('hex') + '.json');
}

function resultFor(places, request, source, retrievedAt, now) {
  return { places, ...scorePlaces(places, request), source, retrieved_at: retrievedAt, cache_age_seconds: Math.max(0, Math.floor((now - Date.parse(retrievedAt)) / 1000)) };
}

export async function analyzeLocation(request, { fetchImpl = fetch, cacheDir = cacheRoot, ttlMs = Number(process.env.MAP_CACHE_TTL_HOURS || 168) * 60 * 60 * 1000, endpoint = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', now = Date.now } = {}) {
  const file = cachePath(request, cacheDir), old = readCache(file), time = now();
  if (old && time - Date.parse(old.retrieved_at) < ttlMs) return resultFor(old.places, request, 'cache', old.retrieved_at, time);
  try {
    const query = buildOverpassQuery(request), controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 30000);
    let response, data;
    try {
      response = await fetchImpl(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': 'BizScopeAI/0.1 (location feasibility preview)', Accept: 'application/json' }, body: new URLSearchParams({ data: query }), signal: controller.signal });
      if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status}.`);
      data = await response.json();
    } finally { clearTimeout(timeout); }
    if (!Array.isArray(data.elements)) throw new Error('Overpass returned an invalid result.');
    const places = parseOverpass(data.elements, request), retrievedAt = new Date(now()).toISOString();
    mkdirSync(cacheDir, { recursive: true });
    const temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify({ places, retrieved_at: retrievedAt }), { mode: 0o600 });
    renameSync(temporary, file);
    return resultFor(places, request, 'live', retrievedAt, now());
  } catch (error) {
    if (old) return { ...resultFor(old.places, request, 'cache', old.retrieved_at, now()), warning: 'Live map data was unavailable; showing the saved result.' };
    const unavailable = { places: [], ...scorePlaces(null, request), source: 'unavailable', retrieved_at: null, cache_age_seconds: null, error: error.name === 'AbortError' ? 'Map request timed out.' : 'Map data unavailable. Try again later.' };
    return unavailable;
  }
}
