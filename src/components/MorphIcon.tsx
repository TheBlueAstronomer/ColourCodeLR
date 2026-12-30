import { motion, useReducedMotion } from "framer-motion";

export type MorphIconVariant =
  | "pin"
  | "pinned"
  | "eye"
  | "eye-off"
  | "check"
  | "close"
  | "chevron-down"
  | "chevron-up"
  | "copy"
  | "plus";

interface LineSpec {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity?: number;
}

interface IconDef {
  group?: string;
  rotate?: number;
  lines: [LineSpec, LineSpec, LineSpec];
}

// Canonical collapsed geometry for unused lines (keeps exactly 3 SVG lines per icon)
const COLLAPSED: LineSpec = { x1: 7, y1: 7, x2: 7, y2: 7, opacity: 0 };

const ICON_DEFS: Record<MorphIconVariant, IconDef> = {
  // Grouped rotation pair: Pin / Pinned
  pin: {
    group: "pin",
    rotate: 35,
    lines: [
      { x1: 4.5, y1: 3.5, x2: 9.5, y2: 3.5, opacity: 1 },
      { x1: 4, y1: 7.5, x2: 10, y2: 7.5, opacity: 1 },
      { x1: 7, y1: 7.5, x2: 7, y2: 12, opacity: 1 },
    ],
  },
  pinned: {
    group: "pin",
    rotate: 0,
    lines: [
      { x1: 4.5, y1: 3.2, x2: 9.5, y2: 3.2, opacity: 1 },
      { x1: 3.8, y1: 7.4, x2: 10.2, y2: 7.4, opacity: 1 },
      { x1: 7, y1: 7.4, x2: 7, y2: 12.2, opacity: 1 },
    ],
  },
  // Grouped pair: Eye / Eye-off (mute toggle)
  eye: {
    group: "eye",
    rotate: 0,
    lines: [
      { x1: 2.2, y1: 7, x2: 7, y2: 4.3, opacity: 1 },
      { x1: 7, y1: 4.3, x2: 11.8, y2: 7, opacity: 1 },
      { x1: 5.5, y1: 9.4, x2: 8.5, y2: 9.4, opacity: 1 },
    ],
  },
  "eye-off": {
    group: "eye",
    rotate: 0,
    lines: [
      { x1: 2.5, y1: 11.5, x2: 11.5, y2: 2.5, opacity: 1 },
      { x1: 2.2, y1: 7, x2: 11.8, y2: 7, opacity: 0.35 },
      COLLAPSED,
    ],
  },
  // Checkmark
  check: {
    lines: [
      { x1: 2.6, y1: 7.3, x2: 5.6, y2: 10.3, opacity: 1 },
      { x1: 5.6, y1: 10.3, x2: 11.4, y2: 3.9, opacity: 1 },
      COLLAPSED,
    ],
  },
  // Close / X
  close: {
    lines: [
      { x1: 3.5, y1: 3.5, x2: 10.5, y2: 10.5, opacity: 1 },
      { x1: 10.5, y1: 3.5, x2: 3.5, y2: 10.5, opacity: 1 },
      COLLAPSED,
    ],
  },
  // Grouped rotation pair: Chevron Down / Up
  "chevron-down": {
    group: "chevron",
    rotate: 0,
    lines: [
      { x1: 3.2, y1: 5.2, x2: 7, y2: 9, opacity: 1 },
      { x1: 7, y1: 9, x2: 10.8, y2: 5.2, opacity: 1 },
      COLLAPSED,
    ],
  },
  "chevron-up": {
    group: "chevron",
    rotate: 180,
    lines: [
      { x1: 3.2, y1: 5.2, x2: 7, y2: 9, opacity: 1 },
      { x1: 7, y1: 9, x2: 10.8, y2: 5.2, opacity: 1 },
      COLLAPSED,
    ],
  },
  // Copy icon (abstract 3 stacked strokes)
  copy: {
    lines: [
      { x1: 3.2, y1: 4, x2: 8.6, y2: 4, opacity: 1 },
      { x1: 5.4, y1: 7, x2: 10.8, y2: 7, opacity: 1 },
      { x1: 5.4, y1: 10, x2: 10.8, y2: 10, opacity: 1 },
    ],
  },
  // Plus icon
  plus: {
    lines: [
      { x1: 7, y1: 2.8, x2: 7, y2: 11.2, opacity: 1 },
      { x1: 2.8, y1: 7, x2: 11.2, y2: 7, opacity: 1 },
      COLLAPSED,
    ],
  },
};

interface MorphIconProps {
  variant: MorphIconVariant;
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export function MorphIcon({
  variant,
  size = 14,
  strokeWidth = 1.5,
  className = "",
}: MorphIconProps) {
  const reducedMotion = useReducedMotion();
  const def = ICON_DEFS[variant];

  const lineTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.16, ease: [0.22, 1, 0.36, 1] as const };

  const groupTransition = reducedMotion
    ? { duration: 0 }
    : { type: "spring" as const, stiffness: 460, damping: 30, mass: 0.55 };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <motion.g
        initial={false}
        animate={{ rotate: def.rotate ?? 0 }}
        transition={groupTransition}
        style={{ transformOrigin: "7px 7px" }}
      >
        {def.lines.map((line, idx) => (
          <motion.line
            key={idx}
            initial={false}
            animate={{
              x1: line.x1,
              y1: line.y1,
              x2: line.x2,
              y2: line.y2,
              opacity: line.opacity ?? 1,
            }}
            transition={lineTransition}
          />
        ))}
      </motion.g>
    </svg>
  );
}
