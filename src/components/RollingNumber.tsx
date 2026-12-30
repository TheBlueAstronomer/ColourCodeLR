import { useEffect, useState } from "react";
import { animate, useMotionValue, useReducedMotion } from "framer-motion";

interface RollingNumberProps {
  value: number;
  suffix?: string;
  prefix?: string;
  precision?: number;
  signed?: boolean;
  /** When true, skips spring animation so scrubbing/dragging tracks 1:1 with zero lag */
  instant?: boolean;
  className?: string;
}

function formatNumber(
  num: number,
  precision: number,
  signed: boolean,
  prefix: string,
  suffix: string
): string {
  const factor = Math.pow(10, precision);
  const rounded = Math.round(num * factor) / factor;
  // Normalize -0 to 0
  const normalized = Object.is(rounded, -0) || Math.abs(rounded) < 0.0001 / factor ? 0 : rounded;
  const absStr = Math.abs(normalized).toFixed(precision);
  let sign = "";
  if (signed) {
    if (normalized > 0) sign = "+";
    else if (normalized < 0) sign = "−";
  } else if (normalized < 0) {
    sign = "−";
  }
  return `${prefix}${sign}${absStr}${suffix}`;
}

export function RollingNumber({
  value,
  suffix = "",
  prefix = "",
  precision = 0,
  signed = false,
  instant = false,
  className = "",
}: RollingNumberProps) {
  const reducedMotion = useReducedMotion();
  const motionVal = useMotionValue(value);
  const [displayValue, setDisplayValue] = useState(value);

  useEffect(() => {
    if (instant || reducedMotion) {
      motionVal.jump(value);
      setDisplayValue(value);
      return;
    }

    const controls = animate(motionVal, value, {
      type: "spring",
      stiffness: 420,
      damping: 36,
      mass: 0.6,
      onUpdate: (latest) => {
        setDisplayValue(latest);
      },
    });

    return () => {
      controls.stop();
    };
  }, [value, instant, reducedMotion, motionVal]);

  return (
    <span className={`tabular-nums-data inline-block ${className}`}>
      {formatNumber(displayValue, precision, signed, prefix, suffix)}
    </span>
  );
}
