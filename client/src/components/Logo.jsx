// 세 에이전트 노드가 하나의 광장(원)을 공유하는 로고
export default function Logo({ size = 34 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-label="Agora">
      <defs>
        <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8B7CFF" />
          <stop offset="1" stopColor="#3DD6F5" />
        </linearGradient>
      </defs>
      <rect width="34" height="34" rx="10" fill="url(#logo-g)" />
      <g transform="translate(17 17)" fill="none" stroke="#0B0B14" strokeWidth="2.2">
        <circle r="7.5" opacity=".9" />
        <circle cy="-7.5" r="2.6" fill="#0B0B14" />
        <circle cx="6.5" cy="3.75" r="2.6" fill="#0B0B14" />
        <circle cx="-6.5" cy="3.75" r="2.6" fill="#0B0B14" />
      </g>
    </svg>
  );
}
