import { useId } from "react";

/** Same artwork as src-tauri/app-icon.svg, used in the header. */
export function AppIcon({ size = 24 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="48 48 928 928" aria-hidden>
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1B2635" />
          <stop offset="1" stopColor="#0C1018" />
        </linearGradient>
        <linearGradient id={`${id}loop`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#70B8FF" />
          <stop offset="0.55" stopColor="#4B9DFF" />
          <stop offset="1" stopColor="#9B82D7" />
        </linearGradient>
      </defs>
      <rect x="48" y="48" width="928" height="928" rx="208" fill={`url(#${id}bg)`} stroke="#293547" strokeWidth="6" />
      <path d="M 512 214 A 298 298 0 1 1 262 349" fill="none" stroke={`url(#${id}loop)`} strokeWidth="76" strokeLinecap="round" />
      <path d="M 214 300 L 300 262 L 300 392 Z" fill="#70B8FF" transform="rotate(-12 262 349)" />
      <g fill="#F2F5FA">
        <rect x="346" y="452" width="44" height="120" rx="22" />
        <rect x="420" y="384" width="44" height="256" rx="22" />
        <rect x="494" y="328" width="44" height="368" rx="22" />
        <rect x="568" y="408" width="44" height="208" rx="22" />
        <rect x="642" y="464" width="44" height="96" rx="22" />
      </g>
    </svg>
  );
}
