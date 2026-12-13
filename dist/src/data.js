// ─────────────────────────────────────────────────────────────
// APEX NIGHTS — game data. All cars are original designs inspired
// by the great German and Italian performance machines.
// ─────────────────────────────────────────────────────────────

export const ROAD_LINES = [-880, -720, -560, -400, -240, -80, 80, 240, 400, 560, 720, 880];
export const RING = 1000;
export const CITY_HALF = 1120;
export const WORLD_HALF = 1300;
export const BLOCK = 160;
export const ROAD_WIDTH = 32;

export const WORLD_BOUNDS = 1270;

// Broad diagonal boulevards. The orthogonal grid is the traffic backbone; these
// cut across it like the radial streets of an old European city, so the skyline
// and the map stop reading as squared-off graph paper. Polylines are trimmed by
// the city builder so they never run through a garage, landmark or parkour set.
export const AVENUES = [
  {
    id: 'grand', name: 'GRAND AVENUE', width: 30,
    pts: [[-1000, -760], [-800, -560], [-620, -380], [-420, -240], [-200, -120], [20, 20], [240, 140], [460, 280], [680, 440], [900, 600], [1000, 680]],
  },
  {
    id: 'north', name: 'NORTHGATE AVENUE', width: 26,
    pts: [[-1000, -160], [-720, -60], [-480, 60], [-240, 160], [0, 260], [200, 400], [400, 520], [600, 640], [800, 800], [1000, 900]],
  },
  { id: 'ne', width: 24, pts: [[520, -1000], [760, -760], [1000, -520]] },
  { id: 'sw', width: 24, pts: [[-1000, 520], [-760, 760], [-520, 1000]] },
  { id: 'se', width: 24, pts: [[520, 1000], [760, 760], [1000, 520]] },
  { id: 'nw', width: 24, pts: [[-1000, -520], [-760, -760], [-520, -1000]] },
];

// Whole city blocks turned into parkland and woods, matching the green wedges
// of the reference map. Centres are multiples of 160 and clear of every
// landmark, garage, fuel stop and parkour set.
export const GREEN_CELLS = new Set([
  '-640,-800', '-480,-800', '-320,-800',
  '-800,-640', '-640,-640', '-480,-640',
  '-800,-480', '-640,-480',
  '-800,-320', '-640,-320',
  '-800,-160', '-800,0', '-800,160', '-800,320', '-800,480', '-800,640',
  '-320,-160', '-320,160', '-640,160', '320,-640', '640,320',
  '-320,800', '480,800', '640,800',
]);

// Drivable harbour cable bridges off the eastern waterfront (deck centre z).
export const COAST_BRIDGES = [0, -760, 760];

export const BRANDS = {
  BAVARIS: { country: 'MUNICH', hue: '#3f7bd6' },
  STUTTGAR: { country: 'STUTTGART', hue: '#c9d0d8' },
  ZUFFEN: { country: 'STUTTGART', hue: '#d6b25e' },
  SAKURA: { country: 'TOKYO', hue: '#d43a3a' },
  DETROIT: { country: 'MOTOR CITY', hue: '#e0822e' },
  MARANELLO: { country: 'MARANELLO', hue: '#d11f2a' },
  AERO: { country: 'MODENA', hue: '#25e0ff' },
};

export const PAINTS = [
  { id: 'white', name: 'ALPINE WHITE', hex: '#e9ebe7', price: 0 },
  { id: 'black', name: 'JET BLACK', hex: '#0c0e11', price: 600 },
  { id: 'nardo', name: 'NARDO GREY', hex: '#8c9095', price: 600 },
  { id: 'portimao', name: 'PORTIMAO BLUE', hex: '#1d5aa6', price: 600 },
  { id: 'sakhir', name: 'SAKHIR ORANGE', hex: '#c94a1b', price: 750 },
  { id: 'green', name: 'ISLE GREEN', hex: '#0e4a3b', price: 750 },
  { id: 'rosso', name: 'ROSSO CORSA', hex: '#a8121e', price: 900 },
  { id: 'silver', name: 'TITAN SILVER', hex: '#b7bec7', price: 650 },
  { id: 'purple', name: 'MIDNIGHT VIOLET', hex: '#2c1c4d', price: 900 },
  { id: 'yellow', name: 'RACING YELLOW', hex: '#e5b200', price: 800 },
  { id: 'blue', name: 'MIAMI CYAN', hex: '#169bb8', price: 800 },
  { id: 'british', name: 'BRITISH RACING', hex: '#1f4a37', price: 700 },
];

export const FINISHES = [
  { id: 'metallic', name: 'METALLIC' },
  { id: 'gloss', name: 'GLOSS' },
  { id: 'matte', name: 'MATTE' },
];

export const RIMS = [
  { id: 'sport', name: 'SPORT 5', price: 0, color: '#c9d2dc' },
  { id: 'mesh', name: 'MESH FORGED', price: 2400, color: '#2e333a' },
  { id: 'deep', name: 'DEEP DISH', price: 2800, color: '#d7dde5' },
  { id: 'multi', name: 'MULTI-SPOKE', price: 3200, color: '#b48a4a' },
];

export const SPOILERS = [
  { id: 'none', name: 'CLEAN', price: 0 },
  { id: 'lip', name: 'LIP SPOILER', price: 0 },
  { id: 'gt', name: 'GT WING', price: 2200 },
  { id: 'duck', name: 'DUCKTAIL', price: 1400 },
];

export const NEONS = [
  { id: 'none', name: 'OFF', hex: null, price: 0 },
  { id: 'cyan', name: 'CYAN', hex: '#25e0ff', price: 3200 },
  { id: 'magenta', name: 'MAGENTA', hex: '#ff2fa0', price: 3200 },
  { id: 'lime', name: 'LIME', hex: '#9dff3b', price: 3200 },
  { id: 'amber', name: 'AMBER', hex: '#ffb020', price: 3200 },
];

export const CARS = [
  {
    id: 'sp320',
    brand: 'BAVARIS', name: 'SP 320', cls: 'SPORT SEDAN',
    price: 0, tagline: 'Balanced rear-drive starter with room to grow.',
    power: 255, mass: 1520, drive: 'RWD', grip: 1.0, brake: 1.0, handling: 1.0,
    topSpeed: 252, accel: 6.1, shift: 1.0,
    color: '#2f6fa8',
    shape: {
      type: 'sedan', length: 4.72, width: 1.87, height: 1.44, wheelbase: 2.86,
      track: 1.59, wheelR: 0.345, belt: 0.98, hood: 0.93, roof: 1.44,
      cabin: [0.92, 0.28, -0.88, -1.58], grille: 'kidney', lights: 'ring',
      exhaust: 2, arch: 0.43,
    },
  },
  {
    id: 's13',
    brand: 'SAKURA', name: 'S 13', cls: 'DRIFT COUPE',
    price: 17500, tagline: 'Featherweight rear-drive icon. Made to slide.',
    power: 280, mass: 1240, drive: 'RWD', grip: 1.04, brake: 0.96, handling: 1.14,
    topSpeed: 252, accel: 5.3, shift: 1.05,
    color: '#b9c2cc',
    shape: {
      type: 'coupe', length: 4.47, width: 1.75, height: 1.31, wheelbase: 2.53,
      track: 1.48, wheelR: 0.335, belt: 0.93, hood: 0.88, roof: 1.31,
      cabin: [0.7, 0.12, -0.78, -1.28], grille: 'mesh', lights: 'round',
      exhaust: 2, arch: 0.42, wing: 'duck',
    },
  },
  {
    id: 'sp340',
    brand: 'BAVARIS', name: 'SP 340', cls: 'SPORT FASTBACK',
    price: 21000, tagline: 'The starter grown up — longer, lower and quad-piped.',
    power: 326, mass: 1590, drive: 'RWD', grip: 1.04, brake: 1.02, handling: 1.03,
    topSpeed: 258, accel: 5.4, shift: 1.12,
    color: '#40607a',
    shape: {
      type: 'sedan', length: 4.88, width: 1.9, height: 1.4, wheelbase: 2.93,
      track: 1.63, wheelR: 0.365, belt: 1.0, hood: 0.98, roof: 1.4,
      cabin: [0.99, 0.34, -1.06, -1.78], grille: 'kidney', lights: 'double',
      exhaust: 4, arch: 0.46, wing: 'lip',
    },
  },
  {
    id: 'a45',
    brand: 'STUTTGAR', name: 'A 45 S', cls: 'HYPER HATCH',
    price: 27000, tagline: 'All-wheel-drive pocket rocket with launch control.',
    power: 415, mass: 1555, drive: 'AWD', grip: 1.1, brake: 1.1, handling: 1.1,
    topSpeed: 270, accel: 3.9, shift: 1.22,
    color: '#8f9297',
    shape: {
      type: 'hatch', length: 4.36, width: 1.85, height: 1.45, wheelbase: 2.63,
      track: 1.58, wheelR: 0.35, belt: 0.98, hood: 0.94, roof: 1.45,
      cabin: [0.72, 0.16, -0.82, -1.42], grille: 'panamericana', lights: 'slash',
      exhaust: 2, arch: 0.43, wing: 'lip',
    },
  },
  {
    id: 'sp440',
    brand: 'BAVARIS', name: 'SP 440 M', cls: 'PERFORMANCE COUPE',
    price: 34000, tagline: 'Twin-turbo straight-six, track-tuned chassis.',
    power: 473, mass: 1600, drive: 'RWD', grip: 1.12, brake: 1.1, handling: 1.1,
    topSpeed: 290, accel: 3.9, shift: 1.15,
    color: '#1d5aa6',
    shape: {
      type: 'coupe', length: 4.79, width: 1.9, height: 1.39, wheelbase: 2.86,
      track: 1.62, wheelR: 0.36, belt: 1.0, hood: 0.96, roof: 1.39,
      cabin: [0.78, 0.14, -0.86, -1.48], grille: 'kidney', lights: 'ring',
      exhaust: 4, arch: 0.45, wing: 'lip',
    },
  },
  {
    id: 'nightfall',
    brand: 'DETROIT', name: 'NIGHTFALL 69', cls: 'CLASSIC MUSCLE',
    price: 38000, tagline: 'Big-block soundtrack, skinny tyres, no mercy.',
    power: 505, mass: 1690, drive: 'RWD', grip: 1.0, brake: 0.97, handling: 0.9,
    topSpeed: 275, accel: 4.7, shift: 0.68,
    color: '#2a2f3a',
    shape: {
      type: 'muscle', length: 5.0, width: 1.98, height: 1.4, wheelbase: 2.95,
      track: 1.64, wheelR: 0.37, belt: 1.02, hood: 1.0, roof: 1.4,
      cabin: [0.9, 0.24, -0.7, -1.34], grille: 'blade', lights: 'round',
      exhaust: 2, arch: 0.46, wing: 'duck',
    },
  },
  {
    id: 's43',
    brand: 'STUTTGAR', name: 'S 43', cls: 'AMG-LINE SEDAN',
    price: 42000, tagline: 'All-weather traction with a hand-built twin-turbo V6.',
    power: 385, mass: 1690, drive: 'AWD', grip: 1.08, brake: 1.06, handling: 1.02,
    topSpeed: 268, accel: 4.7, shift: 1.06,
    color: '#8c9095',
    shape: {
      type: 'sedan', length: 4.81, width: 1.9, height: 1.45, wheelbase: 2.87,
      track: 1.6, wheelR: 0.365, belt: 1.0, hood: 0.95, roof: 1.45,
      cabin: [0.95, 0.3, -0.9, -1.62], grille: 'panamericana', lights: 'slash',
      exhaust: 4, arch: 0.44,
    },
  },
  {
    id: 'sakura',
    brand: 'SAKURA', name: 'GT-X', cls: 'SUPER GT AWD',
    price: 65000, tagline: 'Godzilla. Launch control. No excuses.',
    power: 565, mass: 1750, drive: 'AWD', grip: 1.18, brake: 1.12, handling: 1.08,
    topSpeed: 315, accel: 3.2, shift: 1.32,
    color: '#4b5057',
    shape: {
      type: 'coupe', length: 4.71, width: 1.9, height: 1.37, wheelbase: 2.78,
      track: 1.62, wheelR: 0.365, belt: 0.99, hood: 0.96, roof: 1.37,
      cabin: [0.72, 0.16, -0.8, -1.34], grille: 'mesh', lights: 'quad',
      exhaust: 2, arch: 0.45, wing: 'gt',
    },
  },
  {
    id: 'venom',
    brand: 'DETROIT', name: 'VENOM V8', cls: 'MUSCLE COUPE',
    price: 58000, tagline: 'Naturally aspirated 7.0 litres. Tyres hate it.',
    power: 717, mass: 1780, drive: 'RWD', grip: 1.05, brake: 1.02, handling: 0.92,
    topSpeed: 328, accel: 3.6, shift: 0.8,
    color: '#c94a1b',
    shape: {
      type: 'muscle', length: 5.02, width: 2.0, height: 1.35, wheelbase: 2.94,
      track: 1.66, wheelR: 0.37, belt: 1.0, hood: 0.99, roof: 1.35,
      cabin: [0.82, 0.18, -0.7, -1.3], grille: 'blade', lights: 'quad',
      exhaust: 4, arch: 0.46, wing: 'duck',
    },
  },
  {
    id: 'rs3',
    brand: 'ZUFFEN', name: 'RS-3', cls: 'REAR-ENGINE SPORTS',
    price: 79000, tagline: 'Rear-engined precision. Rewards the brave.',
    power: 518, mass: 1580, drive: 'RWD', grip: 1.24, brake: 1.16, handling: 1.2,
    topSpeed: 316, accel: 3.3, shift: 1.38,
    color: '#d6b25e',
    shape: {
      type: 'super', length: 4.55, width: 1.9, height: 1.31, wheelbase: 2.46,
      track: 1.6, wheelR: 0.36, belt: 0.93, hood: 0.86, roof: 1.31,
      cabin: [0.62, 0.08, -0.85, -1.35], grille: 'blade', lights: 'round',
      exhaust: 2, arch: 0.46, wing: 'duck',
    },
  },
  {
    id: 'gtm',
    brand: 'BAVARIS', name: 'GT-M', cls: 'GRAND TOURER',
    price: 88000, tagline: '617 horsepower of autobahn missile.',
    power: 617, mass: 1850, drive: 'AWD', grip: 1.16, brake: 1.14, handling: 1.06,
    topSpeed: 305, accel: 3.3, shift: 1.2,
    color: '#0c0e11',
    shape: {
      type: 'coupe', length: 4.89, width: 1.95, height: 1.36, wheelbase: 2.84,
      track: 1.65, wheelR: 0.375, belt: 1.01, hood: 0.97, roof: 1.36,
      cabin: [0.86, 0.2, -0.86, -1.52], grille: 'kidney', lights: 'laser',
      exhaust: 4, arch: 0.46, wing: 'lip',
    },
  },
  {
    id: 'gt63',
    brand: 'STUTTGAR', name: 'GT 63 S', cls: 'FOUR-DOOR SUPER',
    price: 96000, tagline: 'Affalterbach fury in a tailored suit.',
    power: 630, mass: 2050, drive: 'AWD', grip: 1.15, brake: 1.18, handling: 1.02,
    topSpeed: 315, accel: 3.4, shift: 1.3,
    color: '#0f4a3b',
    shape: {
      type: 'sedan', length: 5.06, width: 1.96, height: 1.45, wheelbase: 2.96,
      track: 1.66, wheelR: 0.38, belt: 1.03, hood: 0.99, roof: 1.45,
      cabin: [0.98, 0.3, -0.92, -1.68], grille: 'panamericana', lights: 'slash',
      exhaust: 4, arch: 0.47, wing: 'gt',
    },
  },
  {
    id: 'modele',
    brand: 'VOLTA', name: 'MODEL E', cls: 'ELECTRIC SPORT SEDAN',
    price: 61000, tagline: 'Dual-motor silence, 0-100 in 3.1 seconds.',
    power: 670, mass: 2060, drive: 'AWD', grip: 1.16, brake: 1.12, handling: 1.06,
    topSpeed: 250, accel: 3.1, shift: 1.25,
    color: '#d7dade',
    shape: {
      type: 'sedan', length: 4.98, width: 1.96, height: 1.45, wheelbase: 2.96,
      track: 1.66, wheelR: 0.365, belt: 0.99, hood: 0.95, roof: 1.45,
      cabin: [0.9, 0.2, -1.02, -1.78], grille: 'ev', lights: 'bar',
      exhaust: 0, arch: 0.45, wing: 'lip',
    },
  },
  {
    id: 'voltx',
    brand: 'VOLTA', name: 'MODEL X', cls: 'ELECTRIC SUV',
    price: 64000, tagline: 'Seven seats, two motors, one silent punch.',
    power: 670, mass: 2450, drive: 'AWD', grip: 1.1, brake: 1.1, handling: 0.98,
    topSpeed: 255, accel: 3.9, shift: 1.2,
    color: '#cfd4da',
    shape: {
      type: 'suv', length: 5.03, width: 2.0, height: 1.68, wheelbase: 2.96,
      track: 1.68, wheelR: 0.39, belt: 1.12, hood: 1.06, roof: 1.68,
      cabin: [0.92, 0.18, -1.05, -1.8], grille: 'ev', lights: 'bar',
      exhaust: 0, arch: 0.48, wing: 'lip',
    },
  },
  {
    id: 'roma',
    brand: 'MARANELLO', name: 'ROMA GT', cls: 'GRAND TOURER',
    price: 124000, tagline: 'Elegant front-engine V8. Corkscrew exhaust note.',
    power: 612, mass: 1570, drive: 'RWD', grip: 1.2, brake: 1.16, handling: 1.14,
    topSpeed: 320, accel: 3.4, shift: 1.42,
    color: '#2f3a52',
    shape: {
      type: 'coupe', length: 4.65, width: 1.94, height: 1.29, wheelbase: 2.67,
      track: 1.63, wheelR: 0.365, belt: 0.92, hood: 0.86, roof: 1.29,
      cabin: [0.62, 0.06, -0.82, -1.32], grille: 'mesh', lights: 'blade',
      exhaust: 2, arch: 0.46, wing: 'lip',
    },
  },
  {
    id: 'rosso',
    brand: 'MARANELLO', name: 'F8 ROSSA', cls: 'MID-ENGINE SUPER',
    price: 148000, tagline: 'A screaming twin-turbo V8 behind your ears.',
    power: 710, mass: 1435, drive: 'RWD', grip: 1.28, brake: 1.25, handling: 1.24,
    topSpeed: 340, accel: 2.9, shift: 1.5,
    color: '#a8121e',
    shape: {
      type: 'super', length: 4.62, width: 1.98, height: 1.22, wheelbase: 2.66,
      track: 1.67, wheelR: 0.365, belt: 0.9, hood: 0.82, roof: 1.22,
      cabin: [0.58, 0.04, -0.72, -1.24], grille: 'mesh', lights: 'blade',
      exhaust: 2, arch: 0.47, wing: 'duck',
    },
  },
  {
    id: 'aero',
    brand: 'AERO', name: 'V12 HYPER', cls: 'HYPERCAR',
    price: 265000, tagline: 'A thousand horsepower of ground-effect madness.',
    power: 1000, mass: 1390, drive: 'AWD', grip: 1.32, brake: 1.3, handling: 1.28,
    topSpeed: 382, accel: 2.4, shift: 1.55,
    color: '#169bb8',
    unlockWins: 5,
    shape: {
      type: 'hyper', length: 4.92, width: 2.06, height: 1.14, wheelbase: 2.74,
      track: 1.7, wheelR: 0.375, belt: 0.86, hood: 0.78, roof: 1.14,
      cabin: [0.5, 0.0, -0.66, -1.18], grille: 'blade', lights: 'laser',
      exhaust: 2, arch: 0.49, wing: 'gt',
    },
  },
  {
    id: 'apexr',
    brand: 'AERO', name: 'APEX R', cls: 'TRACK HYPERCAR',
    price: 435000, tagline: 'Aero-assisted, 1250 hp, built for the ring.',
    power: 1250, mass: 1190, drive: 'AWD', grip: 1.36, brake: 1.36, handling: 1.34,
    topSpeed: 402, accel: 2.1, shift: 1.6,
    color: '#ff5a1f',
    unlockWins: 8,
    shape: {
      type: 'hyper', length: 4.86, width: 2.08, height: 1.12, wheelbase: 2.72,
      track: 1.72, wheelR: 0.375, belt: 0.84, hood: 0.76, roof: 1.12,
      cabin: [0.48, -0.02, -0.62, -1.14], grille: 'blade', lights: 'laser',
      exhaust: 2, arch: 0.5, wing: 'gt',
    },
  },
  {
    id: 'velocita',
    brand: 'MARANELLO', name: 'VELOCITA 812', cls: 'AUTOMATIC V12 GT',
    price: 198000, tagline: 'A grand-tourer with paddle-free lightning shifts.',
    power: 805, mass: 1540, drive: 'RWD', grip: 1.24, brake: 1.22, handling: 1.18,
    topSpeed: 354, accel: 2.8, shift: 1.62, automatic: true, transmission: '7-SPEED DCT',
    color: '#8c1020', unlockWins: 6,
    shape: {
      type: 'coupe', length: 4.72, width: 1.97, height: 1.25, wheelbase: 2.7,
      track: 1.66, wheelR: 0.37, belt: 0.9, hood: 0.84, roof: 1.25,
      cabin: [0.62, 0.04, -0.76, -1.28], grille: 'mesh', lights: 'blade',
      exhaust: 4, arch: 0.47, wing: 'lip',
    },
  },
  {
    id: 'eclipsegt',
    brand: 'ZUFFEN', name: 'ECLIPSE GT', cls: 'AUTOMATIC AWD SUPER',
    price: 245000, tagline: 'All-wheel-drive precision with seamless launch control.',
    power: 780, mass: 1490, drive: 'AWD', grip: 1.3, brake: 1.26, handling: 1.27,
    topSpeed: 362, accel: 2.5, shift: 1.7, automatic: true, transmission: '8-SPEED PDK',
    color: '#d9b25f', unlockWins: 8,
    shape: {
      type: 'super', length: 4.62, width: 1.98, height: 1.2, wheelbase: 2.65,
      track: 1.68, wheelR: 0.37, belt: 0.87, hood: 0.8, roof: 1.2,
      cabin: [0.55, 0.0, -0.7, -1.2], grille: 'blade', lights: 'laser',
      exhaust: 4, arch: 0.48, wing: 'gt',
    },
  },
  {
    id: 'nightdrive',
    brand: 'AERO', name: 'NIGHTDRIVE X', cls: 'AUTOMATIC HYPERCAR',
    price: 318000, tagline: 'Hybrid torque, active aero and zero hesitation.',
    power: 940, mass: 1320, drive: 'AWD', grip: 1.35, brake: 1.34, handling: 1.32,
    topSpeed: 386, accel: 2.2, shift: 1.8, automatic: true, transmission: '9-SPEED DCT',
    color: '#23c8d9', unlockWins: 10,
    shape: {
      type: 'hyper', length: 4.88, width: 2.04, height: 1.12, wheelbase: 2.74,
      track: 1.71, wheelR: 0.38, belt: 0.84, hood: 0.75, roof: 1.12,
      cabin: [0.48, -0.02, -0.63, -1.16], grille: 'blade', lights: 'laser',
      exhaust: 2, arch: 0.5, wing: 'gt',
    },
  },
  {
    id: 'royalawd',
    brand: 'STUTTGAR', name: 'ROYAL AWD', cls: 'AUTOMATIC EXECUTIVE GT',
    price: 276000, tagline: 'Executive comfort hiding a four-digit launch.',
    power: 735, mass: 1870, drive: 'AWD', grip: 1.2, brake: 1.25, handling: 1.1,
    topSpeed: 338, accel: 2.9, shift: 1.5, automatic: true, transmission: '9-SPEED AUTO',
    color: '#1b4b3f', unlockWins: 9,
    shape: {
      type: 'sedan', length: 5.08, width: 1.98, height: 1.43, wheelbase: 2.98,
      track: 1.68, wheelR: 0.38, belt: 1.0, hood: 0.98, roof: 1.43,
      cabin: [0.98, 0.28, -0.94, -1.7], grille: 'panamericana', lights: 'slash',
      exhaust: 4, arch: 0.48, wing: 'lip',
    },
  },
  {
    id: 'monarchx',
    brand: 'DETROIT', name: 'MONARCH X', cls: 'AUTOMATIC ELECTRIC GT',
    price: 365000, tagline: 'Instant electric thrust with an intelligent single-speed box.',
    power: 1100, mass: 2140, drive: 'AWD', grip: 1.28, brake: 1.3, handling: 1.12,
    topSpeed: 345, accel: 2.0, shift: 1.9, automatic: true, transmission: 'SINGLE-SPEED AUTO',
    color: '#7d8d9c', unlockWins: 12,
    shape: {
      type: 'coupe', length: 5.0, width: 2.02, height: 1.3, wheelbase: 2.92,
      track: 1.7, wheelR: 0.39, belt: 0.94, hood: 0.86, roof: 1.3,
      cabin: [0.78, 0.1, -0.98, -1.66], grille: 'ev', lights: 'bar',
      exhaust: 0, arch: 0.5, wing: 'gt',
    },
  },
];

export const CAR_BY_ID = Object.fromEntries(CARS.map((c) => [c.id, c]));

export const UPGRADES = [
  { id: 'engine', name: 'ENGINE', desc: '+7% power per stage', max: 5, base: 3400, grow: 1.55 },
  { id: 'turbo', name: 'TURBOCHARGER', desc: '+9% power, +2% top speed', max: 4, base: 4600, grow: 1.6 },
  { id: 'gearbox', name: 'GEARBOX', desc: 'Faster shifts, +3% top speed', max: 4, base: 3100, grow: 1.5 },
  { id: 'tires', name: 'TYRES', desc: '+5% cornering grip', max: 5, base: 2700, grow: 1.48 },
  { id: 'suspension', name: 'SUSPENSION', desc: '+4% steering and stability', max: 4, base: 2500, grow: 1.45 },
  { id: 'brakes', name: 'BRAKES', desc: '+9% braking force', max: 4, base: 2300, grow: 1.45 },
  { id: 'weight', name: 'WEIGHT REDUCTION', desc: '-3.5% mass per stage', max: 4, base: 3900, grow: 1.6 },
  { id: 'nitro', name: 'NITROUS', desc: 'Stronger, longer boost', max: 3, base: 5200, grow: 1.8 },
];

export function emptyUpgrades() {
  return Object.fromEntries(UPGRADES.map((u) => [u.id, 0]));
}
export function emptyCosmetics(color) {
  return {
    paint: color || '#e9ebe7',
    finish: 'metallic',
    rimStyle: 'sport',
    rimColor: '#c9d2dc',
    spoiler: 'lip',
    neon: 'none',
    rideHeight: 0,
  };
}
export function upgradeCost(up, level) {
  if (level >= up.max) return 0;
  return Math.round((up.base * Math.pow(up.grow, level)) / 100) * 100;
}

// The wardrobe a split-screen driver may wear: only what the career save has
// already bought for that car, plus the stock parts it shipped with and
// whatever is hanging on it now. Purchases are recorded on the owned-car entry
// (paints hold hexes, the rest hold ids); a car that was never styled has no
// lists, so stock is the whole wardrobe. Nothing here charges money, and
// nothing here writes to the save.
export function ownedStyle(save, carId) {
  const cos = purchasedCosmetics(save, carId);
  const st = (save && save.owned && save.owned[carId]) || null;
  // Paints are recorded as hexes, and a hex can differ from the catalogue only
  // in case, so every comparison here is the case-blind one the garage uses.
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const pick = (list, catalog, worn, key = 'id') => {
    const wanted = new Set((Array.isArray(list) ? list : []).filter((v) => catalog.some((c) => same(c[key], v))).map((v) => String(v).toLowerCase()));
    wanted.add(String(catalog.some((c) => same(c[key], worn)) ? worn : catalog[0][key]).toLowerCase());
    return catalog.filter((c) => wanted.has(String(c[key]).toLowerCase())).map((c) => c[key]);
  };
  return {
    paints: pick(st && st.paints, PAINTS, cos.paint, 'hex'),
    rims: pick(st && st.rims, RIMS, cos.rimStyle),
    spoilers: pick(st && st.spoilers, SPOILERS, cos.spoiler),
    neons: pick(st && st.neons, NEONS, cos.neon),
  };
}

// The cosmetics a career car wears, with the stock defaults underneath so the
// entry can be partial. Rebuilding a session body from this makes it look the
// way the same car looks in single player.
export function purchasedCosmetics(save, carId, paint) {
  const def = CAR_BY_ID[carId] || CAR_BY_ID.sp320;
  const st = (save && save.owned && save.owned[carId]) || null;
  const cos = { ...emptyCosmetics(def.color), ...((st && st.cosmetics) || {}) };
  if (paint) cos.paint = paint;
  return cos;
}

export function computeStats(def, up = {}) {
  const engine = up.engine || 0, turbo = up.turbo || 0, gearbox = up.gearbox || 0;
  const tires = up.tires || 0, susp = up.suspension || 0, brakes = up.brakes || 0;
  const weight = up.weight || 0, nitro = up.nitro || 0;
  const power = def.power * (1 + 0.07 * engine + 0.09 * turbo);
  const mass = def.mass * (1 - 0.035 * weight);
  const grip = def.grip * (1 + 0.05 * tires);
  const brake = def.brake * (1 + 0.09 * brakes);
  const handling = def.handling * (1 + 0.04 * susp);
  const topSpeed = def.topSpeed * (1 + 0.03 * gearbox + 0.02 * turbo);
  const accel = def.accel * Math.pow((def.power / power) * (mass / def.mass), 0.62);
  // Gearbox stage makes shifts quicker as well as stretching top speed.
  const shift = (def.shift || 1) * (1 + 0.08 * gearbox);
  return {
    power, mass, grip, brake, handling, topSpeed, accel, shift,
    nitroLevel: nitro,
    boostCapacity: 100,
    powerW: power * 745.7,
  };
}

// ── Race events ───────────────────────────────────────────────
// Coordinates are intersections of the city road grid so every
// route follows tarmac.
export const RACES = [
  {
    id: 'dockside',
    name: 'DOCKSIDE SPRINT',
    district: 'DOCKSIDE',
    type: 'sprint',
    laps: 1,
    start: { x: -560, z: 400 },
    gates: [
      { x: -560, z: 80 }, { x: -400, z: 80 }, { x: -400, z: -240 },
      { x: -80, z: -240 }, { x: -80, z: 80 }, { x: 240, z: 80 },
    ],
    payout: [10000, 3500, 1400],
    requires: null,
    difficulty: 1,
    rivals: ['sp320', 'sp320', 'sp320'],
    tip: 'Win to unlock DOWNTOWN DASH.',
    blurb: 'A tight sprint from the docks into the financial district. Watch the 90-degree corners.',
  },
  {
    id: 'sunset',
    name: 'SUNSET STRIP',
    district: 'COASTLINE',
    type: 'sprint',
    laps: 1,
    start: { x: 880, z: 400 },
    gates: [
      { x: 880, z: 80 }, { x: 880, z: -240 }, { x: 880, z: -560 },
      { x: 560, z: -560 }, { x: 240, z: -560 },
    ],
    payout: [14000, 4800, 1800],
    requires: 'dockside',
    difficulty: 1.4,
    rivals: ['sp320', 's13', 'sp340'],
    tip: 'Flat-out along the waterfront, then two hard lefts into the night.',
    blurb: 'Sunset boulevard sprint with a fast entry and a technical finish.',
  },
  {
    id: 'downtown',
    name: 'DOWNTOWN DASH',
    district: 'DOWNTOWN',
    type: 'circuit',
    laps: 2,
    start: { x: -240, z: -240 },
    gates: [
      { x: -240, z: 240 }, { x: 240, z: 240 }, { x: 240, z: -240 }, { x: -240, z: -240 },
    ],
    payout: [18000, 6000, 2200],
    requires: 'dockside',
    difficulty: 1.5,
    rivals: ['sp320', 's43', 'sp440'],
    tip: 'Two laps around the towers. Brake before the hairpin at 240.',
    blurb: 'A two-lap circuit circling the neon core of Apex City.',
  },
  {
    id: 'neon',
    name: 'NEON MILE',
    district: 'NORTHGATE',
    type: 'sprint',
    laps: 1,
    start: { x: 400, z: -560 },
    gates: [
      { x: 400, z: -720 }, { x: 400, z: -1000 }, { x: 880, z: -1000 },
      { x: 880, z: -720 }, { x: 880, z: -400 },
    ],
    payout: [24000, 8000, 3000],
    requires: 'downtown',
    difficulty: 2,
    rivals: ['sp440', 's43', 'sakura'],
    tip: 'Deep braking into the ring-road exit. Use nitrous on the straights.',
    blurb: 'Blast north through the city and swing onto the elevated ring road.',
  },
  {
    id: 'harbor',
    name: 'HARBOR GP',
    district: 'COASTLINE',
    type: 'circuit',
    laps: 2,
    start: { x: 400, z: 400 },
    gates: [{ x: 400, z: 720 }, { x: 720, z: 720 }, { x: 720, z: 400 }, { x: 400, z: 400 }],
    payout: [26000, 8800, 3200],
    requires: 'neon',
    difficulty: 2.2,
    rivals: ['sp440', 'a45', 'sakura'],
    tip: 'Four corners per lap — brake early, get on the power early.',
    blurb: 'Tight harbour-side circuit with two long braking zones per lap.',
  },
  {
    id: 'industrial',
    name: 'INDUSTRIAL LOOP',
    district: 'FOUNDRY',
    type: 'circuit',
    laps: 2,
    start: { x: -720, z: 560 },
    gates: [
      { x: -720, z: 880 }, { x: -400, z: 880 }, { x: -400, z: 560 }, { x: -720, z: 560 },
    ],
    payout: [30000, 10000, 3800],
    requires: 'neon',
    difficulty: 2.5,
    rivals: ['sp440', 's43', 'venom'],
    tip: 'Long straights, heavy braking zones. Use the handbrake to rotate.',
    blurb: 'Warehouse district circuit with long full-throttle runs.',
  },
  {
    id: 'coast',
    name: 'COAST RUN',
    district: 'COASTLINE',
    type: 'sprint',
    laps: 1,
    start: { x: 880, z: -720 },
    gates: [
      { x: 880, z: -400 }, { x: 880, z: -80 }, { x: 880, z: 240 },
      { x: 880, z: 560 }, { x: 880, z: 880 },
    ],
    payout: [38000, 13000, 5000],
    requires: 'industrial',
    difficulty: 3,
    rivals: ['gtm', 'sakura', 'gt63'],
    tip: 'Flat-out coastal run. Keep it clean — the seawall is unforgiving.',
    blurb: 'A 1.6 km top-speed duel along the waterfront boulevard.',
  },
  {
    id: 'zenith',
    name: 'ZENITH RUN',
    district: 'WEST END',
    type: 'sprint',
    laps: 1,
    start: { x: -880, z: 880 },
    gates: [
      { x: -880, z: 400 }, { x: -880, z: -80 }, { x: -880, z: -560 }, { x: -880, z: -880 },
    ],
    payout: [46000, 15000, 5600],
    requires: 'coast',
    difficulty: 3.2,
    rivals: ['gt63', 'modele', 'rs3'],
    tip: 'Two kilometres of city edge. Nitrous is worth more than brake here.',
    blurb: 'Long west-edge sprint where top speed decides everything.',
  },
  {
    id: 'midtown',
    name: 'MIDTOWN MAYHEM',
    district: 'MIDTOWN',
    type: 'circuit',
    laps: 3,
    start: { x: 240, z: -240 },
    gates: [
      { x: 720, z: -240 }, { x: 720, z: 240 }, { x: 240, z: 240 }, { x: 240, z: -240 },
    ],
    payout: [50000, 17000, 6500],
    requires: 'coast',
    difficulty: 3.5,
    rivals: ['gtm', 'gt63', 'rs3', 'sakura'],
    tip: 'Three laps, four 90-degree corners. Nitrous out of every apex.',
    blurb: 'Dense midtown circuit — four corners, three laps, no room for error.',
  },
  {
    id: 'ring',
    name: 'RING OF FIRE',
    district: 'RING HIGHWAY',
    type: 'circuit',
    laps: 1,
    start: { x: 80, z: 1000 },
    gates: [
      { x: 1000, z: 1000 }, { x: 1000, z: -1000 }, { x: -1000, z: -1000 },
      { x: -1000, z: 1000 }, { x: 80, z: 1000 },
    ],
    payout: [70000, 22000, 8000],
    requires: 'midtown',
    difficulty: 4,
    rivals: ['gt63', 'rs3', 'rosso', 'gtm'],
    tip: 'One lap of the outer ring — 8 km. Tuck in, use nitrous, brake late.',
    blurb: 'The full outer ring highway. Top speed is everything.',
  },
  {
    id: 'king',
    name: 'KING OF THE CITY',
    district: 'DOWNTOWN',
    type: 'circuit',
    laps: 2,
    start: { x: -240, z: -240 },
    gates: [
      { x: 240, z: -240 }, { x: 240, z: 240 }, { x: 80, z: 240 }, { x: 80, z: 400 },
      { x: -400, z: 400 }, { x: -400, z: -240 }, { x: -240, z: -240 },
    ],
    payout: [130000, 40000, 14000],
    requires: 'ring',
    difficulty: 5,
    rivals: ['rosso', 'aero', 'rs3', 'gt63', 'gtm'],
    tip: 'The final showdown. Everything you have learned, all at once.',
    blurb: 'The city championship. Two laps through every downtown block.',
  },
  {
    id: 'legend',
    name: 'CITY LEGEND',
    district: 'DOWNTOWN',
    type: 'circuit',
    laps: 2,
    start: { x: -400, z: -240 },
    gates: [
      { x: -400, z: 560 }, { x: 720, z: 560 }, { x: 720, z: -240 }, { x: -400, z: -240 },
    ],
    payout: [190000, 55000, 20000],
    requires: 'king',
    difficulty: 5.5,
    rivals: ['apexr', 'aero', 'rosso', 'rs3', 'roma'],
    tip: 'The longest circuit in the city. Two clean laps or nothing.',
    blurb: 'The undisputed final event — a two-lap tour of the entire downtown grid.',
  },
];

export const RACE_BY_ID = Object.fromEntries(RACES.map((r) => [r.id, r]));

export const SPEED_TRAPS = [
  { id: 'trap-east', name: 'EAST RING TRAP', x: 1000, z: 240, target: 250, reward: 3500 },
  { id: 'trap-north', name: 'NORTH RING TRAP', x: 80, z: -1000, target: 245, reward: 3200 },
  { id: 'trap-west', name: 'WEST RING TRAP', x: -1000, z: -400, target: 240, reward: 3400 },
  { id: 'trap-south', name: 'SOUTH RING TRAP', x: 80, z: 1000, target: 240, reward: 3300 },
  { id: 'trap-northgate', name: 'NORTHGATE TRAP', x: 560, z: -1000, target: 235, reward: 3000 },
  { id: 'trap-midtown', name: 'MIDTOWN TRAP', x: -80, z: 240, target: 195, reward: 2600 },
];

export const DRIFT_ZONES = [
  { id: 'drift-midtown', name: 'MIDTOWN SLIDE', x: 240, z: -80, radius: 62, target: 4500, reward: 3000 },
  { id: 'drift-dockside', name: 'DOCKSIDE DRIFT', x: -400, z: 720, radius: 62, target: 3800, reward: 2600 },
  { id: 'drift-harbor', name: 'HARBOR SLIDE', x: 720, z: 560, radius: 62, target: 4200, reward: 3200 },
  { id: 'drift-north', name: 'NORTHGATE SLIDE', x: 400, z: -640, radius: 62, target: 5000, reward: 3400 },
];

export const GARAGE = {
  x: -640, z: 440,
  spawn: { x: -640, z: 402, yaw: 0 },
  zone: { x: -640, z: 442, r: 20 },
  label: 'APEX GARAGE',
};

export const DEALER = {
  x: 600, z: -480,
  zone: { x: 600, z: -480, r: 20 },
  label: 'APEX MOTORS',
};

export const LANDMARKS = [
  { id: 'airport', name: 'APEX CITY AIRPORT', short: 'A', x: 240, z: 800, color: '#7cd6ff', sub: 'TERMINAL 1 · INTERNATIONAL' },
  { id: 'bus', name: 'APEX CENTRAL', short: 'B', x: -480, z: -480, color: '#ffb020', sub: 'BUS TERMINAL' },
  { id: 'market', name: 'APEX AUTO STYLE', short: 'S', x: -160, z: 480, color: '#ffb020', sub: 'WHEELS · LIGHTS' },
  { id: 'tower', name: 'APEX TOWER', short: 'T', x: 160, z: 0, color: '#25e0ff', sub: 'SKYSCRAPER' },
  { id: 'mall', name: 'APEX GALERIA', short: 'L', x: 480, z: 160, color: '#ff5d9e', sub: 'MALL' },
  { id: 'subway-central', name: 'APEX SUBWAY · CENTRAL', short: 'U', x: -160, z: -160, color: '#4f8cff', sub: 'METRO LINE 1' },
  { id: 'subway-north', name: 'APEX SUBWAY · NORTHGATE', short: 'U', x: -160, z: -800, color: '#4f8cff', sub: 'METRO LINE 2' },
  { id: 'subway-coast', name: 'APEX SUBWAY · COASTLINE', short: 'U', x: 800, z: 160, color: '#4f8cff', sub: 'METRO LINE 3' },
  { id: 'airfield-north', name: 'APEX NORTH AIRPORT', short: 'A', x: 240, z: -800, color: '#7cd6ff', sub: 'TERMINAL 3 · EXECUTIVE' },
  { id: 'airfield-south', name: 'APEX SOUTH AIRPORT', short: 'A', x: 0, z: 720, color: '#7cd6ff', sub: 'TERMINAL 2 · REGIONAL' },
];

export const LANDMARK_BY_ID = Object.fromEntries(LANDMARKS.map((l) => [l.id, l]));

export const START_MONEY = 8500;
export const SAVE_KEY = 'apex-nights-save-v1';
export const RACE_START_DELAY = 3.2;
