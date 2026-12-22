// Small inline pictures, so there is nothing extra to download. Decorative only.
const Christmas = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <polygon points="32,6 46,26 38,26 50,42 40,42 54,58 10,58 24,42 14,42 26,26 18,26" fill="#1f7a4d" />
    <rect x="29" y="56" width="6" height="6" rx="1" fill="#8a5a2b" />
    <polygon points="32,1 34,6 39,6 35,9 36,14 32,11 28,14 29,9 25,6 30,6" fill="#f4c542" />
    <circle cx="26" cy="38" r="3" fill="#c0392b" />
    <circle cx="39" cy="46" r="3" fill="#f4c542" />
    <circle cx="30" cy="50" r="2.5" fill="#fff" />
  </svg>
)
const NewYear = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <g stroke="#c9a227" strokeWidth="3" strokeLinecap="round">
      <line x1="32" y1="8" x2="32" y2="20" /><line x1="32" y1="44" x2="32" y2="56" />
      <line x1="8" y1="32" x2="20" y2="32" /><line x1="44" y1="32" x2="56" y2="32" />
      <line x1="15" y1="15" x2="23" y2="23" /><line x1="41" y1="41" x2="49" y2="49" />
      <line x1="49" y1="15" x2="41" y2="23" /><line x1="23" y1="41" x2="15" y2="49" />
    </g>
    <circle cx="32" cy="32" r="5" fill="#f4c542" />
  </svg>
)
const Easter = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <ellipse cx="32" cy="36" rx="17" ry="22" fill="#b9a6e8" />
    <path d="M15.500 32 Q24 26 32 32 T48.500 32" stroke="#fff" strokeWidth="3" fill="none" />
    <path d="M16 42 Q24 36 32 42 T48 42" stroke="#f6d365" strokeWidth="3" fill="none" />
    <circle cx="32" cy="25" r="2.500" fill="#7fd3a4" /><circle cx="25" cy="48" r="2" fill="#fff" /><circle cx="39" cy="48" r="2" fill="#fff" />
  </svg>
)
const Independence = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <rect x="6" y="14" width="52" height="12" fill="#ce1126" />
    <rect x="6" y="26" width="52" height="12" fill="#fcd116" />
    <rect x="6" y="38" width="52" height="12" fill="#006b3f" />
    <polygon points="32,20 34.200,27 41,27 35.500,31.200 37.500,38 32,33.800 26.500,38 28.500,31.200 23,27 29.800,27" fill="#111" />
  </svg>
)
const Generic = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <polygon points="32,6 39,24 58,25 43,37 48,56 32,45 16,56 21,37 6,25 25,24" fill="#f4c542" />
  </svg>
)

const ART = { christmas: Christmas, new_year: NewYear, easter: Easter, independence_day: Independence }

export const FestiveArt = ({ theme }) => {
  const Art = ART[theme] || Generic
  return <Art />
}
