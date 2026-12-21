import { useId } from 'react';

/**
 * The Rabzo mark: the logo's "R" in white and orange with its speed lines, on a black tile. Traced
 * from docs/brand/rabzo-logo.png; the Android apps' BrandMark and launcher icon share the shapes.
 */
export function BrandMark({ size = 32 }: { size?: number }) {
  const fill = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label="Rabzo">
      <defs>
        <linearGradient id={fill} gradientUnits="userSpaceOnUse" x1="0" y1="38.33" x2="0" y2="71.11">
          <stop stopColor="#FFB300" />
          <stop offset="1" stopColor="#FF5A00" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" rx="24" fill="#0A0A0C" />
      <path fill="#FF9A1A" d="M33.67,33.56L18.11,35.22L33.33,35.56ZM31.67,38.56L12.78,40L30.78,41ZM29.11,44L10,45.56L28,46.78ZM26.11,49.67L11.67,51L25,52.22Z" />
      <path
        fill={`url(#${fill})`}
        d="M33.67,39H49.33L45.78,46.44L17.78,71.11ZM76.78,39.78L83.89,46.33C81.11,49.67 76.67,51.33 71.67,51.44H66.33L73.33,60.22C78.33,65.56 83.89,68.33 90,69.33H71.33L50.67,44.22H71.67C74.78,44.22 76.67,42.44 76.78,39.78Z"
      />
      <path
        fill="#fff"
        d="M37.78,28.89H76.11C82.78,28.89 87,33.33 87,38.89C87,41.78 85.89,44.33 83.89,46.33L76.78,39.78C76.33,38.33 75,37.22 73,37.22H34.44ZM48.56,45.78L67.44,68.67L48.56,56.33L34.78,68.22L20.33,70.78Z"
      />
    </svg>
  );
}

/** Mark and name, for the sidebar and sign-in page. */
export function Wordmark({ onDark = false, size = 30 }: { onDark?: boolean; size?: number }) {
  const ink = onDark ? '#fff' : 'var(--mantine-color-text)';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <BrandMark size={size} />
      <span style={{ fontSize: size * 0.72, fontWeight: 900, fontStyle: 'italic', letterSpacing: '0.01em', color: ink, lineHeight: 1 }}>
        RAB<span style={{ color: '#ff7a00' }}>Z</span>O
      </span>
    </span>
  );
}
