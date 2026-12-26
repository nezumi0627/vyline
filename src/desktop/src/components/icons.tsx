import type { SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "strokeWidth"> & {
  size?: number;
  strokeWidth?: number;
};

function base({ size = 20, strokeWidth = 2.25, ...props }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    ...props,
  };
}

export const IconSearch = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="11" cy="11" r="7.5" />
    <line x1="16.5" y1="16.5" x2="20.5" y2="20.5" />
  </svg>
);

export const IconSettings = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20.5 12 L18 14.49 L18.01 18.01 L14.49 18 L12 20.5 L9.51 18 L5.99 18.01 L6 14.49 L3.5 12 L6 9.51 L5.99 5.99 L9.51 6 L12 3.5 L14.49 6 L18.01 5.99 L18 9.51 Z" />
    <circle cx="12" cy="12" r="3.2" />
  </svg>
);

export const IconPalette = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="16" cy="14" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="9.5" cy="15.5" r="2" />
  </svg>
);

export const IconShield = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 3.5 L19.5 6 V11 c0 5-3.5 8-7.5 9.5 C8 19 4.5 16 4.5 11 V6 Z" />
    <polyline points="8.5 11.5 11 14 15.5 9.5" />
  </svg>
);

export const IconChat = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20.5 14 a2 2 0 0 1-2 2 H8 L3.5 20.5 V5.5 a2 2 0 0 1 2-2 H18.5 a2 2 0 0 1 2 2 z" />
  </svg>
);

export const IconSend = (p: IconProps) => (
  <svg {...base(p)}>
    <line x1="12" y1="20" x2="12" y2="4" />
    <polyline points="4 12 12 4 20 12" />
  </svg>
);

export const IconPhone = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
);

export const IconVideo = (p: IconProps) => (
  <svg {...base(p)}>
    <polygon points="20.5 8 16.5 12 20.5 16" />
    <rect x="3.5" y="6" width="13" height="12" rx="2" ry="2" />
  </svg>
);

export const IconMore = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
  </svg>
);

export const IconClose = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 3.5 L20.5 20.5" />
    <path d="M20.5 3.5 L3.5 20.5" />
  </svg>
);

export const IconArrowLeft = (p: IconProps) => (
  <svg {...base(p)}>
    <line x1="20.5" y1="12" x2="3.5" y2="12" />
    <polyline points="10.5 4.5 3.5 12 10.5 19.5" />
  </svg>
);

export const IconChevron = (p: IconProps) => (
  <svg {...base(p)}>
    <polyline points="6.5 3.5 17.5 12 6.5 20.5" />
  </svg>
);

export const IconReply = (p: IconProps) => (
  <svg {...base(p)}>
    <polyline points="9.5 14.5 4 9 9.5 3.5" />
    <path d="M20.5 20 V13 a4 4 0 0 0-4-4 H4" />
  </svg>
);

export const IconCopy = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="8.5" y="8.5" width="12" height="12" rx="2" />
    <path d="M15.5 8.5 V5.5 a2 2 0 0 0-2-2 H5.5 a2 2 0 0 0-2 2 V13.5 a2 2 0 0 0 2 2 H8.5" />
  </svg>
);

export const IconTrash = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4 7 H20" />
    <path d="M9.5 7 V5 a1.5 1.5 0 0 1 1.5-1.5 h2 A1.5 1.5 0 0 1 14.5 5 V7" />
    <path d="M6 7 H18 L17 19.5 a2 2 0 0 1-2 1.9 H9 a2 2 0 0 1-2-1.9 Z" />
    <path d="M10 11 V17 M14 11 V17" />
  </svg>
);

export const IconDownload = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 15.5 V19 a2 2 0 0 0 2 2 H18.5 a2 2 0 0 0 2-2 V15.5" />
    <polyline points="7 10.5 12 15.5 17 10.5" />
    <line x1="12" y1="15.5" x2="12" y2="3.5" />
  </svg>
);

export const IconUpdate = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20 12.5 A8 8 0 1 1 16.5 5.2 L19.4 7.16" />
    <polyline points="17.87 4.01 19.4 7.16 15.91 6.92" />
  </svg>
);

export const IconCheck = (p: IconProps) => (
  <svg {...base(p)}>
    <polyline points="3.5 12.5 9.5 18.5 20.5 5.5" />
  </svg>
);

export const IconEye = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 12 C7 5 17 5 20.5 12 C17 19 7 19 3.5 12 Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const IconEyeOff = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 12 C7 5 17 5 20.5 12 C17 19 7 19 3.5 12 Z" />
    <circle cx="12" cy="12" r="3" />
    <line x1="4" y1="4" x2="20" y2="20" />
  </svg>
);

export const IconSmile = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="8.8" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15.2" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <path d="M8 14.5 A5.5 5.5 0 0 0 16 14.5" />
  </svg>
);

export const IconPlus = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 3.5 V20.5 M3.5 12 H20.5" />
  </svg>
);

export const IconPaperclip = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M19 12 a6.5 6.5 0 0 1-13 0 V6.5 a3.5 3.5 0 0 1 7 0 V13 a1.5 1.5 0 0 1-3 0 V10" />
  </svg>
);

export const IconMic = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="9" y="3.5" width="6" height="11" rx="3" />
    <path d="M5.5 11.5 a6.5 6.5 0 0 0 13 0" />
    <path d="M12 18.5 V21 M8.5 21 H15.5" />
  </svg>
);

export const IconMicOff = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="9" y="3.5" width="6" height="11" rx="3" />
    <path d="M5.5 11.5 a6.5 6.5 0 0 0 13 0" />
    <path d="M12 18.5 V21 M8.5 21 H15.5" />
    <line x1="4" y1="4" x2="20" y2="20" />
  </svg>
);

export const IconPin = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20.5 10.5 c0 6.5-8.5 12-8.5 12 S3.5 17 3.5 10.5 a8.5 8.5 0 0 1 17 0 Z" />
    <circle cx="12" cy="10.5" r="3" />
  </svg>
);

export const IconLogout = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M14 4.5 H18.5 a2 2 0 0 1 2 2 V17.5 a2 2 0 0 1-2 2 H14" />
    <polyline points="10 8 14.5 12 10 16" />
    <line x1="14.5" y1="12" x2="4.5" y2="12" />
  </svg>
);

export const IconPlay = (p: IconProps) => (
  <svg {...base(p)}>
    <polygon points="7 3.5 20.5 12 7 20.5" />
  </svg>
);

export const IconBell = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M6 9.5 a6 6 0 0 1 12 0 c0 4 1 5.5 2 6.5 H4 c1-1 2-2.5 2-6.5 Z" />
    <path d="M10.3 19 a1.9 1.9 0 0 0 3.4 0" />
  </svg>
);

export const IconSpark = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 3.5 L13.8 10.2 L20.5 12 L13.8 13.8 L12 20.5 L10.2 13.8 L3.5 12 L10.2 10.2 Z" />
  </svg>
);

export const IconUsers = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M3.5 20 V18.5 a5.5 5.5 0 0 1 11 0 V20" />
    <path d="M16.5 4.5 a3.5 3.5 0 0 1 0 7" />
    <path d="M17.5 14.5 a5.5 5.5 0 0 1 3 4.5 V20" />
  </svg>
);

export const IconEdit = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M16.5 4.5 a2.2 2.2 0 0 1 3.1 3.1 L9 18.2 L4.5 19.5 L5.8 15 Z" />
  </svg>
);

export const IconBellOff = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M6 9.5 a6 6 0 0 1 12 0 c0 4 1 5.5 2 6.5 H4 c1-1 2-2.5 2-6.5 Z" />
    <path d="M10.3 19 a1.9 1.9 0 0 0 3.4 0" />
    <line x1="4" y1="4" x2="20" y2="20" />
  </svg>
);

export const IconSort = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M8 4 V20 M16 20 V4" />
    <polyline points="4.5 7.5 8 4 11.5 7.5" />
    <polyline points="12.5 16.5 16 20 19.5 16.5" />
  </svg>
);

export const IconPanelLeft = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <line x1="9.5" y1="4.5" x2="9.5" y2="19.5" />
  </svg>
);

export const IconArrowDown = (p: IconProps) => (
  <svg {...base(p)}>
    <line x1="12" y1="4" x2="12" y2="20" />
    <polyline points="5 13 12 20 19 13" />
  </svg>
);

export const IconDice = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <circle cx="9" cy="9" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="15" cy="9" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="9" cy="15" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="15" cy="15" r="1.3" fill="currentColor" stroke="none" />
  </svg>
);

export const IconCopyCode = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="8.5" y="8.5" width="12" height="12" rx="2" />
    <path d="M15.5 8.5 V5.5 a2 2 0 0 0-2-2 H5.5 a2 2 0 0 0-2 2 V13.5 a2 2 0 0 0 2 2 H8.5" />
    <polyline points="13 13.5 11 15.5 13 17.5" />
    <polyline points="16.5 13.5 18.5 15.5 16.5 17.5" />
  </svg>
);

export const IconBlock = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

export const IconAtSign = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3.5" />
    <path d="M15.5 9.5 V13 a2.5 2.5 0 0 0 5 0 V12 a8.5 8.5 0 1 0-2.8 6.3" />
  </svg>
);

/** Keepメモ（自分専用トーク）アイコン */
export const IconMemo = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M6 3.5 H18 V20.5 L12 15.5 L6 20.5 Z" />
  </svg>
);

export const IconHeart = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 20.5 S4 15.5 4 10 a4.5 4.5 0 0 1 8-2.8 A4.5 4.5 0 0 1 20 10 c0 5.5-8 10.5-8 10.5 Z" />
  </svg>
);

export const IconHardDrive = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="7.5" width="17" height="9" rx="2" />
    <line x1="7" y1="12" x2="7.01" y2="12" />
    <line x1="16" y1="12" x2="17.5" y2="12" />
  </svg>
);

export const IconStar = (p: IconProps) => (
  <svg {...base(p)}>
    <polygon points="12 3.5 14 9.2 20.1 9.4 15.2 13.1 17 18.9 12 15.4 7 18.9 8.8 13.1 3.9 9.4 10 9.2" />
  </svg>
);

export const IconStarFilled = (p: IconProps) => (
  <svg {...base(p)}>
    <polygon
      points="12 3.5 14 9.2 20.1 9.4 15.2 13.1 17 18.9 12 15.4 7 18.9 8.8 13.1 3.9 9.4 10 9.2"
      fill="currentColor"
      stroke="none"
    />
  </svg>
);

export const IconExternalLink = (p: IconProps) => (
  <svg {...base(p)}>
    <line x1="5.5" y1="18.5" x2="18.5" y2="5.5" />
    <polyline points="11.5 5.5 18.5 5.5 18.5 12.5" />
  </svg>
);

export const IconCalendar = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="5.5" width="16" height="15" rx="2" />
    <line x1="4" y1="10" x2="20" y2="10" />
    <line x1="8" y1="3.5" x2="8" y2="7" />
    <line x1="16" y1="3.5" x2="16" y2="7" />
  </svg>
);

export const IconPoll = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="11" width="16" height="9.5" rx="2" />
    <path d="M9 11 H15" />
    <path d="M9 5.5 L11 7.5 L15 3.5" />
  </svg>
);

export const IconImage = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="5" width="17" height="14" rx="2" />
    <circle cx="8.5" cy="9.5" r="1.3" fill="currentColor" stroke="none" />
    <path d="M4 17.5 L9 12 L13.5 16.5 L16 14 L20.5 18" />
  </svg>
);

export const IconMap = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9 4.5 L3.5 6.5 V19.5 L9 17.5 L15 19.5 L20.5 17.5 V4.5 L15 6.5 Z" />
    <line x1="9" y1="4.5" x2="9" y2="17.5" />
    <line x1="15" y1="6.5" x2="15" y2="19.5" />
  </svg>
);

export const IconFile = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M13.5 3.5 H7 a2 2 0 0 0-2 2 V18.5 a2 2 0 0 0 2 2 H17 a2 2 0 0 0 2-2 V8 Z" />
    <path d="M13.5 3.5 V8 H19" />
    <path d="M9 13 H15" />
    <path d="M9 16.5 H13" />
  </svg>
);

export const IconTarget = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </svg>
);

export const IconArrowUp = (p: IconProps) => (
  <svg {...base(p)}>
    <line x1="12" y1="20" x2="12" y2="4" />
    <polyline points="5 11 12 4 19 11" />
  </svg>
);

export const IconTriangleUp = (p: IconProps) => (
  <svg {...base(p)}>
    <polygon points="12 4.5 19.5 19.5 4.5 19.5" />
  </svg>
);

export const IconSticker = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <path d="M8.5 14 A4.5 4.5 0 0 0 15.5 14" />
  </svg>
);
