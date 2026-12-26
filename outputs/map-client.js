const categoryNames = { competitors: 'Competitor', colleges: 'College', hostels: 'Hostel', offices: 'Office', transport: 'Transport' };
const categoryColors = { competitors: '#f06475', colleges: '#5796f2', hostels: '#ad83ef', offices: '#f1a64d', transport: '#51d7a4' };
let siteLat = 17.45, siteLon = 78.68, siteMap = null, sitePin = null, radiusCircle = null, mapGroups = {};

function initMap() {
  if (siteMap) { siteMap.invalidateSize(); return; }
  if (typeof L === 'undefined') { $('#mapStatus').textContent = 'Leaflet could not load. Check your internet connection and refresh.'; return; }
  siteMap = L.map('siteMap').setView([siteLat, siteLon], 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>' }).addTo(siteMap);
  sitePin = L.marker([siteLat, siteLon], { icon: L.divIcon({ className: 'pin-icon-wrap', html: '<div class="selected-pin" title="Selected business location"></div>', iconSize: [30, 34], iconAnchor: [15, 32] }) }).addTo(siteMap);
  sitePin.bindTooltip('Selected business location');
  radiusCircle = L.circle([siteLat, siteLon], { radius, color: '#9b82ff', weight: 2, fillColor: '#8f78ff', fillOpacity: .13 }).addTo(siteMap);
  siteMap.on('click', event => setSelectedLocation(event.latlng.lat, event.latlng.lng));
  setTimeout(() => siteMap.invalidateSize(), 0);
}

function setSelectedLocation(lat, lon) {
  siteLat = lat; siteLon = lon;
  $('#selectedCoordinates').textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  sitePin?.setLatLng([lat, lon]);
  radiusCircle?.setLatLng([lat, lon]);
  clearMapResults('Location changed. Analyze again to refresh nearby places.');
}

function clearMapResults(message = 'No nearby places analyzed.') {
  Object.values(mapGroups).forEach(group => siteMap?.removeLayer(group));
  mapGroups = {}; mapSource = null;
  ['competitors', 'colleges', 'hostels', 'offices', 'transit'].forEach(id => { if ($('#' + id)) $('#' + id).value = ''; });
  Object.keys(categoryNames).forEach(category => { const count = $('#count' + category[0].toUpperCase() + category.slice(1)); if (count) count.textContent = '—'; });
  $('#mapSourceBadge').textContent = 'Not analyzed';
  $('#evidenceSource').textContent = 'No mapped data';
  $('#placeSummary').textContent = 'No nearby places analyzed.';
  $('#mapStatus').textContent = message;
  update();
}

function popupFor(place) {
  const box = document.createElement('div'), title = document.createElement('strong'), meta = document.createElement('div');
  title.textContent = place.name || 'Unnamed place';
  meta.className = 'popup-meta';
  meta.textContent = (place.category === 'competitors' && $('#business').value === 'tiffin' ? 'Potential competitor' : 'Category: ' + categoryNames[place.category]) + ' · ' + place.distance_m + ' m';
  box.append(title, meta);
  Object.entries(place.details || {}).forEach(([key, value]) => { const detail = document.createElement('div'); detail.className = 'popup-detail'; detail.textContent = key.replaceAll('_', ' ') + ': ' + value; box.append(detail); });
  return box;
}

function renderPlaces(data) {
  Object.values(mapGroups).forEach(group => siteMap.removeLayer(group));
  mapGroups = {};
  for (const category of Object.keys(categoryNames)) {
    mapGroups[category] = L.layerGroup();
    if ($(`[data-category="${category}"]`).checked) mapGroups[category].addTo(siteMap);
  }
  for (const place of data.places) {
    if (!mapGroups[place.category]) continue;
    L.circleMarker([place.lat, place.lon], { radius: 7, color: '#fff', weight: 1.5, fillColor: categoryColors[place.category], fillOpacity: .95 }).bindPopup(popupFor(place)).addTo(mapGroups[place.category]);
  }
  Object.keys(categoryNames).forEach(category => { $('#count' + category[0].toUpperCase() + category.slice(1)).textContent = data.counts[category] === null ? '—' : data.counts[category]; });
  const total = data.places.length;
  $('#placeSummary').textContent = total ? `${total} mapped place${total === 1 ? '' : 's'} · ${Object.entries(data.counts).map(([key, value]) => `${categoryNames[key]} ${value === null ? '—' : value}`).join(' · ')}` : 'No matching places returned. OpenStreetMap coverage may be limited.';
}

function ageLabel(seconds) {
  if (seconds < 3600) return Math.max(1, Math.floor(seconds / 60)) + ' min old';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' hr old';
  return Math.floor(seconds / 86400) + ' days old';
}

async function analyzeSelectedLocation() {
  const button = $('#analyzeLocation');
  if (button.disabled) return;
  const business = $('#business').value, target = $('#target').value, budget = v('budget'), setup = v('setup');
  if (!business || !target || budget < 20000 || setup <= 0) { $('#mapStatus').textContent = 'Choose a business and customer type, enter a budget of at least ₹20,000, and enter setup cost.'; return; }
  button.disabled = true; button.textContent = 'Analyzing…'; $('#mapStatus').textContent = 'Searching nearby OpenStreetMap places…';
  try {
    const response = await fetch('/api/analyze', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: siteLat, lon: siteLon, radius_m: radius, business_type: business, target, budget, setup_cost: setup }), signal: AbortSignal.timeout(40000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Map analysis failed.');
    mapSource = data.source;
    if (data.source === 'unavailable') {
      ['competitors', 'colleges', 'hostels', 'offices', 'transit'].forEach(id => $('#' + id).value = '');
      renderPlaces(data); $('#mapSourceBadge').textContent = 'Unavailable';
      $('#mapStatus').textContent = data.error || 'Map data unavailable. No place counts were assumed.';
    } else {
      for (const category of ['competitors', 'colleges', 'hostels', 'offices']) $('#' + category).value = data.counts[category];
      const transport = data.places.filter(place => place.category === 'transport');
      $('#transit').value = transport.length ? Math.min(...transport.map(place => place.distance_m)) : '';
      renderPlaces(data);
      $('#mapSourceBadge').textContent = data.source === 'live' ? 'Live · OpenStreetMap' : 'Cached · ' + ageLabel(data.cache_age_seconds || 0);
      $('#mapStatus').textContent = data.warning || `${data.source === 'live' ? 'Live' : 'Cached'} OpenStreetMap data · ${new Date(data.retrieved_at).toLocaleString()}`;
      if (!data.places.length) $('#mapStatus').textContent += ' · verify coverage locally';
    }
    update();
  } catch (error) {
    clearMapResults(error.name === 'TimeoutError' ? 'Map request timed out. Try again.' : error.message || 'Map data unavailable.');
    mapSource = 'unavailable';
    update();
    $('#mapSourceBadge').textContent = 'Unavailable';
  } finally { button.disabled = false; button.textContent = 'Analyze location'; }
}

$('#radius').addEventListener('click', event => {
  if (!event.target.dataset.radius) return;
  radius = Number(event.target.dataset.radius);
  $('#radius').querySelectorAll('button').forEach(button => button.classList.toggle('active', Number(button.dataset.radius) === radius));
  $('#radiusLabel').textContent = radius.toLocaleString('en-IN') + ' m';
  radiusCircle?.setRadius(radius);
  clearMapResults('Radius changed. Analyze again to refresh nearby places.');
});
$('#resetLocation').addEventListener('click', () => { siteMap?.setView([17.45, 78.68], 14); setSelectedLocation(17.45, 78.68); });
$('#analyzeLocation').addEventListener('click', analyzeSelectedLocation);
$('#business').addEventListener('change', () => clearMapResults('Business type changed. Analyze again for matching competitors.'));
document.querySelectorAll('[data-category]').forEach(toggle => toggle.addEventListener('change', () => {
  const group = mapGroups[toggle.dataset.category];
  if (!group || !siteMap) return;
  if (toggle.checked) group.addTo(siteMap); else siteMap.removeLayer(group);
}));
document.querySelectorAll('#competitors,#colleges,#hostels,#offices,#transit').forEach(input => input.addEventListener('input', () => { mapSource = 'user'; document.getElementById('mapSourceBadge').textContent = 'User-entered edits'; document.getElementById('evidenceSource').textContent = 'User-entered'; update(); }));
restoreAuth();
