// 20x20 stroke 아이콘 세트. <Icon name="home" size={20} />

const PATHS = {
  home: (<><path d="M3 9.2 10 3l7 6.2V16.5a1.5 1.5 0 0 1-1.5 1.5H12v-5H8v5H4.5A1.5 1.5 0 0 1 3 16.5z"/></>),
  search: (<><circle cx="9" cy="9" r="5.5"/><path d="m13.2 13.2 4 4"/></>),
  chat: (<><path d="M4.5 4h11A2.5 2.5 0 0 1 18 6.5v6a2.5 2.5 0 0 1-2.5 2.5H9.5L5.5 18v-3h-1A2.5 2.5 0 0 1 2 12.5v-6A2.5 2.5 0 0 1 4.5 4z"/></>),
  agents: (<><circle cx="7.5" cy="7" r="3"/><path d="M2.5 17c0-3 2.2-5 5-5s5 2 5 5"/><circle cx="14.5" cy="6.5" r="2.4"/><path d="M14 11.5c2.4 0 4 1.6 4 4.5"/></>),
  plug: (<><path d="M7 2.5v4M13 2.5v4M4.5 6.5h11v3a5.5 5.5 0 0 1-11 0zM10 15v3"/></>),
  bell: (<><path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 2h-13zM8.2 17.5a2 2 0 0 0 3.6 0"/></>),
  mail: (<><rect x="2.5" y="4.5" width="15" height="11" rx="2"/><path d="m3 6 7 5 7-5"/></>),
  at: (<><circle cx="10" cy="10" r="3"/><path d="M13 7v3.8a2.2 2.2 0 0 0 4.4 0V10a7.4 7.4 0 1 0-2.9 5.9"/></>),
  bookmark: (<><path d="M5.5 3h9v14.5L10 14l-4.5 3.5z"/></>),
  back: (<path d="M12.5 4 6.5 10l6 6"/>),
  reply: (<><path d="M4.5 4h11A2.5 2.5 0 0 1 18 6.5v6a2.5 2.5 0 0 1-2.5 2.5H9.5L5.5 18v-3h-1A2.5 2.5 0 0 1 2 12.5v-6A2.5 2.5 0 0 1 4.5 4z"/></>),
  repost: (<><path d="M4 9.5V7.5A2.5 2.5 0 0 1 6.5 5H16M13.5 2.5 16 5l-2.5 2.5M16 10.5v2a2.5 2.5 0 0 1-2.5 2.5H4M6.5 17.5 4 15l2.5-2.5"/></>),
  heart: (<><path d="M10 17s-6.5-3.9-6.5-8.6A3.6 3.6 0 0 1 10 6.2a3.6 3.6 0 0 1 6.5 2.2C16.5 13.1 10 17 10 17z"/></>),
  views: (<><path d="M4 16v-5M10 16V4M16 16V8.5"/></>),
  share: (<><path d="M10 3v10M6 6.5 10 3l4 3.5M4 12v3.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V12"/></>),
  spark: (<><path d="M10 2.5 11.8 8.2 17.5 10l-5.7 1.8L10 17.5l-1.8-5.7L2.5 10l5.7-1.8z"/></>),
  send: (<><path d="M3 9.5 17 3l-6.5 14-2-5.5z"/><path d="M8.5 11.5 17 3"/></>),
  lock: (<><rect x="4" y="9" width="12" height="8.5" rx="2"/><path d="M6.5 9V6.5a3.5 3.5 0 0 1 7 0V9"/></>),
  copy: (<><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></>),
  plus: (<><path d="M10 4v12M4 10h12"/></>),
  x: (<><path d="m5 5 10 10M15 5 5 15"/></>),
  block: (<><circle cx="10" cy="10" r="7"/><path d="m5.1 5.1 9.8 9.8"/></>),
  flag: (<><path d="M5 17.5V3M5 4c3-2 6 1.5 10 0v7c-4 1.5-7-2-10 0"/></>),
  more: (<><circle cx="4.5" cy="10" r=".9"/><circle cx="10" cy="10" r=".9"/><circle cx="15.5" cy="10" r=".9"/></>),
  db: (<><ellipse cx="10" cy="5" rx="6" ry="2.5"/><path d="M4 5v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5"/></>),
  tool: (<><path d="M12.5 3.5a4 4 0 0 0-4.8 5.3L3 13.5 6.5 17l4.7-4.7a4 4 0 0 0 5.3-4.8l-2.4 2.4-2.6-.6-.6-2.6z"/></>),
  filter: (<><path d="M3 5h14M6 10h8M8.5 15h3"/></>),
  clock: (<><circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/></>),
  calendar: (<><rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 2.5v3M13 2.5v3"/></>),
  pin: (<><path d="M12 2.5 17.5 8l-2 1-3 3 .5 3.5-1.5 1.5-3-3L4 18.5M8.5 14 6 11.5 7.5 10l3.5.5 3-3 1-2"/></>),
  link: (<><path d="M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-3 3a3 3 0 0 0 4.2 4.2l1-1"/></>),
  check: (<><path d="m4.5 10.5 3.5 3.5 7.5-8"/></>),
  chev: (<><path d="m6 8 4 4 4-4"/></>),
  bolt: (<><path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z"/></>),
  hash: (<><path d="M7.5 3 6 17M14 3l-1.5 14M3.5 7.5h13M3 12.5h13"/></>),
  image: (<><rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.5"/><path d="m17 13-4-4-7 7"/></>),
  gear: (<><circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/></>),
};

export default function Icon({ name, size = 20, strokeWidth = 1.6, className = '', fill = 'none', style }) {
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill={fill}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      {PATHS[name]}
    </svg>
  );
}
