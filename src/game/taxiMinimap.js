// src/game/taxiMinimap.js — canvas minimap renderer. The map rotates so the taxi always points up.
// Draws the active city's real streets and building footprints (roadNet.js city object).
const VIEW_METERS = 120;
const VIEW_AUTOBAHN = 360; // see further ahead at motorway speed
const TAU = Math.PI * 2;
export const MINIMAP_COLORS = {
  bg: '#0b1220',
  building: '#1c2536',
  park: '#14532d',
  landmark: '#b45309',
  road: '#475569',
  route: '#38bdf8',
  dest: '#fb7185',
  taxi: '#f6c21b',
  fuel: '#ef4444',
  north: '#cbd5e1',
};

// state = { car:{x,z,heading}, pickup:{x,z,color}|null, dest:{x,z}|null, route:[{x,z}]|null }
export function drawMinimap(ctx, size, state) {
  if (!ctx || !state || !state.car || !(size > 0)) return;
  const car = state.car;
  const c = size / 2;
  const R = c - 1.5;
  const view = state.city && state.city.kind === 'autobahn' ? VIEW_AUTOBAHN : VIEW_METERS;
  const s = size / view;
  const heading = car.heading || 0;
  const theta = heading + Math.PI;

  ctx.save();
  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(c, c, R, 0, TAU);
  ctx.clip();
  ctx.fillStyle = MINIMAP_COLORS.bg;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(c, c);
  ctx.rotate(theta);

  const city = state.city;
  if (city) {
    const reach = view * 0.75;
    const box = [car.x - reach, car.z - reach, car.x + reach, car.z + reach];
    // building footprints
    ctx.fillStyle = MINIMAP_COLORS.building;
    for (const b of city.buildingHash.query(box[0], box[1], box[2], box[3], [])) {
      ctx.fillStyle = b.kind === 'park' ? MINIMAP_COLORS.park : b.kind === 'landmark' ? MINIMAP_COLORS.landmark : MINIMAP_COLORS.building;
      ctx.beginPath();
      b.pts.forEach((p, i) => {
        const x = (p.x - car.x) * s, z = (p.z - car.z) * s;
        if (i === 0) ctx.moveTo(x, z); else ctx.lineTo(x, z);
      });
      ctx.closePath();
      ctx.fill();
    }
    // streets
    ctx.strokeStyle = MINIMAP_COLORS.road;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const sg of city.edgeHash.query(box[0], box[1], box[2], box[3], [])) {
      const e = city.edges[sg.e];
      ctx.lineWidth = Math.max(1.5, e.width * s);
      ctx.beginPath();
      ctx.moveTo((sg.ax - car.x) * s, (sg.az - car.z) * s);
      ctx.lineTo((sg.bx - car.x) * s, (sg.bz - car.z) * s);
      ctx.stroke();
    }
    // fuel stations
    for (const f of city.fuel || []) {
      const x = (f.x - car.x) * s, z = (f.z - car.z) * s;
      if (Math.abs(x) > size || Math.abs(z) > size) continue;
      ctx.fillStyle = MINIMAP_COLORS.fuel;
      ctx.beginPath();
      ctx.arc(x, z, Math.max(3, size * 0.03), 0, TAU);
      ctx.fill();
    }
  }

  // route polyline
  if (Array.isArray(state.route) && state.route.length > 1) {
    ctx.strokeStyle = MINIMAP_COLORS.route;
    ctx.lineWidth = Math.max(1.6, size * 0.018);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash([size * 0.035, size * 0.028]);
    ctx.beginPath();
    for (let i = 0; i < state.route.length; i++) {
      const p = state.route[i];
      const x = (p.x - car.x) * s;
      const z = (p.z - car.z) * s;
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // pickup ring
  if (state.pickup) {
    const x = (state.pickup.x - car.x) * s;
    const z = (state.pickup.z - car.z) * s;
    const rr = Math.max(4, 4 * s);
    ctx.strokeStyle = state.pickup.color || '#fbbf24';
    ctx.lineWidth = Math.max(1.8, size * 0.02);
    ctx.beginPath();
    ctx.arc(x, z, rr, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = state.pickup.color || '#fbbf24';
    ctx.beginPath();
    ctx.arc(x, z, Math.max(1.6, rr * 0.32), 0, TAU);
    ctx.fill();
  }

  // where to drive now: the waiting passenger first, the destination once they are on board
  const target = state.pickup || state.dest;
  const targetColor = (state.pickup && state.pickup.color) || MINIMAP_COLORS.dest;
  let edgeMarker = null;
  if (target) {
    const dx = (target.x - car.x) * s;
    const dz = (target.z - car.z) * s;
    const rx = dx * Math.cos(theta) - dz * Math.sin(theta);
    const ry = dx * Math.sin(theta) + dz * Math.cos(theta);
    const len = Math.hypot(rx, ry);
    if (len > R - 8) {
      const k = (R - 8) / (len || 1);
      edgeMarker = { x: c + rx * k, y: c + ry * k };
    } else if (!state.pickup) {
      drawDiamond(ctx, c + rx, c + ry, Math.max(4.2, size * 0.04), targetColor);
    }
  }
  ctx.restore();

  // edge-clamped destination marker (screen space, always visible)
  if (edgeMarker) {
    ctx.fillStyle = 'rgba(11,18,32,0.75)';
    ctx.beginPath();
    ctx.arc(edgeMarker.x, edgeMarker.y, Math.max(6.5, size * 0.065), 0, TAU);
    ctx.fill();
    drawDiamond(ctx, edgeMarker.x, edgeMarker.y, Math.max(4.2, size * 0.042), targetColor);
  }

  // taxi arrow always in the centre pointing up
  const a = Math.max(6, size * 0.07);
  ctx.save();
  ctx.translate(c, c);
  ctx.fillStyle = MINIMAP_COLORS.taxi;
  ctx.strokeStyle = '#0b1220';
  ctx.lineWidth = Math.max(1.2, size * 0.012);
  ctx.beginPath();
  ctx.moveTo(0, -a * 1.15);
  ctx.lineTo(a * 0.82, a * 0.95);
  ctx.lineTo(0, a * 0.45);
  ctx.lineTo(-a * 0.82, a * 0.95);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // north tick
  const nx = Math.sin(theta);
  const ny = -Math.cos(theta);
  const nr = R - Math.max(8, size * 0.075);
  ctx.fillStyle = MINIMAP_COLORS.north;
  ctx.font = `700 ${Math.max(8, size * 0.085)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', c + nx * nr, c + ny * nr);
  ctx.restore();

  // rim
  ctx.beginPath();
  ctx.arc(c, c, R, 0, TAU);
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawDiamond(ctx, x, y, r, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = color;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.3, r * 0.28);
  ctx.beginPath();
  ctx.rect(-r * 0.72, -r * 0.72, r * 1.44, r * 1.44);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
