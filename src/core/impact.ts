/**
 * One law for everything heavy that hits something: a barrel, a boulder, a torn-off mast, a Mosasaurus or a
 * whole ship. What matters is how much of it there is and how fast the two were closing. Tonnes and metres.
 */

/** Fall of solid things through air. Twice what the sea is allowed to resist, so nothing hangs like a balloon. */
export const AIR_G = 20;
/** Net fall of stone and iron through water, and the pace at which the water stops it getting any faster. */
export const SINK_G = 9;
export const SINK_SPEED = 12;

/** Damage done by `mass` tonnes arriving at `speed` metres per second. A nudge does none at all. */
export const blowDamage = (mass: number, speed: number): number => (speed < 5 ? 0 : 36 * Math.pow(mass, 0.45) * Math.pow(speed / 48, 1.2));

/** The mass that counts when two bodies meet. */
export const reduced = (a: number, b: number): number => (a * b) / (a + b);

/** Speed at which the Kraken can send `mass` tonnes away, before anything a running swing adds. */
export const launchSpeed = (mass: number, power = 1): number => Math.min(66, Math.sqrt((60000 * power) / mass));

/** Seconds of drawing back before a throw. Small things simply go. */
export const windup = (mass: number): number => (mass < 1 ? 0.07 : Math.min(0.34, 0.12 + Math.sqrt(mass) * 0.022));

/** How far apart two directions are allowed to be before a blow only grazes: 1 square on, 0.4 along the surface. */
export const squareness = (closing: number, speed: number): number => 0.4 + 0.6 * Math.max(0, Math.min(1, closing / Math.max(speed, 0.01)));
