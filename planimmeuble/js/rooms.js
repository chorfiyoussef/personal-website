// What each room type is made of and what goes in it. One row per room kind.
//
//   floor   material of the floor finish, or null for no floor (a void, the lift shaft)
//   wall    material of the room's wall faces; EXT means the floor's exterior finish
//   walk    whether the visitor may stand there in walk mode
//   layout  furnishing plan in layout.js, or null
//   light   ceiling light in walk mode: 'pendant', 'spot', or null
//   outdoor open to the sky (full daylight in walk mode)

export const EXT = 'EXT';

export const ROOM_KINDS = {
  salon:    { floor: 'oak', wall: 'plaster', walk: true, layout: 'salon', light: 'pendant' },
  chambre:  { floor: 'oak', wall: 'plaster', walk: true, layout: 'chambre', light: 'pendant' },
  cuisine:  { floor: 'kitchen_tile', wall: 'plaster', walk: true, layout: 'cuisine', light: 'spot' },
  sdb:      { floor: 'stone_tile', wall: 'marble_wall', walk: true, layout: 'sdb', light: 'spot' },
  dr:       { floor: 'oak', wall: 'plaster', walk: true, layout: 'dr', light: 'spot' },
  loge:     { floor: 'oak', wall: 'plaster', walk: true, layout: 'loge', light: 'pendant' },
  hall:     { floor: 'oak', wall: 'plaster', walk: true, layout: null, light: 'spot' },
  magasin:  { floor: 'travertine', wall: 'plaster', walk: true, layout: null, light: 'spot' },
  entree:   { floor: 'travertine', wall: EXT, walk: true, layout: 'porch', light: 'spot' },
  palier:   { floor: 'travertine', wall: 'plaster', walk: true, layout: null, light: 'spot' },
  escalier: { floor: 'travertine', wall: 'plaster', walk: true, layout: null, light: 'spot' },
  asc:      { floor: 'steel', wall: 'plaster', walk: false, layout: null, light: null },
  terrasse: { floor: 'travertine', wall: EXT, walk: true, layout: 'outdoor', light: null, outdoor: true },
  balcon:   { floor: 'travertine', wall: EXT, walk: true, layout: 'outdoor', light: null, outdoor: true },
  cour:     { floor: 'stone_tile', wall: EXT, walk: true, layout: 'outdoor', light: null, outdoor: true },
  vide:     { floor: null, wall: EXT, walk: false, layout: null, light: null },
  rampe:    { floor: 'concrete', wall: 'concrete_wall', walk: false, layout: null, light: null },
  parking:  { floor: 'concrete', wall: 'concrete_wall', walk: true, layout: null, light: 'tube' },
  place:    { floor: 'concrete', wall: 'concrete_wall', walk: true, layout: 'bay', light: null },
  cave:     { floor: 'concrete', wall: 'concrete_wall', walk: true, layout: null, light: 'tube' },
  reserve:  { floor: 'concrete', wall: 'concrete_wall', walk: true, layout: null, light: null },
};

/** The kind of a room: its type, with unlabelled rooms read as halls (or parking in the basement). */
export function roomKind(floorId, type) {
  if (type && ROOM_KINDS[type]) return type;
  return floorId === 'sous-sol' ? 'parking' : 'hall';
}

/** Sill and head heights above the floor, in metres. */
export const WINDOW_KINDS = {
  window: { sill: 0.95, head: 2.2, mullionEvery: 1.3 },
  french: { sill: 0.0, head: 2.25, mullionEvery: 1.1 },
  shop:   { sill: 0.1, head: 2.6, mullionEvery: 1.4 },
  vent:   { sill: 2.1, head: 2.5, mullionEvery: 1.5 },
};

export const DOOR_HEAD = 2.15;

/** Exterior finish per floor: white render, wood cladding on the 4e étage. */
export const EXTERIOR = (floorId) => (floorId === 'etage4' ? 'cladding' : 'render');

/** Floor-picker labels, bottom to top. */
export const FLOOR_LABELS = {
  'sous-sol': 'Sous-sol',
  rdc: 'RDC',
  etage1: '1er',
  etage2: '2e',
  etage3: '3e',
  etage4: '4e',
  terrasse: 'Terrasse',
};
