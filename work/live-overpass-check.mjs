import { analyzeLocation } from '../outputs/map.mjs';

const result = await analyzeLocation({ lat: 17.45, lon: 78.68, radius_m: 1000, business_type: 'cafe', target: 'students', budget: 500000, setup_cost: 400000 }, { cacheDir: 'work/live-overpass-cache' });
console.log(JSON.stringify({ source: result.source, counts: result.counts, coverage: result.coverage, score: result.score, error: result.error || null }, null, 2));
