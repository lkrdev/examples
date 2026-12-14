const Svg = ({
  size = 14,
  sw = 2,
  children,
}: {
  size?: number
  sw?: number
  children: React.ReactNode
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={sw}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
)

export const IconFilter = () => (
  <Svg size={15}><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></Svg>
)
export const IconCalendar = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}><path d="M8 2v4M16 2v4M3 10h18" /><rect width="18" height="18" x="3" y="4" rx="2" /></Svg>
)
export const IconReset = () => (
  <Svg><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5" /></Svg>
)
export const IconColumns = () => (
  <Svg size={15}><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M15 3v18" /></Svg>
)
export const IconCollapseRight = () => (
  <Svg size={16}><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M15 3v18m-7-12 3 3-3 3" /></Svg>
)
export const IconAlert = () => (
  <Svg size={15}><circle cx="12" cy="12" r="10" /><path d="M12 8v4m0 4h.01" /></Svg>
)
export const IconSearch = () => (
  <Svg><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></Svg>
)
export const IconClose = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}><path d="M18 6 6 18M6 6l12 12" /></Svg>
)
export const IconGrip = () => (
  <Svg size={13}>
    <circle cx="9" cy="5" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="9" cy="19" r="1" />
    <circle cx="15" cy="5" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="15" cy="19" r="1" />
  </Svg>
)
export const IconChevron = () => <Svg size={13} sw={2.2}><path d="m9 18 6-6-6-6" /></Svg>
export const IconInfo = () => (
  <Svg><circle cx="12" cy="12" r="10" /><path d="M12 16v-4m0-4h.01" /></Svg>
)
export const IconCheck = () => <Svg sw={2.4}><path d="M20 6 9 17l-5-5" /></Svg>
export const IconArrowLeft = () => <Svg><path d="m12 19-7-7 7-7M19 12H5" /></Svg>
export const IconWarning = () => (
  <Svg size={15}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3ZM12 9v4m0 4h.01" /></Svg>
)
export const IconCopy = () => (
  <Svg><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Svg>
)
export const IconPencil = () => (
  <Svg size={13}><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5ZM15 5l4 4" /></Svg>
)
export const IconSend = () => <Svg><path d="m22 2-7 20-4-9-9-4ZM22 2 11 13" /></Svg>
export const IconChevronDown = () => <Svg><path d="m6 9 6 6 6-6" /></Svg>
export const IconTrash = () => (
  <Svg><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></Svg>
)
