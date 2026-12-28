/** Hand-drawn line icons, 48 x 48, one stroke weight. */
import type { UpgradeId } from '../systems/upgrades';
import { svg } from './dom';

const box = (inner: string, extra = ''): string => `viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${inner}`;

const UPGRADE: Record<UpgradeId, string> = {
  limbs: '<path d="M6 40c6 2 13 0 17-6 5-8 0-17 7-23 5-4 12-1 12 5 0 5-6 7-9 4"/><path d="M12 44c9 1 17-3 21-11 3-6 1-10 5-13"/><circle cx="19" cy="42" r="1.6"/><circle cx="26" cy="38" r="1.6"/><circle cx="30.500" cy="32" r="1.500"/><circle cx="32.500" cy="25.500" r="1.300"/>',
  jet: '<path d="M8 24c7-10 17-14 32-14-2 14-8 23-19 27"/><path d="M8 24c5 1 11 6 13 13"/><path d="M12 33 5 40M17 38l-5 7M8 30l-4 3"/><circle cx="29" cy="20" r="3.500"/>',
  mantle: '<path d="M24 4c9 6 13 15 12 24-1 5-3 8-3 8H15s-2-3-3-8C11 19 15 10 24 4Z"/><path d="M15 36c-1 4-4 6-6 8M21 36c0 4-1 6-2 8M27 36c0 4 1 6 2 8M33 36c1 4 4 6 6 8"/><path d="m18 17 11 9M20 23l3-4M24 26l3-4"/>',
  well: '<path d="M6 14c8-6 28-6 36 0M10 21c6-4 22-4 28 0M15 28c4-3 14-3 18 0"/><path d="M24 44V30M24 30l-5 5M24 30l5 5"/><circle cx="14" cy="39" r="1.800"/><circle cx="35" cy="37" r="2.400"/><circle cx="33" cy="44" r="1.200"/>',
  suckers: '<circle cx="17" cy="17" r="11"/><circle cx="17" cy="17" r="5"/><circle cx="35" cy="28" r="7.500"/><circle cx="35" cy="28" r="3.200"/><circle cx="22" cy="38" r="5.500"/><circle cx="22" cy="38" r="2.200"/>',
  chitin: '<path d="M24 5c6 4 12 5 17 5 0 16-4 27-17 34C11 37 7 26 7 10c5 0 11-1 17-5Z"/><path d="M8 19c6 3 10 4 16 4s10-1 16-4M11 30c5 2 8 3 13 3s8-1 13-3M24 23v21"/>',
  ink: '<path d="M10 30c-5-1-6-8-1-10-1-7 8-10 12-5 4-6 14-3 13 4 6 0 8 8 2 11 1 6-8 8-11 4-4 5-14 3-15-4Z"/><path d="M18 24c2-2 4-2 6 0s4 2 6 0M15 41c1 1 1 2 1 3M31 40c-1 1-1 2-1 4"/>',
  appetite: '<path d="M10 20C12 9 24 5 38 9c-8 2-12 6-13 13-5-3-10-3-15-2Z"/><path d="M12 27c4-1 9 0 12 3 1 6 5 10 12 11-13 4-23-2-24-14Z"/><path d="M31 19v5M36 22v4M31 29v4"/>',
  gullet: '<path d="M43 7C25 6 11 12 6 22c8-2 15-1 21 2"/><path d="M43 41C25 42 11 36 6 26c8 2 15 1 21-2"/><circle cx="35" cy="24" r="5.5"/><path d="M33 13c1 1 1 2 0 4M39 12c1 1 1 3 0 5M33 31c1 1 1 2 0 4M39 31c1 1 1 3 0 5"/>',
  leviathan: '<path d="M5 38c5-3 8 3 13 0s8 3 13 0 7 3 12 0"/><path d="M12 31C12 17 20 8 32 9c4 6 3 14-3 20"/><path d="M12 31c4-3 7-3 10-2M32 9c-1 4-4 6-7 7"/><path d="m16 21-6-3M20 15l-5-5M27 29l5 4"/>',
  shadow: '<path d="M4 17c5-3 9 3 14 0s9 3 14 0 7 3 12 0"/><path d="M8 30c8 9 24 9 32 0"/><path d="m12 35-3 4M20 38l-1 5M28 38l1 5M36 35l3 4"/>',
  heart: '<path d="M24 42C11 33 5 26 6 17c1-8 12-11 18-2 6-9 17-6 18 2 1 9-5 16-18 25Z"/><path d="M24 15c-3 5 3 8 0 13M13 17c1-2 3-3 5-3"/>',
  maelstrom: '<path d="M24 24c2-2 6-1 6 3s-6 7-11 4-6-13 1-18 18-3 21 6-1 19-11 22-21 0-25-9"/><path d="M5 20C8 11 15 5 24 5"/>',
  frenzy: '<path d="M10 6c1 12 0 24-4 36M22 5c2 13 1 26-3 38M34 6c2 12 1 25-3 36M43 9c1 9 0 18-2 26"/>',
};

export const upgradeIcon = (id: UpgradeId): SVGElement => svg(box(UPGRADE[id]));

export const heartIcon = (): SVGElement =>
  svg('viewBox="0 0 32 30"><path class="fill" d="M16 28.500C7 22 1.500 17 2 10.500 2.600 3 11.500.800 16 7.400 20.500.800 29.400 3 30 10.500 30.500 17 25 22 16 28.500Z"/><path class="shine" d="M7 9.500c.6-2 2.200-3 4-2.800" fill="none"/>');

export const eyeIcon = (): SVGElement =>
  svg('viewBox="0 0 40 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path class="lid" d="M3 12C10 3 30 3 37 12 30 21 10 21 3 12Z"/><path class="pupil" d="M12 12c4-2.500 12-2.500 16 0-4 2.500-12 2.500-16 0Z" fill="currentColor"/><path class="shut" d="M4 9c8 8 24 8 32 0M9 14l-2 3M16 16.500l-1 3.500M24 16.500l1 3.500M31 14l2 3"/>');

export const sailIcon = (): SVGElement => svg('viewBox="0 0 24 24" fill="currentColor"><path d="M11 2v14H4C5 10 7 5 11 2Zm2 1c4 3 6 8 7 13h-7V3ZM2 18h20c-1 2-3 4-5 4H7c-2 0-4-2-5-4Z"/>');
export const finIcon = (): SVGElement => svg('viewBox="0 0 24 24" fill="currentColor"><path d="M2 16c4-1 6-3 8-7 1-3 3-5 6-6-1 3 0 6 2 9 1 2 2 3 4 4-6 3-14 3-20 0Zm3 4c4 1.500 10 1.500 14 0"/>');

/** The health limb: a long arm that thins toward a curled tip. Width 330, height 58. */
export const LIMB = 'M2 21C60 9 150 12 232 21c36 4 62 8 78 2 9-3 11-12 4-15-5-2-10 2-8 6 1 2 3 2 4 1 0 4-6 5-9 2-5-5-1-15 8-15 12 0 17 14 8 22-15 14-48 10-86 9C150 32 68 37 2 41c-3-6-3-14 0-20Z';
