'use strict';
// Satellites offered in the selector, and how each logbook spells their names.
const sat = (id, label, satName, band, bandRx, group) => ({ id: `cat:${id}`, name: label, satName, band, bandRx, group, direct: true, propMode: 'SAT', satMode: '', ifFrom: '', ifTo: '', dial: '', tx: '', rx: '', mode: '', comment: '' });
const L = 'Linear transponders (FT8, FT4, SSB, CW)';
const F = 'FM satellites';
const P = 'Packet satellites';
const CATALOG = [
  sat('rs44', 'RS-44', 'RS-44', '2m', '70cm', L),
  sat('ao7b', 'AO-7 mode B', 'AO-7', '70cm', '2m', L),
  sat('ao7a', 'AO-7 mode A', 'AO-7', '2m', '10m', L),
  sat('ao73', 'AO-73 (FUNcube-1)', 'AO-73', '70cm', '2m', L),
  sat('fo29', 'FO-29', 'FO-29', '2m', '70cm', L),
  sat('jo97', 'JO-97', 'JO-97', '70cm', '2m', L),
  sat('to108', 'TO-108 (CAS-6)', 'TO-108', '70cm', '2m', L),
  sat('mo122', 'MO-122 (MESAT-1)', 'MO-122', '2m', '70cm', L),
  sat('iss', 'ISS repeater', 'ISS', '2m', '70cm', F),
  sat('so50', 'SO-50', 'SO-50', '2m', '70cm', F),
  sat('ao123', 'AO-123 (ASRTU-1)', 'AO-123', '2m', '70cm', F),
  sat('ao91', 'AO-91', 'AO-91', '70cm', '2m', F),
  sat('ao27', 'AO-27', 'AO-27', '2m', '70cm', F),
  sat('io86', 'IO-86', 'IO-86', '2m', '70cm', F),
  sat('po101', 'PO-101', 'PO-101', '70cm', '2m', F),
  sat('so131', 'SO-131', 'SO-131', '2m', '70cm', F),
  sat('so132', 'SO-132', 'SO-132', '10m', '70cm', F),
  sat('ho68', 'HO-68', 'HO-68', '2m', '70cm', F),
  sat('qmr2', 'QMR-KWT-2', 'QMR-KWT-2', '2m', '70cm', F),
  sat('taurus', 'TAURUS-1', 'TAURUS-1', '2m', '70cm', F),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => sat(`tev2${n}`, `TEVEL2-${n}`, `TEVEL2-${n}`, '2m', '70cm', F)),
  sat('issp', 'ISS packet, 2m', 'ISS', '2m', '2m', P),
  sat('issu', 'ISS packet, 70cm', 'ISS', '70cm', '70cm', P),
  sat('io117', 'IO-117 (GreenCube)', 'IO-117', '70cm', '70cm', P),
  sat('sonate2', 'SONATE-2', 'SONATE-2', '2m', '2m', P),
  sat('no44', 'NO-44', 'NO-44', '2m', '2m', P),
  sat('knack2', 'KNACKSAT-2', 'KNACKSAT-2', '2m', '2m', P),
];

// Names on ARRL's published LoTW satellite list, December 2026.
const LOTW = ('AISAT1 AO-10 AO-13 AO-16 AO-21 AO-24 AO-27 AO-3 AO-4 AO-40 AO-51 AO-6 AO-7 AO-73 AO-8 AO-85 AO-91 AO-92 AO-109 AO-123 ARISS BO-102 BY70-1 CAS-3H CAS-4A CAS-4B DO-64 EO-79 EO-88 ESEO FO-12 FO-20 FO-29 FO-99 FS-3 HO-68 HO-107 HO-113 IO-86 IO-117 INSPR7 JO-97 KEDR LEDSAT LO-19 LO-78 LO-87 LO-90 MAYA-3 MAYA-4 MIREX MO-112 MO-122 NO-44 NO-83 NO-84 NO-103 NO-104 PO-101 QO-100 RS-1 RS-10 RS-11 RS-12 RS-13 RS-15 RS-2 RS-44 RS-5 RS-6 RS-7 RS-8 RS95S SAREX SONATE SO-35 SO-41 SO-50 SO-121 SO-124 SO-125 TAURUS TEV2-1 TEV2-2 TEV2-3 TEV2-4 TEV2-5 TEV2-6 TEV2-7 TEV2-8 TEV2-9 TEVEL1 TEVEL2 TEVEL3 TEVEL4 TEVEL5 TEVEL6 TEVEL7 TEVEL8 TO-108 UKUBE1 UO-14 UVSQ VO-52 XW-2A XW-2B XW-2C XW-2D XW-2E XW-2F').split(' ');

const SPELL = {
  lotw: { ISS: 'ARISS', 'SONATE-2': 'SONATE', 'TAURUS-1': 'TAURUS', ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`TEVEL2-${n}`, `TEV2-${n}`])) },
  eqsl: { ARISS: 'ISS', SONATE: 'SONATE-2', TAURUS: 'TAURUS-1', 'TO-108': 'CAS-6', 'MO-122': 'MESAT-1', ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`TEV2-${n}`, `TEVEL2-${n}`])) },
};
const spelled = (service, name) => (SPELL[service] && SPELL[service][String(name).toUpperCase()]) || name;

const NAMES = [...new Set([...CATALOG.map((c) => c.satName), ...LOTW])];
const flat = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const EXACT = new Map(NAMES.map((n) => [n.toUpperCase(), n]));
const LOOSE = new Map();
for (const n of NAMES) LOOSE.set(flat(n), LOOSE.has(flat(n)) ? null : n); // null: two names look alike, so do not guess
// Turns rs44, RS 44 or rs-44 into RS-44. Names it does not know are left as typed.
function tidy(name) {
  const t = String(name || '').trim().replace(/\s+/g, ' ');
  return EXACT.get(t.toUpperCase()) || LOOSE.get(flat(t)) || t;
}
const onLotw = (name) => LOTW.includes(String(spelled('lotw', tidy(name))).toUpperCase());

// Satellite mode codes that eQSL accepts, by uplink and downlink band.
const CODES = { '13cm/3cm': 'SX', '2m/70cm': 'VU', '70cm/2m': 'UV', '2m/2m': 'VV', '70cm/70cm': 'UU', '2m/10m': 'A', '10m/70cm': 'AU', '15m/70cm': 'HU', '23cm/70cm': 'LU', '23cm/2m': 'LV', '15m/10m': 'K', '15m/2m': 'T' };
const modeCode = (up, down) => CODES[`${up}/${down || up}`] || '';

module.exports = { CATALOG, LOTW, NAMES, spelled, tidy, onLotw, modeCode };
