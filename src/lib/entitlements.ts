/**
 * Feature entitlements.
 *
 * Every feature of version 1 is free. All feature gates go through this one
 * module so a future paid tier (or a Microsoft Store add-on) can be introduced
 * by changing what `getEntitlements()` returns, without touching UI logic.
 */
export interface Entitlements {
  maxTracks: number;
  maxMixMinutes: number;
  formats: ReadonlyArray<"mp3" | "wav">;
  wavBitDepths: ReadonlyArray<16 | 24>;
  mp3Bitrates: ReadonlyArray<number>;
}

const FREE: Entitlements = {
  maxTracks: Number.POSITIVE_INFINITY,
  maxMixMinutes: 600,
  formats: ["mp3", "wav"],
  wavBitDepths: [16, 24],
  mp3Bitrates: [128, 160, 192, 224, 256, 320],
};

export function getEntitlements(): Entitlements {
  return FREE;
}
